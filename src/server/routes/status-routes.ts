import path from 'node:path';
import { snoozeActive } from '../../core/rail/snooze.js';
import { cleanStageRef } from '../../core/pr/pr-stage.js';
import { createSeenStores } from '../../core/pr/pr-watch-store.js';
import { stageSeenKey } from '../../core/sessions/session-wire.js';
import { clearSnooze, cleanSnoozeRequest, readSnooze, requestSnooze } from '../../core/rail/snooze-store.js';
import type { Hono } from 'hono';
import { loadConfig } from '../../core/platform/config.js';
import { findSessionForCwd } from '../../core/comments/pending-delivery.js';
import { sessionIdFor, findSession } from '../../core/sessions/web-state.js';
import { markSeen, notifyKindForTransition, readStatus, recordStatusEvent } from '../../core/status/session-status.js';
import { agentOf } from '../../core/agents/index.js';
import { answerInPty } from '../../core/pty/pty-pool.js';
import type { AnswerOutcome, AnswerRefusal, AnswerSpec } from '../../core/pty/answer-keys.js';
import { notifyDesktop } from '../../core/status/notifier.js';
import { runStatusHooks } from '../../core/status/status-hooks.js';
import { createPresence, type Presence } from '../presence.js';
import type { AnswerRequest, NotifyEvent, PresenceReport, SessionQuestion } from '../../core/api-types.js';
import { checkAnswers } from '../../core/sessions/session-control.js';

export interface StatusRoutesOptions {
  broadcast: (event: string, data: unknown) => void;
  /** A session's Claude changed state (usually: a turn ended, files moved). */
  onStatusChanged?: (sessionId: string) => void;
  /** Who's watching (tests inject one with a fake clock). */
  presence?: Presence;
  /** The dev server: each tab's presence also goes to the real dirigent web, which alone notifies (devPresence). */
  forwardPresence?: (body: Partial<PresenceReport>) => void;
  /** Answer in the session's PTY: the screen checked and the keys typed as one step (answerInPty; tests inject a fake). */
  pty?: { answer: (sessionId: string, spec: AnswerSpec) => Promise<AnswerOutcome> };
}

/** Why an answer was not typed, in words for the inbox. */
const MENU_REFUSALS = {
  'no-menu': 'The question is no longer on screen — it was answered already.',
  'other-menu': 'The menu on screen is another question now, or was partly answered in its terminal. Look again before answering.',
  'multi-select': 'A question there takes several options: answer it in its terminal.',
  draft:
    'Its terminal holds a message you haven’t sent, and Enter there would send that instead. Send or clear it in its terminal, then answer.',
} as const;

const sameQuestions = (a: unknown, b: SessionQuestion[]) => JSON.stringify(a) === JSON.stringify(b);
/** Between the keys of a menu's answer: it redraws after each (measured: an answer typed at once lost keys). */
export const MENU_KEY_GAP_MS = 300;

const DIALOG_REFUSALS = {
  'no-dialog': 'The permission prompt is no longer on screen — it was answered already.',
  'other-request': 'The prompt on screen is about something else now. Look again before answering.',
  'not-default': '"Yes" is not the highlighted choice on screen (someone moved it in the terminal). Answer it there.',
  draft:
    'Its terminal holds a message you haven’t sent, and Enter there would send that instead. Send or clear it in its terminal, then answer.',
} as const;

/** Why the PTY host didn't answer, whatever the screen showed. */
const GATE_REFUSALS = {
  typing: 'You are typing in its terminal right now: answer it there, or try again once you stop.',
  dirigent: 'Dirigent is typing into its terminal right now: try again in a moment.',
  gone: 'Its agent is not running in the PTY host (or its terminal just ended), so it can only be answered in its own terminal.',
  'old-host':
    'Its terminal is open somewhere, and the PTY host is from before Dirigent could answer without racing your typing there: answer it in its terminal, or run `dirigent pty-host --restart` (sessions carry on).',
} as const;

/** The words for a refused answer: what the screen showed (the menu's or the dialog's), or the gate's. */
function refusalText(why: AnswerRefusal, screen: Record<string, string>, agentName: string): string {
  if (why in screen) return screen[why];
  if (why in GATE_REFUSALS) return GATE_REFUSALS[why as keyof typeof GATE_REFUSALS];
  return `Dirigent can't answer ${agentName} from here: answer it in its terminal.`;
}

