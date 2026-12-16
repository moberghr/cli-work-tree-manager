import type { LiveAgent } from '../agents/types.js';
import { json, tx, withDb } from '../platform/db.js';
import { continueWhenReady } from '../sessions/account-switch.js';

/**
 * The turns a PTY host restart cut off, carried on by the new host (reported: "just restarted terminal host after
 * update, do all sessions continue work automatically?" — they didn't: five sessions sat idle, one of them having lost
 * the permission question it was waiting on). As a switch of account does (account-switch.ts):
 *
 * - **Before** the old host is stopped (`stopHost`, every way: `dirigent pty-host --restart` / `--stop`, the dashboard's
 *   Restart it, an update), the sessions it runs whose agent is mid-turn or waiting on you are recorded (`meta`
 *   `pty:interrupted`, with when): the host's own terminals (its session ids and their pids) against Claude Code's
 *   state for each process. A stop that fails takes them out again — those sessions weren't interrupted.
 * - **After** the new host restored its sessions, it reads the record and, for each one it restored, waits for its
 *   agent to say it is at its prompt (`continueWhenReady`, the switch's), then types `continue`. Each one is taken out
 *   of the record once dealt with, so a host stopped again before it got to them leaves them for the next one.
 *
 * A record older than CARRY_ON_FRESH_MS is dropped unread: a host stopped long ago and started today doesn't resume
 * yesterday's turns behind your back. One that was idle — its turn done, or at its prompt with background commands
 * (`shell`) — is left alone.
 */
const KEY = 'pty:interrupted';
export const CARRY_ON_FRESH_MS = 30 * 60_000;
/** Restoring many sessions at once is slow: each one gets this long to be ready. */
export const CARRY_ON_READY_MS = 180_000;

interface Interrupted {
  ids: string[];
  at: string;
}

const asRecord = (v: unknown): Interrupted | null => {
  const o = v as Interrupted | null;
  return o && Array.isArray(o.ids) && o.ids.every((x) => typeof x === 'string') && typeof o.at === 'string' ? o : null;
};

/**
 * The host's sessions whose agent is mid-turn or waiting on you: the host's terminals (`terminals`: session id → its
 * process) against the agents' own states. Pure.
 */
export function interruptedBy(
  terminals: ReadonlyArray<{ id: string; pid: number }>,
  agents: readonly Pick<LiveAgent, 'pid' | 'state'>[],
): string[] {
  const mid = new Set(agents.filter((a) => a.state === 'busy' || a.state === 'waiting').map((a) => a.pid));
  return [...new Set(terminals.filter((t) => mid.has(t.pid)).map((t) => t.id))];
}

/** The record's ids when it is fresh, else none (a stale one is removed). Runs inside a transaction. */
function freshIds(d: Parameters<Parameters<typeof tx>[0]>[0], now: number): string[] {
  const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!row) return [];
  const rec = asRecord(json.parse(row.value));
  if (rec && now - Date.parse(rec.at) <= CARRY_ON_FRESH_MS) return rec.ids;
  d.prepare('DELETE FROM meta WHERE key = ?').run(KEY);
  return [];
}

function write(d: Parameters<Parameters<typeof tx>[0]>[0], ids: readonly string[], at: Date): void {
  if (ids.length)
    d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(KEY, JSON.stringify({ ids, at: at.toISOString() }));
  else d.prepare('DELETE FROM meta WHERE key = ?').run(KEY);
}

/**
 * Record these as interrupted by the stop about to happen, with those an earlier stop recorded that weren't dealt
 * with yet (a host stopped again before it got to them). Returns the whole list now.
 */
export function recordInterrupted(ids: readonly string[], now = new Date()): string[] {
  return tx((d) => {
    const all = [...new Set([...freshIds(d, now.getTime()), ...ids])];
    write(d, all, now);
    return all;
  });
}

/** A stop that didn't happen: these weren't interrupted after all (the rest of the record stays). */
export function unrecordInterrupted(ids: readonly string[], now = Date.now()): void {
  if (!ids.length) return;
  tx((d) => {
    const left = freshIds(d, now).filter((id) => !ids.includes(id));
    write(d, left, new Date(now));
  });
}

/** The ones waiting for a host to carry them on (fresh only). */
export function pendingInterrupted(now = Date.now()): string[] {
  return tx((d) => freshIds(d, now));
}

/** How many are waiting (fresh only; for what a restart says). */
export function interruptedWaiting(now = Date.now()): number {
  return withDb((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
    const rec = row ? asRecord(json.parse(row.value)) : null;
    return rec && now - Date.parse(rec.at) <= CARRY_ON_FRESH_MS ? rec.ids.length : 0;
  });
}

/** One dealt with (told, not restored, never ready, failed, left to you): out of the record. */
export function doneInterrupted(id: string): void {
  tx((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
    const rec = row ? asRecord(json.parse(row.value)) : null;
    if (!rec) return;
    const left = rec.ids.filter((x) => x !== id);
    if (left.length) d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(KEY, JSON.stringify({ ...rec, ids: left }));
    else d.prepare('DELETE FROM meta WHERE key = ?').run(KEY);
  });
}

