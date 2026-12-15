import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// state.db's transactions can be made to fail (a busy or full disk) for a count of calls; all pass by default.
// `passTx`: how many pass first (a run's claim, say) before those fail.
const dbFaults = vi.hoisted(() => ({ failTx: 0, passTx: 0 }));
vi.mock('../../../src/core/platform/db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/platform/db.js')>();
  const tx: typeof real.tx = (fn) => {
    if (dbFaults.failTx > 0) {
      if (dbFaults.passTx > 0) {
        dbFaults.passTx--;
        return real.tx(fn);
      }
      dbFaults.failTx--;
      throw new Error('SQLITE_BUSY: database is locked');
    }
    return real.tx(fn);
  };
  return { ...real, tx };
});

import {
  ARCHIVE_TIMEOUT_MS,
  SETUP_TIMEOUT_MS,
  cancelSetup,
  interruptedSetups,
  isSettingUp,
  onSetupEnded,
  runArchiveScripts,
  runSetup,
  scriptsFor,
  setPendingStart,
  setSetupStarter,
  setupFailureNote,
  setupLogFile,
  setupLogTail,
  setupState,
  setupStopped,
  stopSetup,
  archiveLogFile,
  type ScriptRun,
} from '../../../src/core/worktree/repo-scripts.js';
import { processName } from '../../../src/core/platform/process.js';
import { withDb } from '../../../src/core/platform/db.js';
import { collectingReporter, withReporter } from '../../../src/core/platform/report.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';
import { isAlive, killTree, runAll } from '../../functional/fixtures/processes.js';

/**
 * The setup / archive script runner (SC2, SC3, SC4, SC8), with real short scripts: a node probe that records
 * what it was given, or sleeps until it is stopped.
 */

let home: string;
let probe: string;
const pids: number[] = [];
const runs: Promise<unknown>[] = [];
const others: ChildProcess[] = [];

const PROBE = `
const fs = require('fs');
const path = require('path');
const [mode, a, b] = process.argv.slice(2);
if (mode === 'env') {
  fs.appendFileSync(a, process.env.WORK_REPO + ':start\\n');
  const env = {};
  for (const k of ['WORK_ROOT', 'WORK_WORKTREE', 'WORK_SESSION_ID', 'WORK_BRANCH', 'WORK_REPO', 'PORT', 'WORK_PORT']) env[k] = process.env[k];
  fs.writeFileSync(path.join(process.cwd(), 'probe-out.json'), JSON.stringify({ cwd: process.cwd(), env }));
  console.log('hello from ' + process.env.WORK_REPO);
  setTimeout(() => {
    fs.appendFileSync(a, process.env.WORK_REPO + ':end\\n');
    process.exit(Number(b));
  }, 150);
} else if (mode === 'sleep') {
  fs.writeFileSync(a, String(process.pid));
  console.log('sleeping');
  setTimeout(() => {}, 60000);
} else if (mode === 'print') {
  // a lines (its repo, its number, b x's), a coloured line and one a carriage return rewrote; then exit 3.
  for (let i = 1; i <= Number(a); i++) console.log(process.env.WORK_REPO + ' line ' + i + ' ' + 'x'.repeat(Number(b)));
  process.stdout.write('\\x1b[31m' + process.env.WORK_REPO + ' red\\x1b[0m\\n50%\\r100%\\n');
  process.exit(3);
} else if (mode === 'stubborn') {
  // A child of the script, in its process group, that ignores SIGTERM; its pid written once it does.
  require('child_process').spawn(
    process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);", a],
    { stdio: 'ignore' },
  );
  setTimeout(() => {}, 60000);
}
`;

const node = `"${process.execPath}"`;
const envScript = (order: string, code: number) => `${node} "${probe}" env "${order}" ${code}`;
const sleepScript = (pidFile: string) => `${node} "${probe}" sleep "${pidFile}"`;
const stubbornScript = (pidFile: string) => `${node} "${probe}" stubborn "${pidFile}"`;
const printScript = (lines: number, width: number) => `${node} "${probe}" print ${lines} ${width}`;
/** The pid a probe wrote, or 0 when it did not get that far (a loaded machine may take a short limit to start node). */
const pidIn = (file: string): number => (fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf-8')) || 0 : 0);

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-scripts-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  probe = path.join(home, 'probe.cjs');
  fs.writeFileSync(probe, PROBE);
});

afterEach(async () => {
  setSetupStarter(null);
  dbFaults.failTx = 0;
  dbFaults.passTx = 0;
  await runAll([
    () => {
      for (const p of pids.splice(0)) killTree(p);
      for (const c of others.splice(0)) if (c.pid) killTree(c.pid);
    },
    async () => {
      await Promise.allSettled(runs.splice(0));
    },
    () => {
      vi.restoreAllMocks();
    },
    () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  ]);
});

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const folder = (name: string) => {
  const p = path.join(home, 'wt', name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};

const single = (over: Partial<WorktreeSession> = {}): WorktreeSession => ({
  target: 'web',
  branch: 'feat/x',
  isGroup: false,
  paths: [folder('web')],
  createdAt: '',
  lastAccessedAt: '',
  port: 3011,
  ...over,
});

const track = <T>(p: Promise<T>): Promise<T> => {
  runs.push(p);
  return p;
};

/** A long setup run in this process, its script's pid known. */
async function startSleeping(s: WorktreeSession, cfgOver: Record<string, string> = {}) {
  const pidFile = path.join(home, `sleep-${pids.length}.pid`);
  const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: sleepScript(pidFile), ...cfgOver } };
  const id = sessionIdFor(s);
  const done = track(runSetup(s, config));
  await until(() => setupState(id)?.pid !== undefined && fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8') !== '');
  const scriptPid = setupState(id)!.pid!;
  const probePid = Number(fs.readFileSync(pidFile, 'utf-8'));
  pids.push(scriptPid, probePid);
  return { id, done, scriptPid, probePid };
}

/** An unrelated live process, standing in for "whatever has that pid now". */
function otherProcess(): ChildProcess {
  const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  others.push(c);
  return c;
}

