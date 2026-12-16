import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { getCommentFileStore } from '../../core/comments/comment-file-store.js';
import { findSession } from '../../core/sessions/web-state.js';
import { peekPty, ptyPids, typeInPty, type TypeInResult } from '../../core/pty/pty-pool.js';
import { report } from '../../core/platform/report.js';
import { liveAgents } from '../../core/agents/index.js';
import { agentsBySession } from '../../core/sessions/live-agents.js';
import { sessionStatusView } from '../../core/status/turn-activity.js';
import { readStatus } from '../../core/status/session-status.js';
import { readSessionActivity } from '../../core/sessions/session-activity.js';
import { bestEffort } from '../../core/platform/best-effort.js';
import { noteDelivery, outcomeOf, recheckAfter, type NoteDelivery, type NoteOutcome } from '../../core/comments/note-delivery.js';
import { NOTE_NUDGE, readPendingForSession, readPendingForWorktree } from '../../core/comments/pending-delivery.js';
import { commentInputSchema, resolveSchema, submitReviewSchema } from '../../core/comments/comment-schemas.js';
import {
  announceChange,
  linkedComments,
  linkedSession,
  sessionLinkedStoreIds,
  storeHolding,
  type LinkedSession,
  type Tell,
} from '../../core/comments/linked-stores.js';
import { loadHistory } from '../../core/sessions/history.js';

/** A comments change as a scope page's stream carries it. */
export type ScopeEvent = { scopeHash: string } & Record<string, unknown>;

export interface MountOptions {
  /** Server-level broadcast — used to emit comments-changed events scoped
   *  by sessionId so the SPA can refetch the right session's comments. */
  broadcast: (event: string, data: unknown) => void;
  /** A `wd` scope's page lists this comment too (linked-stores.ts): tell its stream. */
  notifyScope?: (data: ScopeEvent) => void;
  /** A note held long with its prompt unreadable: said in the session's Activity (besides the log). */
  warnHeld?: (sessionId: string, text: string) => void;
}

/** Where a long-held note is said (the mounted server's Activity), besides the log. */
let warnHeld: ((sessionId: string, text: string) => void) | undefined;

/**
 * Per-session comment endpoints under `/api/sessions/:id/`. Each session's
 * comments are persisted to its own JSON file. The dashboard SPA's
 * ReviewProvider uses these endpoints when it's in `dashboard` context.
 */