export interface CarryOnIo {
  /** Its agent's process in the new host: null when it wasn't restored, or its terminal has ended. */
  pidOf: (id: string) => number | null;
  /** That agent is at its prompt. */
  ready: (id: string, pid: number) => boolean;
  /**
   * Type `text` into its prompt and submit it, once the prompt is free: true / false (typed / failed), or `left` — you
   * were writing in it all along, or sent something of your own meanwhile: that carries the turn on, not Dirigent.
   */
  submit: (id: string, text: string) => Promise<boolean | 'left'>;
  /** One was dealt with (each, as it is). */
  done?: (id: string) => void;
  /** What became of it (each, as it is dealt with). */
  outcome?: (id: string, how: CarryOnOutcome) => void;
  sleep?: (ms: number) => Promise<void>;
}

export type CarryOnOutcome = 'told' | 'not-restored' | 'never-ready' | 'failed' | 'left-to-you';

/**
 * Tell each restored one to continue once it is ready (`continueWhenReady`): all in parallel, each up to `timeoutMs`.
 * One whose terminal isn't there (not restored, or it ended meanwhile) stops being waited for. Returns each outcome.
 */
export async function carryOn(
  ids: readonly string[],
  io: CarryOnIo,
  opts: { everyMs?: number; timeoutMs?: number } = {},
): Promise<Record<string, CarryOnOutcome>> {
  const one = async (id: string): Promise<CarryOnOutcome> => {
    if (io.pidOf(id) === null) return 'not-restored';
    let gone = false;
    let sent = true as boolean | 'left';
    const told = await continueWhenReady(
      id,
      {
        ready: () => {
          const pid = io.pidOf(id);
          if (pid === null) gone = true;
          return gone || io.ready(id, pid!);
        },
        send: async (_id, text) => {
          if (gone) return;
          sent = await io.submit(id, text).catch(() => false);
        },
        ...(io.sleep ? { sleep: io.sleep } : {}),
      },
      { everyMs: opts.everyMs, timeoutMs: opts.timeoutMs ?? CARRY_ON_READY_MS },
    );
    return gone ? 'not-restored' : !told ? 'never-ready' : sent === 'left' ? 'left-to-you' : sent ? 'told' : 'failed';
  };
  const out = await Promise.all(
    ids.map(async (id) => {
      const how = await one(id);
      io.done?.(id);
      io.outcome?.(id, how);
      return [id, how] as const;
    }),
  );
  return Object.fromEntries(out);
}

/** What became of each interrupted turn, kept for dirigent web's Activity (the host has none): `meta` `pty:carried-on`. */
const OUTCOMES_KEY = 'pty:carried-on';
export interface CarriedOn {
  id: string;
  how: CarryOnOutcome;
  at: string;
}
const OUTCOMES: readonly CarryOnOutcome[] = ['told', 'not-restored', 'never-ready', 'failed', 'left-to-you'];
const asOutcomes = (v: unknown): CarriedOn[] =>
  Array.isArray(v)
    ? v.filter(
        (o): o is CarriedOn =>
          !!o &&
          typeof (o as CarriedOn).id === 'string' &&
          OUTCOMES.includes((o as CarriedOn).how) &&
          typeof (o as CarriedOn).at === 'string',
      )
    : [];

/** The host carried one on (or didn't): kept until dirigent web takes it (at most the last 50). */
export function recordCarriedOn(id: string, how: CarryOnOutcome, now = new Date()): void {
  tx((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(OUTCOMES_KEY) as { value: string } | undefined;
    const all = [...asOutcomes(row ? json.parse(row.value) : null), { id, how, at: now.toISOString() }].slice(-50);
    d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(OUTCOMES_KEY, JSON.stringify(all));
  });
}

/** Those recorded since the last take, taken (dirigent web says them in Activity). */
export function takeCarriedOn(): CarriedOn[] {
  return tx((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(OUTCOMES_KEY) as { value: string } | undefined;
    if (!row) return [];
    d.prepare('DELETE FROM meta WHERE key = ?').run(OUTCOMES_KEY);
    return asOutcomes(json.parse(row.value));
  });
}

/** How Activity says an outcome, and at which level. Pure. */
export function carriedOnNote(how: CarryOnOutcome): [string, 'action' | 'info' | 'warn'] {
  switch (how) {
    case 'told':
      return ['the PTY host restart cut its turn off: told it to continue', 'action'];
    case 'left-to-you':
      return [
        "the PTY host restart cut its turn off, and you were writing in its terminal: Dirigent didn't type `continue` over it. Sending your message carries the turn on",
        'info',
      ];
    case 'never-ready':
      return ["the PTY host restart cut its turn off, and it didn't get to its prompt in time: send it a message to carry on", 'warn'];
    case 'failed':
      return ['the PTY host restart cut its turn off, and typing `continue` failed: send it a message to carry on', 'warn'];
    case 'not-restored':
      return ['the PTY host restart cut its turn off, and its terminal was not restored', 'info'];
  }
}