const putRow = (id: string, run: unknown) =>
  withDb((d) => d.prepare('INSERT OR REPLACE INTO script_runs (session_id, data) VALUES (?, ?)').run(id, JSON.stringify(run)));
const rowOf = (id: string): unknown =>
  withDb((d) => {
    const r = d.prepare('SELECT data FROM script_runs WHERE session_id = ?').get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as unknown) : undefined;
  });
const DEAD = 99999999;

describe('scriptsFor', () => {
  const config = {
    repos: { api: '/src/api-svc', web: '/src/web-app', docs: '/src/docs' },
    groups: { shop: ['api', 'web'] },
    setupScripts: { api: 'npm ci', web: 'pnpm i', docs: '   ' },
    archiveScripts: { web: 'docker compose down' },
  };

  it("takes each repo's script from the config by alias, in the session's order, with its folder and its checkout", () => {
    const g = single({ target: 'shop', isGroup: true, paths: ['/wt/shop/x/api-svc', '/wt/shop/x/web-app'], repos: ['api', 'web'] });
    expect(scriptsFor('setup', g, config)).toEqual([
      { alias: 'api', command: 'npm ci', cwd: '/wt/shop/x/api-svc', root: '/src/api-svc' },
      { alias: 'web', command: 'pnpm i', cwd: '/wt/shop/x/web-app', root: '/src/web-app' },
    ]);
    expect(scriptsFor('archive', g, config)).toEqual([
      { alias: 'web', command: 'docker compose down', cwd: '/wt/shop/x/web-app', root: '/src/web-app' },
    ]);
    expect(scriptsFor('setup', g, config, ['web']).map((e) => e.alias)).toEqual(['web']);
  });

  it('none for a blank script, a repo without a checkout in config, a folder no repo matches, or no config', () => {
    expect(scriptsFor('setup', single({ target: 'docs', paths: ['/wt/docs'] }), config)).toEqual([]);
    expect(scriptsFor('setup', single({ target: 'gone', paths: ['/wt/gone'] }), { ...config, setupScripts: { gone: 'x' } })).toEqual([]);
    const legacy = single({ target: 'shop', isGroup: true, paths: ['/wt/shop/x/something-else'] });
    expect(scriptsFor('setup', legacy, config)).toEqual([]);
    expect(scriptsFor('setup', single(), null)).toEqual([]);
  });

  it("none, of either kind, for a session on a repo's own checkout (`dirigent tree <repo>` with no branch): your real folder", () => {
    const own = single({ target: 'web', branch: 'main', paths: ['/src/web-app'] });
    const cfg = { ...config, setupScripts: { ...config.setupScripts, web: 'pnpm i' }, archiveScripts: { web: 'docker compose down' } };
    expect(scriptsFor('setup', own, cfg)).toEqual([]);
    expect(scriptsFor('archive', own, cfg)).toEqual([]);
    // Written another way (a trailing separator, a `..`), or reached through a link: the same folder.
    expect(scriptsFor('archive', single({ target: 'web', branch: 'main', paths: ['/src/x/../web-app/'] }), cfg)).toEqual([]);
    const real = folder('real-web');
    const link = path.join(home, 'link-web');
    fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
    const linked = { ...cfg, repos: { ...cfg.repos, web: link } };
    expect(scriptsFor('setup', single({ target: 'web', branch: 'main', paths: [real] }), linked)).toEqual([]);
    expect(scriptsFor('archive', single({ target: 'web', branch: 'main', paths: [real] }), linked)).toEqual([]);
  });
});

