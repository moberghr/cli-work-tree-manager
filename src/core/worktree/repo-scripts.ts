import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { getConfigDir, type WorkConfig } from '../platform/config.js';
import { shellEnv } from '../platform/shell-env.js';
import { isPidAlive, killTree, processName } from '../platform/process.js';
import { json, tx, withDb, type Db } from '../platform/db.js';
import { logSwallowed } from '../platform/best-effort.js';
import { report } from '../platform/report.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import { sessionIdFor } from '../sessions/session-id.js';
import { sessionRepos } from '../sessions/session-repos.js';
import { fileTail, rebootedSince, sameRun, startedAgoMs } from './dev-server.js';
import { isOwnCheckout } from './own-checkout.js';

/**
 * Per-repo setup and archive scripts — the only place work runs one.
 *
 * A script is the user's own config text, keyed by repo alias: `setupScripts[alias]` runs in each worktree work
 * newly makes (after copyFiles), `archiveScripts[alias]` before work removes one. Never a file found in the repo.
 * It runs like a dev command (dev-server.ts): `shell: true`, the worktree folder as cwd, its own process group on
 * POSIX, output to a log under ~/.work/scripts/. Session values reach it only in the environment (WORK_ROOT,
 * WORK_WORKTREE, WORK_SESSION_ID, WORK_BRANCH, WORK_REPO, PORT, WORK_PORT) — nothing is put into the command (§1.1).
 *
 * A setup run is recorded in state.db `script_runs` (one row per session): running → done | failed, the pid of
 * the script running now, each repo's exit, the work process that watches it (`owner`), and the agent start that
 * waits on it (`pendingStart`, handed to the starter when the run ends: setSetupStarter; then onSetupEnded's
 * listeners are told). A start handed over stays in the row (`handed`) until the starter has settled it (started,
 * or kept as a note), so a process that dies meanwhile loses no prompt: the next sweep or run starts it once more.
 * A repo's own checkout never runs a script (scriptsFor). Every read-then-write of
 * the row is one tx(); none is held across the await on a script. A remembered pid is checked (same boot, same
 * executable: sameRun) before anything is killed (§1.6). Core does not print: output goes to the log.
 *
 * A Stop or a cancel reads failed at once, but its script's tree still has to exit: until it has (or was given up on,
 * STOP_WAIT_MS) the agent's start stays held (isSettingUp, `stoppingUntil` in the row) and a Stop's waiting start is
 * not handed over; setupStopped(id) is that wait, for a removal to await before it touches the folder.
 */

export type ScriptKind = 'setup' | 'archive';

/** The default limits: a setup script's, an archive script's (each script, each repo). */
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const ARCHIVE_TIMEOUT_MS = 2 * 60_000;
/** After SIGTERM, how long a timed-out script's group has before SIGKILL (POSIX). */
const KILL_GRACE_MS = 3000;
/** After that, how long a script still not gone is waited for before it is given up on as one that could not be
 *  stopped (it settles failed): a process SIGKILL cannot reach, or a taskkill that failed. */
const STUCK_MS = 2000;
/** A stop waits at most this long for a script's tree to be gone (SIGTERM, the grace, SIGKILL, then given up on), and
 *  holds its agent's start back meanwhile; the row's hold lasts STOP_SLACK_MS longer, for the run's end to be written. */
const STOP_WAIT_MS = KILL_GRACE_MS + STUCK_MS;
const STOP_SLACK_MS = 1000;
/** How often a stop looks whether a script it does not hold (a remembered pid) is gone. */
const GONE_POLL_MS = 100;

export interface ScriptEntry {
  alias: string;
  command: string;
  /** The repo's worktree folder: where the script runs. */
  cwd: string;
  /** The repo's own checkout (config `repos[alias]`): WORK_ROOT. */
  root: string;
}

export interface ScriptRepoResult {
  alias: string;
  command: string;
  /** null: it did not exit by itself (stopped, timed out, or could not start). */
  exitCode: number | null;
  timedOut?: boolean;
  seconds?: number;
}

export interface PendingStart {
  prompt: string;
  images?: string[];
}

/** A pending start handed to a starter that has not settled it yet: kept in the row until it has (clearHanded). */
interface HandedStart extends PendingStart {
  /** The work process whose starter has it, and its executable. */
  by: number;
  byImage?: string;
  /** Which hand-over this is (a time and a counter of that process). */
  at: string;
}

export interface ScriptRun {
  state: 'running' | 'done' | 'failed';
  /** The script running now (each repo's is its own process). */
  pid?: number;
  /** processName(pid) when it started, for §1.6. */
  image?: string;
  /** When the script at `pid` started (a later repo's starts after the run). */
  pidAt?: string;
  /** The work process that runs this and records its end, and its executable. */
  owner?: number;
  ownerImage?: string;
  startedAt: string;
  endedAt?: string;
  /** Its work process went away while it ran (found by interruptedSetups / setupState). */
  interrupted?: boolean;
  /** The user's Stop (or an archive / delete cancelled it). */
  stopped?: boolean;
  /** The log file. */
  log?: string;
  repos: ScriptRepoResult[];
  /** The agent start that waits on this run. */
  pendingStart?: PendingStart;
  /** Starts handed to a starter whose start has not settled yet (inFlight): made once more when their process is
   *  gone or the start failed even to keep its prompt as a note. */
  handed?: HandedStart[];
  /** Its end could not be written to state.db (never stored: the row may still say running, which then reads
   *  interrupted). The run counts as failed. */
  unrecorded?: boolean;
  /** Stopped or cancelled while its script's tree still exits: until this time at most (and only while that tree is
   *  still there) the agent's start stays held (isSettingUp). The row keeps the script's pid meanwhile. */
  stoppingUntil?: string;
  /** A failed run whose note (setupFailureNote) an agent start has been told: the next start is not told again. */
  noteTold?: boolean;
}

type ScriptConfig = Pick<WorkConfig, 'repos' | 'groups' | 'setupScripts' | 'archiveScripts'>;

/** Looks a live pid up (injectable for tests). */
export interface PidLookups {
  name?: (pid: number) => string | null;
  startedAgo?: (pid: number) => number | null;
}

export const scriptLogFile = (id: string, kind: ScriptKind) => path.join(getConfigDir(), 'scripts', `${id}-${kind}.log`);
export const setupLogFile = (id: string) => scriptLogFile(id, 'setup');
export const archiveLogFile = (id: string) => scriptLogFile(id, 'archive');

/** A folder and, when it is there, its real path (links followed): both are compared with a repo's own checkout. */
function withReal(p: string): string[] {
  try {
    const real = fs.realpathSync.native(p);
    return real === p ? [p] : [p, real];
  } catch {
    return [p]; // not there: its path alone
  }
}

/** Each repo of the session with a script of this kind, in the session's order (`only`: just these aliases). Never
 *  a repo's own checkout (`dirigent tree <repo>` with no branch): that is your real folder, not a worktree work made. */
