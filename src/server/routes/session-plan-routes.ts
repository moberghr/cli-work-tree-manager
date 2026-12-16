import { randomBytes } from 'node:crypto';
import type { NoteOutcome } from '../../core/comments/note-delivery.js';
import type { Context, Hono } from 'hono';
import type { NotifyEvent } from '../../core/api-types.js';
import { criticPrompt, parseDoubts } from '../../core/plan/plan-critic.js';
import { elementIds } from '../../core/plan/plan-elements.js';
import { planModeFor } from '../../core/plan/plan-mode.js';
import { currentRevision } from '../../core/plan/plan-record.js';
import {
  parseActBody,
  parseAnswerBody,
  parseChangedBody,
  parseCommentBody,
  parseExportFormat,
  parsePlanModeBody,
  parseResolveBody,
  parseRevisionNumber,
  planExport,
  staleRevision,
} from '../../core/plan/plan-requests.js';
import { planResult, type ChangedFile } from '../../core/plan/plan-result.js';
import {
  addComment,
  addCriticDoubts,
  answerDecision,
  approve,
  emptyRecord,
  markSeen,
  requestChanges,
  resolveThread,
  setCritic,
  setMode,
  type PlanChange,
} from '../../core/plan/plan-state.js';
import { changePlan, planRows, readPlan, UNREADABLE_PLAN, UnreadablePlanError } from '../../core/plan/plan-store.js';
import type { Plan, PlanRecord, PlanWire, SessionPlanWire } from '../../core/plan/plan-types.js';
import { planRevisionWire, planWire, sessionPlanWire } from '../../core/plan/plan-wire.js';
import { bestEffort, logSwallowed } from '../../core/platform/best-effort.js';
import type { WorkConfig } from '../../core/platform/config.js';
import { sessionAliases } from '../../core/sessions/session-repos.js';
import type { WorktreeSession } from '../../core/sessions/session-types.js';
import { findSession } from '../../core/sessions/web-state.js';

/**
 * A session's plan before it builds (core/plan/, the Plan tab). Thin over the pure transitions (`plan-state.ts`), each
 * run in one transaction on the stored record (`changePlan`, §0.2); the bodies are read by `plan-requests.ts`:
 *
 *   GET  /api/sessions/:id/plan                  the mode and the plan as the page shows it (`planWire`)
 *   GET  /api/sessions/:id/plan/revision/:n      an earlier revision: {rev, at, plan, lint, elements}
 *   GET  /api/sessions/:id/plan/result           the plan against the session's changes (reads git), or {none: true}
 *   GET  /api/sessions/:id/plan/export           ?format=md|json: the current revision (md: with the answers)
 *   POST /api/sessions/:id/plan/changed          {kind: submit|reply|mode}: the CLI wrote the record; a submit is told
 *                                                to you and read by the critic
 *   POST /api/sessions/:id/plan/comment          {anchor?, body, parentId?}: your comment, or your reply in a thread
 *   POST /api/sessions/:id/plan/resolve          {id, resolved}
 *   POST /api/sessions/:id/plan/answer           {decision, option, note?}
 *   POST /api/sessions/:id/plan/request-changes  your unsent comments to the agent, in one note
 *   POST /api/sessions/:id/plan/approve          every decision answered: the agent may build it
 *   POST /api/sessions/:id/plan/mode             {mode: off|always|data-model|null}: the session's own
 *   POST /api/sessions/:id/plan/seen             you looked
 *   POST /api/sessions/:id/plan/critic           the critic reads the current revision again
 *
 * The GETs change nothing. Approve and Request changes are the user's (a POST, refused cross-site: §1.5): the note
 * goes to the agent first, and the record is written only once it went — and only if the plan is still what the note
 * was made of. They answer `delivered`: true only when the note was typed into its running agent now (`held` when it is
 * idle but its prompt holds your unsent text: typed in once that is sent or cleared), false when it
 * waits for the agent's next turn. The critic is a read-only run in the session's own folder (§1.7, injected); what it
 * says is data, fenced in the note that may carry it to the agent (`changesNote`). Each change: `session-plan-changed`
 * {sessionId} and `sessions-changed`. A plan record this work can't read (plan-store.ts) is said, never written over:
 * a GET answers 500 and a change 409, both with `UNREADABLE_PLAN`.
 */