/**
 * Attention inbox routes.
 *
 *   POST /api/status-changed      {cwd} — nudge from `dirigent hook status-*`
 *                                  after it recorded a Claude hook event
 *   POST /api/sessions/:id/seen   — the user opened the session
 *   POST /api/presence            — a dashboard tab reports what it shows
 *   POST /api/sessions/:id/answer — Allow / Deny a permission prompt
 *
 * Notifications go where the user will see them, and only when they're
 * not already looking: nothing if a focused tab shows that session; a
 * click-to-jump browser notification (SSE `notify`) if a dashboard tab can
 * raise one; the desktop toast only when no dashboard can.
 *
 * Status itself lives in ~/.work/status/ (written by the hook process), so a
 * missed nudge only delays the dashboard until its next refresh.
 */
export function mountStatusRoutes(app: Hono, opts: StatusRoutesOptions): { notify: (event: NotifyEvent, sessionName: string) => void } {
  // Guards against a nudge replayed for the same write (e.g. two hooks
  // racing) notifying twice: remember the last status write we acted on.
  const lastNotified = new Map<string, string>();
  const presence = opts.presence ?? createPresence();
  /** Where a notification goes follows presence: nothing for a tab looking at it, the browser's, else the desktop's. */
  const notify = (event: NotifyEvent, sessionName: string) => {
    const route = presence.route(event.sessionId);
    if (route !== 'none') opts.broadcast('notify', event);
    if (route === 'os') notifyDesktop(sessionName, event.kind, { enabled: loadConfig()?.notifications === true });
  };

  app.post('/api/status-changed', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { cwd?: unknown };
    if (typeof body.cwd !== 'string') return c.json({ error: 'cwd required' }, 400);
    const session = findSessionForCwd(body.cwd);
    if (!session) return c.json({ ok: true, matched: false });
    const id = sessionIdFor(session);
    // The windows first: nothing else here may hold a status back.
    opts.broadcast('sessions-changed', { ts: Date.now() });
    const status = readStatus(id);
    if (status && lastNotified.get(id) !== status.updatedAt) {
      lastNotified.set(id, status.updatedAt);
      const kind = notifyKindForTransition(status.prevState ? { state: status.prevState } : null, status);
      if (kind) {
        const config = loadConfig();
        const launchDir = session.isGroup && session.paths[0] ? path.dirname(session.paths[0]) : (session.paths[0] ?? body.cwd);
        const name = `${session.target} · ${session.branch}`;
        // Snoozed for a while: no notification until then ("until it
        // changes" has just ended — this is the change).
        const snooze = readSnooze(id);
        // A child's turn that ended after it reported to its coordinator (`reportedAt`): the coordinator's, not yours.
        const reported = kind === 'idle' && !!status.reportedAt;
        // A prompt its coordinator answers for you (`childPromptsToCoordinator`): the coordinator was told, not you.
        const coordinators = kind === 'needs_input' && status.forCoordinator === true;
        const route =
          reported || coordinators || (snooze?.until && snoozeActive(snooze, { attention: status })) ? 'none' : presence.route(id);
        if (route !== 'none') {
          const event: NotifyEvent = {
            sessionId: id,
            kind,
            title: `${kind === 'needs_input' ? 'Needs your input' : 'Finished'} — ${name}`,
            body: status.summary,
          };
          opts.broadcast('notify', event);
        }
        if (route === 'os') notifyDesktop(name, kind, { enabled: config?.notifications === true });
        // The user's own hooks are theirs to filter — they always run.
        runStatusHooks(kind, launchDir, name, config?.statusHooks);
      }
    }
    // Bookkeeping (diff stats, the session's scope, its conversation copy)
    // after the reply: the hook that nudged us is waiting on it.
    setImmediate(() => opts.onStatusChanged?.(id));
    return c.json({ ok: true, matched: true, sessionId: id });
  });

  // Snooze: out of the Inbox for a while, or until its status changes (snooze.ts).
  app.post('/api/sessions/:id/snooze', async (c) => {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => null)) as { openReviewThreads?: unknown; prStage?: unknown } | null;
    const req = cleanSnoozeRequest(body);
    if (!req) return c.json({ error: "for: '2h', 'tomorrow' or 'change', or until: a time" }, 400);
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    // "Until it changes" compares against what the dashboard shows now (review threads and the PR stage come from the PR watch).
    const threads = typeof body?.openReviewThreads === 'number' ? body.openReviewThreads : 0;
    const r = requestSnooze(id, req, { openReviewThreads: threads, prStage: cleanStageRef(body?.prStage) });
    if (!r.ok) return c.json({ error: r.error }, 400);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ ok: true, snooze: r.snooze });
  });
  app.delete('/api/sessions/:id/snooze', (c) => {
    clearSnooze(c.req.param('id'));
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ ok: true });
  });

  app.post('/api/presence', async (c) => {
    // sendBeacon (tab closing) posts text/plain — parse the body either way.
    const body = (await c.req.json().catch(() => null)) as Partial<PresenceReport> | null;
    if (!body || typeof body.clientId !== 'string' || !body.clientId) return c.json({ error: 'clientId required' }, 400);
    if (body.gone) presence.drop(body.clientId);
    else
      presence.report({
        clientId: body.clientId,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        visible: body.visible === true,
        focused: body.focused === true,
        canNotify: body.canNotify === true,
      });
    opts.forwardPresence?.(body);
    return c.json({ ok: true });
  });

  const pty = opts.pty ?? { answer: answerInPty };

  // Answering types into Claude's terminal, so it only happens when the
  // screen shows exactly the prompt the user was shown, with Yes
  // highlighted: Enter then means "Yes", Esc means "No". Anything else is
  // refused with the reason, and the user answers in the terminal.
  app.post('/api/sessions/:id/answer', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    // A question menu: answered by its keys, step by step, once the screen shows that very menu.
    if (raw && 'answers' in raw) {
      const status = readStatus(id);
      const questions = status?.state === 'needs_input' ? status.questions : undefined;
      if (!questions) return c.json({ error: 'No question to answer — it has moved on.' }, 409);
      if (!sameQuestions(raw.questions, questions))
        return c.json({ error: 'The question changed since you saw it. Look again before answering.' }, 409);
      const checked = checkAnswers(questions, raw.answers);
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      const agent = agentOf(findSession(id));
      const menu = agent.input.questionMenu;
      if (!menu) return c.json({ error: `Dirigent can't answer ${agent.name}'s questions from here: answer it in its terminal.` }, 409);
      const keys = menu.keys(questions, checked.answers);
      const r = await pty.answer(id, { questions, keys, gapMs: MENU_KEY_GAP_MS });
      if (!r.answered) return c.json({ error: refusalText(r.why, MENU_REFUSALS, agent.name) }, 409);
      await recordStatusEvent(id, { kind: 'answered', answer: 'question' });
      opts.broadcast('sessions-changed', { ts: Date.now() });
      return c.json({ ok: true });
    }
    const body = raw as Partial<Extract<AnswerRequest, { answer: unknown }>> | null;
    if (!body || (body.answer !== 'allow' && body.answer !== 'deny')) {
      return c.json({ error: 'answer must be allow or deny, or answers to its questions' }, 400);
    }
    const status = readStatus(id);
    const req = status?.state === 'needs_input' ? status.request : undefined;
    if (!req) return c.json({ error: 'Nothing to answer — it has moved on.' }, 409);
    if (body.request?.tool !== req.tool || body.request?.detail !== req.detail) {
      return c.json({ error: 'The request changed since you saw it. Look again before answering.' }, 409);
    }
    // Its agent's dialog: what it looks like on screen, and which keys answer it.
    const agent = agentOf(findSession(id));
    const dialog = agent.input.permissionDialog;
    if (!dialog) return c.json({ error: `Dirigent can't answer ${agent.name}'s prompts from here: answer it in its terminal.` }, 409);
    const r = await pty.answer(id, { request: req, keys: [dialog.keys[body.answer]] });
    if (!r.answered) return c.json({ error: refusalText(r.why, DIALOG_REFUSALS, agent.name) }, 409);
    await recordStatusEvent(id, { kind: 'answered', answer: body.answer });
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/seen', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    // Seen at its PR's stage too (ready to merge, a conflict…): out of the Inbox until the stage changes.
    const body = (await c.req.json().catch(() => null)) as { prStage?: unknown } | null;
    const stage = cleanStageRef(body?.prStage);
    if (stage) createSeenStores()(id).add(stageSeenKey(stage.key));
    const status = await markSeen(id);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ ok: true, status });
  });
  return { notify };
}
