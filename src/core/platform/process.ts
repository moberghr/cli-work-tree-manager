import fs from 'node:fs';
import os from 'node:os';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { programPath } from './program-path.js';
import { timedSync } from './sync-work.js';

/**
 * Process lifecycle rules for the long-lived pieces (dirigent web, the PTY
 * host), in one place — they differ on Windows in ways that bit us:
 *
 *   - Killing: process.kill on Windows is TerminateProcess of that one
 *     process — its ConPTY children (Claudes) survive, orphaned. Kill the
 *     tree with taskkill /T /F. Elsewhere SIGTERM lets the process clean up
 *     its own children.
 *   - Liveness: `process.kill(pid, 0)` works on both, but a live PID is not
 *     proof it's OURS (Windows reuses PIDs fast) — callers that act on it
 *     must also verify identity (e.g. the host's /health token check).
 *   - Detached `dirigent` children: `detached` + `windowsHide` so no console
 *     window flashes and the child outlives the parent's terminal; output
 *     goes to a log file, never the parent's stdio.
 *   - Anything else started in the background (an editor, a URL, a toast, a
 *     status hook): `detached` on POSIX only (`detachHere`). On Windows a
 *     detached process has no console at all, so every console program it
 *     starts — cmd.exe running code.cmd, PowerShell — opens a window of its
 *     own, and `windowsHide` can't stop that (measured: detached flashed a
 *     Windows Terminal window every time, hidden alone never). A child there
 *     outlives its parent anyway.
 */

/** Start a background program detached? POSIX yes (its own process group); Windows no — see above. */
export function detachHere(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !isZombie(pid);
}

/**
 * Exited, but not yet collected by its parent (a zombie): `kill(pid, 0)` still
 * succeeds, though nothing runs. A server started by a parent that never
 * waits for it — the desktop app's dirigent web, or a test's child while the test
 * blocks in spawnSync — is one once it stops, and `dirigent web --dev --stop`
 * waited for it to go, then said it didn't. Linux only (/proc/<pid>/stat: the
 * state letter after the command's closing parenthesis); elsewhere false.
 */
export function isZombie(pid: number, read: Pick<ProcReader, 'file'> = procFs, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'linux') return false;
  const stat = read.file(`/proc/${pid}/stat`) ?? '';
  // The state follows the command name, which is in parentheses and may hold some.
  const close = stat.lastIndexOf(')');
  return close >= 0 && stat[close + 2] === 'Z';
}

/**
 * Still running, a zombie counted as gone on macOS too — for a wait on a process work asked to stop (`dirigent web
 * --stop`, `--dev --stop`). macOS has no /proc, so it asks `ps` for the process's state (a `Z` first), which costs a
 * process start: not for `isPidAlive`'s every caller, only these waits. Measured: the dev server stopped, left
 * `<defunct>` under a parent that never collected it, and `--dev --stop` said it "did not stop".
 */
export function isPidRunning(
  pid: number,
  psState: (pid: number) => string | null = darwinState,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!isPidAlive(pid)) return false;
  return platform !== 'darwin' || !(psState(pid) ?? '').trim().startsWith('Z');
}

function darwinState(pid: number): string | null {
  try {
    const r = spawnSync(programPath('ps'), ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf-8', timeout: 3000, windowsHide: true });
    return r.status === 0 ? r.stdout : null;
  } catch {
    return null;
  }
}

/** How /proc is read (tests pass a fake one). */
export interface ProcReader {
  link: (p: string) => string | null;
  file: (p: string) => string | null;
  pids: () => number[];
}

const procFs: ProcReader = {
  link: (p) => {
    try {
      return fs.readlinkSync(p);
    } catch {
      return null;
    }
  },
  file: (p) => {
    try {
      return fs.readFileSync(p, 'utf-8');
    } catch {
      return null;
    }
  },
  pids: () => {
    try {
      return fs
        .readdirSync('/proc')
        .filter((n) => /^\d+$/.test(n))
        .map(Number);
    } catch {
      return [];
    }
  },
};

const baseName = (p: string) => p.split('/').pop() || p;

/**
 * On Linux, the program a process runs, from /proc: its executable when it
 * can be read (our own processes), else its command line's first word, else
 * its `comm`. Not `ps -o comm` alone: that is its main thread's name, which
 * Node 24 sets to "MainThread" — every node process, Claude Code's included,
 * read as that, and no Claude was ever found running.
 */
export function linuxProcessName(pid: number, read: ProcReader = procFs): string | null {
  const exe = read.link(`/proc/${pid}/exe`);
  if (exe) return baseName(exe.replace(/ \(deleted\)$/, ''));
  const argv0 = (read.file(`/proc/${pid}/cmdline`) ?? '').split('\0')[0];
  if (argv0) return baseName(argv0.split(' ')[0]);
  const comm = (read.file(`/proc/${pid}/comm`) ?? '').trim();
  return comm || null;
}

/** On Linux, every process's program by pid (linuxProcessName), from /proc: no `ps` to run. */
export function linuxProcessTable(read: ProcReader = procFs): Map<number, string> {
  const out = new Map<number, string>();
  for (const pid of read.pids()) {
    const name = linuxProcessName(pid, read);
    if (name) out.set(pid, name);
  }
  return out;
}

/**
 * The executable name of a live process ("cmd.exe", "sh"), or null if it
 * isn't running or can't be read. For checking a remembered pid is still
 * the process we started before acting on it — pids get reused.
 */
export function processName(pid: number): string | null {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync(programPath('tasklist'), ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
        encoding: 'utf-8',
        windowsHide: true,
        timeout: 5000,
      });
      const m = /^"([^"]+)","(\d+)"/.exec((r.stdout ?? '').trim());
      return m && Number(m[2]) === pid ? m[1] : null;
    }
    if (process.platform === 'linux') return isPidAlive(pid) ? linuxProcessName(pid) : null;
    const r = spawnSync(programPath('ps'), ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf-8', timeout: 5000, windowsHide: true });
    const name = (r.stdout ?? '').trim();
    return r.status === 0 && name ? name.split('/').pop()! : null;
  } catch {
    return null;
  }
}