describe('runSetup (SC2, SC3)', () => {
  it("runs each repo's script in its folder, one after another, values in the environment only; a failed repo doesn't stop the next", async () => {
    const api = folder('api-svc');
    const web = folder('web-app');
    const order = path.join(home, 'order.txt');
    // A branch name a shell would run if it were ever put into the command.
    const branch = 'feat/$(touch pwned)';
    const s = single({ target: 'shop', isGroup: true, branch, paths: [api, web], repos: ['api', 'web'], port: 3042 });
    const config = {
      repos: { api: path.join(home, 'src', 'api-svc'), web: path.join(home, 'src', 'web-app') },
      groups: {},
      setupScripts: { api: envScript(order, 3), web: envScript(order, 0) },
    };
    const id = sessionIdFor(s);
    const p = track(runSetup(s, config));
    expect(isSettingUp(id)).toBe(true);
    expect(setupState(id)?.state).toBe('running');
    const run = await p;

    expect(fs.readFileSync(order, 'utf-8').trim().split('\n')).toEqual(['api:start', 'api:end', 'web:start', 'web:end']);
    for (const [alias, dir, root] of [
      ['api', api, config.repos.api],
      ['web', web, config.repos.web],
    ] as const) {
      const out = JSON.parse(fs.readFileSync(path.join(dir, 'probe-out.json'), 'utf-8')) as { cwd: string; env: Record<string, string> };
      expect(out.cwd).toBe(fs.realpathSync(dir));
      expect(out.env).toEqual({
        WORK_ROOT: root,
        WORK_WORKTREE: dir,
        WORK_SESSION_ID: id,
        WORK_BRANCH: branch,
        WORK_REPO: alias,
        PORT: '3042',
        WORK_PORT: '3042',
      });
    }
    expect(
      fs.existsSync(path.join(api, 'pwned')) || fs.existsSync(path.join(web, 'pwned')) || fs.existsSync(path.join(home, 'pwned')),
    ).toBe(false);

    expect(run.state).toBe('failed');
    expect(run.repos.map((r) => [r.alias, r.exitCode])).toEqual([
      ['api', 3],
      ['web', 0],
    ]);
    expect(setupState(id)).toMatchObject({ state: 'failed', repos: run.repos, log: setupLogFile(id) });
    expect(setupState(id)?.pid).toBeUndefined();
    expect(isSettingUp(id)).toBe(false);

    const log = setupLogTail(id);
    expect(log.match(/^==> api: /gm)).toHaveLength(2); // its header and its exit line
    expect(log.match(/^==> web: /gm)).toHaveLength(2);
    expect(log).toContain('==> api: exit 3');
    expect(log).toContain('==> web: exit 0');
    expect(log).toContain('hello from api');

    const note = setupFailureNote(run)!;
    expect(note).toContain('api: exited with code 3');
    expect(note).toContain(setupLogFile(id));
    expect(note).not.toContain('hello from'); // never the script's own output
  });

  it('a run that passes records done; the output reaches onOutput as it is written', async () => {
    const s = single();
    const seen: string[] = [];
    const config = {
      repos: { web: path.join(home, 'src', 'web') },
      groups: {},
      setupScripts: { web: envScript(path.join(home, 'o.txt'), 0) },
    };
    const run = await track(runSetup(s, config, { onOutput: (t) => seen.push(t) }));
    expect(run.state).toBe('done');
    expect(setupFailureNote(run)).toBeNull();
    expect(seen.join('')).toContain('hello from web');
    expect(seen.join('')).toContain('==> web: exit 0');
    expect(setupLogTail(sessionIdFor(s))).toContain('hello from web');
  });

  it('one run per session at a time: a second call while it runs gets the same run', async () => {
    const s = single();
    const config = {
      repos: { web: path.join(home, 'src', 'web') },
      groups: {},
      setupScripts: { web: envScript(path.join(home, 'o.txt'), 0) },
    };
    const a = track(runSetup(s, config));
    const b = runSetup(s, config);
    expect(b).toBe(a);
    await a;
    expect(fs.readFileSync(path.join(home, 'o.txt'), 'utf-8').trim().split('\n')).toEqual(['web:start', 'web:end']);
  });

  it('with no setup script nothing runs and nothing is recorded', async () => {
    const s = single();
    const run = await runSetup(s, { repos: { web: '/src/web' }, groups: {} });
    expect(run).toMatchObject({ state: 'done', repos: [] });
    expect(rowOf(sessionIdFor(s))).toBeUndefined();
    expect(setupState(sessionIdFor(s))).toBeNull();
  });

  it('a running row whose process is not ours any more reads failed (interrupted), and holds no agent back', () => {
    const id = 'gone-run';
    putRow(id, { state: 'running', owner: DEAD, pid: DEAD, startedAt: new Date().toISOString(), repos: [] });
    expect(setupState(id)).toMatchObject({ state: 'failed', interrupted: true });
    expect(isSettingUp(id)).toBe(false);
    // From before this boot: whatever has its pid now is someone else's.
    const other = otherProcess();
    putRow(id, { state: 'running', owner: DEAD, pid: other.pid, startedAt: '2001-01-01T00:00:00Z', repos: [] });
    expect(isSettingUp(id)).toBe(false);
    // A row that is no run at all.
    putRow('junk', { state: 'weird' });
    expect(setupState('junk')).toBeNull();
  });

  it('a run another live work process watches reads running', () => {
    const owner = otherProcess();
    const id = 'elsewhere';
    putRow(id, { state: 'running', owner: owner.pid, ownerImage: processName(owner.pid!), startedAt: new Date().toISOString(), repos: [] });
    expect(isSettingUp(id)).toBe(true);
  });
});

