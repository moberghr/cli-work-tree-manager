import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { saveHistory, removeSession, prunePersistedStaleEntries, upsertSession, loadHistory } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { purgeSessionState, sessionStatePaths } from '../../../src/core/sessions/session-store.js';
import { saveConfig, loadConfig } from '../../../src/core/platform/config.js';
import { withDb } from '../../../src/core/platform/db.js';
import { isSettingUp, runSetup, setPendingStart, setSetupStarter, setupState } from '../../../src/core/worktree/repo-scripts.js';
import { isAlive, killTree } from '../../functional/fixtures/processes.js';

/**
 * Removing a session removes ALL its state (reviewed: status and comment
 * files were left behind, and a re-created session with the same
 * target:branch inherited them). Its state is one row per table in
 * state.db plus the dev-server log file.
 */
let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-store-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const TABLES = ['session_status', 'comment_deliveries', 'pty_sessions', 'pr_watch_seen', 'dev_runs', 'script_runs'] as const;

function seedState(target: string, branch: string, other = 'keep-me') {
  const id = sessionIdFor({ target, branch });
  withDb((d) => {
    for (const sid of [id, other]) {
      d.prepare('INSERT INTO session_status (session_id, data) VALUES (?, ?)').run(sid, '{}');
      d.prepare('INSERT INTO comment_deliveries (session_id, comment_id) VALUES (?, ?)').run(sid, 'c1');
      d.prepare('INSERT INTO pty_sessions (session_id, data) VALUES (?, ?)').run(sid, '{}');
      d.prepare('INSERT INTO pr_watch_seen (session_id, key) VALUES (?, ?)').run(sid, 'k');
      d.prepare('INSERT INTO dev_runs (session_id, data) VALUES (?, ?)').run(sid, '{"pid":0}');
      d.prepare('INSERT INTO script_runs (session_id, data) VALUES (?, ?)').run(sid, '{"state":"done","startedAt":"t","repos":[]}');
      d.prepare('INSERT INTO comments (store, id, data) VALUES (?, ?, ?)').run(sid, 'c1', '{}');
    }
  });
  for (const p of sessionStatePaths(id)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'log');
  }
  return id;
}

/** Which of its tables (and files) still hold anything for this session. */
function leftovers(id: string): string[] {
  return withDb((d) => {
    const out: string[] = TABLES.filter((t) => d.prepare(`SELECT 1 FROM ${t} WHERE session_id = ?`).get(id));
    if (d.prepare('SELECT 1 FROM comments WHERE store = ?').get(id)) out.push('comments');
    for (const p of sessionStatePaths(id)) if (fs.existsSync(p)) out.push(path.basename(p));
    return out;
  });
}
// id: its archive folder, then its kept conversations; then its setup and archive scripts' logs
const ALL = (id: string) => [...TABLES, 'comments', `${id}.log`, id, id, `${id}-setup.log`, `${id}-archive.log`];

describe('session-store purge', () => {
  it("removeSession deletes every row and file the session owns, and nobody else's", async () => {
    await upsertSession('api', false, 'feat/x', [path.join(home, 'wt')]);
    const id = seedState('api', 'feat/x');
    expect(leftovers(id)).toEqual(ALL(id));
    await removeSession('api', 'feat/x');
    expect(leftovers(id)).toEqual([]);
    expect(leftovers('keep-me')).toEqual([...TABLES, 'comments']);
  });

  it('a session re-created with the same target:branch starts clean', async () => {
    await upsertSession('api', false, 'feat/x', [path.join(home, 'wt')]);
    const id = seedState('api', 'feat/x');
    await removeSession('api', 'feat/x');
    await upsertSession('api', false, 'feat/x', [path.join(home, 'wt')]);
    expect(leftovers(id)).toEqual([]);
  });

  it('removing a session that is not in history touches nothing', async () => {
    const id = seedState('api', 'feat/x');
    await removeSession('api', 'feat/x');
    expect(leftovers(id)).toEqual(ALL(id));
  });

  it('`dirigent status --prune` purges the state of the entries it drops', async () => {
    const wt = path.join(home, 'gone');
    saveHistory([{ target: 'api', branch: 'feat/x', isGroup: false, paths: [wt], createdAt: '', lastAccessedAt: '' }]);
    const id = seedState('api', 'feat/x');
    expect((await prunePersistedStaleEntries()).pruned).toBe(1);
    expect(loadHistory()).toEqual([]);
    expect(leftovers(id)).toEqual([]);
  });
});