export function scriptsFor(
  kind: ScriptKind,
  session: WorktreeSession,
  config: ScriptConfig | null,
  only?: readonly string[],
): ScriptEntry[] {
  const scripts = (kind === 'setup' ? config?.setupScripts : config?.archiveScripts) ?? {};
  const out: ScriptEntry[] = [];
  // The repos' own folders, as isOwnCheckout compares them (resolved, separators and case folded).
  const own = Object.fromEntries(
    Object.values(config?.repos ?? {})
      .flatMap(withReal)
      .map((p, i) => [String(i), p]),
  );
  // A folder no repo matches (a row from before, guessed by name) has no script, as with a dev command.
  for (const { alias, path: cwd, guessed } of sessionRepos(session, config)) {
    if (guessed || (only && !only.includes(alias))) continue;
    if (isOwnCheckout({ paths: withReal(cwd) }, own)) continue;
    const command = scripts[alias];
    const root = config?.repos?.[alias];
    if (typeof command !== 'string' || !command.trim() || typeof root !== 'string') continue;
    out.push({ alias, command, cwd, root });
  }
  return out;
}

// ── The record ─────────────────────────────────────────────────────────────────────────────────────────────

const isStr = (x: unknown): x is string => typeof x === 'string';
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function toPending(x: unknown): PendingStart | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  if (!isStr(r.prompt)) return null;
  const images = Array.isArray(r.images) ? r.images.filter(isStr) : [];
  return images.length ? { prompt: r.prompt, images } : { prompt: r.prompt };
}

function toHanded(x: unknown): HandedStart | null {
  const start = toPending(x);
  if (!start) return null;
  const r = x as Record<string, unknown>;
  if (!isNum(r.by) || !isStr(r.at)) return null;
  return { ...start, by: r.by, ...(isStr(r.byImage) ? { byImage: r.byImage } : {}), at: r.at };
}

function toRepo(x: unknown): ScriptRepoResult | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  if (!isStr(r.alias) || !isStr(r.command) || !(r.exitCode === null || isNum(r.exitCode))) return null;
  const out: ScriptRepoResult = { alias: r.alias, command: r.command, exitCode: r.exitCode };
  if (r.timedOut === true) out.timedOut = true;
  if (isNum(r.seconds)) out.seconds = r.seconds;
  return out;
}

/** A stored row, shape-checked field by field (§5.5); null when it isn't a run. */
function toRun(x: unknown): ScriptRun | null {
  if (!x || typeof x !== 'object') return null;
  const r = x as Record<string, unknown>;
  if ((r.state !== 'running' && r.state !== 'done' && r.state !== 'failed') || !isStr(r.startedAt) || !Array.isArray(r.repos)) return null;
  const run: ScriptRun = {
    state: r.state,
    startedAt: r.startedAt,
    repos: r.repos.map(toRepo).filter((v): v is ScriptRepoResult => v !== null),
  };
  if (isNum(r.pid)) run.pid = r.pid;
  if (isStr(r.image)) run.image = r.image;
  if (isStr(r.pidAt)) run.pidAt = r.pidAt;
  if (isNum(r.owner)) run.owner = r.owner;
  if (isStr(r.ownerImage)) run.ownerImage = r.ownerImage;
  if (isStr(r.endedAt)) run.endedAt = r.endedAt;
  if (r.interrupted === true) run.interrupted = true;
  if (r.stopped === true) run.stopped = true;
  if (isStr(r.log)) run.log = r.log;
  const pending = toPending(r.pendingStart);
  if (pending) run.pendingStart = pending;
  const handed = Array.isArray(r.handed) ? r.handed.map(toHanded).filter((v): v is HandedStart => v !== null) : [];
  if (handed.length) run.handed = handed;
  if (isStr(r.stoppingUntil)) run.stoppingUntil = r.stoppingUntil;
  if (r.noteTold === true) run.noteTold = true;
  return run;
}

function readRow(d: Db, id: string): ScriptRun | null {
  const row = d.prepare('SELECT data FROM script_runs WHERE session_id = ?').get(id) as { data: string } | undefined;
  return row ? toRun(json.parse(row.data)) : null;
}

function writeRow(d: Db, id: string, run: ScriptRun): void {
  d.prepare('INSERT OR REPLACE INTO script_runs (session_id, data) VALUES (?, ?)').run(id, JSON.stringify(run));
}

const readRun = (id: string): ScriptRun | null => withDb((d) => readRow(d, id));

/** The row is still this run (the same owner and start), whatever its state now. */
const sameRow = (row: ScriptRun | null, owner: number | undefined, startedAt: string): row is ScriptRun =>
  !!row && row.owner === owner && row.startedAt === startedAt;

function withoutPid(run: ScriptRun): ScriptRun {
  const out = { ...run };
  delete out.pid;
  delete out.image;
  delete out.pidAt;
  return out;
}

// ── Whose run is it ────────────────────────────────────────────────────────────────────────────────────────

/** Runs this process is driving: what it can stop by the child in hand. */
interface LiveRun {
  startedAt: string;
  child: ChildProcess | null;
  /** Stopped or cancelled: start no further repo. */
  stopped: boolean;
  promise: Promise<ScriptRun>;
  /** The start waiting on it, as last written to its row: handed on from here when its end cannot be written. */
  pending?: PendingStart;
}
const live = new Map<string, LiveRun>();

let myImage: string | null | undefined;
const ownImage = (): string | null => (myImage === undefined ? (myImage = processName(process.pid)) : myImage);

/** Another work process, there since `since` (this boot) and still the same executable. */
function otherWorkAlive(pid: number | undefined, image: string | undefined, since: string): boolean {
  if (pid === undefined || pid === process.pid) return false;
  if (rebootedSince({ startedAt: since }) || !isPidAlive(pid)) return false;
  if (!image) return true;
  const now = processName(pid);
  return now === null || now.toLowerCase() === image.toLowerCase();
}

/** Another work process that is still there watches this run (it will record its end). */
const ownerAlive = (run: ScriptRun): boolean => otherWorkAlive(run.owner, run.ownerImage, run.startedAt);

/** The process at the run's pid is still the script work started (§1.6): same boot, and the same executable or
 *  one that started when it did (`sh -c` replacing itself, sameRun). */
function scriptStillOurs(run: ScriptRun, look: PidLookups = {}): boolean {
  const pid = run.pid;
  if (pid === undefined || rebootedSince(run) || !isPidAlive(pid)) return false;
  const nameNow = (look.name ?? processName)(pid);
  const sameName = nameNow === null || nameNow.toLowerCase() === (run.image ?? '').toLowerCase();
  return sameRun(
    { image: run.image, startedAt: run.pidAt ?? run.startedAt },
    nameNow,
    sameName ? null : (look.startedAgo ?? startedAgoMs)(pid),
  );
}

/** A `running` row that is really running: this process drives it, another live work process does, or (its
 *  process gone) the script it left is still ours. */
function runIsLive(id: string, run: ScriptRun): boolean {
  if (run.state !== 'running') return false;
  if (run.owner === process.pid && live.get(id)?.startedAt === run.startedAt) return true;
  return ownerAlive(run) || scriptStillOurs(run);
}

/** A run stopped or cancelled whose script's tree is still exiting: within its bound (`stoppingUntil`), and this
 *  process drives it until it records its end, or the work process that does is still there, or (its process gone)
 *  the script it left is still ours. */
