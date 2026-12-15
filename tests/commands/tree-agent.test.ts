import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `dirigent tree --no-host`: the direct launch runs the session's own agent, and asks that agent whether it can resume. */

vi.mock('../../src/core/platform/launch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/launch.js')>()),
  launchAi: vi.fn(),
}));
// A setup script that runs "in another process": the flag makes the session read as setting up.
const settingUp = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/core/worktree/repo-scripts.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/worktree/repo-scripts.js')>()),
  isSettingUp: () => settingUp.on,
}));
const { launchAi } = await import('../../src/core/platform/launch.js');
const { git } = await import('../../src/core/git/git.js');
const { saveConfig } = await import('../../src/core/platform/config.js');
const { loadHistory, saveHistory } = await import('../../src/core/sessions/history.js');
const { treeCommand } = await import('../../src/commands/tree.js');
const { UNSAFE_GONE } = await import('../../src/commands/shared/retired-unsafe.js');
const { SETTING_UP } = await import('../../src/core/pty/start-refused.js');
const { setupState } = await import('../../src/core/worktree/repo-scripts.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { SETUP_CREATED } = await import('../../src/core/worktree/setup-child.js');

let home: string;
let repo: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-agent-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  repo = path.join(home, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t.t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# x');
  git(['add', '.'], repo);
  git(['commit', '-m', 'init', '--no-gpg-sign'], repo);
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [] });
});
afterEach(() => {
  vi.restoreAllMocks();
  settingUp.on = false;
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tree = () =>
  (treeCommand.handler as (argv: unknown) => unknown)({
    _: [],
    target: 'api',
    branch: 'feat/x',
    host: false,
    pull: false,
    fresh: false,
  });

describe('dirigent tree --no-host', () => {
  it('a new session runs the default agent; coming back after the default changed, it runs the one it was created with', async () => {
    await tree();
    expect(launchAi).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ cmd: 'claude' }),
      expect.objectContaining({ resume: false }),
      expect.anything(),
    );
    expect(loadHistory()[0].agent).toBe('claude');
    // The default changes to a tool work has no adapter for.
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [], aiCommand: 'opencode' });
    await tree();
    expect(launchAi).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ cmd: 'claude' }),
      expect.anything(),
      expect.anything(),
    );
    // A session from before (nothing recorded) follows the default.
    saveHistory(loadHistory().map(({ agent: _a, ...s }) => s));
    await tree();
    expect(launchAi).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ cmd: 'opencode' }),
      expect.objectContaining({ resume: false }),
      expect.anything(),
    );
  });
});

describe('dirigent tree --account', () => {
  const work = () => path.join(home, '.claude-work');
  const withAccounts = () =>
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [], claudeAccounts: { work: work() } });
  const treeOn = (account?: string) =>
    (treeCommand.handler as (argv: unknown) => unknown)({
      _: [],
      target: 'api',
      branch: 'feat/x',
      host: false,
      pull: false,
      fresh: false,
      ...(account ? { account } : {}),
    });

  it('a new session records the account it is made on and starts Claude on its folder; coming back keeps it', async () => {
    withAccounts();
    await treeOn('work');
    expect(loadHistory()[0].account).toBe('work');
    expect(launchAi).toHaveBeenLastCalledWith(expect.any(String), expect.anything(), expect.anything(), expect.anything(), {
      CLAUDE_CONFIG_DIR: work(),
    });
    await treeOn(); // no --account: the session's own stays
    expect(loadHistory()[0].account).toBe('work');
    expect(vi.mocked(launchAi).mock.lastCall?.[4]).toEqual({ CLAUDE_CONFIG_DIR: work() });
    await treeOn('default'); // asking for another on an existing session doesn't move it
    expect(loadHistory()[0].account).toBe('work');
  });

  it('with none asked, a new session is on the configured default; the default account takes an inherited folder out', async () => {
    withAccounts();
    await treeOn();
    expect(loadHistory()[0].account).toBe('default');
    expect(vi.mocked(launchAi).mock.lastCall?.[4]).toEqual({ CLAUDE_CONFIG_DIR: null });
    saveHistory([]);
    saveConfig({
      worktreesRoot: path.join(home, 'wt'),
      repos: { api: repo },
      groups: {},
      copyFiles: [],
      claudeAccounts: { work: work() },
      claudeAccount: 'work',
    });
    await treeOn();
    expect(loadHistory()[0].account).toBe('work');
  });

  it('an unknown account is refused before any worktree is made', async () => {
    withAccounts();
    await treeOn('nope');
    expect(process.exitCode).toBe(1);
    expect(loadHistory()).toEqual([]);
    expect(launchAi).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(fs.existsSync(path.join(home, 'wt'))).toBe(false);
  });
});