describe('a setup run goes with its session', () => {
  const pids: number[] = [];
  afterEach(() => {
    setSetupStarter(null);
    for (const p of pids.splice(0)) killTree(p);
  });

  it('removing the session cancels its running setup (the start that waited is dropped), then removes its row and logs', async () => {
    const wt = path.join(home, 'wt');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('api', false, 'feat/x', [wt]);
    const session = loadHistory()[0];
    const id = sessionIdFor({ target: 'api', branch: 'feat/x' });
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const pidFile = path.join(home, 'setup.pid');
    const probe = path.join(home, 'sleep.cjs');
    fs.writeFileSync(probe, "require('fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);");
    const config = {
      repos: { api: path.join(home, 'src') },
      groups: {},
      setupScripts: { api: `"${process.execPath}" "${probe}" "${pidFile}"` },
    };

    const done = runSetup(session, config);
    for (let i = 0; i < 400 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8')); i++)
      await new Promise((r) => setTimeout(r, 25));
    const probePid = Number(fs.readFileSync(pidFile, 'utf-8'));
    pids.push(probePid);
    expect(isSettingUp(id)).toBe(true);
    expect(setPendingStart(id, { prompt: 'go' })).toBe(true);

    await removeSession('api', 'feat/x');
    expect((await done).state).toBe('failed');
    expect(starts).not.toHaveBeenCalled();
    expect(leftovers(id)).toEqual([]); // its row, and its log — not written again by the run's last line
    for (let i = 0; i < 200 && isAlive(probePid); i++) await new Promise((r) => setTimeout(r, 25));
    expect(isAlive(probePid)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    "purgeSessionState waits for its setup script to have exited before the session's row and logs go",
    async () => {
      const wt = path.join(home, 'wt-purge');
      fs.mkdirSync(wt, { recursive: true });
      const session = { target: 'api', branch: 'feat/p', isGroup: false, paths: [wt], createdAt: '', lastAccessedAt: '' };
      const id = sessionIdFor(session);
      const pidFile = path.join(home, 'linger.pid');
      const probe = path.join(home, 'linger.cjs');
      // Takes 1.2 s to exit on SIGTERM; its pid written once it listens for it.
      fs.writeFileSync(
        probe,
        "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1200)); require('fs').writeFileSync(process.argv[2], String(process.pid)); setInterval(() => {}, 1000);",
      );
      const config = {
        repos: { api: path.join(home, 'src') },
        groups: {},
        setupScripts: { api: `"${process.execPath}" "${probe}" "${pidFile}"` },
      };
      const done = runSetup(session, config);
      for (let i = 0; i < 400 && !(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8')); i++)
        await new Promise((r) => setTimeout(r, 25));
      pids.push(Number(fs.readFileSync(pidFile, 'utf-8')));
      const setupPid = setupState(id)!.pid!; // the script work started
      pids.push(setupPid);

      await purgeSessionState('api', 'feat/p');
      expect(isAlive(setupPid)).toBe(false);
      expect((await done).state).toBe('failed');
      expect(leftovers(id)).toEqual([]);
    },
    20_000,
  );
});

describe('config.json writes are atomic (§5.3)', () => {
  it('writes via temp + rename and leaves no temp file', () => {
    saveConfig({ worktreesRoot: '/wt', repos: { a: '/a' }, groups: {}, copyFiles: [] });
    expect(loadConfig()?.repos).toEqual({ a: '/a' });
    expect(fs.readdirSync(path.join(home, '.dirigent')).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });
});