function stillStopping(id: string, run: ScriptRun): boolean {
  if (!run.stoppingUntil || !(Date.parse(run.stoppingUntil) > Date.now())) return false;
  if (run.owner === process.pid && live.get(id)?.startedAt === run.startedAt) return true;
  return ownerAlive(run) || scriptStillOurs(run);
}

// ── Stopping a process tree ────────────────────────────────────────────────────────────────────────────────

/** Signal a script's whole tree: its process group on POSIX (it was started detached), taskkill /T on Windows. */
function signalTree(pid: number, signal: NodeJS.Signals): boolean {
  if (process.platform !== 'win32') {
    try {
      process.kill(-pid, signal);
      return true;
    } catch {
      /* not a group leader (any more): the pid alone */
    }
  }
  return killTree(pid);
}

/** SIGKILL to a script's process group (POSIX; the pid alone when it leads none), taskkill /T /F on Windows. */
function killTreeHard(pid: number): void {
  if (process.platform === 'win32') {
    killTree(pid);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return;
  } catch {
    /* not a group leader (any more): the pid alone */
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch (err) {
    logSwallowed(`SIGKILL to setup script ${pid}`, err);
  }
}

/** Resolves when `pid` is gone, or at `until` (a time), whichever is first. Never rejects. */
function whenGone(pid: number, until: number): Promise<void> {
  return new Promise((resolve) => {
    const look = () => {
      if (!isPidAlive(pid) || Date.now() >= until) resolve();
      else setTimeout(look, GONE_POLL_MS);
    };
    look();
  });
}

/**
 * Stop a script this process does not hold, known by its remembered pid (checked ours by the caller, §1.6), with the
 * same bounded shutdown as stopChildTree: SIGTERM to its tree; after KILL_GRACE_MS, if it is still there and still the
 * script work started (same boot, same executable or start: checked again right before), SIGKILL to its process group
 * (taskkill /T /F on Windows); given up on STOP_WAIT_MS after the first signal. Resolves when it is gone or given up on.
 * Its timers keep the process alive: a CLI that awaits it stays until then (bounded).
 */
function stopRememberedTree(id: string, run: ScriptRun, look: PidLookups): Promise<void> {
  const pid = run.pid;
  if (pid === undefined) return Promise.resolve();
  signalTree(pid, 'SIGTERM'); // not sent: gone already, which whenGone sees
  const started = Date.now();
  return whenGone(pid, started + KILL_GRACE_MS).then(() => {
    if (!isPidAlive(pid)) return;
    // §1.6 once more, right before the second signal: gone by now, or another program's pid — nothing is sent.
    if (!scriptStillOurs(run, look)) return;
    killTreeHard(pid);
    return whenGone(pid, started + STOP_WAIT_MS).then(() => {
      if (isPidAlive(pid))
        report('warn', `The setup script of ${id} (pid ${pid}) could not be stopped: Dirigent goes on without waiting for it.`);
    });
  });
}

/** What runScript gives stopChildTree for the child it runs: where a kill's result goes (its log), and how the script
 *  settles when it cannot be stopped. Removed when the script settles: its log may be closed after that. */
interface StopHooks {
  log: (text: string) => void;
  /** We are stopping it: whatever code it then exits with (taskkill's 1 on Windows), it did not exit by itself. */
  stopping: () => void;
  stuck: () => void;
}
const stopHooks = new WeakMap<ChildProcess, StopHooks>();

/** The process group `pgid` still has a member. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** SIGKILL to a script's process group (POSIX), its result in the script's log while it runs, else the debug log. */
function killGroup(child: ChildProcess, pgid: number, why: string): void {
  try {
    process.kill(-pgid, 'SIGKILL');
    stopHooks.get(child)?.log(`${why}: SIGKILL sent to its process group`);
  } catch (err) {
    const hooks = stopHooks.get(child);
    if (hooks) hooks.log(`${why}: SIGKILL to its process group failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).message})`);
    else logSwallowed(`SIGKILL to the process group of script ${pgid}`, err);
  }
}

/**
 * Stop a script this process started (the child in hand): SIGTERM to its tree, then, after KILL_GRACE_MS, SIGKILL to
 * its process group (POSIX) — while the child in hand still runs, and also once it has exited while its group still
 * has a member (a grandchild that ignored SIGTERM). The group is still ours then (§1.6): the child was alive at the
 * first signal, so its group existed, and POSIX never gives a group's id to another while the group has a member. A
 * script still not gone STUCK_MS after that is given up on: it settles failed (StopHooks.stuck) rather than hang its
 * run or an archive. Each signal's result goes to the script's log.
 */
function stopChildTree(child: ChildProcess): void {
  const pid = child.pid;
  // Signalled only while the child in hand has not exited: before that its pid (the group's id) is ours.
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (!exited()) stopHooks.get(child)?.stopping();
  if (pid === undefined || exited()) return;
  const log = (text: string) => stopHooks.get(child)?.log(text);
  const sent = signalTree(pid, 'SIGTERM');
  if (process.platform === 'win32') log(sent ? 'stopping: taskkill /T /F ended its tree' : 'stopping: taskkill /T /F failed');
  else log(sent ? 'stopping: SIGTERM sent to its process tree' : 'stopping: SIGTERM could not be sent');
  const t = setTimeout(() => {
    if (process.platform !== 'win32') {
      if (!exited()) killGroup(child, pid, `still running after ${limitText(KILL_GRACE_MS)}`);
      else if (groupAlive(pid)) killGroup(child, pid, 'its process group outlived it');
    }
    if (exited()) return;
    const giveUp = setTimeout(() => {
      if (exited()) return;
      log(`could not be stopped: pid ${pid} is still running`);
      stopHooks.get(child)?.stuck();
    }, STUCK_MS);
    giveUp.unref();
  }, KILL_GRACE_MS);
  t.unref();
}

// ── Running one script ─────────────────────────────────────────────────────────────────────────────────────

interface ScriptResult {
  exitCode: number | null;
  timedOut: boolean;
  seconds: number;
  /** It was still running after its stop (SIGTERM, SIGKILL or taskkill) and was given up on. */
  stuck?: boolean;
  /** Where in the log its part starts after its header (its output, then its end line); unknown when the log
   *  could not be measured. */
  outputFrom?: number;
}

/** The environment a script gets: the session's values, never in its command (§1.1). */
function scriptEnv(session: WorktreeSession, entry: ScriptEntry): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.PORT; // not work's own: only this worktree's
  delete env.WORK_PORT;
  env.WORK_ROOT = entry.root;
  env.WORK_WORKTREE = entry.cwd;
  env.WORK_SESSION_ID = sessionIdFor(session);
  env.WORK_BRANCH = session.branch;
  env.WORK_REPO = entry.alias;
  if (session.port !== undefined) {
    env.PORT = String(session.port);
    env.WORK_PORT = String(session.port);
  }
  return env;
}