describe('time limits and stopping (SC4)', () => {
  it('a script past its limit has its tree stopped and is recorded timedOut', async () => {
    const s = single();
    const pidFile = path.join(home, 'slow.pid');
    const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: sleepScript(pidFile) } };
    const id = sessionIdFor(s);
    const run = await track(runSetup(s, config, { timeoutMs: 3000 }));
    expect(run.state).toBe('failed');
    expect(run.repos).toEqual([expect.objectContaining({ alias: 'web', exitCode: null, timedOut: true })]);
    // Its probe, when it got as far as writing its pid before the limit: gone with the tree.
    const probePid = pidIn(pidFile);
    if (probePid) {
      pids.push(probePid);
      await until(() => !isAlive(probePid), 5000);
    }
    expect(setupLogTail(id)).toMatch(/==> web: timed out after 3 s, stopped/);
    expect(setupFailureNote(run)).toContain('web: ran past its time limit');
  });

  it('the default limits are 15 minutes a setup script and 2 minutes an archive script, and a run given none uses them', async () => {
    expect(SETUP_TIMEOUT_MS).toBe(15 * 60_000);
    expect(ARCHIVE_TIMEOUT_MS).toBe(2 * 60_000);
    const s = single();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await track(
      runSetup(s, {
        repos: { web: path.join(home, 'src', 'web') },
        groups: {},
        setupScripts: { web: envScript(path.join(home, 'd.txt'), 0) },
      }),
    );
    const limits = () => timers.mock.calls.map((c) => c[1]);
    expect(limits()).toContain(SETUP_TIMEOUT_MS);
    expect(limits()).not.toContain(ARCHIVE_TIMEOUT_MS);
    timers.mockClear();
    await runArchiveScripts(s, {
      repos: { web: path.join(home, 'src', 'web') },
      groups: {},
      archiveScripts: { web: envScript(path.join(home, 'd.txt'), 0) },
    });
    expect(limits()).toContain(ARCHIVE_TIMEOUT_MS);
    expect(limits()).not.toContain(SETUP_TIMEOUT_MS);
  });

  it.skipIf(process.platform === 'win32')(
    "a child of the script that ignores SIGTERM is gone after the limit too: the group's SIGKILL is sent though the shell has exited",
    async () => {
      const s = single();
      const pidFile = path.join(home, 'stubborn.pid');
      const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: stubbornScript(pidFile) } };
      const run = await track(runSetup(s, config, { timeoutMs: 3000 }));
      expect(run.repos).toEqual([expect.objectContaining({ alias: 'web', exitCode: null, timedOut: true })]);
      // Its child, when it got as far as ignoring SIGTERM before the limit: killed with the group after the grace.
      const child = pidIn(pidFile);
      if (child) {
        pids.push(child);
        await until(() => !isAlive(child), 8000);
      }
    },
    30_000,
  );

  it.skipIf(process.platform === 'win32')(
    'a script that cannot be stopped settles failed and timedOut after the grace, its log saying so: the run does not hang',
    async () => {
      const real = process.kill.bind(process);
      // Every stop signal is lost (a process SIGKILL cannot reach); "is it there" still answers.
      const kill = vi
        .spyOn(process, 'kill')
        .mockImplementation((pid: number, signal?: string | number) => (signal === 0 ? real(pid, 0) : true));
      const s = single();
      const id = sessionIdFor(s);
      const pidFile = path.join(home, 'stuck.pid');
      const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: sleepScript(pidFile) } };
      let run: ScriptRun;
      try {
        const p = track(runSetup(s, config, { timeoutMs: 1000 }));
        const scriptPid = setupState(id)?.pid; // recorded as it started
        if (scriptPid) pids.push(scriptPid);
        run = await p;
      } finally {
        kill.mockRestore();
      }
      if (pidIn(pidFile)) pids.push(pidIn(pidFile));
      expect(run.state).toBe('failed');
      expect(run.repos).toEqual([expect.objectContaining({ alias: 'web', exitCode: null, timedOut: true })]);
      expect(isSettingUp(id)).toBe(false);
      const log = setupLogTail(id);
      expect(log).toContain('==> web: stopping: SIGTERM sent to its process tree');
      expect(log).toContain('==> web: still running after 3 s: SIGKILL sent to its process group');
      expect(log).toMatch(/==> web: could not be stopped: pid \d+ is still running/);
      expect(log).toMatch(/==> web: timed out after 1 s, could not be stopped/);
    },
    30_000,
  );

  it('stopSetup ends the run failed and starts what waited on it, once, with the note', async () => {
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const s = single();
    const { id, done, probePid } = await startSleeping(s);
    expect(isSettingUp(id)).toBe(true);
    expect(setPendingStart(id, { prompt: 'fix the bug' })).toBe(true);
    expect(setPendingStart(id, { prompt: 'and add a test', images: ['/tmp/shot.png'] })).toBe(true); // added, never dropped

    const stopped = stopSetup(id);
    expect(stopped).toMatchObject({ state: 'failed', stopped: true });
    expect(setupState(id)).toMatchObject({ state: 'failed', stopped: true }); // what the session page shows, at once
    // Its script still exits: the agent's start stays held, and what waited on it is not handed over yet.
    expect(isSettingUp(id)).toBe(true);
    expect(starts).not.toHaveBeenCalled();

    const final = await done;
    expect(final).toMatchObject({ state: 'failed', stopped: true });
    expect(final.repos).toEqual([expect.objectContaining({ alias: 'web', exitCode: null })]);
    // Exited: nothing holds the agent back, and what waited on it starts, once, with the note.
    expect(isSettingUp(id)).toBe(false);
    expect(starts).toHaveBeenCalledTimes(1);
    const [sid, start, run] = starts.mock.calls[0];
    expect(sid).toBe(id);
    expect(start).toEqual({ prompt: 'fix the bug\n\nand add a test', images: ['/tmp/shot.png'] });
    expect(setupFailureNote(run as ScriptRun)).toContain('stopped before it finished');
    expect(setupState(id)?.pendingStart).toBeUndefined();
    await until(() => !isAlive(probePid), 5000);
    // Nothing waits any more: a later start is not held.
    expect(setPendingStart(id, { prompt: 'later' })).toBe(false);
  });

  it('a run that ends by itself hands its pending start over, with the note after a failure', async () => {
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const s = single();
    const config = {
      repos: { web: path.join(home, 'src', 'web') },
      groups: {},
      setupScripts: { web: envScript(path.join(home, 'o.txt'), 2) },
    };
    const id = sessionIdFor(s);
    const p = track(runSetup(s, config));
    expect(setPendingStart(id, { prompt: 'go' })).toBe(true);
    expect(starts).not.toHaveBeenCalled();
    const run = await p;
    expect(starts).toHaveBeenCalledTimes(1);
    expect(starts.mock.calls[0][1]).toEqual({ prompt: 'go' });
    expect(setupFailureNote(starts.mock.calls[0][2] as ScriptRun)).toContain('web: exited with code 2');
    expect(run.pendingStart).toBeUndefined();
    expect(isSettingUp(id)).toBe(false); // ended before the agent was started
  });

  it('cancelSetup stops the run and drops the start that waited on it', async () => {
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const s = single();
    const { id, done, probePid } = await startSleeping(s);
    expect(setPendingStart(id, { prompt: 'never mind' })).toBe(true);
    expect(cancelSetup(id)).toMatchObject({ state: 'failed', stopped: true });
    expect(setupState(id)?.pendingStart).toBeUndefined();
    await done;
    expect(starts).not.toHaveBeenCalled();
    await until(() => !isAlive(probePid), 5000);
  });

  it('a remembered pid is killed only while it is still the script work started (§1.6)', async () => {
    const other = otherProcess();
    await until(() => processName(other.pid!) !== null);
    const id = 'earlier';
    // Another program got the pid since: a different executable, started long after the run.
    putRow(id, {
      state: 'running',
      owner: DEAD,
      pid: other.pid,
      image: 'definitely-not-it',
      pidAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
      repos: [],
    });
    expect(stopSetup(id)).toMatchObject({ state: 'failed', interrupted: true });
    await new Promise((r) => setTimeout(r, 200));
    expect(isAlive(other.pid!)).toBe(true);

    // Still the script it started: same executable, same start.
    const id2 = 'earlier-ours';
    putRow(id2, {
      state: 'running',
      owner: DEAD,
      pid: other.pid,
      image: processName(other.pid!),
      pidAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      repos: [],
    });
    stopSetup(id2);
    await until(() => !isAlive(other.pid!), 5000);
  });

  it('Run again right after Stop: a new run is claimed at once and its script starts once the stopped one has exited; a second caller gets the same new run', async () => {
    const s = single();
    const { id, done, probePid } = await startSleeping(s);
    stopSetup(id);
    const order = path.join(home, 'again.txt');
    const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: envScript(order, 0) } };
    const again = track(runSetup(s, config));
    expect(again).not.toBe(done);
    expect(runSetup(s, config)).toBe(again);
    expect(isSettingUp(id)).toBe(true);

    expect(await done).toMatchObject({ state: 'failed', stopped: true });
    const run = await again;
    expect(run.state).toBe('done');
    expect(fs.readFileSync(order, 'utf-8').trim().split('\n')).toEqual(['web:start', 'web:end']);
    expect(setupState(id)).toMatchObject({ state: 'done', repos: [expect.objectContaining({ alias: 'web', exitCode: 0 })] });
    // Its log was started after the stopped script's last line: the old run's end is not in it.
    const log = setupLogTail(id);
    expect(log).toContain('hello from web');
    expect(log).not.toContain('stopped');
    await until(() => !isAlive(probePid), 5000);
  });

  it.skipIf(process.platform === 'win32')(
    'the delayed SIGKILL is not sent to the group of a script that has already exited (its pid may be another’s by then: §1.6)',
    async () => {
      const kill = vi.spyOn(process, 'kill');
      const { id, done, scriptPid, probePid } = await startSleeping(single());
      stopSetup(id);
      await done;
      await until(() => !isAlive(probePid), 5000);
      expect(kill).toHaveBeenCalledWith(-scriptPid, 'SIGTERM');
      await new Promise((r) => setTimeout(r, 3500)); // past the grace before SIGKILL
      expect(kill.mock.calls.filter(([pid, signal]) => pid === -scriptPid && signal === 'SIGKILL')).toEqual([]);
    },
  );
});

