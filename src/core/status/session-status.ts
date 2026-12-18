import { json, tx, withDb, type Db } from '../platform/db.js';
import type { ConversationEntry } from '../agents/types.js';

/**
 * Per-session agent status, driven by Claude Code's own hooks (installed by
 * `dirigent web`): UserPromptSubmit → working, Stop → idle (done, review me),
 * Notification with a permission/approval message → needs_input. Hooks are
 * the source of truth — no screen scraping — the approach Emdash uses.
 *
 * Stored one row per session in state.db (see persistence below).
 */

import type { AgentState } from './attention.js';
import type { PermissionRequest, SessionQuestion } from '../api-types.js';

export type { AgentState } from './attention.js';
export { attentionRank, compareAttention, needsAttention } from './attention.js';

export interface SessionStatus {
  state: AgentState;
  /** When the session entered `state` (ISO). */
  since: string;
  /** One line: the prompt while working, Claude's last message when idle,
   *  the permission request when it needs input. */
  summary?: string;
  /** False from the moment the session wants attention until the user looks
   *  at it (opens it in the dashboard, or answers it). */
  seen: boolean;
  updatedAt: string;
  /** State before the latest hook event (null for the first). Lets the
   *  server, which is only told "status changed", decide whether the
   *  transition deserves a notification. */
  prevState?: AgentState | null;
  /** While needs_input on a permission prompt: the tool call it is about
   *  (from the transcript), so the inbox can show it and answer it. */
  request?: PermissionRequest;
  /** While needs_input on a question menu (Claude's AskUserQuestion): what it asks, so it can be shown and answered. */
  questions?: SessionQuestion[];
  /** Its prompt is its coordinator's to answer (`childPromptsToCoordinator`): not in your Inbox, nor notified. */
  forCoordinator?: boolean;
  /** When the last turn ended (the Stop hook). `since` doesn't move on an
   *  idle → idle stop, and `updatedAt` moves on seen and on the idle nudge;
   *  this is what transcript activity is compared with (effectiveStatus). */
  turnEndedAt?: string;
  /** When work itself last stopped its Claude (idle sleep, `dirigent stop`, `markAgentStopped`): signs of a
   *  Claude from before then are that one's, and it's gone — not one open in another terminal. */
  stoppedAt?: string;
  /** A session a coordinator started said what it did (`dirigent report`) in this turn: its end is the coordinator's to
   *  look at, not yours — the turn ends seen, with no notification (status-routes checks this, not `seen`: a turn you
   *  interrupted ends seen too, and is notified). Kept until the next prompt starts a turn. */
  reportedAt?: string;
  /** Its last turn ended on an API error (Claude Code's StopFailure): the error's kind (`rate_limit`, …). Only on the row
   *  that stop wrote, and kept through what changes no turn (the idle nudge, its agent stopped or put to sleep): anything
   *  else — a prompt, a later turn's end, an answer — makes a row without it. A switch to another account reads it
   *  (`failedTurnToCarryOn`, account-switch.ts): that turn is told to continue on the new one. */
  failedTurn?: string;
}

export type { StatusEvent } from './status-event.js';
import type { StatusEvent } from './status-event.js';

/** Claude's Notification hook fires both for permission prompts and for the
 *  "waiting for your input" nudge after ~60 s idle; only the former means
 *  it's blocked on you. (Same regex Emdash settled on.) */
const NEEDS_INPUT_RE = /permission|approval|approve|needs your input|needs network access/i;

/** `notification_type`s that mean Claude waits on you (vs idle_prompt, auth_success). */
const WAITS_ON_YOU = new Set(['permission_prompt', 'elicitation_dialog']);

/** A finished turn whose message has a DECISION_MARKER line (attention.ts). */
const DECISION_RE = /^[\W_]*DECISION NEEDED\b[:\s-]*(.*)$/im;