describe('dirigent tree: the setup script of a worktree it makes', () => {
  beforeEach(() => vi.mocked(launchAi).mockClear());
  const wt = () => path.join(home, 'wt', 'repo', 'feat-x');
  const withSetup = (script: string) =>
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repo }, groups: {}, copyFiles: [], setupScripts: { api: script } });
  const treeWith = (extra: Record<string, unknown> = {}) =>
    (treeCommand.handler as (argv: unknown) => unknown)({
      _: [],
      target: 'api',
      branch: 'feat/x',
      host: false,
      pull: false,
      fresh: false,
      ...extra,
    });

  it('runs in the foreground, its output shown, and the agent launches when it stops; coming back runs none', async () => {
    // A node probe, not shell syntax: cmd.exe (Windows CI) expands no $VAR.
    const probe = path.join(home, 'probe.cjs');
    fs.writeFileSync(probe, `console.log('setting up ' + process.env.WORK_REPO); require('node:fs').appendFileSync('ran.txt', 'x\\n');`);
    withSetup(`"${process.execPath}" "${probe}"`);
    const shown: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      shown.push(String(chunk));
      return true;
    });
    let ranBeforeLaunch: string | null = null;
    vi.mocked(launchAi).mockImplementationOnce(() => {
      ranBeforeLaunch = fs.readFileSync(path.join(wt(), 'ran.txt'), 'utf8');
    });
    await treeWith();
    expect(ranBeforeLaunch).toBe('x\n');
    expect(shown.join('')).toContain('setting up api');
    expect(setupState(sessionIdFor({ target: 'api', branch: 'feat/x' }))).toMatchObject({ state: 'done', owner: process.pid });
    expect(process.exitCode ?? 0).toBe(0);
    // Back into the worktree it made: no second run.
    await treeWith();
    expect(fs.readFileSync(path.join(wt(), 'ran.txt'), 'utf8')).toBe('x\n');
    expect(launchAi).toHaveBeenCalledTimes(2);
  });

  it("a failure with no prompt given: the note itself is the agent's first prompt", async () => {
    withSetup('exit 3');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await treeWith();
    const prompt = vi.mocked(launchAi).mock.lastCall?.[2]?.initialPrompt ?? '';
    expect(prompt).toMatch(/^Note from Dirigent: this worktree's setup script failed \(api: exited with code 3\)/);
  });

  it('coming back with --no-host while its setup script runs elsewhere starts no agent', async () => {
    await tree();
    vi.mocked(launchAi).mockClear();
    settingUp.on = true;
    await tree();
    expect(launchAi).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(
      vi
        .mocked(console.error)
        .mock.calls.map((c) => String(c[0]))
        .join('\n'),
    ).toContain(SETTING_UP);
  });

  it('a failure is a warning, not an exit: the agent launches, its prompt saying what failed and where the log is', async () => {
    withSetup('exit 3');
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await treeWith({ prompt: 'fix the login' });
    expect(process.exitCode ?? 0).toBe(0);
    expect(launchAi).toHaveBeenCalledTimes(1);
    const prompt = vi.mocked(launchAi).mock.lastCall?.[2]?.initialPrompt ?? '';
    expect(prompt).toMatch(/^fix the login\n\nNote from Dirigent: this worktree's setup script failed \(api: exited with code 3\)/);
    expect(prompt).toContain('setup.log');
    expect(
      vi
        .mocked(console.error)
        .mock.calls.map((c) => String(c[0]))
        .join('\n'),
    ).toMatch(/setup script failed/);
  });

  it("--setup-only (dirigent web's child) runs none, and names what it made for dirigent web to run", async () => {
    withSetup('echo x >> ran.txt');
    await treeWith({ 'setup-only': true });
    const lines = vi.mocked(console.log).mock.calls.map((c) => String(c[0]));
    expect(lines).toContain(`${SETUP_CREATED}["api"]`);
    expect(fs.existsSync(path.join(wt(), 'ran.txt'))).toBe(false);
    expect(setupState(sessionIdFor({ target: 'api', branch: 'feat/x' }))).toBeNull();
    expect(launchAi).not.toHaveBeenCalled();
    // Again: it made nothing this time.
    await treeWith({ 'setup-only': true });
    expect(vi.mocked(console.log).mock.lastCall?.[0]).toBe(`${SETUP_CREATED}[]`);
  });
});

describe('dirigent tree --unsafe, retired (remove next release)', () => {
  it("says it is gone, launches with no skip-permissions flag, and clears an old row's launchedUnsafe", async () => {
    await tree();
    saveHistory(loadHistory().map((x) => ({ ...x, launchedUnsafe: true }))); // a row from before
    vi.mocked(launchAi).mockClear();
    vi.mocked(console.error).mockClear();
    await (treeCommand.handler as (argv: unknown) => unknown)({
      _: [],
      target: 'api',
      branch: 'feat/x',
      host: false,
      pull: false,
      fresh: false,
      unsafe: true,
    });
    expect(vi.mocked(console.error).mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining(UNSAFE_GONE)]);
    expect(launchAi).toHaveBeenCalledTimes(1);
    expect(vi.mocked(launchAi).mock.calls[0][2]).not.toHaveProperty('unsafe');
    expect(JSON.stringify(vi.mocked(launchAi).mock.calls[0])).not.toMatch(/skip-permissions/);
    expect(loadHistory()[0]).not.toHaveProperty('launchedUnsafe');
  });
});