describe('a script whose start cannot be recorded', () => {
  it('is stopped, reported, and settles failed once it has exited: its run does not end while it still runs', async () => {
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const reports = collectingReporter();
    const s = single();
    const id = sessionIdFor(s);
    const pidFile = path.join(home, 'unrecorded.pid');
    const config = { repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: sleepScript(pidFile) } };
    dbFaults.passTx = 1; // the run's claim
    dbFaults.failTx = 1; // the script's pid (notePid)
    const run = await withReporter(reports, () => track(runSetup(s, config)));
    expect(dbFaults.failTx).toBe(0);
    expect(reports.errors()).toEqual([expect.stringContaining('Dirigent could not record the web script it started (SQLITE_BUSY')]);
    // Settled by its exit, as a stopped script (not ended at once, with no repo, while the script ran on).
    expect(run.state).toBe('failed');
    expect(run.repos).toEqual([expect.objectContaining({ alias: 'web', exitCode: null })]);
    expect(setupLogTail(id)).toMatch(/==> web: stopping: /);
    const probePid = pidIn(pidFile);
    if (probePid) {
      pids.push(probePid);
      await until(() => !isAlive(probePid), 5000);
    }
  });
});

describe("a stop waits for the script's tree (bounded)", () => {
  /** A node that ignores SIGTERM, leading its own process group (as a script work started does); a file once it does. */
  const STUBBORN = "process.on('SIGTERM', () => {}); require('fs').writeFileSync(process.argv[1], 'ready'); setInterval(() => {}, 1000);";
  async function stubborn(): Promise<ChildProcess> {
    const ready = path.join(home, `stubborn-${others.length}.ready`);
    const c = spawn(process.execPath, ['-e', STUBBORN, ready], { stdio: 'ignore', detached: true });
    others.push(c);
    await until(() => fs.existsSync(ready) && processName(c.pid!) !== null);
    return c;
  }
  const leftBehind = (id: string, pid: number) => {
    const now = new Date().toISOString();
    putRow(id, { state: 'running', owner: DEAD, pid, image: processName(pid), pidAt: now, startedAt: now, repos: [] });
  };

  it('cancelSetup: setupStopped resolves once the script has exited, never before; nothing starts beside it meanwhile', async () => {
    const { id, done, scriptPid, probePid } = await startSleeping(single());
    let ended = false;
    void done.then(() => (ended = true));
    expect(cancelSetup(id)).toMatchObject({ state: 'failed', stopped: true });
    expect(isSettingUp(id)).toBe(true); // reads failed, but its tree still exits
    await setupStopped(id);
    expect(ended).toBe(true);
    expect(isAlive(scriptPid)).toBe(false);
    expect(isSettingUp(id)).toBe(false);
    expect(setupState(id)).not.toHaveProperty('stoppingUntil');
    await until(() => !isAlive(probePid), 5000);
    await setupStopped(id); // nothing stopping now: at once
  });

  it.skipIf(process.platform === 'win32')(
    'Stop of a script that cannot be stopped: the agent waits until it is given up on, then starts, once, with the note',
    async () => {
      const real = process.kill.bind(process);
      const starts = vi.fn((..._a: unknown[]) => {});
      setSetupStarter(starts);
      const { id, done } = await startSleeping(single());
      expect(setPendingStart(id, { prompt: 'go' })).toBe(true);
      // Every stop signal is lost (a process SIGKILL cannot reach); "is it there" still answers.
      const kill = vi
        .spyOn(process, 'kill')
        .mockImplementation((pid: number, signal?: string | number) => (signal === 0 ? real(pid, 0) : true));
      try {
        const stoppedAt = Date.now();
        stopSetup(id);
        await new Promise((r) => setTimeout(r, 1500));
        expect(isSettingUp(id)).toBe(true);
        expect(starts).not.toHaveBeenCalled();
        await done;
        expect(Date.now() - stoppedAt).toBeGreaterThanOrEqual(4500); // the grace, then STUCK_MS: given up on
        expect(isSettingUp(id)).toBe(false);
        expect(starts).toHaveBeenCalledTimes(1);
        expect(starts.mock.calls[0][1]).toEqual({ prompt: 'go' });
        expect(setupFailureNote(starts.mock.calls[0][2] as ScriptRun)).toContain('stopped before it finished');
      } finally {
        kill.mockRestore();
      }
    },
    30_000,
  );

  it.skipIf(process.platform === 'win32')(
    'a remembered pid that ignores SIGTERM gets SIGKILL to its process group after the grace; setupStopped waits for it',
    async () => {
      const c = await stubborn();
      const id = 'left-stubborn';
      leftBehind(id, c.pid!);
      const kill = vi.spyOn(process, 'kill');
      expect(cancelSetup(id)).toMatchObject({ state: 'failed', interrupted: true });
      expect(isSettingUp(id)).toBe(true); // its tree still exits: no agent starts beside it
      await setupStopped(id);
      expect(kill).toHaveBeenCalledWith(-c.pid!, 'SIGTERM');
      expect(kill).toHaveBeenCalledWith(-c.pid!, 'SIGKILL');
      await until(() => !isAlive(c.pid!), 2000);
      expect(isSettingUp(id)).toBe(false);
      expect(setupState(id)).not.toHaveProperty('pid');
    },
    20_000,
  );

  it.skipIf(process.platform === 'win32')(
    'no SIGKILL when, by the end of the grace, the pid is no longer the script work started (§1.6, looked at again)',
    async () => {
      const c = await stubborn();
      const id = 'left-reused';
      leftBehind(id, c.pid!);
      let looks = 0;
      // Ours when the stop starts; another program's at that pid by the time of the second signal.
      const look = { name: (pid: number) => (++looks === 1 ? processName(pid) : 'someone-else'), startedAgo: () => null };
      const kill = vi.spyOn(process, 'kill');
      stopSetup(id, look);
      await setupStopped(id);
      expect(looks).toBeGreaterThanOrEqual(2);
      expect(kill.mock.calls.filter(([, signal]) => signal === 'SIGKILL')).toEqual([]);
      expect(isAlive(c.pid!)).toBe(true); // it ignored SIGTERM, and nothing else was sent
    },
    20_000,
  );
});

