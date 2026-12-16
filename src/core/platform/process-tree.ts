import { isPidAlive, killTreeAsync } from './process.js';
import { listProcessUsage, type ProcessUsage } from './process-usage.js';

/**
 * What an agent started, found while it still runs and stopped after it (reported: four `dotnet run` a Claude had
 * started kept running for days after it was gone — stopping a process on macOS and Linux kills that one process, and
 * its children are handed to launchd / init, where nothing says whose they were). The listing is
 * `listProcessUsage` (process-usage.ts), the one ⋯ → Processes… reads.
 */
export type ProcessRow = Pick<ProcessUsage, 'pid' | 'ppid' | 'command' | 'startedAt'>;

/** Every process under `pid` (children, theirs, …), nearest first; never `pid` itself. Pure. */
export function processesUnder<T extends Pick<ProcessRow, 'pid' | 'ppid'>>(pid: number, rows: readonly T[]): T[] {
  const byParent = new Map<number, T[]>();
  for (const r of rows) if (r.pid !== r.ppid) byParent.set(r.ppid, [...(byParent.get(r.ppid) ?? []), r]);
  const out: T[] = [];
  const seen = new Set<number>([pid]);
  let level = [pid];
  while (level.length) {
    const next: number[] = [];
    for (const p of level)
      for (const child of byParent.get(p) ?? []) {
        if (seen.has(child.pid)) continue;
        seen.add(child.pid);
        out.push(child);
        next.push(child.pid);
      }
    level = next;
  }
  return out;
}

/** `pid` and the processes above it (its parent, theirs, …). Pure. */
export function ancestorsOf(pid: number, rows: readonly Pick<ProcessRow, 'pid' | 'ppid'>[]): Set<number> {
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
  const out = new Set<number>();
  for (let p: number | undefined = pid; p !== undefined && p > 0 && !out.has(p); p = parent.get(p)) out.add(p);
  return out;
}

/**
 * What runs under `pid`, never `self` (this process: the PTY host), a process above it or one under it — a Claude may
 * have started the host itself (`dirigent pty-host --restart` from its terminal): the host never stops itself, nor the
 * other sessions it runs. Pure.
 */
export function startedUnder<T extends Pick<ProcessRow, 'pid' | 'ppid'>>(pid: number, rows: readonly T[], self: number): T[] {
  const under = processesUnder(pid, rows);
  const above = ancestorsOf(self, rows);
  if (!under.some((r) => r.pid === self)) return under.filter((r) => !above.has(r.pid));
  // The host is under this agent: it, what is between them and everything the host runs stay.
  const mine = new Set([...above, ...processesUnder(self, rows).map((r) => r.pid)]);
  return under.filter((r) => !mine.has(r.pid));
}

/** The same process as when it was listed: same start time (±2 s) where both say, else the same command line (§1.6). Pure. */
export function sameProcess(then: ProcessRow, now: ProcessRow | undefined): boolean {
  if (!now) return false;
  if (then.startedAt !== null && now.startedAt !== null) return Math.abs(then.startedAt - now.startedAt) <= 2000;
  return then.command === now.command;
}

export interface StopIo {
  list: () => Promise<ProcessRow[]>;
  kill: (pid: number) => Promise<boolean>;
  alive: (pid: number) => boolean;
}

export const realStopIo: StopIo = { list: () => listProcessUsage(), kill: killTreeAsync, alive: isPidAlive };

/**
 * Stop processes found earlier, each only if it is still the same process (pids are reused, §1.6), deepest first so a
 * parent doesn't start a child again. Returns the ones it stopped, in the order given.
 */
export async function stopLeftovers(found: readonly ProcessRow[], io: StopIo = realStopIo): Promise<ProcessRow[]> {
  const live = found.filter((p) => io.alive(p.pid));
  if (!live.length) return [];
  const now = new Map((await io.list()).map((r) => [r.pid, r]));
  const same = live.filter((p) => sameProcess(p, now.get(p.pid)));
  const stopped: ProcessRow[] = [];
  for (const p of [...same].reverse()) if (await io.kill(p.pid)) stopped.push(p);
  return stopped.reverse();
}