export interface SessionPlanDeps {
  broadcast: (event: string, data: unknown) => void;
  /** Tell the session's agent (a published note, through its comments route): what happened to it (`NoteOutcome`). */
  tell: (sessionId: string, body: string) => Promise<NoteOutcome>;
  /** Raise a notification, by where you are looking (as every one). */
  notify: (event: NotifyEvent, sessionName: string) => void;
  config: () => WorkConfig | null | undefined;
  /** What the session changed against its base, with the lines each file adds (`changedFiles`, plan-result.ts). May throw. */
  changes: (session: WorktreeSession) => ChangedFile[];
  /** The agent has a read-only run at all (without it the critic is `off`, said why). */
  criticAvailable: () => boolean;
  /** The critic's run in the session's folder: its answer, why it can't run (`unavailable`), or what went wrong. */
  critic: (session: WorktreeSession, prompt: string) => Promise<CriticRun>;
  now?: () => Date;
  /** A new thread id (tests); default `t` + 6 hex digits. */
  newId?: () => string;
}

export type CriticRun = { answer: string } | { unavailable: string } | { error: string };

const INTERRUPTED = 'Interrupted: dirigent web stopped while it read the plan. Run it again.';

const unchanged = (why: string): PlanChange => ({ ok: false, error: why });

/**
 * At start: a critic the record says is running was lost with the dirigent web that ran it — said failed, so the tab
 * offers to run it again (none is started here). Returns how many.
 */
export function failInterruptedCritics(): number {
  let n = 0;
  for (const { sessionId, record } of planRows()) {
    if (record.critic?.status !== 'running') continue;
    const r = changePlan(sessionId, (cur) =>
      cur.critic?.status === 'running'
        ? setCritic(cur, { rev: cur.critic.rev, status: 'failed', error: INTERRUPTED })
        : unchanged('moved on'),
    );
    if (r.ok) n++;
  }
  return n;
}

/** Critics started at once by `startPendingCritics`. */
const CRITICS_AT_START = 3;

/** A request's JSON body; `{}` when it has none or it isn't JSON (the parsers say what was expected). */
const bodyOf = (c: Context): Promise<unknown> => c.req.json().catch(() => ({}));