/** Squash a prompt / message to one readable line. */
export function oneLine(text: string | undefined, max = 140): string | undefined {
  if (!text) return undefined;
  const line = text
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^[#>*\-\s]+/, '')
        .replace(/[`*_]/g, '')
        .trim(),
    )
    .find((l) => l.length > 0);
  if (!line) return undefined;
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
}

/** Pure transition. `prev` is null for a session never seen before. */
export function applyStatusEvent(prev: SessionStatus | null, event: StatusEvent, now: Date = new Date()): SessionStatus {
  const ts = now.toISOString();
  const enter = (state: AgentState, summary: string | undefined, seen: boolean): SessionStatus => ({
    state,
    since: prev?.state === state ? prev.since : ts,
    summary: summary ?? prev?.summary,
    seen,
    updatedAt: ts,
    // Lasts the turn (a permission prompt, its answer) and its end: a new prompt starts a turn without it.
    ...(prev?.reportedAt && event.kind !== 'prompt' ? { reportedAt: prev.reportedAt } : {}),
  });
  switch (event.kind) {
    case 'prompt':
      // The user just typed into it — by definition they've seen it.
      return enter('working', oneLine(event.prompt), true);
    case 'stop': {
      // A turn ended now: `since` is now even when no prompt hook marked it
      // working (a `!` command, a background task's result) — "finished 2m ago".
      const ask = event.lastMessage?.match(DECISION_RE);
      if (ask) {
        // A decision is the user's to make whoever it reported to.
        const { reportedAt: _reported, ...asking } = enter('needs_input', oneLine(ask[1]) ?? 'Claude needs a decision', false);
        return { ...asking, since: ts, turnEndedAt: ts };
      }
      // It reported to its coordinator this turn: the coordinator has its end; you're not asked to look.
      // Ended on an API error (StopFailure): which, for a switch to carry it on (`failedTurn`).
      return {
        ...enter('idle', oneLine(event.lastMessage), !!prev?.reportedAt),
        since: ts,
        turnEndedAt: ts,
        ...(event.failed ? { failedTurn: event.failed } : {}),
      };
    }
    case 'notification': {
      // Claude Code says what kind (`notification_type`): a permission prompt
      // or a question / dialog for you, or "idle at its prompt" (a minute
      // after it stopped). The message text is the fallback for older
      // versions: it missed "Claude needs your input" and the like.
      const blocks = event.type ? WAITS_ON_YOU.has(event.type) : !!event.message && NEEDS_INPUT_RE.test(event.message);
      const mine = (s: SessionStatus): SessionStatus => (event.forCoordinator ? { ...s, forCoordinator: true, seen: true } : s);
      // A question menu open — told when it opens, or found in its transcript when the "idle at its prompt" nudge
      // comes (that nudge used to read it as an interrupted turn: reported, a child's question sat an hour unseen).
      if (event.questions?.length) {
        return mine({ ...enter('needs_input', oneLine(event.questions[0].question), false), questions: event.questions });
      }
      if (event.type === 'idle_prompt' && prev && (prev.state === 'working' || prev.state === 'needs_input')) {
        // Waiting at its prompt with no Stop: the turn was interrupted (Esc,
        // a denied permission) — by you, so nothing to flag.
        return { ...enter('idle', prev.summary, true), turnEndedAt: ts };
      }
      if (blocks) {
        const next = enter('needs_input', oneLine(event.message), false);
        return mine(event.request ? { ...next, request: event.request } : next);
      }
      // The idle nudge: nothing new happened, don't re-flag it as unseen.
      if (prev) return { ...prev, updatedAt: ts };
      return enter('idle', undefined, false);
    }
    case 'continue':
      return enter('working', oneLine(event.what) ?? prev?.summary, prev?.seen ?? true);
    case 'answered': {
      if (event.answer === 'question')
        return enter('working', oneLine(`Answered: ${prev?.questions?.[0]?.question ?? 'its question'}`), true);
      // Allowed: the tool runs, the turn goes on. Denied: Claude stops and
      // waits for you to say what to do instead.
      const what = prev?.request ? `${prev.request.tool}: ${prev.request.detail}` : 'the request';
      return event.answer === 'allow'
        ? enter('working', oneLine(`Allowed ${what}`), true)
        : enter('idle', oneLine(`Denied ${what} — tell Claude what to do instead`), true);
    }
  }
}

/** A "working" status with no Claude activity for this long is treated as
 *  idle: the Claude died, was killed, or the Stop hook never fired. */
export const STALE_WORKING_MS = 15 * 60_000;

export interface EffectiveStatus extends SessionStatus {
  /** True when `state` was downgraded from a stale "working". */
  stale: boolean;
  /**
   * Its turn ended and its prompt is free, but something it started is still at it: a background agent (the state
   * reads working), or — `command` — a background command (a build, tests, a dev server: the state stays idle, so a
   * finished turn you haven't looked at still says so). What it is, when it says.
   */
  background?: { what: string | null; command?: boolean };
}

/** Transcript activity this long after a needs-input notification means
 *  the question was answered. */
export const ANSWERED_AFTER_MS = 3_000;

export function effectiveStatus(
  status: SessionStatus,
  lastActivityMs: number,
  now: number = Date.now(),
  /** The newest transcript entry that is a turn's work (yours or Claude's:
   *  `lastTurnEntryMs`), when the caller read it; 0 = unknown. */
  lastTurnEntryMs = 0,
): EffectiveStatus {
  const last = Math.max(lastActivityMs, Date.parse(status.updatedAt) || 0);
  if (status.state === 'working' && now - last > STALE_WORKING_MS) {
    return { ...status, state: 'idle', seen: true, stale: true };
  }
  // Approving a permission prompt fires no hook until the turn ends, so a
  // blocked session would look blocked while it's working again. Claude
  // writing its transcript after the question is the tell.
  // Answered in its terminal: Claude wrote a turn's message (a tool result,
  // its reply) after the question. Its own lines — the away summary a few
  // minutes after every turn, the last-prompt / cost lines on exit — are no
  // answer, so only turn entries count (`lastTurnEntryMs`, when the caller
  // read them; the bare transcript time otherwise). Quiet 15 min: idle.
  const since = Date.parse(status.since) || 0;
  const answeredAt = lastTurnEntryMs || lastActivityMs;
  if (status.state === 'needs_input' && answeredAt > since + ANSWERED_AFTER_MS) {
    if (now - answeredAt > STALE_WORKING_MS) return { ...status, state: 'idle', seen: true, stale: true };
    return { ...status, state: 'working', seen: true, stale: false };
  }
  // Some turns fire no prompt hook: a `!` shell command and Claude's turn on
  // its output, or any turn while work's hooks were being reinstalled (a work
  // web restart). The session read "idle" while it worked. A message in its
  // transcript after the last turn ended is the tell; quiet for 15 min, it
  // decays like a working status.
  if (status.state === 'idle' && lastTurnEntryMs > idleFrom(status) + ANSWERED_AFTER_MS && now - lastTurnEntryMs <= STALE_WORKING_MS) {
    return { ...status, state: 'working', seen: true, stale: false };
  }
  return { ...status, stale: false };
}

/**
 * Claude Code's own word on a running Claude (~/.claude/sessions/<pid>.json,
 * via SessionClaudes) over what the hooks recorded, when it is newer: the
 * hooks miss turns (a dirigent web restart, an interrupt, a Stop that handed
 * Claude more work), Claude Code's file doesn't. Busy → working, waiting →
 * needs input, idle → a working / needs-input record is over.
 *
 * And with nothing running for the session anywhere (`known`: the process
 * list was read; `hosted`: no PTY of ours either), it can't be working
 * or waiting: idle at once, not after 15 quiet minutes.
 */
export function withLiveClaude(
  status: EffectiveStatus,
  live: { state?: 'busy' | 'idle' | 'waiting' | 'shell'; stateAt?: number; waitingFor?: string } | null,
  opts: {
    known: boolean;
    hosted: boolean;
    /** A background agent its conversation started is still at it since its turn ended (asked only when it matters). */
    background?: () => { what: string | null } | null;
    /** The background commands its conversation has running, newest first, each in a line (asked only when it matters). */
    commands?: () => string[];
  },
): EffectiveStatus {
  const recorded = Date.parse(status.updatedAt) || 0;
  // Claude Code's `shell`: no turn, its prompt free, a background command it started still running (reported: two
  // sessions running tests in the background read Idle). Newer than a working / needs-input record, that turn is over.
  // The state stays idle — Done and "review" still work — and the icon says In background, with what runs.
  if (live?.state === 'shell') {
    const over = (live.stateAt ?? 0) > recorded && (status.state === 'working' || status.state === 'needs_input');
    const base: EffectiveStatus = over ? { ...status, state: 'idle', seen: true, stale: true } : status;
    if (base.state !== 'idle') return base;
    const names = opts.commands?.() ?? [];
    const what = names.length > 1 ? `${names[0]} and ${names.length - 1} more` : (names[0] ?? null);
    return { ...base, background: { what, command: true } };
  }
  if (live?.state && (live.stateAt ?? 0) > recorded) {
    if (live.state === 'busy' && status.state !== 'working') return { ...status, state: 'working', seen: true, stale: false };
    if (live.state === 'waiting' && status.state !== 'needs_input') {
      return {
        ...status,
        state: 'needs_input',
        seen: false,
        stale: false,
        summary: live.waitingFor ? `Waiting for you: ${live.waitingFor}` : 'Waiting for you',
      };
    }
    if (live.state === 'idle' && (status.state === 'working' || status.state === 'needs_input'))
      return { ...status, state: 'idle', seen: true, stale: true };
  }
  // Its turn ended, but Claude Code is still busy (said before that end, so older than the hook) and a background
  // agent it started has written since: the turn handed its work to that agent, which is still at it (reported:
  // "handing it to a background agent" read Idle). Its end comes back as a new turn, and Claude Code says idle then.
  if (live?.state === 'busy' && status.state === 'idle') {
    const work = opts.background?.();
    // Working, but not on a turn of yours: its prompt is free (the dashboard says "In background", what it is).
    if (work) return { ...status, state: 'working', seen: true, stale: false, background: { what: work.what } };
  }
  if (!live && opts.known && !opts.hosted && (status.state === 'working' || status.state === 'needs_input')) {
    return { ...status, state: 'idle', seen: true, stale: true };
  }
  return status;
}

/** When an idle session's last turn ended: the Stop hook's time, else (a row from before it was kept) `since`. */
export function idleFrom(status: SessionStatus): number {
  return Date.parse(status.turnEndedAt ?? '') || Date.parse(status.since) || 0;
}

/**
 * The newest entry that is a turn's work: your prompt or `!` command and its
 * output, the agent's message or tool call, a tool's result, a background
 * task's result. Not what the agent writes around a turn (durations, hook
 * summaries, away summaries, PR links, titles), slash commands, compaction
 * or meta lines (the agent's mapping marks those: `meta`, no `turn`). Pure;
 * 0 when there is none.
 */
export function lastTurnEntryMs(entries: readonly ConversationEntry[]): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.meta) continue;
    if (e.role === 'other' && !e.turn) continue;
    const ms = Date.parse(e.at);
    if (ms) return ms;
  }
  return 0;
}

// ---- persistence ----------------------------------------------------------

// One row per session in state.db's `session_status` (db.ts). Hooks for
// different sessions touch different rows; same-session updates are
// transactions, so two hooks racing can't lose an event.

function isStatus(x: unknown): x is SessionStatus {
  const s = x as SessionStatus | null;
  return !!s && typeof s === 'object' && typeof s.state === 'string' && typeof s.updatedAt === 'string';
}

function readRow(d: Db, sessionId: string): SessionStatus | null {
  const r = d.prepare('SELECT data FROM session_status WHERE session_id = ?').get(sessionId) as { data: string } | undefined;
  const s = r ? json.parse(r.data) : null;
  return isStatus(s) ? s : null;
}

export function readStatus(sessionId: string): SessionStatus | null {
  return withDb((d) => readRow(d, sessionId));
}

async function updateStatus(
  sessionId: string,
  fn: (prev: SessionStatus | null) => SessionStatus | null,
): Promise<{ prev: SessionStatus | null; next: SessionStatus | null }> {
  return tx((d) => {
    const prev = readRow(d, sessionId);
    const next = fn(prev);
    if (next) {
      d.prepare('INSERT OR REPLACE INTO session_status (session_id, data) VALUES (?, ?)').run(sessionId, JSON.stringify(next));
    }
    return { prev, next };
  });
}

/**
 * Apply a hook event and persist it, keeping the pre-event state in
 * `prevState` for the server's notification decision.
 */
export function recordStatusEvent(
  sessionId: string,
  event: StatusEvent,
  now: Date = new Date(),
): Promise<{ prev: SessionStatus | null; next: SessionStatus | null }> {
  return updateStatus(sessionId, (prev) => ({
    ...applyStatusEvent(prev, event, now),
    // A Stop ends a turn even when no prompt hook said one began (a `!`
    // command, a background task's result): as far as notifying goes, it
    // was working — so you hear that it finished.
    prevState: event.kind === 'stop' && prev?.state === 'idle' ? 'working' : (prev?.state ?? null),
  }));
}

/**
 * Its Claude is in the middle of a turn: working, or stopped mid-turn at a
 * dialog for you (a permission prompt, a question) — a needs-input state
 * entered after the last turn ended. A finished turn that asks you something
 * (DECISION NEEDED, recorded by the Stop) is not: its turn is over. Stopping
 * a Claude mid-turn cuts the turn off (a pending tool call is lost), so the
 * merged-work archive waits for this, and only this.
 */
export function turnInProgress(s: Pick<SessionStatus, 'state' | 'since' | 'turnEndedAt'> | null): boolean {
  if (!s) return false;
  if (s.state === 'working') return true;
  if (s.state !== 'needs_input') return false;
  const ended = s.turnEndedAt ? Date.parse(s.turnEndedAt) : NaN;
  return !(ended >= Date.parse(s.since));
}

/**
 * Work stopped the session's Claude itself (idle sleep, `dirigent stop`): the
 * Terminal tab's "running in another terminal" check (`claudeElsewhere`)
 * then ignores the turn that ended just before, and starts it again. A
 * session with no status yet has nothing that check could misread.
 */
export async function markAgentStopped(sessionId: string, now: Date = new Date()): Promise<void> {
  await updateStatus(sessionId, (prev) => (prev ? { ...prev, stoppedAt: now.toISOString() } : prev));
}

/**
 * Its agent exited (Claude Code's SessionEnd: you quit it, logged out, or it ended otherwise): a turn it was in, or
 * a question it was asking, is over — idle, and nothing for you to look at (you ended it). Recorded as stopped too, as
 * when work stops it. Before, a Claude quit mid-turn read "working" until its process was found gone, or for 15
 * minutes. Not for `/clear` or `/resume`: that Claude goes on (`agentEnded`).
 */
export async function markAgentEnded(sessionId: string, now: Date = new Date()): Promise<void> {
  const at = now.toISOString();
  await updateStatus(sessionId, (prev) => {
    if (!prev) return prev;
    const mid = prev.state === 'working' || prev.state === 'needs_input';
    return mid
      ? { ...prev, state: 'idle', since: at, seen: true, updatedAt: at, prevState: prev.state, request: undefined, stoppedAt: at }
      : { ...prev, stoppedAt: at };
  });
}

/** Whether a SessionEnd's `reason` means the agent is gone. `clear` and `resume` end a conversation, not the agent. Pure. */
export function agentEnded(reason: unknown): boolean {
  return reason !== 'clear' && reason !== 'resume';
}

/** A child session reported to its coordinator (`dirigent report`): the turn it is in ends seen (`reportedAt`). */
export async function markReported(sessionId: string, now: Date = new Date()): Promise<void> {
  await updateStatus(sessionId, (prev) => (prev ? { ...prev, reportedAt: now.toISOString() } : prev));
}

/** The user looked at it (opened it in the dashboard). */
export async function markSeen(sessionId: string): Promise<SessionStatus | null> {
  const { next } = await updateStatus(sessionId, (prev) =>
    prev && !prev.seen ? { ...prev, seen: true, updatedAt: new Date().toISOString() } : prev,
  );
  return next;
}

/**
 * Whether a status change deserves a desktop notification / status hook:
 * only on entering a state that wants the user — needs_input from anything
 * else, or idle out of a turn (a finished turn). Repeat events (a second
 * Stop, the 60 s idle nudge) stay silent.
 *
 * "Out of a turn" includes needs_input: approving a permission prompt fires
 * no hook, so a turn that paused for one is still stored as needs_input
 * when its Stop arrives — and that finish must notify like any other.
 */
export function notifyKindForTransition(
  prev: Pick<SessionStatus, 'state'> | null,
  next: Pick<SessionStatus, 'state'> | null,
): 'idle' | 'needs_input' | null {
  if (!next) return null;
  if (next.state === 'needs_input' && prev?.state !== 'needs_input') return 'needs_input';
  if (next.state === 'idle' && (prev?.state === 'working' || prev?.state === 'needs_input')) return 'idle';
  return null;
}