describe('onSetupEnded', () => {
  const ended: Array<[string, ScriptRun]> = [];
  let off: () => void = () => {};
  beforeEach(() => {
    ended.length = 0;
    off = onSetupEnded((id, run) => void ended.push([id, run]));
  });
  afterEach(() => off());
  const endsOf = (id: string) => ended.filter(([i]) => i === id).map(([, r]) => r);
  const cfg = (web: string) => ({ repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web } });

  it('tells once per run when it ends by itself, done or failed, after its row is written', async () => {
    const ok = single({ branch: 'feat/ok' });
    const okId = sessionIdFor(ok);
    const seenRow: unknown[] = [];
    const offRow = onSetupEnded((id) => {
      if (id === okId) seenRow.push(setupState(id)?.state);
    });
    await track(runSetup(ok, cfg(envScript(path.join(home, 'o1.txt'), 0))));
    offRow();
    expect(endsOf(okId).map((r) => r.state)).toEqual(['done']);
    expect(seenRow).toEqual(['done']);

    const bad = single({ branch: 'feat/bad' });
    await track(runSetup(bad, cfg(envScript(path.join(home, 'o2.txt'), 2))));
    expect(endsOf(sessionIdFor(bad)).map((r) => r.state)).toEqual(['failed']);
  });

  it('tells once for a run past its limit', async () => {
    const s = single({ branch: 'feat/slow' });
    const pidFile = path.join(home, 'slow-end.pid');
    const run = await track(runSetup(s, cfg(sleepScript(pidFile)), { timeoutMs: 1500 }));
    if (fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8') !== '') pids.push(Number(fs.readFileSync(pidFile, 'utf-8')));
    expect(run.repos).toEqual([expect.objectContaining({ timedOut: true })]);
    expect(endsOf(sessionIdFor(s))).toEqual([expect.objectContaining({ state: 'failed' })]);
  });

  it('tells once for a run stopped or cancelled here, when its script has exited', async () => {
    const a = await startSleeping(single({ branch: 'feat/stop' }));
    stopSetup(a.id);
    stopSetup(a.id);
    await a.done;
    expect(endsOf(a.id)).toEqual([expect.objectContaining({ state: 'failed', stopped: true })]);

    const b = await startSleeping(single({ branch: 'feat/cancel' }));
    cancelSetup(b.id);
    await b.done;
    expect(endsOf(b.id)).toEqual([expect.objectContaining({ state: 'failed', stopped: true })]);
    await new Promise((r) => setTimeout(r, 200));
    expect(endsOf(a.id)).toHaveLength(1);
    expect(endsOf(b.id)).toHaveLength(1);
  });

  it('tells once, at once, for a run of another process that this one ends', () => {
    const id = 'left-by-another';
    putRow(id, { state: 'running', owner: DEAD, pid: DEAD, startedAt: new Date().toISOString(), repos: [] });
    stopSetup(id);
    expect(endsOf(id)).toEqual([expect.objectContaining({ state: 'failed', interrupted: true })]);
    stopSetup(id);
    cancelSetup(id);
    expect(endsOf(id)).toHaveLength(1);
  });
});

describe('interruptedSetups (SC8)', () => {
  it('lists the runs an earlier process left — running, or over with a start nobody made — and no others', async () => {
    const watcher = otherProcess();
    await until(() => processName(watcher.pid!) !== null);
    const now = new Date().toISOString();
    putRow('left-running', { state: 'running', owner: DEAD, startedAt: now, repos: [], pendingStart: { prompt: 'p1' } });
    putRow('left-start', { state: 'failed', owner: DEAD, startedAt: now, repos: [], pendingStart: { prompt: 'p2' } });
    putRow('watched', { state: 'running', owner: watcher.pid, ownerImage: processName(watcher.pid!), startedAt: now, repos: [] });
    putRow('over', { state: 'done', owner: DEAD, startedAt: now, repos: [] });
    const s = single();
    const { id: mine } = await startSleeping(s);

    expect(
      interruptedSetups()
        .map((r) => r.id)
        .sort(),
    ).toEqual(['left-running', 'left-start']);
    expect(interruptedSetups().map((r) => r.id)).not.toContain(mine);

    // dirigent web's sweep: each settled with stopSetup, its start made with the note.
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    for (const { id } of interruptedSetups()) stopSetup(id);
    expect(starts.mock.calls.map((c) => [c[0], (c[1] as { prompt: string }).prompt]).sort()).toEqual([
      ['left-running', 'p1'],
      ['left-start', 'p2'],
    ]);
    const swept = starts.mock.calls.find((c) => c[0] === 'left-running')![2] as ScriptRun;
    expect(swept).toMatchObject({ state: 'failed', interrupted: true });
    expect(setupFailureNote(swept)).toContain('Dirigent stopped while it ran');
    expect(interruptedSetups()).toEqual([]);
    cancelSetup(mine);
  });
});