export function mountSessionPlanRoutes(
  app: Hono,
  deps: SessionPlanDeps,
): { row: (sessionId: string) => SessionPlanWire | null; startPendingCritics: () => Promise<number> } {
  const now = () => (deps.now ? deps.now() : new Date());
  const newId = deps.newId ?? (() => `t${randomBytes(3).toString('hex')}`);
  /** An id generator that never repeats one the record has. */
  const idsFor = (record: PlanRecord) => {
    const taken = new Set(record.threads.map((t) => t.id));
    return () => {
      for (;;) {
        const id = newId();
        if (!taken.has(id)) {
          taken.add(id);
          return id;
        }
      }
    };
  };
  const changed = (sessionId: string) => {
    deps.broadcast('session-plan-changed', { sessionId });
    deps.broadcast('sessions-changed', { ts: Date.now() });
  };
  /** The session's record (an empty one when it has none), or null when this work can't read it (logged by the store). */
  const read = (sessionId: string): PlanRecord | null => {
    try {
      return readPlan(sessionId) ?? emptyRecord();
    } catch (err) {
      if (err instanceof UnreadablePlanError) return null;
      throw err;
    }
  };
  /** A record this work can't read: a GET can't show it (500), a change won't write over it (409). */
  const unreadable = (c: Context, status: 500 | 409) => c.json({ error: UNREADABLE_PLAN }, status);

  /** The mode that holds for the session (`planModeFor`). */
  const modeFor = (session: WorktreeSession, record: PlanRecord) => {
    const config = deps.config();
    return planModeFor(record, config, sessionAliases(session, config));
  };
  function modeOf(session: WorktreeSession, record: PlanRecord): PlanWire['mode'] {
    const m = modeFor(session, record);
    return { effective: m.mode, own: record.mode, source: m.source, label: m.label };
  }

  // ---- the critic ------------------------------------------------------------------------------------------------

  /** The revision each session's critic is reading now (one run at a time per session). */
  const running = new Map<string, number>();
  /** Sessions whose newer revision waits for the run on an older one to end. */
  const queued = new Set<string>();

  /** `run`: the critic's run, when one was started (it never rejects for the run's own failures). */
  type Started = { ok: true; critic: PlanRecord['critic']; run?: Promise<void> } | { ok: false; error: string };

  /** Set the critic for revision `rev`, only while that is still the current revision. */
  const setCriticFor = (sessionId: string, rev: number, critic: NonNullable<PlanRecord['critic']>) =>
    changePlan(sessionId, (r) => (currentRevision(r)?.n === rev ? setCritic(r, critic) : unchanged('a newer revision')));

  function startCritic(sessionId: string, session: WorktreeSession): Started {
    if (running.has(sessionId)) return { ok: false, error: 'The critic is reading this plan already.' };
    const record = read(sessionId);
    if (!record) return { ok: false, error: UNREADABLE_PLAN };
    const cur = currentRevision(record);
    if (!cur) return { ok: false, error: 'There is no plan for the critic to read.' };
    const rev = cur.n;
    let critic: NonNullable<PlanRecord['critic']>;
    if (deps.config()?.plan?.critic === false) critic = { rev, status: 'off' };
    else if (!deps.criticAvailable()) critic = { rev, status: 'off', error: 'The agent has no read-only run to read the plan with.' };
    else critic = { rev, status: 'running' };
    setCriticFor(sessionId, rev, critic);
    let run: Promise<void> | undefined;
    if (critic.status === 'running') {
      running.set(sessionId, rev);
      run = runCritic(sessionId, session, rev, cur.plan);
    }
    changed(sessionId);
    return { ok: true, critic, ...(run ? { run } : {}) };
  }

  async function runCritic(sessionId: string, session: WorktreeSession, rev: number, plan: Plan): Promise<void> {
    try {
      const run = await deps.critic(session, criticPrompt(plan));
      if ('answer' in run) {
        const parsed = parseDoubts(run.answer, elementIds(plan));
        const at = now().toISOString();
        if (parsed.ok) changePlan(sessionId, (r) => addCriticDoubts(r, rev, parsed.doubts, at, idsFor(r)));
        else setCriticFor(sessionId, rev, { rev, status: 'failed', error: `Its answer was not in the asked form. ${parsed.error}` });
      } else if ('unavailable' in run) setCriticFor(sessionId, rev, { rev, status: 'off', error: run.unavailable });
      else setCriticFor(sessionId, rev, { rev, status: 'failed', error: run.error });
    } catch (err) {
      logSwallowed('the plan critic', err);
      bestEffort('marking the plan critic failed', () =>
        setCriticFor(sessionId, rev, { rev, status: 'failed', error: 'The critic could not run.' }),
      );
    } finally {
      running.delete(sessionId);
      changed(sessionId);
      if (queued.delete(sessionId)) {
        const s = findSession(sessionId);
        if (s && !s.archivedAt) bestEffort('starting the plan critic again', () => startCritic(sessionId, s));
      }
    }
  }

  /**
   * At start: a plan submitted while no dirigent web ran was never read by the critic (the CLI's nudge went nowhere).
   * Start it for each live session whose plan waits in review and whose current revision's critic is unset — at most
   * `CRITICS_AT_START` at once, best effort. One the last dirigent web lost is `failed` for that revision by then
   * (`failInterruptedCritics`), so it is not run again here. Returns how many were started.
   */
  async function startPendingCritics(): Promise<number> {
    const waiting = planRows().filter(({ record }) => {
      const cur = currentRevision(record);
      return !!cur && record.status === 'review' && record.critic?.rev !== cur.n;
    });
    let started = 0;
    const next = async (): Promise<void> => {
      for (let item = waiting.shift(); item; item = waiting.shift()) {
        const { sessionId } = item;
        const s = findSession(sessionId);
        if (!s || s.archivedAt) continue;
        const r = bestEffort('starting the plan critic a stopped dirigent web missed', () => startCritic(sessionId, s));
        if (!r?.ok) continue;
        started++;
        if (r.run) await r.run;
      }
    };
    await Promise.all(Array.from({ length: CRITICS_AT_START }, next));
    return started;
  }

  // ---- the routes --------------------------------------------------------------------------------------------------

  app.get('/api/sessions/:id/plan', (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const record = read(id);
    if (!record) return unreadable(c, 500);
    return c.json(planWire(record, modeOf(session, record)) satisfies PlanWire);
  });

  app.get('/api/sessions/:id/plan/revision/:n', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const n = parseRevisionNumber(c.req.param('n'));
    if (!n.ok) return c.json({ error: n.error }, 400);
    const record = read(id);
    if (!record) return unreadable(c, 500);
    const wire = planRevisionWire(record, n.value);
    if (!wire) return c.json({ error: `The plan has no revision ${n.value} kept.` }, 404);
    return c.json(wire);
  });

  app.get('/api/sessions/:id/plan/result', (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const record = read(id);
    if (!record) return unreadable(c, 500);
    const plan = currentRevision(record)?.plan;
    if (!plan) return c.json({ none: true });
    if (session.archivedAt) return c.json({ error: 'It is archived: its changes are not on disk.' }, 409);
    let changes: ChangedFile[];
    try {
      changes = deps.changes(session);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
    return c.json(planResult(plan, changes, { patterns: modeFor(session, record).patterns }));
  });

  app.get('/api/sessions/:id/plan/export', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const format = parseExportFormat(c.req.query('format'));
    if (!format.ok) return c.json({ error: format.error }, 400);
    const record = read(id);
    if (!record) return unreadable(c, 500);
    const out = planExport(record, format.value);
    if (!out.ok) return c.json({ error: 'No plan submitted yet.' }, 404);
    if (out.format === 'json') return c.json(out.plan);
    return c.body(out.markdown, 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  });

  app.post('/api/sessions/:id/plan/changed', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const kind = parseChangedBody(await bodyOf(c));
    if (!kind.ok) return c.json({ error: kind.error }, 400);
    changed(id);
    if (kind.value !== 'submit' || session.archivedAt) return c.json({ ok: true });
    const record = read(id);
    if (!record) return unreadable(c, 409);
    const cur = currentRevision(record);
    const row = sessionPlanWire(record);
    if (cur && row && record.status === 'review' && !record.seen) {
      deps.notify(
        { sessionId: id, kind: 'plan', title: `${session.title || session.branch}: plan to review`, body: row.line },
        `${session.target} · ${session.branch}`,
      );
    }
    // The critic reads each revision once: a newer one waits for the run on an older one to end.
    if (cur && record.critic?.rev !== cur.n) {
      const reading = running.get(id);
      if (reading === undefined) bestEffort('starting the plan critic', () => startCritic(id, session));
      else if (reading !== cur.n) queued.add(id);
    }
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/plan/comment', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const input = parseCommentBody(await bodyOf(c));
    if (!input.ok) return c.json({ error: input.error }, 400);
    const at = now().toISOString();
    const r = changePlan(id, (record) => addComment(record, input.value, 'user', at, idsFor(record)()));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, thread: r.thread });
  });

  app.post('/api/sessions/:id/plan/resolve', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const body = parseResolveBody(await bodyOf(c));
    if (!body.ok) return c.json({ error: body.error }, 400);
    const { id: thread, resolved } = body.value;
    const r = changePlan(id, (record) => resolveThread(record, thread, resolved));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/plan/answer', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const input = parseAnswerBody(await bodyOf(c));
    if (!input.ok) return c.json({ error: input.error }, 400);
    const r = changePlan(id, (record) => answerDecision(record, input.value));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true });
  });

  /** Sessions whose note is on its way to the agent: one hand-over at a time, so the agent never gets two. */
  const handing = new Set<string>();

  /**
   * Approve / Request changes: the transition gives the note; the note goes to the agent; then the record is written
   * — by the same transition on the record as it is now, only if it gives the same note (nothing the note was made
   * of changed while it went). Never a transaction across the await.
   */
  async function handOver(c: Context, act: 'approve' | 'request-changes') {
    const id = c.req.param('id') ?? '';
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    if (session.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    if (handing.has(id)) return c.json({ error: 'A note on this plan is on its way to the agent already.' }, 409);
    const transition = (record: PlanRecord, at: string): PlanChange<{ note: string; sent?: string[] }> =>
      act === 'approve' ? approve(record, at) : requestChanges(record, at);
    // The revision the user read: the act is on that one, never on one the agent handed in meanwhile.
    const asked = parseActBody(await bodyOf(c));
    if (!asked.ok) return c.json({ error: asked.error }, 400);
    const before = read(id);
    if (!before) return unreadable(c, 409);
    const rev = currentRevision(before)?.n ?? 0;
    const stale = staleRevision(asked.value, rev);
    if (stale) return c.json({ error: stale }, 409);
    const at = now().toISOString();
    const planned = transition(before, at);
    if (!planned.ok) return c.json({ error: planned.error }, 409);
    handing.add(id);
    try {
      let outcome: NoteOutcome;
      try {
        outcome = await deps.tell(id, planned.note);
      } catch (err) {
        return c.json({ error: `The note did not reach the agent, and the plan is as it was: ${(err as Error).message}` }, 502);
      }
      const written = changePlan(id, (record) => {
        if (currentRevision(record)?.n !== rev || record.status !== before.status)
          return unchanged('The note reached the agent, but the plan changed meanwhile and was not marked: look at it again.');
        const again = transition(record, at);
        return again.ok && again.note === planned.note
          ? again
          : unchanged('The note reached the agent, but the plan changed meanwhile and was not marked: look at it again.');
      });
      if (!written.ok) return c.json({ error: written.error }, 409);
      changed(id);
      // `delivered`: typed into it now; `held`: it is idle but its prompt isn't free (typed in once it is).
      const delivered = outcome.delivery === 'typed';
      const held = outcome.delivery === 'held' ? { held: outcome.held } : {};
      return c.json(
        act === 'approve' ? { ok: true, rev, delivered, ...held } : { ok: true, rev, sent: planned.sent?.length ?? 0, delivered, ...held },
      );
    } finally {
      handing.delete(id);
    }
  }

  app.post('/api/sessions/:id/plan/request-changes', (c) => handOver(c, 'request-changes'));
  app.post('/api/sessions/:id/plan/approve', (c) => handOver(c, 'approve'));

  app.post('/api/sessions/:id/plan/mode', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const mode = parsePlanModeBody(await bodyOf(c));
    if (!mode.ok) return c.json({ error: mode.error }, 400);
    const r = changePlan(id, (record) => setMode(record, mode.value));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, mode: modeOf(session, r.record) });
  });

  app.post('/api/sessions/:id/plan/seen', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const r = changePlan(id, (record) => (record.seen ? unchanged('seen already') : markSeen(record)));
    if (r.ok) changed(id);
    else if (r.error === UNREADABLE_PLAN) return unreadable(c, 409);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/plan/critic', (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    if (session.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    const r = startCritic(id, session);
    return r.ok ? c.json({ ok: true, critic: r.critic }) : c.json({ error: r.error }, 409);
  });

  return {
    row: (sessionId) =>
      bestEffort(
        "reading a session's plan",
        () => {
          // An unreadable record (null here) is logged by the store, once: no row for it.
          const record = read(sessionId);
          return (record && sessionPlanWire(record)) ?? null;
        },
        null,
      ) ?? null,
    startPendingCritics,
  };
}
