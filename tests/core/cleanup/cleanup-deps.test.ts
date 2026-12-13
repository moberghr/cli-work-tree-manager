import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/core/pty/pty-pool.js', () => ({ disposePty: async () => {} }));

import { defaultCleanupDeps } from '../../../src/core/cleanup/cleanup-deps.js';
import { readArchive } from '../../../src/core/archive/session-archive.js';
import { loadHistory, saveHistory, upsertSession, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/web-state.js';
import type { CommandRunner } from '../../../src/core/pr/ship.js';
import { saveConfig, type WorkConfig } from '../../../src/core/platform/config.js';
import { git } from '../../../src/core/git/git.js';
import { createSingleWorktree } from '../../../src/core/worktree/worktree.js';
import { isSettingUp, runSetup, setupState } from '../../../src/core/worktree/repo-scripts.js';
import { collectingReporter, withReporter } from '../../../src/core/platform/report.js';
import { killTree } from '../../functional/fixtures/processes.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-deps-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Clean up's archive", () => {
  it('archives through the one archive path, recorded as from Clean up', async () => {
    const wt = path.join(home, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    const s: WorktreeSession = { target: 'api', branch: 'feat/old', isGroup: false, paths: [wt], createdAt: 'x', lastAccessedAt: 'x' };
    saveHistory([s]);
    const id = sessionIdFor(s);
    const run: CommandRunner = async () => ({ code: 0, stdout: '', stderr: '' });
    await defaultCleanupDeps({ run }).act(
      { id, target: 'api', branch: 'feat/old', isGroup: false, paths: [wt], archivedAt: null, lastActiveMs: 0, aliases: ['api'] },
      'archive',
    );
    expect(loadHistory()[0].archivedAt).toBeTruthy();
    expect(readArchive(id)?.archivedBy).toBe('cleanup');
  });
});