describe('a handed-over start stays in the row until its start has settled', () => {
  const handedOf = (id: string) => (rowOf(id) as ScriptRun | undefined)?.handed;
  const cfg = (web: string) => ({ repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web } });

  it('survives its process dying between the hand-over and the start: the next sweep makes it once more', async () => {
    let settle: () => void = () => {};
    const starts = vi.fn((..._a: unknown[]) => new Promise<void>((r) => (settle = r)));
    setSetupStarter(starts);
    const s = single();
    const id = sessionIdFor(s);
    const p = track(runSetup(s, cfg(envScript(path.join(home, 'o.txt'), 0))));
    expect(setPendingStart(id, { prompt: 'go' })).toBe(true);
    expect((await p).state).toBe('done');
    expect(starts).toHaveBeenCalledTimes(1);
    // Handed over, its start still under way: in the row, and in this process's hands (no sweep takes it).
    expect(handedOf(id)).toEqual([expect.objectContaining({ prompt: 'go', by: process.pid })]);
    expect(setupState(id)?.pendingStart).toBeUndefined();
    expect(interruptedSetups()).toEqual([]);

    // The process dies here: what it leaves is the row, its run and its hand-over a gone process's.
    const left = rowOf(id) as ScriptRun;
    putRow(id, { ...left, owner: DEAD, handed: left.handed!.map((h) => ({ ...h, by: DEAD })) });
    // dirigent web's next start sweeps it: the start is made exactly once more (the run passed: no note).
    const again = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(again);
    expect(interruptedSetups().map((r) => r.id)).toEqual([id]);
    for (const { id: x } of interruptedSetups()) stopSetup(x);
    expect(again).toHaveBeenCalledTimes(1);
    expect(again.mock.calls[0][1]).toEqual({ prompt: 'go' });
    expect(setupFailureNote(again.mock.calls[0][2] as ScriptRun)).toBeNull();
    await until(() => handedOf(id) === undefined);
    expect(interruptedSetups()).toEqual([]);
    for (const { id: x } of interruptedSetups()) stopSetup(x);
    expect(again).toHaveBeenCalledTimes(1);
    settle(); // the first starter, from the process that died: finds nothing left to clear
  });

  it('no double start in the normal path: a Run again while the start is under way carries it, and does not make it again', async () => {
    let settle: () => void = () => {};
    const starts = vi.fn((..._a: unknown[]) => new Promise<void>((r) => (settle = r)));
    setSetupStarter(starts);
    const s = single();
    const id = sessionIdFor(s);
    const config = cfg(envScript(path.join(home, 'o.txt'), 0));
    const p = track(runSetup(s, config));
    expect(setPendingStart(id, { prompt: 'go' })).toBe(true);
    await p;
    expect(starts).toHaveBeenCalledTimes(1);
    const second = await track(runSetup(s, config));
    expect(second.state).toBe('done');
    expect(starts).toHaveBeenCalledTimes(1);
    expect(handedOf(id)).toEqual([expect.objectContaining({ prompt: 'go' })]); // still kept: not settled yet
    settle();
    await until(() => handedOf(id) === undefined);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(interruptedSetups()).toEqual([]);
  });

  it('a start whose starter could neither start it nor keep its note is reported, kept, and made once more by the next run', async () => {
    const starts = vi.fn((..._a: unknown[]): Promise<void> => Promise.resolve());
    starts.mockImplementationOnce(() => Promise.reject(new Error('the note could not be posted')));
    setSetupStarter(starts);
    const reports = collectingReporter();
    const s = single();
    const id = sessionIdFor(s);
    const config = cfg(envScript(path.join(home, 'o.txt'), 0));
    await withReporter(reports, async () => {
      const p = track(runSetup(s, config));
      expect(setPendingStart(id, { prompt: 'go' })).toBe(true);
      await p;
      await until(() => reports.errors().length > 0);
    });
    expect(reports.errors()).toEqual([expect.stringContaining('nor was its prompt kept as a note (the note could not be posted)')]);
    expect(handedOf(id)).toEqual([expect.objectContaining({ prompt: 'go' })]);
    // The next run (Run again) makes it once more; it settles and leaves the row.
    await track(runSetup(s, config));
    expect(starts).toHaveBeenCalledTimes(2);
    expect(starts.mock.calls[1][1]).toEqual({ prompt: 'go' });
    await until(() => handedOf(id) === undefined);
    await track(runSetup(s, config));
    expect(starts).toHaveBeenCalledTimes(2);
  });
});

