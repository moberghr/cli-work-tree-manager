import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { git } from '../../src/core/git/git.js';
import { createSingleWorktree } from '../../src/core/worktree/worktree.js';
import { saveConfig, type WorkConfig } from '../../src/core/platform/config.js';
import { findSession, loadHistory, upsertSession } from '../../src/core/sessions/history.js';

const h = vi.hoisted(() => ({ attach: vi.fn(async () => 0), start: vi.fn(async () => 'started') }));
vi.mock('../../src/commands/shared/attach-session.js', () => ({ attachSession: h.attach }));
vi.mock('../../src/core/sessions/session-start.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/sessions/session-start.js')>()),
  startSessionWithPrompt: h.start,
}));

let homeDir: string;
let wt: string;
let repo: string;
const errors: string[] = [];
const logs: string[] = [];

beforeEach(async () => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-fork-home-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-fork-proj-')));
  vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logs.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  errors.length = 0;
  logs.length = 0;
  h.attach.mockClear();
  h.start.mockClear();
  repo = path.join(project, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t.t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# x');
  git(['add', '.'], repo);
  git(['commit', '-m', 'init', '--no-gpg-sign'], repo);
  const config: WorkConfig = { worktreesRoot: path.join(project, 'worktrees'), repos: { repo }, groups: {}, copyFiles: [] };
  saveConfig(config);
  wt = path.join(config.worktreesRoot, 'repo', 'feat-x');
  expect(createSingleWorktree(repo, wt, 'feat/x', config)).toBe(true);
  fs.writeFileSync(path.join(wt, 'x.txt'), 'x');
  git(['add', '.'], wt);
  git(['commit', '-m', 'x', '--no-gpg-sign'], wt);
  await upsertSession('repo', false, 'feat/x', [wt]);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = async (argv: Record<string, unknown>) => {
  const { forkCommand } = await import('../../src/commands/fork.js');
  await (forkCommand.handler as (argv: unknown) => unknown)({ _: ['fork'], attach: true, ...argv });
};

describe('dirigent fork', () => {
  it('forks the session for this folder from its tip, and attaches this terminal to the new Claude with the fork prompt', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(wt);
    await run({ branch: 'feat/x-2', prompt: 'try it with a queue', name: 'Queue idea' });
    expect(process.exitCode ?? 0).toBe(0);
    const fork = findSession(loadHistory(), 'repo', 'feat/x-2')!;
    expect(fork.title).toBe('Queue idea');
    expect(git(['rev-parse', 'HEAD'], fork.paths[0]).stdout.trim()).toBe(git(['rev-parse', 'HEAD'], wt).stdout.trim());
    expect(h.start).not.toHaveBeenCalled();
    expect(h.attach).toHaveBeenCalledWith(
      expect.objectContaining({ branch: 'feat/x-2' }),
      expect.objectContaining({
        initialPrompt: expect.stringMatching(/a fork of "repo · feat\/x"[\s\S]*try it with a queue$/),
        forwardEnv: true,
      }),
    );
  });

  it('--no-attach starts it in the PTY host and returns; --target/--from name the session', async () => {
    await run({ branch: 'feat/x-3', target: 'repo', from: 'feat/x', attach: false });
    expect(h.start).toHaveBeenCalledWith(expect.any(String), expect.stringContaining('wait for my instruction'));
    expect(h.attach).not.toHaveBeenCalled();
  });

  it("waits for the fork's setup script to end before its Claude starts (attached or not); after a failure its prompt says so", async () => {
    const { loadConfig } = await import('../../src/core/platform/config.js');
    const { isSettingUp, setupState } = await import('../../src/core/worktree/repo-scripts.js');
    const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
    const config = loadConfig()!;
    // A node probe, not shell syntax: cmd.exe (Windows CI) expands no $VAR.
    const probe = path.join(homeDir, 'probe.cjs');
    fs.writeFileSync(probe, `require('node:fs').appendFileSync('ran.txt', process.env.WORK_BRANCH + '\\n');`);
    saveConfig({ ...config, setupScripts: { repo: `"${process.execPath}" "${probe}"` } });
    const id = sessionIdFor({ target: 'repo', branch: 'feat/x-s' });
    let atAttach: { settingUp: boolean; ran: string } | null = null;
    h.attach.mockImplementationOnce(async () => {
      const fork = findSession(loadHistory(), 'repo', 'feat/x-s')!;
      atAttach = { settingUp: isSettingUp(id), ran: fs.readFileSync(path.join(fork.paths[0], 'ran.txt'), 'utf8') };
      return 0;
    });
    await run({ branch: 'feat/x-s', target: 'repo', from: 'feat/x' });
    expect(atAttach).toEqual({ settingUp: false, ran: 'feat/x-s\n' });
    expect(logs.join('\n')).toContain('Ran the setup script before its Claude starts');
    expect(setupState(id)).toMatchObject({ state: 'done', owner: process.pid });
    expect(h.attach).toHaveBeenLastCalledWith(
      expect.objectContaining({ branch: 'feat/x-s' }),
      expect.objectContaining({ initialPrompt: expect.not.stringContaining('setup script failed') }),
    );

    // Failed, not attached: started in the host with the note after the fork prompt.
    saveConfig({ ...config, setupScripts: { repo: 'exit 4' } });
    await run({ branch: 'feat/x-f', target: 'repo', from: 'feat/x', attach: false });
    expect(process.exitCode ?? 0).toBe(0);
    expect(h.start).toHaveBeenCalledWith(
      sessionIdFor({ target: 'repo', branch: 'feat/x-f' }),
      expect.stringMatching(
        /wait for my instruction\.\n\nNote from Dirigent: this worktree's setup script failed \(repo: exited with code 4\)/,
      ),
    );
    expect(errors.join('\n')).toMatch(/setup script failed/);
  });

  it('refuses with the reason: outside a session, a taken name, half of --target/--from', async () => {
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(homeDir);
    await run({ branch: 'feat/y' });
    cwd.mockRestore();
    expect(errors.join('\n')).toContain('not inside a Dirigent session');
    process.exitCode = 0;
    await run({ branch: 'main', target: 'repo', from: 'feat/x' });
    expect(errors.join('\n')).toContain('Not forked: main already exists');
    await run({ branch: 'feat/z', target: 'repo' });
    expect(errors.join('\n')).toContain('Give both --target and --from');
    expect(process.exitCode).toBe(1);
  });
});