const limitText = (ms: number) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`);

/** Open a run's log, emptied, for appending. Written through this one descriptor (the script gets it as its
 *  stdout and stderr), so a log a purge removed meanwhile is not made again by the run's last lines. */
function openLog(log: string): number {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, '');
  return fs.openSync(log, 'a');
}

/** How long the log open at `fd` is now (null: it could not be read). */
function logSize(fd: number): number | null {
  try {
    return fs.fstatSync(fd).size;
  } catch (err) {
    logSwallowed('measure a script log', err);
    return null;
  }
}

function closeLog(fd: number | null, log: string): void {
  if (fd === null) return;
  try {
    fs.closeSync(fd);
  } catch (err) {
    logSwallowed(`close ${log}`, err);
  }
}

/**
 * Run one repo's script to its end (or its limit), its output appended to the log at `fd` (and to `onOutput`,
 * which pipes it). Resolves, never rejects for the script's own failure.
 */
function runScript(
  session: WorktreeSession,
  entry: ScriptEntry,
  fd: number,
  opts: { timeoutMs: number; onOutput?: (text: string) => void; onStart?: (child: ChildProcess) => void },
): Promise<ScriptResult> {
  const say = (text: string) => {
    fs.writeSync(fd, text);
    opts.onOutput?.(text);
  };
  const started = Date.now();
  say(
    `==> ${entry.alias}: ${entry.command}\n    in ${entry.cwd}${session.port !== undefined ? ` (PORT=${session.port})` : ''}, ${new Date(started).toISOString()}\n`,
  );
  // Measured before anything is spawned: from here on the log is this repo's (its output, then its end line).
  const outputFrom = logSize(fd);
  const from = outputFrom === null ? {} : { outputFrom };
  const seconds = () => Math.round((Date.now() - started) / 1000);
  if (!fs.existsSync(entry.cwd)) {
    say(`==> ${entry.alias}: not run — the folder is gone\n`);
    return Promise.resolve({ exitCode: null, timedOut: false, seconds: 0, ...from });
  }
  const piped = opts.onOutput !== undefined;
  let child: ChildProcess;
  try {
    child = spawn(entry.command, {
      cwd: entry.cwd,
      shell: true,
      // POSIX: its own process group, so a stop or the limit reaches the whole tree. Windows: not detached (a
      // DETACHED_PROCESS cmd.exe drops its children's output); taskkill /T stops the tree.
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: piped ? ['ignore', 'pipe', 'pipe'] : ['ignore', fd, fd],
      // Windows: a bare name in the command is PATH's, never the worktree's (shell-env.ts).
      env: shellEnv(scriptEnv(session, entry)),
    });
  } catch (err) {
    say(`==> ${entry.alias}: could not start: ${(err as Error).message}\n`);
    return Promise.resolve({ exitCode: null, timedOut: false, seconds: seconds(), ...from });
  }
  return new Promise<ScriptResult>((resolve) => {
    let timedOut = false;
    let stuck = false;
    let stopping = false;
    let done = false;
    const timer = setTimeout(() => {
      timedOut = true;
      stopChildTree(child);
    }, opts.timeoutMs);
    timer.unref();
    const finish = (exitCode: number | null, why?: string) => {
      if (done) return;
      done = true;
      stopHooks.delete(child); // its log is closed after this: later kill results go to the debug log
      clearTimeout(timer);
      // A background process the script left may hold the pipes open: don't wait on them.
      child.stdout?.destroy();
      child.stderr?.destroy();
      const s = seconds();
      const end = timedOut
        ? `timed out after ${limitText(opts.timeoutMs)}, ${stuck ? 'could not be stopped' : 'stopped'}`
        : stuck
          ? 'could not be stopped'
          : why
            ? why
            : exitCode === null || stopping
              ? `stopped (${child.signalCode ?? 'killed'})`
              : `exit ${exitCode}`;
      try {
        say(`==> ${entry.alias}: ${end} (${s}s)\n`);
      } catch (err) {
        logSwallowed(`script log of ${entry.alias}`, err);
      }
      resolve({
        exitCode: timedOut || stuck || stopping ? null : exitCode,
        timedOut,
        seconds: s,
        ...(stuck ? { stuck: true } : {}),
        ...from,
      });
    };
    stopHooks.set(child, {
      log: (text) => {
        try {
          say(`==> ${entry.alias}: ${text}\n`);
        } catch (err) {
          logSwallowed(`script log of ${entry.alias}`, err);
        }
      },
      stopping: () => {
        stopping = true;
      },
      // Given up on: it settles failed, and this process no longer waits on it (its pipes, its exit).
      stuck: () => {
        stuck = true;
        child.unref();
        finish(null);
      },
    });
    if (piped) {
      const write = (chunk: Buffer) => {
        try {
          say(chunk.toString('utf-8'));
        } catch (err) {
          logSwallowed(`script log of ${entry.alias}`, err);
        }
      };
      child.stdout?.on('data', write);
      child.stderr?.on('data', write);
    }
    child.on('error', (err) => finish(null, `could not start: ${err.message}`));
    child.on('exit', (code) => {
      if (!piped) {
        finish(code);
        return;
      }
      // Let the last output through, but not past a pipe a background process keeps open.
      const t = setTimeout(() => finish(code), 1000);
      t.unref();
      child.once('close', () => {
        clearTimeout(t);
        finish(code);
      });
    });
    if (child.pid !== undefined) {
      try {
        opts.onStart?.(child);
      } catch (err) {
        // Not recorded (state.db busy or full): it must not run on unwatched while its run is settled without it. It
        // is stopped, and settles failed by the exit (or the bounded shutdown) above.
        report(
          'error',
          `Dirigent could not record the ${entry.alias} script it started (${err instanceof Error ? err.message : String(err)}): it is stopped.`,
        );
        stopChildTree(child);
      }
    }
  });
}

// ── Setup ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Starts a session's agent that waited on its setup run. Settling is its report: resolved once the start is made (or
 * its prompt kept another way, as a note), and the start then leaves the row; rejected (or throwing) when it could do
 * neither, and the start stays in the row, to be made once more (by the next run's end, or dirigent web's next sweep).
 */
export type SetupStarter = (id: string, start: PendingStart, run: ScriptRun) => void | Promise<unknown>;
let starter: SetupStarter | null = null;

/** Who starts a session's agent that waited on its setup run (wired to startSessionWithPrompt by dirigent web). A
 *  pending start is handed over only by a process that has one. */
export function setSetupStarter(fn: SetupStarter | null): void {
  starter = fn;
}

/** This process starts the agents that wait on its setup runs (it has a starter): only then does a start wait on one. */
export function hasSetupStarter(): boolean {
  return starter !== null;
}

/** Hand-overs of this process whose starter has not settled yet (`id \0 at`). */
const inHand = new Set<string>();
let handCount = 0;

/** A handed start is still in a starter's hands: this process's until its starter settles, another's while that work
 *  process is still there. Otherwise (its process went away, or its starter could not even keep the prompt) it is
 *  made once more. May look a process up: judged outside a transaction. */
function inFlight(id: string, h: HandedStart): boolean {
  if (h.by === process.pid) return inHand.has(`${id}\0${h.at}`);
  return otherWorkAlive(h.by, h.byImage, h.at.split('#')[0]);
}

/** The `at`s of a row's handed starts that are no longer in a starter's hands (inFlight). */
function staleHanded(id: string, run: ScriptRun | null): Set<string> {
  return new Set((run?.handed ?? []).filter((h) => !inFlight(id, h)).map((h) => h.at));
}

function handedNow(start: PendingStart): HandedStart {
  const image = ownImage();
  return {
    prompt: start.prompt,
    ...(start.images?.length ? { images: start.images } : {}),
    by: process.pid,
    ...(image ? { byImage: image } : {}),
    at: `${new Date().toISOString()}#${++handCount}`,
  };
}