let recentTable: { at: number; table: Map<number, string> } | null = null;
let refreshingTable: Promise<void> | null = null;

/**
 * The process table as of at most `maxAgeMs` ago, without waiting: a stale
 * or missing one starts a background refresh (one at a time) and the last
 * one is returned — null before the first is in. For views that refresh
 * often (the session list); a decision that must be right now (is a Claude
 * already running, before starting one?) uses processTable().
 */
export function recentProcessTable(maxAgeMs: number, now = Date.now()): Map<number, string> | null {
  if (!recentTable || now - recentTable.at >= maxAgeMs) {
    refreshingTable ??= processTableAsync()
      // An empty table is a failed or timed-out listing (there is always at
      // least this process): keep the last good one, and try again next time.
      .then((table) => void (table.size > 0 && (recentTable = { at: Date.now(), table })))
      .finally(() => void (refreshingTable = null));
  }
  return recentTable?.table ?? null;
}

/** processTable(), without blocking the event loop. */
export function processTableAsync(): Promise<Map<number, string>> {
  if (process.platform === 'linux') return Promise.resolve(linuxProcessTable());
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const [cmd, args] = win ? ['tasklist', ['/FO', 'CSV', '/NH']] : ['ps', ['-A', '-o', 'pid=,comm=']];
    execFile(
      programPath(cmd as string),
      args as string[],
      { encoding: 'utf-8', windowsHide: true, timeout: 8000, maxBuffer: 16 * 1024 * 1024 },
      (_err, stdout) => {
        resolve(parseProcessTable(stdout ?? '', win));
      },
    );
  });
}

function parseProcessTable(stdout: string, win: boolean): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (win) {
      const m = /^"([^"]+)","(\d+)"/.exec(line);
      if (m) out.set(Number(m[2]), m[1]);
    } else {
      const m = /^\s*(\d+)\s+(.+)$/.exec(line);
      if (m) out.set(Number(m[1]), m[2].trim().split('/').pop()!);
    }
  }
  return out;
}

/**
 * Every running process's executable name, by pid, in ONE call (tasklist /
 * ps) — for checking many remembered pids at once. Empty if it can't be read.
 */
export function processTable(): Map<number, string> {
  if (process.platform === 'linux') return linuxProcessTable();
  // Named when slow (on Windows it takes a second or more): a blocked server says what it waited on (sync-work.ts).
  return timedSync(() => 'listing every process (tasklist / ps)', readProcessTable);
}

function readProcessTable(): Map<number, string> {
  try {
    const win = process.platform === 'win32';
    const r = win
      ? spawnSync(programPath('tasklist'), ['/FO', 'CSV', '/NH'], {
          encoding: 'utf-8',
          windowsHide: true,
          timeout: 8000,
          maxBuffer: 16 * 1024 * 1024,
        })
      : spawnSync(programPath('ps'), ['-A', '-o', 'pid=,comm='], {
          encoding: 'utf-8',
          timeout: 8000,
          windowsHide: true,
          maxBuffer: 16 * 1024 * 1024,
        });
    return parseProcessTable(r.stdout ?? '', win);
  } catch {
    return new Map(); // unreadable: nothing is known to be alive
  }
}

/** When this machine last booted (ms since epoch, ±1 s). */
export function bootTime(): number {
  return Date.now() - os.uptime() * 1000;
}

/** Kill a process AND its children. True if the kill was delivered. */
export function killTree(pid: number): boolean {
  if (process.platform === 'win32') {
    return spawnSync(programPath('taskkill'), ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).status === 0;
  }
  try {
    process.kill(pid);
    return true;
  } catch {
    return false;
  }
}

/** killTree, not blocking the event loop (taskkill takes a few hundred ms): for a server killing several at once. */
export function killTreeAsync(pid: number): Promise<boolean> {
  // Already gone counts as stopped, as with taskkill below: it's what the caller wanted.
  if (process.platform !== 'win32') return Promise.resolve(killTree(pid) || !isPidAlive(pid));
  return new Promise((resolve) =>
    // taskkill fails the whole call when one child had already exited or won't go; the top gone is what counts.
    execFile(programPath('taskkill'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (err) =>
      resolve(!err || !isPidAlive(pid)),
    ),
  );
}

/**
 * Start `node <workBin> ...args` detached, appending its output to
 * `logFile`. Returns immediately; the caller polls for readiness (a
 * discovery file / health check), because a detached child can't report
 * back directly.
 */
export function spawnDetachedWork(workBin: string, args: string[], logFile: string): void {
  const log = fs.openSync(logFile, 'a');
  try {
    const child = spawn(process.execPath, [workBin, ...args], {
      detached: true,
      stdio: ['ignore', log, log],
      windowsHide: true,
      // Not the caller's folder: a long-lived server working from it keeps it
      // in use on Windows — a worktree then can't be removed, the desktop
      // app's install folder can't be updated.
      cwd: os.homedir(),
    });
    child.unref();
  } finally {
    fs.closeSync(log);
  }
}