describe("Clean up's delete with an archive script (SC12)", () => {
  /** A probe: `mark <file> <code>` appends its cwd and exits; `sleep <pidFile>` runs until stopped; `alive <file> <pid>`
   *  appends whether that pid is still there; `linger <pidFile>` sleeps, and takes 1.2 s to exit on SIGTERM. */
  const PROBE = `const fs = require('fs'); const [mode, file, code] = process.argv.slice(2);
if (mode === 'mark') { fs.appendFileSync(file, process.cwd() + '\\n'); process.exit(Number(code)); }
if (mode === 'alive') { let a = 'gone'; try { process.kill(Number(code), 0); a = 'alive'; } catch {} fs.appendFileSync(file, a + '\\n'); process.exit(0); }
if (mode === 'linger') process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1200));
fs.writeFileSync(file, String(process.pid)); setInterval(() => {}, 1000); setTimeout(() => process.exit(9), 30000);`;
  let repo: string;
  let marker: string;
  let probe: string;
  let config: WorkConfig;
  const pids: number[] = [];
  const node = `"${process.execPath}"`;

  beforeEach(() => {
    repo = path.join(home, 'api');
    fs.mkdirSync(repo, { recursive: true });
    git(['init', '-b', 'main'], repo);
    git(['config', 'user.email', 't@t.t'], repo);
    git(['config', 'user.name', 'T'], repo);
    fs.writeFileSync(path.join(repo, 'README.md'), '# x');
    git(['add', '.'], repo);
    git(['commit', '-m', 'init', '--no-gpg-sign'], repo);
    marker = path.join(home, 'archive-ran.txt');
    probe = path.join(home, 'probe.cjs');
    fs.writeFileSync(probe, PROBE);
    config = {
      worktreesRoot: path.join(home, 'worktrees'),
      repos: { api: repo },
      groups: {},
      copyFiles: [],
      archiveScripts: { api: `${node} "${probe}" mark "${marker}" 4` },
    };
    saveConfig(config);
  });
  afterEach(() => {
    for (const p of pids.splice(0)) killTree(p);
  });
  const ranIn = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split('\n') : []);
  const worktree = (branch: string): string => {
    const wt = path.join(config.worktreesRoot, 'api', branch.replace('/', '-'));
    expect(createSingleWorktree(repo, wt, branch, config)).toBe(true);
    return wt;
  };
  const cleanupOf = (s: { branch: string; paths: string[] }, untracked = false) => ({
    id: untracked ? `untracked:${s.paths[0]}` : sessionIdFor({ target: 'api', branch: s.branch }),
    target: 'api',
    branch: s.branch,
    isGroup: false,
    paths: s.paths,
    archivedAt: null,
    lastActiveMs: 0,
    aliases: ['api'],
    ...(untracked ? { untracked: true } : {}),
  });

  it('a tracked session: its running setup stopped, its archive script run once in the folder (a failure reported), then removed', async () => {
    const wt = worktree('feat/old');
    const where = fs.realpathSync(wt);
    await upsertSession('api', false, 'feat/old', [wt]);
    const pidFile = path.join(home, 'setup.pid');
    const withSetup = { ...config, setupScripts: { api: `${node} "${probe}" sleep "${pidFile}"` } };
    saveConfig(withSetup);
    const id = sessionIdFor({ target: 'api', branch: 'feat/old' });
    const done = runSetup(loadHistory()[0], withSetup);
    await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '').toBe(true), { timeout: 10_000 });
    pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
    expect(isSettingUp(id)).toBe(true);

    const reports = collectingReporter();
    await withReporter(reports, () => defaultCleanupDeps().act(cleanupOf({ branch: 'feat/old', paths: [wt] }), 'delete'));
    expect(isSettingUp(id)).toBe(false);
    expect((await done).state).toBe('failed');
    expect(ranIn()).toEqual([where]);
    // The session's log goes with it: the warning carries the end of the script's part of it, not its path.
    expect(reports.entries.filter((e) => e.level === 'warn').map((e) => e.text)).toEqual([
      expect.stringMatching(/^The archive script of api exited with code 4\. Its last output:\n==> api: exit 4 \(\d+s\)$/),
    ]);
    expect(fs.existsSync(wt)).toBe(false);
    expect(loadHistory()).toHaveLength(0);
  });

  it.skipIf(process.platform === 'win32')(
    'waits for that setup script to have exited before the archive script runs and the folder goes',
    async () => {
      const wt = worktree('feat/linger');
      await upsertSession('api', false, 'feat/linger', [wt]);
      const pidFile = path.join(home, 'linger.pid');
      const seen = path.join(home, 'setup-seen.txt');
      const withSetup = { ...config, setupScripts: { api: `${node} "${probe}" linger "${pidFile}"` } };
      saveConfig(withSetup);
      const id = sessionIdFor({ target: 'api', branch: 'feat/linger' });
      const done = runSetup(loadHistory()[0], withSetup);
      await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '').toBe(true), { timeout: 10_000 });
      pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
      const setupPid = setupState(id)!.pid!; // the script work started: 1.2 s to exit on SIGTERM
      pids.push(setupPid);
      // Its archive script says whether that setup script is still there when it runs.
      saveConfig({ ...withSetup, archiveScripts: { api: `${node} "${probe}" alive "${seen}" ${setupPid}` } });
      await defaultCleanupDeps().act(cleanupOf({ branch: 'feat/linger', paths: [wt] }), 'delete');
      expect(fs.readFileSync(seen, 'utf8').trim()).toBe('gone');
      expect((await done).state).toBe('failed');
      expect(fs.existsSync(wt)).toBe(false);
    },
    20_000,
  );

  it('an untracked folder has no session: no script, just removed', async () => {
    const wt = worktree('feat/stray');
    await defaultCleanupDeps().act(cleanupOf({ branch: 'feat/stray', paths: [wt] }, true), 'delete');
    expect(fs.existsSync(wt)).toBe(false);
    expect(ranIn()).toEqual([]);
  });
});

describe("Clean up's sessions", () => {
  it("a group session's repos are its own when recorded; a row from before, the group's config", async () => {
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: { shop: ['api', 'web'] }, copyFiles: [] } as WorkConfig);
    const base = { target: 'shop', isGroup: true, paths: ['/w/a', '/w/d'], createdAt: 'x', lastAccessedAt: 'x' };
    saveHistory([
      { ...base, branch: 'feat/own', repos: ['api', 'docs'] },
      { ...base, branch: 'feat/old' },
    ]);
    const run: CommandRunner = async () => ({ code: 0, stdout: '', stderr: '' });
    const sessions = await defaultCleanupDeps({ run }).sessions();
    expect(sessions.find((s) => s.branch === 'feat/own')?.aliases).toEqual(['api', 'docs']);
    expect(sessions.find((s) => s.branch === 'feat/old')?.aliases).toEqual(['api', 'web']);
  });
});