/**
 * Inside a transaction: the starts to hand over now — the one waiting on the run, and each handed before that is no
 * longer in a starter's hands (`stale`, judged outside) — moved in `next` to `handed`, marked as this process's.
 * None without a starter: they stay where they are. Call ownImage() before the transaction.
 */
function takeStarts(next: ScriptRun, stale: ReadonlySet<string>): HandedStart[] {
  if (!starter) return [];
  const again = (next.handed ?? []).filter((h) => stale.has(h.at));
  const kept = (next.handed ?? []).filter((h) => !stale.has(h.at));
  const out = [...again, ...(next.pendingStart ? [next.pendingStart] : [])].map(handedNow);
  delete next.pendingStart;
  const handed = [...kept, ...out];
  if (handed.length) next.handed = handed;
  else delete next.handed;
  // The starter tells them the failure note (promptAfterSetup): no later start is told it again (takeFailureNote).
  if (out.length && next.state === 'failed') next.noteTold = true;
  return out;
}

/** Starts a Stop took (in this process's hands) that wait for the stopped script's tree to be gone before they are
 *  handed over: by run (`id \0 startedAt`). A cancel drops them. */
const heldUntilGone = new Map<string, HandedStart[]>();

function holdUntilGone(id: string, startedAt: string, starts: HandedStart[]): void {
  if (!starts.length) return;
  for (const h of starts) inHand.add(`${id}\0${h.at}`);
  const key = `${id}\0${startedAt}`;
  heldUntilGone.set(key, [...(heldUntilGone.get(key) ?? []), ...starts]);
}

function takeHeld(id: string, startedAt: string): HandedStart[] {
  const key = `${id}\0${startedAt}`;
  const starts = heldUntilGone.get(key) ?? [];
  heldUntilGone.delete(key);
  return starts;
}

function dropHeld(id: string): void {
  for (const [key, starts] of [...heldUntilGone]) {
    if (!key.startsWith(`${id}\0`)) continue;
    heldUntilGone.delete(key);
    for (const h of starts) inHand.delete(`${id}\0${h.at}`);
  }
}

/** Stops of this process still waiting for a script's tree to be gone (or given up on): setupStopped. */
const stopping = new Map<string, Promise<void>>();

function trackStop(id: string, wait: Promise<void>): void {
  const prev = stopping.get(id);
  const all = prev ? Promise.all([prev, wait]).then(() => undefined) : wait;
  stopping.set(id, all);
  void all.then(() => {
    if (stopping.get(id) === all) stopping.delete(id);
  });
}

/** `p` settled, or `ms` passed: never rejects. */
function bounded(p: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
    const done = () => {
      clearTimeout(t);
      resolve();
    };
    void p.then(done, done);
  });
}

/** A handed start has settled: out of the row (and, for a run whose end could not be written, the pending start it
 *  was handed from). False when the row could not be written: it stays, and stays this process's. */
function clearHanded(id: string, at: string, unrecorded?: PendingStart): boolean {
  try {
    tx((d) => {
      const row = readRow(d, id);
      if (!row) return;
      const next: ScriptRun = { ...row };
      const rest = (row.handed ?? []).filter((h) => h.at !== at);
      if (rest.length) next.handed = rest;
      else delete next.handed;
      if (unrecorded && row.pendingStart?.prompt === unrecorded.prompt) delete next.pendingStart;
      if (rest.length !== (row.handed ?? []).length || next.pendingStart !== row.pendingStart) writeRow(d, id, next);
    });
    return true;
  } catch (err) {
    logSwallowed(`clear the start made after setup ${id}`, err);
    return false;
  }
}

/** Give each start to the starter; each leaves the row once the starter has settled it (SetupStarter). */
function handOver(id: string, starts: HandedStart[], run: ScriptRun, unrecorded?: PendingStart): void {
  const fn = starter;
  if (!fn) return;
  for (const h of starts) {
    const key = `${id}\0${h.at}`;
    const start: PendingStart = { prompt: h.prompt, ...(h.images?.length ? { images: h.images } : {}) };
    inHand.add(key);
    let settled: Promise<unknown>;
    try {
      settled = Promise.resolve(fn(id, start, run));
    } catch (err) {
      settled = Promise.reject(err);
    }
    void settled.then(
      () => {
        if (clearHanded(id, h.at, unrecorded)) inHand.delete(key);
      },
      (err: unknown) => {
        inHand.delete(key);
        report(
          'error',
          `The agent start that waited on the setup script of ${id} did not happen, nor was its prompt kept as a note (${err instanceof Error ? err.message : String(err)}): it is kept and made again after the next setup run or when dirigent web next starts.`,
        );
      },
    );
  }
}

export type SetupEndedListener = (id: string, run: ScriptRun) => void;
const endedListeners = new Set<SetupEndedListener>();

/**
 * Told once per setup run when it ends, however it ends (done, failed, timed out, stopped, cancelled) and however it
 * was started, after its row is written: a run this process drives when its last script has exited; a run of another
 * process when this one ends it (endRun). dirigent web broadcasts `setup-changed`. Returns the unsubscribe.
 */
export function onSetupEnded(fn: SetupEndedListener): () => void {
  endedListeners.add(fn);
  return () => {
    endedListeners.delete(fn);
  };
}

function tellEnded(id: string, run: ScriptRun): void {
  for (const fn of [...endedListeners]) {
    try {
      fn(id, run);
    } catch (err) {
      logSwallowed(`setup ended ${id}`, err);
    }
  }
}

export interface RunSetupOptions {
  /** Only these repos (the worktrees a call made, the repo just added). */
  only?: readonly string[];
  /** Each piece of the log as it is written (a foreground `dirigent tree` shows it). */
  onOutput?: (text: string) => void;
  /** Each script's limit (default SETUP_TIMEOUT_MS). */
  timeoutMs?: number;
}

/**
 * Run the session's setup scripts, one repo after another, in each repo's folder. One run per session at a
 * time: while one runs (here or in another live work process) it is what this returns. A failed repo does not
 * stop the next. With no setup script, nothing is run or recorded (a `done` run with no repos). A run here that was
 * stopped or cancelled but whose script is still exiting (up to KILL_GRACE_MS) is not returned: a new run is claimed
 * now and its first script starts once the old one has exited.
 */
