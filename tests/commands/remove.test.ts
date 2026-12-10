import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { git } from '../../src/core/git/git.js';
import { createSingleWorktree } from '../../src/core/worktree/worktree.js';
import { loadConfig, saveConfig, type WorkConfig } from '../../src/core/platform/config.js';
import { isSettingUp, runSetup } from '../../src/core/worktree/repo-scripts.js';
import { isAlive, killTree } from '../functional/fixtures/processes.js';
import { loadHistory, upsertSession } from '../../src/core/sessions/history.js';
import { recordStatusEvent } from '../../src/core/status/session-status.js';
import { sessionIdFor } from '../../src/core/sessions/session-id.js';
import { removedOf, WORKTREE_REMOVED } from '../../src/core/worktree/remove-child.js';

vi.mock('../../src/core/pty/pty-pool.js', () => ({ stopSessionPty: async () => {} }));

let homeDir: string;
let wt: string;
const errors: string[] = [];

beforeEach(async () => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-remove-home-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-remove-proj-')));
  vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  errors.length = 0;
  const repo = path.join(project, 'repo');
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
  await upsertSession('repo', false, 'feat/x', [wt]);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = async (force = false) => {
  const { removeCommand } = await import('../../src/commands/remove.js');
  await (removeCommand.handler as (argv: unknown) => unknown)({ _: ['remove'], target: 'repo', branch: 'feat/x', force });
};

describe('work remove', () => {
  it("refuses while the session's Claude is working — like the dashboard's delete — and --force goes ahead", async () => {
    await recordStatusEvent(sessionIdFor({ target: 'repo', branch: 'feat/x' }), { kind: 'prompt', prompt: 'go' });
    await run();
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('Not removed: its Claude is working.');
    expect(fs.existsSync(wt)).toBe(true);
    expect(loadHistory()).toHaveLength(1);
    process.exitCode = 0;
    await run(true);
    expect(fs.existsSync(wt)).toBe(false);
    expect(loadHistory()).toHaveLength(0);
  });

  it('a session with nothing waiting is removed as before', async () => {
    await run();
    expect(fs.existsSync(wt)).toBe(false);
  });

  it("--worktree-only (work web's Archive, in a child): the folder goes, the session stays, and it says how it went — whatever waits", async () => {
    const logged: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => void logged.push(String(m)));
    // Uncommitted work and a Claude mid-turn don't hold it: the archive checked and saved before asking.
    fs.writeFileSync(path.join(wt, 'new.txt'), 'x');
    await recordStatusEvent(sessionIdFor({ target: 'repo', branch: 'feat/x' }), { kind: 'prompt', prompt: 'go' });
    const { removeCommand } = await import('../../src/commands/remove.js');
    const only = () =>
      (removeCommand.handler as (argv: unknown) => unknown)({
        _: ['remove'],
        target: 'repo',
        branch: 'feat/x',
        force: false,
        'worktree-only': true,
      });
    await only();
    expect(fs.existsSync(wt)).toBe(false);
    expect(loadHistory()).toHaveLength(1);
    expect(logged.at(-1)).toBe(`${WORKTREE_REMOVED}true`);
    expect(removedOf(logged.join('\n'))).toBe(true);
    // Already gone: still a yes.
    await only();
    expect(logged.at(-1)).toBe(`${WORKTREE_REMOVED}true`);
    expect(process.exitCode ?? 0).toBe(0);
  });

  describe('with an archive script (SC12)', () => {
    /** A probe: `mark <file> <code>` appends its cwd and exits; `sleep <pidFile>` runs until stopped. */
    const PROBE = `const fs = require('fs'); const [mode, file, code] = process.argv.slice(2);
if (mode === 'mark') { fs.appendFileSync(file, process.cwd() + '\\n'); process.exit(Number(code)); }
fs.writeFileSync(file, String(process.pid)); setInterval(() => {}, 1000); setTimeout(() => process.exit(9), 30000);`;
    let marker: string;
    let probe: string;
    const pids: number[] = [];
    const withScripts = (over: Partial<WorkConfig> = {}): WorkConfig => {
      const config = {
        ...(loadConfig() as WorkConfig),
        archiveScripts: { repo: `"${process.execPath}" "${probe}" mark "${marker}" 2` },
        ...over,
      };
      saveConfig(config);
      return config;
    };
    beforeEach(() => {
      marker = path.join(homeDir, 'archive-ran.txt');
      probe = path.join(homeDir, 'probe.cjs');
      fs.writeFileSync(probe, PROBE);
    });
    afterEach(() => {
      for (const p of pids.splice(0)) killTree(p);
    });
    const ranIn = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split('\n') : []);

    it('plain remove runs it once, in the worktree, before it goes; a failure is printed and the remove goes on', async () => {
      withScripts();
      const where = fs.realpathSync(wt);
      await run();
      expect(ranIn()).toEqual([where]);
      expect(errors.join('\n')).toMatch(/The archive script of repo exited with code 2 — see /);
      expect(fs.existsSync(wt)).toBe(false);
      expect(loadHistory()).toHaveLength(0);
      expect(process.exitCode ?? 0).toBe(0);
    });

    it("none for a removal refused (uncommitted work), none for --worktree-only (Archive's child: Archive ran it)", async () => {
      withScripts();
      fs.writeFileSync(path.join(wt, 'new.txt'), 'x');
      await run();
      expect(fs.existsSync(wt)).toBe(true);
      process.exitCode = 0;
      const { removeCommand } = await import('../../src/commands/remove.js');
      await (removeCommand.handler as (argv: unknown) => unknown)({
        _: ['remove'],
        target: 'repo',
        branch: 'feat/x',
        force: false,
        'worktree-only': true,
      });
      expect(fs.existsSync(wt)).toBe(false);
      expect(ranIn()).toEqual([]);
    });

    it("a session on the repo's own checkout (`work tree repo`, no branch) runs none: never in your real folder", async () => {
      withScripts();
      const repo = (loadConfig() as WorkConfig).repos.repo;
      await upsertSession('repo', false, 'main', [repo]);
      const { removeCommand } = await import('../../src/commands/remove.js');
      await (removeCommand.handler as (argv: unknown) => unknown)({ _: ['remove'], target: 'repo', branch: 'main', force: false });
      expect(ranIn()).toEqual([]);
      expect(fs.existsSync(path.join(repo, 'README.md'))).toBe(true);
    });

    it('a setup script still running is stopped before the worktree goes', async () => {
      const pidFile = path.join(homeDir, 'setup.pid');
      const config = withScripts({ setupScripts: { repo: `"${process.execPath}" "${probe}" sleep "${pidFile}"` } });
      const id = sessionIdFor({ target: 'repo', branch: 'feat/x' });
      const done = runSetup(loadHistory()[0], config);
      await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '').toBe(true), { timeout: 10_000 });
      const setupPid = Number(fs.readFileSync(pidFile, 'utf8'));
      pids.push(setupPid);
      expect(isSettingUp(id)).toBe(true);
      await run();
      expect(isSettingUp(id)).toBe(false);
      expect((await done).state).toBe('failed');
      await vi.waitFor(() => expect(isAlive(setupPid)).toBe(false), { timeout: 10_000 });
      expect(ranIn()).toHaveLength(1);
      expect(fs.existsSync(wt)).toBe(false);
    });
  });
});
