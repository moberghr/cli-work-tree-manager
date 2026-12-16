import type { AgentState } from '../status/attention.js';
import type { LiveAgent } from '../agents/types.js';
import type { HeldWhy } from '../api-types.js';
import type { TypeRefusal } from '../pty/prompt-gate.js';

/**
 * What to do with a note just posted to a session (a comment, `dirigent send`, a child's `dirigent report`): type it into
 * its agent now (`typed`: work types one short line, NOTE_NUDGE, and the prompt hook attaches the note — if its prompt
 * is free: the PTY host checks that, `NoteOutcome`), leave it for the end
 * of the turn it is in (`next-turn`: the Stop hook hands it over), or null — no terminal of work's runs it, so the
 * prompt hook hands it over whenever its next turn starts.
 *
 * "Is it mid-turn" is asked of the agent itself first: Claude Code's own state file for the Claude work's PTY host
 * runs. The hooks' record alone was wrong after any turn that ended without a Stop hook — an interrupt (Esc) most
 * often — and stayed "working": a note sent to that idle Claude waited for a turn end that never came (reported:
 * one session's `dirigent send` to an idle one never arrived). The record (as the dashboard shows it, so a stale
 * "working" decays) decides only when the agent says nothing.
 *
 * Waiting on you (a permission prompt, a dialog) is not typed into: Enter there would answer it. The turn goes on
 * once you do, and its end hands the note over.
 */
export type NoteDelivery = 'typed' | 'next-turn' | null;

export function noteDelivery(o: {
  author: string;
  /** Its agent runs in work's PTY host. */
  hosted: boolean;
  /** Notes waiting for it (none: nothing to deliver). */
  pending: number;
  /** What the host's agents for it say of themselves (null: they say nothing). */
  live: Array<LiveAgent['state']>;
  /** Its status as the dashboard shows it (null: none recorded). */
  shown: AgentState | null;
}): NoteDelivery {
  // Claude's own replies aren't for Claude.
  if (o.author !== 'user' || !o.hosted || o.pending === 0) return null;
  const said = o.live.filter((s): s is NonNullable<LiveAgent['state']> => s !== null);
  if (said.length) return said.some((s) => s === 'busy' || s === 'waiting') ? 'next-turn' : 'typed';
  // Waiting on you is never typed into, whichever source says so: Enter there would answer it.
  return o.shown === 'working' || o.shown === 'needs_input' ? 'next-turn' : 'typed';
}

/**
 * What happened to a note, as its sender is told: typed in (`typed`), left for the turn it is in (`next-turn`), held
 * (`held`, with why: its agent is idle but its prompt isn't free — you are typing, a draft is there, no prompt on its
 * screen, or a PTY host from before the check), or null (no terminal of Dirigent's: the prompt hook hands it over).
 */
export type NoteOutcome = { delivery: 'typed' | 'next-turn' | null } | { delivery: 'held'; held: HeldWhy };

const HELD = new Set<unknown>(['typing', 'draft', 'unreadable', 'old-host']);

/** The comment route's answer (`delivery`, `held`) read back, shape-checked: anything else is null. Pure. */
export function outcomeFromWire(body: unknown): NoteOutcome {
  const b = (body ?? {}) as { delivery?: unknown; held?: unknown };
  if (b.delivery === 'held') return { delivery: 'held', held: HELD.has(b.held) ? (b.held as HeldWhy) : 'draft' };
  return { delivery: b.delivery === 'typed' || b.delivery === 'next-turn' ? b.delivery : null };
}

/** What a refused typing means for the note (core/pty/pty-pool.ts `TypeInResult`). Pure. */
export function outcomeOf(r: { typed: true } | { typed: false; why: TypeRefusal | 'old-host' }): NoteOutcome {
  if (r.typed) return { delivery: 'typed' };
  switch (r.why) {
    // Dirigent typed into it a moment ago: that turn's start (the prompt hook) or end (the Stop hook) carries this one.
    case 'dirigent':
      return { delivery: 'next-turn' };
    case 'gone':
      return { delivery: null };
    default:
      return { delivery: 'held', held: r.why };
  }
}

/**
 * When a note still waiting is looked at again, the `n`th time (0 first) since it started waiting this way: one left for
 * a turn's end in case that end never fires (an interrupt: no Stop hook) — 20 s, 90 s, then every 5 min; one held
 * because its prompt isn't free — soon (you may only have paused), then every 30 s. For as long as it waits: a draft
 * may sit for hours. Pure.
 */
export function recheckAfter(kind: 'next-turn' | 'held', n: number): number {
  const steps = kind === 'held' ? HELD_AFTER_MS : RECHECK_AFTER_MS;
  return steps[Math.min(n, steps.length - 1)];
}
export const RECHECK_AFTER_MS: readonly number[] = [20_000, 90_000, 300_000];
export const HELD_AFTER_MS: readonly number[] = [3_000, 5_000, 10_000, 10_000, 10_000, 30_000];