export function runSetup(session: WorktreeSession, config: ScriptConfig | null, opts: RunSetupOptions = {}): Promise<ScriptRun> {
  const id = sessionIdFor(session);
  const mine = live.get(id);
  if (mine && !mine.stopped) return mine.promise;
  const entries = scriptsFor('setup', session, config, opts.only);
  let startedAt = new Date().toISOString();
  // A run is known by its owner and start: never the same start as the stopped one it follows.
  if (mine?.startedAt === startedAt) startedAt = new Date(Date.parse(startedAt) + 1).toISOString();
  if (!entries.length) return Promise.resolve({ state: 'done', startedAt, endedAt: startedAt, repos: [] });

  // Judged outside the transaction (it may look processes up); the claim re-checks the row is still that one.
  const prev = readRun(id);
  if (prev && runIsLive(id, prev)) return Promise.resolve(prev);
  const log = setupLogFile(id);
  const image = ownImage();
  const run: ScriptRun = {
    state: 'running',
    owner: process.pid,
    ...(image ? { ownerImage: image } : {}),
    startedAt,
    log,
    repos: [],
  };
  const claimed = tx((d) => {
    const now = readRow(d, id);
    if (now?.state === 'running' && !(prev && sameRow(now, prev.owner, prev.startedAt))) return now; // another process just started one
    // A start still waiting from before (its process went away) waits on this run instead; one handed over whose
    // start has not settled stays in the row (made again at this run's end if it never does).
    if (now?.pendingStart) run.pendingStart = now.pendingStart;
    if (now?.handed?.length) run.handed = now.handed;
    writeRow(d, id, run);
    return null;
  });
  if (claimed) return Promise.resolve(claimed);

  const me: LiveRun = {
    startedAt,
    child: null,
    stopped: false,
    promise: Promise.resolve(run),
    ...(run.pendingStart ? { pending: run.pendingStart } : {}),
  };
  live.set(id, me);
  // The stopped run before it, still unwinding (or a script of another process this one is stopping): this one's
  // scripts wait for it (the same folder, the same log).
  me.promise = drive(id, session, entries, me, log, opts, mine?.promise ?? stopping.get(id));
  return me.promise;
}

async function drive(
  id: string,
  session: WorktreeSession,
  entries: ScriptEntry[],
  me: LiveRun,
  log: string,
  opts: RunSetupOptions,
  after?: Promise<unknown>,
): Promise<ScriptRun> {
  const owner = process.pid;
  const repos: ScriptRepoResult[] = [];
  let broke = false;
  let fd: number | null = null;
  try {
    if (after) await after.catch(() => undefined);
    fd = openLog(log);
    for (const entry of entries) {
      if (me.stopped) break;
      const result = await runScript(session, entry, fd, {
        timeoutMs: opts.timeoutMs ?? SETUP_TIMEOUT_MS,
        ...(opts.onOutput ? { onOutput: opts.onOutput } : {}),
        onStart: (child) => {
          me.child = child;
          notePid(id, owner, me, child);
        },
      });
      me.child = null;
      repos.push({
        alias: entry.alias,
        command: entry.command,
        exitCode: result.exitCode,
        ...(result.timedOut ? { timedOut: true } : {}),
        seconds: result.seconds,
      });
      // Progress, and whether someone ended the run meanwhile (a Stop from another process, a purge).
      const still = tx((d) => {
        const row = readRow(d, id);
        if (!sameRow(row, owner, me.startedAt) || row.state !== 'running') return false;
        writeRow(d, id, { ...withoutPid(row), repos: [...repos] });
        return true;
      });
      if (!still) me.stopped = true;
    }
  } catch (err) {
    logSwallowed(`setup scripts ${id}`, err);
    broke = true;
  } finally {
    closeLog(fd, log);
  }
  const failed = broke || me.stopped || repos.some((r) => r.exitCode !== 0 || r.timedOut);
  const endedAt = new Date().toISOString();
  const record = (): { run: ScriptRun; starts: HandedStart[] } => {
    const stale = staleHanded(id, readRun(id)); // judged outside the transaction: it may look processes up
    ownImage();
    return tx((d) => {
      const row = readRow(d, id);
      // Purged or replaced meanwhile (by a run started after a stop): record nothing.
      if (!sameRow(row, owner, me.startedAt))
        return {
          run: { state: 'failed' as const, startedAt: me.startedAt, endedAt, log, repos, ...(me.stopped ? { stopped: true } : {}) },
          starts: [],
        };
      const next: ScriptRun = { ...withoutPid(row), repos };
      delete next.stoppingUntil; // its script has exited (or was given up on): nothing holds the agent back any more
      if (row.state === 'running') {
        next.state = failed ? 'failed' : 'done';
        next.endedAt = endedAt;
        if (me.stopped) next.stopped = true;
      }
      const starts = takeStarts(next, stale);
      writeRow(d, id, next);
      return { run: next, starts };
    });
  };
  // The end is written once more if it fails (a busy or full disk); if it still can't be, the run ends here anyway:
  // failed, saying its result could not be recorded, and what waited on it is started (its row keeps it until then).
  let ended: { run: ScriptRun; starts: HandedStart[] };
  let unrecorded: PendingStart | undefined;
  try {
    ended = record();
  } catch (first) {
    logSwallowed(`record the end of setup ${id}`, first);
    try {
      ended = record();
    } catch (err) {
      report(
        'error',
        `Dirigent could not record how the setup script of ${id} ended (${err instanceof Error ? err.message : String(err)}): it is treated as failed.`,
      );
      unrecorded = me.pending;
      ended = {
        run: { state: 'failed', startedAt: me.startedAt, endedAt, log, repos, unrecorded: true, ...(me.stopped ? { stopped: true } : {}) },
        starts: unrecorded && starter ? [handedNow(unrecorded)] : [],
      };
    }
  }
  // Ended in the row and here before the agent is started: it must not find the run still going. (Not a run that
  // replaced this one after a stop: it is live now.)
  if (live.get(id) === me) live.delete(id);
  handOver(id, ended.starts, ended.run, unrecorded);
  // What a Stop took waited for its script to have exited: now (a run started meanwhile holds the agent still).
  handOver(id, takeHeld(id, me.startedAt), ended.run);
  // After the agent's start is under way, so a view told of the end doesn't start it first.
  tellEnded(id, ended.run);
  return ended.run;
}

/** Record the pid of the script just started; if the run was ended meanwhile, stop it again. */
function notePid(id: string, owner: number, me: LiveRun, child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  const image = processName(pid);
  const pidAt = new Date().toISOString();
  const ok = tx((d) => {
    const row = readRow(d, id);
    if (!sameRow(row, owner, me.startedAt) || row.state !== 'running') return false;
    writeRow(d, id, { ...row, pid, ...(image ? { image } : {}), pidAt });
    return true;
  });
  if (!ok) {
    me.stopped = true;
    stopChildTree(child);
  }
}

/**
 * The session's setup run as recorded, or null. A `running` row whose process is not ours any more (its work
 * process went away and the script with it, or the machine rebooted) reads `failed`, interrupted. Reads only.
 */
export function setupState(id: string): ScriptRun | null {
  const run = readRun(id);
  if (!run || run.state !== 'running' || runIsLive(id, run)) return run;
  return { ...withoutPid(run), state: 'failed', interrupted: true };
}

/** A setup run of this session is running (here or in another work process), or was stopped and its script's tree
 *  has not exited yet (bounded: stillStopping): its agent must wait. */