describe('a run whose end cannot be written (a busy or full disk)', () => {
  it('still ends: failed, saying its result could not be recorded, reported; nothing holds the agent back and what waited on it starts', async () => {
    const starts = vi.fn((..._a: unknown[]) => {});
    setSetupStarter(starts);
    const reports = collectingReporter();
    const s = single();
    const { id, done, probePid } = await withReporter(reports, () => startSleeping(s));
    expect(setPendingStart(id, { prompt: 'go on' })).toBe(true);
    dbFaults.failTx = 3; // its progress write, its end, and the end's retry
    process.kill(probePid, 'SIGKILL'); // the script ends by itself
    const run = await done;
    expect(dbFaults.failTx).toBe(0);
    expect(run).toMatchObject({ state: 'failed', unrecorded: true });
    expect(reports.errors()).toEqual([expect.stringContaining(`Dirigent could not record how the setup script of ${id} ended`)]);
    // Its row still says running (the write failed), but nothing drives it: it reads interrupted, holds nothing back.
    expect((rowOf(id) as ScriptRun).state).toBe('running');
    expect(setupState(id)).toMatchObject({ state: 'failed', interrupted: true });
    expect(isSettingUp(id)).toBe(false);
    expect(setPendingStart(id, { prompt: 'later' })).toBe(false); // the live entry is gone
    // What waited on it starts once, told that its result could not be recorded; then it leaves the row.
    expect(starts).toHaveBeenCalledTimes(1);
    expect(starts.mock.calls[0][1]).toEqual({ prompt: 'go on' });
    expect(setupFailureNote(starts.mock.calls[0][2] as ScriptRun)).toContain('Dirigent could not record its result');
    await until(() => (rowOf(id) as ScriptRun).pendingStart === undefined);
    // A new run is claimed (not the old one returned).
    const again = track(
      runSetup(s, {
        repos: { web: path.join(home, 'src', 'web') },
        groups: {},
        setupScripts: { web: envScript(path.join(home, 'o.txt'), 0) },
      }),
    );
    expect(again).not.toBe(done);
    expect((await again).state).toBe('done');
    expect(starts).toHaveBeenCalledTimes(1);
  });
});

describe('runArchiveScripts', () => {
  const cfg = (web: string) => ({ repos: { web: path.join(home, 'src', 'web') }, groups: {}, archiveScripts: { web } });

  it('runs the archive script in the worktree; a failure is a warning naming the repo, the exit code and the log', async () => {
    const s = single();
    const order = path.join(home, 'archive.txt');
    expect(await runArchiveScripts(s, cfg(envScript(order, 0)))).toEqual([]);
    expect(fs.readFileSync(order, 'utf-8')).toContain('web:end');
    const warnings = await runArchiveScripts(s, cfg(envScript(order, 1)));
    expect(warnings).toEqual([expect.stringContaining('web exited with code 1')]);
    expect(warnings[0]).toContain(archiveLogFile(sessionIdFor(s)));
    expect(rowOf(sessionIdFor(s))).toBeUndefined(); // no record, only the log
    expect(fs.readFileSync(archiveLogFile(sessionIdFor(s)), 'utf-8')).toContain('==> web: exit 1');
  });

  it('a script past its limit is stopped, and is a warning', async () => {
    const s = single();
    const pidFile = path.join(home, 'archive.pid');
    expect(await track(runArchiveScripts(s, cfg(sleepScript(pidFile)), { timeoutMs: 3000 }))).toEqual([
      expect.stringContaining('ran past 3 s and was stopped'),
    ]);
    // Its probe, when it got as far as writing its pid before the limit: gone with the tree.
    const probePid = pidIn(pidFile);
    if (probePid) {
      pids.push(probePid);
      await until(() => !isAlive(probePid), 5000);
    }
  });

  it('none without an archive script', async () => {
    expect(await runArchiveScripts(single(), { repos: { web: '/src/web' }, groups: {} })).toEqual([]);
  });

  const group = () => single({ target: 'shop', isGroup: true, paths: [folder('api'), folder('web')], repos: ['api', 'web'] });
  const groupCfg = (api: string, web: string) => ({
    repos: { api: path.join(home, 'src', 'api'), web: path.join(home, 'src', 'web') },
    groups: {},
    archiveScripts: { api, web },
  });

  it('`only`: just those repos run theirs (the ones whose worktree the removal takes)', async () => {
    const order = path.join(home, 'only.txt');
    expect(await runArchiveScripts(group(), groupCfg(envScript(order, 0), envScript(order, 0)), { only: ['web'] })).toEqual([]);
    expect(fs.readFileSync(order, 'utf-8').trim().split('\n')).toEqual(['web:start', 'web:end']);
  });

  it("`logGoes` (the log is deleted with the session): a failure carries the end of that repo's own part of the log, not its path", async () => {
    const s = group();
    const warnings = await runArchiveScripts(s, groupCfg(printScript(3, 2), printScript(2, 2)), { logGoes: true });
    expect(warnings).toHaveLength(2);
    const [api, web] = warnings;
    expect(api.split('\n')).toEqual([
      'The archive script of api exited with code 3. Its last output:',
      'api line 1 xx',
      'api line 2 xx',
      'api line 3 xx',
      'api red', // its colour dropped: shown, never interpreted
      '100%', // the line as the carriage return left it
      expect.stringMatching(/^==> api: exit 3 \(\d+s\)$/),
    ]);
    expect(web).toMatch(
      /^The archive script of web exited with code 3\. Its last output:\nweb line 1 xx\nweb line 2 xx\nweb red\n100%\n==> web: exit 3/,
    );
    // Neither the log's path nor another repo's output, nor its header (the command, the folder).
    for (const w of warnings) {
      expect(w).not.toContain(archiveLogFile(sessionIdFor(s)));
      expect(w).not.toContain(probe);
      expect(w).not.toContain('\x1b');
    }
    expect(web).not.toContain('api');
    // The log itself is as before (the archive keeps pointing at it).
    expect(fs.readFileSync(archiveLogFile(sessionIdFor(s)), 'utf-8')).toContain('\x1b[31mapi red');
  });

  it('`logGoes`: the end it carries is bounded — the last 15 lines, at most 2,000 characters', async () => {
    const s = single();
    const cfgOf = (web: string) => ({ repos: { web: path.join(home, 'src', 'web') }, groups: {}, archiveScripts: { web } });
    const [many] = await runArchiveScripts(s, cfgOf(printScript(40, 2)), { logGoes: true });
    const tail = many.split('\n').slice(1);
    expect(tail).toHaveLength(15);
    expect(tail[0]).toBe('web line 29 xx');
    expect(tail.at(-1)).toMatch(/^==> web: exit 3/);
    const [wide] = await runArchiveScripts(s, cfgOf(printScript(3, 3000)), { logGoes: true });
    const text = wide.slice(wide.indexOf('\n') + 1);
    expect(text.length).toBe(2000);
    expect(text.startsWith('…')).toBe(true);
    expect(text).toMatch(/web red\n100%\n==> web: exit 3 \(\d+s\)$/);
  });
});