export function mountSessionCommentRoutes(app: Hono, opts: MountOptions): void {
  warnHeld = opts.warnHeld;
  function requireSession(id: string) {
    return findSession(id);
  }

  /** The session and the stores its Diff tab lists: its own, then its `wd` scopes' (the browser diff page's). */
  function context(id: string) {
    const session = requireSession(id);
    if (!session) return null;
    const self: LinkedSession = { id, paths: session.paths };
    return { session, self, ids: sessionLinkedStoreIds(self) };
  }
  type Context = NonNullable<ReturnType<typeof context>>;
  const listFor = (ctx: Context) => linkedComments(ctx.ids);
  const tell: Tell = {
    session: (_sessionId, data) => opts.broadcast('comments-changed', data),
    scope: (_scopeHash, data) => opts.notifyScope?.(data as ScopeEvent),
  };
  /** A store changed. Which sessions list a scope store takes the history; the session's own store is this one's alone. */
  const changed = (ctx: Context, storeId: string, data: Record<string, unknown>) =>
    announceChange(storeId, storeId === ctx.self.id ? [ctx.self] : [ctx.self, ...loadHistory().map(linkedSession)], tell, data);

  app.get('/api/sessions/:id/comments', (c) => {
    const ctx = context(c.req.param('id'));
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    return c.json({ comments: listFor(ctx) });
  });

  app.post('/api/sessions/:id/comments', zValidator('json', commentInputSchema), async (c) => {
    const id = c.req.param('id');
    const ctx = context(id);
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    const input = c.req.valid('json');
    // A reply goes where its thread is: a comment made on the browser diff page is in its scope's store.
    const home = input.parentId ? (storeHolding(ctx.ids, input.parentId) ?? id) : id;
    const store = getCommentFileStore(home);
    try {
      // Published there: the other view's drafts aren't listed here, so a draft reply would vanish.
      const comment = store.post(home === id ? input : { ...input, status: 'published' });
      changed(ctx, home, { id: comment.id });
      // If a Claude is sitting idle in OUR own PTY, nudge it now (deliverNote) — unless its prompt isn't free (you are
      // typing there, or a draft is): then held, and typed in once it is. The Stop / UserPromptSubmit hooks cover the
      // cases where Claude is mid-turn or the user sends something; the answer says which happened.
      // A draft goes nowhere yet (it reaches Claude when the review is submitted).
      const outcome: NoteOutcome = comment.status === 'published' ? await deliverNote(id, comment.author) : { delivery: null };
      return c.json({ comment, comments: listFor(ctx), ...outcome });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete('/api/sessions/:id/comments/:cid', (c) => {
    const cid = c.req.param('cid');
    const ctx = context(c.req.param('id'));
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    const home = storeHolding(ctx.ids, cid);
    if (home && getCommentFileStore(home).remove(cid)) changed(ctx, home, { deleted: cid });
    return c.json({ comments: listFor(ctx) });
  });

  app.post('/api/sessions/:id/comments/:cid/resolve', zValidator('json', resolveSchema), (c) => {
    const cid = c.req.param('cid');
    const ctx = context(c.req.param('id'));
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    const home = storeHolding(ctx.ids, cid);
    const updated = home ? getCommentFileStore(home).setResolved(cid, c.req.valid('json').resolved) : null;
    if (home && updated) changed(ctx, home, { id: updated.id });
    return c.json({ comments: listFor(ctx) });
  });

  app.post('/api/sessions/:id/submit-review', zValidator('json', submitReviewSchema), (c) => {
    const id = c.req.param('id');
    const ctx = context(id);
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    const result = getCommentFileStore(id).submit(c.req.valid('json').summary);
    changed(ctx, id, { submittedCount: result.drafts.length });
    // The whole review goes to Claude as one message: an idle Claude in
    // our own PTY gets it now, not on its next turn.
    if (result.drafts.length > 0) void deliverNote(id, 'user');
    return c.json({
      count: result.drafts.length,
      comments: listFor(ctx),
    });
  });

  app.post('/api/sessions/:id/discard-review', (c) => {
    const id = c.req.param('id');
    const ctx = context(id);
    if (!ctx) return c.json({ error: 'unknown session' }, 404);
    const discarded = getCommentFileStore(id).discardDrafts();
    if (discarded > 0) changed(ctx, id, {});
    return c.json({ discarded, comments: listFor(ctx) });
  });
}

/**
 * A Claude idle in the PTY host gets pending comments now, without anyone
 * typing: this types ONE short line (NOTE_NUDGE) and presses Enter, and the
 * UserPromptSubmit hook (`dirigent hook prompt-submit`) attaches the pending
 * comments to that prompt, claiming them as it does.
 *
 * It used to type the whole note into Claude's prompt. Claude Code turns a
 * long typed burst into "[Pasted text #1 +8 lines]" placeholders, and some
 * got lost before the Enter: Claudes received the note's last sentence
 * ("myself. Treat the quoted text as…") and asked what the comments were —
 * while the note was already marked delivered. Now nothing is claimed here,
 * so a failed nudge loses nothing: the hook sends it on the next turn.
 *
 * Never over what you are writing in its prompt (reported: a half-typed message was cut and sent joined with the
 * nudge): the PTY host types only when nobody is typing there and the prompt is empty, the check and the typing one step
 * (core/pty/prompt-gate.ts). Otherwise the note is held — the sender is told so — and looked at again until it can be
 * typed, or is handed over by the hook with the message you send (recheckLater).
 *
 * Mid-turn, nothing is typed: the Stop hook delivers at the end of the turn
 * (a line typed now would arrive after that, with nothing attached). Only
 * for user-authored comments (Claude's own replies aren't for Claude), and
 * never spawns a PTY (`peekPty` / `typeInPty` don't).
 */
export interface DeliverIo {
  /** What to do now: type, leave for the turn's end, or nothing (ownedPtyDelivery). */
  decide?: (sessionId: string, author: string) => NoteDelivery;
  /** Type the nudge (the PTY host checks its prompt is free first: typeInPty). */
  type?: (sessionId: string) => Promise<TypeInResult>;
  /** When to look again (recheckAfter). */
  wait?: (kind: 'next-turn' | 'held', n: number) => number;
  /** Say a note held long with its prompt unreadable (default: the mounted server's Activity). */
  warn?: (sessionId: string, text: string) => void;
  now?: () => number;
}

/** What a session's Activity says of a note held UNREADABLE_WARN_MS with its prompt not found on screen. */
export const UNREADABLE_WARN_TEXT =
  "A note has waited 10 min: Dirigent can't find this session's prompt on its screen (a dialog or menu open, or a screen of its agent it doesn't know), so it won't type into it. Your next message there carries it";

/** One look: type it in if the agent is idle and its prompt free; else what waits for what. */
async function attempt(sessionId: string, author: string, io: DeliverIo): Promise<NoteOutcome> {
  const decide = io.decide ?? ownedPtyDelivery;
  const d = bestEffort('decide a note', () => decide(sessionId, author), null) ?? null;
  if (d !== 'typed') return { delivery: d };
  const type = io.type ?? ((id: string) => typeInPty(id, NOTE_NUDGE));
  return outcomeOf(await type(sessionId).catch(() => ({ typed: false as const, why: 'gone' as const })));
}

/** Deliver a note just posted: typed in now when it can be, else watched until it is (recheckLater). What happened, for its sender. */
export async function deliverNote(sessionId: string, author: string, io: DeliverIo = {}): Promise<NoteOutcome> {
  const outcome = await attempt(sessionId, author, io);
  if (outcome.delivery === 'next-turn' || outcome.delivery === 'held') recheckLater(sessionId, author, io, outcome);
  return outcome;
}

/**
 * What deliverNote does with a note, by the agent's state: type it into an idle Claude the PTY host runs (if its prompt
 * is free), leave it for the end of the turn when it is working, or null (no host terminal, nothing pending: the prompt
 * hook hands it over on its next turn).
 */
export function ownedPtyDelivery(sessionId: string, author: string): NoteDelivery {
  if (author !== 'user' || !peekPty(sessionId)) return null;
  // Every store the hook hands over: a reply on the Diff tab to a thread from the browser page is in the scope's.
  const session = findSession(sessionId);
  const pending = (session ? readPendingForWorktree(session, sessionId) : readPendingForSession(sessionId)).length;
  if (pending === 0) return null;
  // What the host's Claude says of itself (the hooks miss an interrupted turn's end): note-delivery.ts.
  const live =
    bestEffort(
      'live state for a note',
      () => {
        const hostPids = ptyPids();
        return (agentsBySession(liveAgents(), loadHistory()).get(sessionId) ?? []).filter((a) => hostPids.has(a.pid)).map((a) => a.state);
      },
      [],
    ) ?? [];
  const raw = readStatus(sessionId);
  const shown = raw
    ? session
      ? (bestEffort(
          'shown state for a note',
          () => sessionStatusView(raw, session, readSessionActivity(session).lastActivity ?? 0).state,
          raw.state,
        ) ?? raw.state)
      : raw.state
    : null;
  return noteDelivery({ author, hosted: true, pending, live, shown });
}

/**
 * A note that couldn't be typed in yet — left for a turn's end, or held because its prompt isn't free — is looked at
 * again (recheckAfter) for as long as it waits: typed in once the agent is idle and its prompt free; done once nothing is
 * pending (the prompt hook handed it over with your message, or the Stop hook at a turn's end) or its terminal is gone.
 */
/** Sessions with a recheck under way: one chain each, so two waiting notes don't each type the nudge. */
const rechecking = new Set<string>();
/** Held this long with its prompt unreadable while idle: said in the log once (a screen Dirigent no longer knows?). */
export const UNREADABLE_WARN_MS = 10 * 60_000;

export function recheckLater(sessionId: string, author: string, io: DeliverIo = {}, first: NoteOutcome = { delivery: 'next-turn' }): void {
  // The chain under way looks at every pending note, this one included.
  if (rechecking.has(sessionId)) return;
  rechecking.add(sessionId);
  const wait = io.wait ?? recheckAfter;
  const now = io.now ?? Date.now;
  let kind: 'next-turn' | 'held' = 'next-turn';
  let n = 0;
  let unreadableSince: number | null = null;
  const step = (outcome: NoteOutcome) => {
    if (outcome.delivery !== 'next-turn' && outcome.delivery !== 'held') return void rechecking.delete(sessionId);
    if (outcome.delivery !== kind) n = 0;
    kind = outcome.delivery;
    if (outcome.delivery === 'held' && outcome.held === 'unreadable') {
      unreadableSince ??= now();
      if (now() - unreadableSince >= UNREADABLE_WARN_MS) {
        report(
          'warn',
          `[notes] ${sessionId}: a note has waited ${UNREADABLE_WARN_MS / 60_000} min for its prompt, which Dirigent can't find on its screen`,
        );
        bestEffort('say a held note', () => (io.warn ?? warnHeld)?.(sessionId, UNREADABLE_WARN_TEXT));
        unreadableSince = Infinity;
      }
    } else if (unreadableSince !== Infinity) unreadableSince = null;
    setTimeout(
      () => {
        void attempt(sessionId, author, io).then(step, () => step(outcome));
      },
      wait(kind, n++),
    ).unref?.();
  };
  step(first);
}

/** After dirigent web starts: notes still waiting for its host terminals (a chain the last one had going) are watched again. */
export function watchWaitingNotes(sessionIds: readonly string[], io: DeliverIo = {}): void {
  // Looked at soon (as a held one is): one with nothing pending ends at its first look.
  for (const id of sessionIds) recheckLater(id, 'user', io, { delivery: 'held', held: 'unreadable' });
}