export function isSettingUp(id: string): boolean {
  const run = readRun(id);
  if (!run) return false;
  return run.state === 'running' ? runIsLive(id, run) : stillStopping(id, run);
}

/** The tail of the setup log. */
export function setupLogTail(id: string, maxBytes = 64 * 1024): string {
  return fileTail(setupLogFile(id), maxBytes);
}

/**
 * What the agent's first prompt says after a failed run: which repos failed, with their exit codes, and where
 * the log is. Never the script's output (§1.7: a script prints what it likes). Null when the run did not fail.
 */
export function setupFailureNote(run: ScriptRun): string | null {
  if (run.state !== 'failed') return null;
  const why: string[] = [];
  if (run.unrecorded) why.push('Dirigent could not record its result');
  if (run.interrupted) why.push('Dirigent stopped while it ran');
  for (const r of run.repos) {
    if (r.timedOut) why.push(`${r.alias}: ran past its time limit and was stopped`);
    else if (r.exitCode === null) why.push(`${r.alias}: ${run.stopped ? 'stopped before it finished' : 'did not exit by itself'}`);
    else if (r.exitCode !== 0) why.push(`${r.alias}: exited with code ${r.exitCode}`);
  }
  if (run.stopped && !why.length) why.push('it was stopped before it finished');
  if (!why.length) why.push('it did not finish');
  const where = run.log ? ` Its log: ${run.log}` : '';
  return `Note from Dirigent: this worktree's setup script failed (${why.join('; ')}).${where} What it sets up (dependencies, generated files) may be missing.`;
}

/** Record that a start waits on this session's running setup run — only one this process drives. True when it
 *  was recorded (the agent starts when the run ends); false: no such run, start it now. A second prompt is
 *  added to the first, never dropped. */
export function setPendingStart(id: string, start: PendingStart): boolean {
  const me = live.get(id);
  if (!me || me.stopped) return false;
  const merged = tx((d) => {
    const row = readRow(d, id);
    if (!sameRow(row, process.pid, me.startedAt) || row.state !== 'running') return null;
    const prev = row.pendingStart;
    const images = [...(prev?.images ?? []), ...(start.images ?? [])];
    const prompt = prev ? [prev.prompt, start.prompt].filter((p) => p.trim()).join('\n\n') : start.prompt;
    const pendingStart: PendingStart = images.length ? { prompt, images } : { prompt };
    writeRow(d, id, { ...row, pendingStart });
    return pendingStart;
  });
  if (!merged) return false;
  me.pending = merged;
  return true;
}

/** A copy of a run with no script left in it: its pid, and the hold on its agent's start, gone. */
function settled(run: ScriptRun): ScriptRun {
  const out = withoutPid(run);
  delete out.stoppingUntil;
  return out;
}

/** A stop that waited for a script of another process is over: the row no longer holds the agent's start back (when it
 *  is still that run, and its process has not written its end first). Best-effort: the hold's bound ends it anyway. */
function clearStopping(id: string, seen: ScriptRun): void {
  try {
    tx((d) => {
      const row = readRow(d, id);
      if (sameRow(row, seen.owner, seen.startedAt) && row.stoppingUntil) writeRow(d, id, settled(row));
    });
  } catch (err) {
    logSwallowed(`end the stop of setup ${id}`, err);
  }
}

/**
 * End the session's setup run: the row reads failed at once — `stopped`, or `interrupted` when its work process is
 * gone — and its script is stopped: the child in hand when this process drives it, else the remembered pid only while
 * it is still the script work started (§1.6), with the same bounded shutdown (stopRememberedTree). Until that tree is
 * gone or given up on (STOP_WAIT_MS) the row holds the agent's start back (`stoppingUntil`, isSettingUp) and the
 * shutdown is setupStopped(id)'s wait. `keepStart`: what waits on it is taken now and started (with the failure note,
 * by the starter) once the tree is gone; else it is dropped, with what an earlier Stop still held. A run already over
 * that still holds a start (its process went away, or a start handed over never settled: inFlight) hands it on.
 */
function endRun(id: string, keepStart: boolean, look: PidLookups): ScriptRun | null {
  const me = live.get(id);
  if (me) me.stopped = true;
  const seen = readRun(id); // judged outside the transaction: it may look processes up
  if (!seen) return null;
  const driven = !!me && seen.owner === process.pid && seen.startedAt === me.startedAt;
  const interrupted = seen.state === 'running' && !driven && !ownerAlive(seen);
  // A script this process does not hold (another work process's, or one left behind), still the one work started.
  const remembered = seen.state === 'running' && !driven && scriptStillOurs(seen, look);
  const stale = staleHanded(id, seen);
  ownImage();
  const res = tx((d) => {
    const row = readRow(d, id);
    if (!sameRow(row, seen.owner, seen.startedAt)) return null; // replaced meanwhile
    const starts = !!row.pendingStart || (row.handed ?? []).some((h) => !keepStart || stale.has(h.at));
    if (row.state !== 'running' && !starts) return { run: row, starts: [] as HandedStart[], wasRunning: false };
    const wasRunning = row.state === 'running';
    // A tree still to exit: the row keeps its pid (other processes judge the hold by it) and the hold's bound.
    const waits = wasRunning && (driven || remembered);
    const next: ScriptRun = wasRunning
      ? { ...(waits ? row : withoutPid(row)), state: 'failed', endedAt: new Date().toISOString() }
      : { ...row };
    if (waits) next.stoppingUntil = new Date(Date.now() + STOP_WAIT_MS + STOP_SLACK_MS).toISOString();
    if (wasRunning && interrupted) next.interrupted = true;
    else if (wasRunning) next.stopped = true;
    let handed: HandedStart[] = [];
    if (keepStart) handed = takeStarts(next, stale);
    else {
      delete next.pendingStart;
      delete next.handed;
    }
    writeRow(d, id, next);
    return { run: next, starts: handed, wasRunning };
  });
  if (!res) return setupState(id);
  // Taken, dropped, or (no starter here) left in the row: not this run's to hand on at its end.
  if (me) delete me.pending;
  // Cancelled: what an earlier Stop took and still holds for its tree goes too (the row's copy just went).
  if (!keepStart) dropHeld(id);
  if (!res.wasRunning) {
    handOver(id, res.starts, res.run);
    return res.run;
  }
  if (driven && me) {
    if (me.child) stopChildTree(me.child);
    // Handed over by drive once its script has exited, just before its end is told.
    holdUntilGone(id, seen.startedAt, res.starts);
    trackStop(id, bounded(me.promise, STOP_WAIT_MS + STOP_SLACK_MS));
    return res.run;
  }
  const ended = settled(res.run);
  if (remembered) {
    holdUntilGone(id, seen.startedAt, res.starts);
    trackStop(
      id,
      stopRememberedTree(id, seen, look)
        .then(() => {
          clearStopping(id, seen);
          handOver(id, takeHeld(id, seen.startedAt), ended);
          // Told once its tree is gone, so a view told of the end finds nothing holding its agent back.
          tellEnded(id, ended);
        })
        .catch((err: unknown) => logSwallowed(`stop setup ${id}`, err)),
    );
    return res.run;
  }
  // Nothing of it runs any more: its start goes now, and it is told now.
  handOver(id, res.starts, res.run);
  tellEnded(id, res.run);
  return res.run;
}

/** The user's Stop (and dirigent web's sweep of interrupted runs): the run reads failed at once, and what waits on it
 *  starts with the note once its script's tree is gone (bounded). Returns the run as it is now, or null when there is
 *  none. */
export function stopSetup(id: string, look: PidLookups = {}): ScriptRun | null {
  return endRun(id, true, look);
}

/** Archive, delete, purge: the run is stopped and the start that waited on it is dropped. Await setupStopped(id)
 *  before touching its folder. */
export function cancelSetup(id: string, look: PidLookups = {}): ScriptRun | null {
  return endRun(id, false, look);
}

/**
 * Resolves once the session's stopped setup script's tree is gone, or given up on (STOP_WAIT_MS, plus a little for its
 * end to be written): a stop of this process, or one whose row still holds the agent back for a script still ours (a
 * stop made by another work process). At once when nothing is stopping. Never rejects: a removal awaits it after
 * cancelSetup, before it runs archive scripts or removes the folder.
 */
export function setupStopped(id: string): Promise<void> {
  const here = stopping.get(id);
  if (here) return here;
  try {
    const run = readRun(id);
    if (!run?.stoppingUntil || run.pid === undefined) return Promise.resolve();
    const until = Date.parse(run.stoppingUntil);
    if (!(until > Date.now()) || !scriptStillOurs(run)) return Promise.resolve();
    return whenGone(run.pid, until);
  } catch (err) {
    logSwallowed(`wait for the setup script of ${id} to stop`, err);
    return Promise.resolve();
  }
}

/**
 * The failure note (setupFailureNote) for the first agent start after a failed run, once: marked told in the same
 * transaction, so no later start is told it again; null when the last run did not fail or a start was already told
 * (by the setup starter: takeStarts, or an earlier start). A new run clears it.
 */
export function takeFailureNote(id: string): string | null {
  try {
    return tx((d) => {
      const row = readRow(d, id);
      if (row?.state !== 'failed' || row.noteTold) return null;
      writeRow(d, id, { ...row, noteTold: true });
      return setupFailureNote(row);
    });
  } catch (err) {
    logSwallowed(`the setup failure note of ${id}`, err);
    return null;
  }
}

/**
 * Rows an earlier work process left: still `running`, or over but holding a start nobody made (waiting, or handed
 * over and never settled: inFlight) — and no live process watches them. dirigent web settles each at start with
 * stopSetup (after setSetupStarter).
 */
export function interruptedSetups(): Array<{ id: string; run: ScriptRun }> {
  const rows = withDb((d) => d.prepare('SELECT session_id, data FROM script_runs').all() as Array<{ session_id: string; data: string }>);
  const out: Array<{ id: string; run: ScriptRun }> = [];
  for (const r of rows) {
    const run = toRun(json.parse(r.data));
    if (!run) continue;
    if (run.state !== 'running' && !run.pendingStart && !(run.handed ?? []).some((h) => !inFlight(r.session_id, h))) continue;
    const here = run.owner === process.pid && live.get(r.session_id)?.startedAt === run.startedAt;
    if (here || ownerAlive(run)) continue;
    out.push({ id: r.session_id, run });
  }
  return out;
}

// ── Archive ────────────────────────────────────────────────────────────────────────────────────────────────

/** A failed archive script's warning, when its log goes with the session, carries this much of the end of its part. */
const ARCHIVE_TAIL_LINES = 15;
const ARCHIVE_TAIL_CHARS = 2000;

/** A terminal's control sequences (CSI, OSC, other escapes), then any control character left but a newline or tab. */
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?/g;
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;

/**
 * The end of one repo's part of an archive log (from `from`, past its header, to `to`: its output and its end line),
 * as text to show: at most ARCHIVE_TAIL_LINES lines and ARCHIVE_TAIL_CHARS characters, a line a carriage return
 * rewrote read as it was left, control sequences dropped — the script's own output is shown, never interpreted.
 */
function archiveTail(log: string, from: number, to: number): string {
  const len = to - from;
  if (len <= 0) return '';
  const want = Math.min(len, ARCHIVE_TAIL_CHARS * 4); // UTF-8: up to 4 bytes a character
  let text = fileTail(log, want, to);
  // Cut short: its first line is only the end of one (and may start inside a character).
  if (want < len && text.includes('\n')) text = text.slice(text.indexOf('\n') + 1);
  const lines = text
    .replace(ESCAPES, '')
    .split('\n')
    .map((l) => (l.replace(/\r+$/, '').split('\r').pop() ?? '').replace(CONTROLS, '').trimEnd());
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  const tail = lines.slice(-ARCHIVE_TAIL_LINES).join('\n');
  return tail.length > ARCHIVE_TAIL_CHARS ? `…${tail.slice(-(ARCHIVE_TAIL_CHARS - 1))}` : tail;
}

export interface ArchiveScriptsOptions {
  timeoutMs?: number;
  /** Just these repos (aliases): the ones whose worktree the removal takes (scriptsFor's `only`). */
  only?: readonly string[];
  /** The log is deleted with the session right after (Delete worktree, `dirigent remove`, Clean up's delete): a failure's
   *  warning carries the end of that repo's output instead of the log's path. */
  logGoes?: boolean;
}

/**
 * Run the session's archive scripts, one repo after another, before its worktree is removed. Nothing is
 * recorded but the log; a failure or a timeout is a warning, and the archive goes on.
 */
export async function runArchiveScripts(
  session: WorktreeSession,
  config: ScriptConfig | null,
  opts: ArchiveScriptsOptions = {},
): Promise<string[]> {
  const entries = scriptsFor('archive', session, config, opts.only);
  if (!entries.length) return [];
  const timeoutMs = opts.timeoutMs ?? ARCHIVE_TIMEOUT_MS;
  const log = archiveLogFile(sessionIdFor(session));
  const warnings: string[] = [];
  let fd: number | null = null;
  try {
    fd = openLog(log);
    for (const entry of entries) {
      const r = await runScript(session, entry, fd, { timeoutMs });
      const failed = r.timedOut
        ? `ran past ${limitText(timeoutMs)} and ${r.stuck ? 'could not be stopped' : 'was stopped'}`
        : r.exitCode === null
          ? 'did not finish'
          : r.exitCode !== 0
            ? `exited with code ${r.exitCode}`
            : null;
      if (!failed) continue;
      // Where to read more: the log, or (it goes with the session) the end of this repo's part, read now while it is there.
      let more = ` — see ${log}`;
      if (opts.logGoes) {
        const to = logSize(fd);
        const tail = r.outputFrom !== undefined && to !== null ? archiveTail(log, r.outputFrom, to) : '';
        more = tail ? `. Its last output:\n${tail}` : '';
      }
      warnings.push(`The archive script of ${entry.alias} ${failed}${more}`);
    }
  } catch (err) {
    logSwallowed(`archive scripts ${sessionIdFor(session)}`, err);
    warnings.push(`The archive scripts could not run: ${(err as Error).message}`);
  } finally {
    closeLog(fd, log);
  }
  return warnings;
}
