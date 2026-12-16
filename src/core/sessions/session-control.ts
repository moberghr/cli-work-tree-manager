import type { AgentState } from '../status/attention.js';
import type { PermissionRequest, QuestionAnswer, SendHow, SessionQuestion } from '../api-types.js';
import { stillUnsafeMessage, type LegacyUnsafe } from './legacy-unsafe.js';
import type { NoteOutcome } from '../comments/note-delivery.js';
import type { HeldWhy } from '../api-types.js';

/**
 * Driving a session from outside its terminal — another Claude, a script,
 * you in a shell: send it a message, wait for its turn to end, answer its
 * permission prompt. The policy is here; I/O is passed in (the routes in
 * session-control-routes.ts give the real one, tests a fake).
 *
 * A message goes the way every note to a session goes (§ saved prompts): a
 * published comment, which the dashboard types into a terminal it owns when
 * that Claude is idle, or which the prompt hook hands over on its next turn.
 * Never typed into a terminal directly.
 */

export const MAX_SEND_CHARS = 20_000;

export type { SendHow } from '../api-types.js';

export interface SendDeps {
  /** Queue it as a published comment (the comment route), resolving to what that route did with it: typed into an idle host Claude, left for the end of its turn, or null (no host terminal). */
  post: (id: string, body: string) => Promise<NoteOutcome>;
  /** Its Claude runs in the PTY host. */
  hostRuns: (id: string) => boolean;
  /** Its Claude runs in a terminal outside work (seen in Claude Code's process files). */
  runningOutside: (id: string) => boolean;
  /** Start its Claude in the host, resuming its conversation, its first message saying a note is attached (NOTE_NUDGE). */
  start: (id: string) => Promise<boolean>;
  state: (id: string) => AgentState | null;
  /** Archived: which session (to say how to restore it); null when it isn't. */
  archived: (id: string) => { target: string; branch: string } | null;
  /** Its agent still runs as started `--unsafe` before the retirement (legacy-unsafe.ts). REMOVE IN THE NEXT RELEASE. */
  stillUnsafe?: (id: string) => LegacyUnsafe | null;
}

/**
 * Why an archived session can't be sent to, and how to bring it back: there is no `work restore`, and an agent told
 * only "restore it first" tried commands until `dirigent tree` worked (reported). `dirigent start <alias> <branch>` restores it
 * as it was — worktree, uncommitted work, conversation — and starts its agent in the background. Pure.
 */
export function archivedRefusal(s: { target: string; branch: string }): string {
  return `it is archived: \`dirigent start ${s.target} ${s.branch}\` restores it (as it was, its conversation too) and starts it; then try again`;
}

export type SendResult = { ok: true; how: SendHow; held?: HeldWhy; sentAt: string } | { ok: false; status: 400 | 409 | 502; error: string };

export async function sendToSession(id: string, text: string, deps: SendDeps, opts: { now?: () => Date } = {}): Promise<SendResult> {
  const body = text.trim();
  if (!body) return { ok: false, status: 400, error: 'the message is empty' };
  if (body.length > MAX_SEND_CHARS) return { ok: false, status: 400, error: `the message is over ${MAX_SEND_CHARS} characters` };
  const archived = deps.archived(id);
  if (archived) return { ok: false, status: 409, error: archivedRefusal(archived) };
  // It would act on this unreviewed, and it may have come from another agent (legacy-unsafe.ts; remove next release).
  const unsafe = deps.stillUnsafe?.(id);
  if (unsafe) return { ok: false, status: 409, error: stillUnsafeMessage(unsafe) };
  const sentAt = (opts.now?.() ?? new Date()).toISOString();
  // What the comment route did, as it decided it — not a second look at the state.
  const delivered = await deps.post(id, body);
  if (delivered.delivery === 'held') return { ok: true, how: 'held', held: delivered.held, sentAt };
  if (delivered.delivery) return { ok: true, how: delivered.delivery, sentAt };
  if (deps.hostRuns(id)) return { ok: true, how: 'next-turn', sentAt };
  if (deps.runningOutside(id)) return { ok: true, how: 'outside', sentAt };
  if (!(await deps.start(id)))
    return { ok: false, status: 502, error: 'queued, but its Claude could not be started: it gets it when you open the session' };
  return { ok: true, how: 'started', sentAt };
}

/** Why a message to an idle agent waits (`HeldWhy`), after "queued: ". */
export const HELD_TEXT: Record<HeldWhy, string> = {
  typing: 'someone is typing in its terminal; it goes in once they stop and its prompt is empty (or with what they send)',
  draft: 'its prompt holds unsent text; it goes in once that is sent (it rides along) or cleared',
  unreadable: "its prompt isn't on screen (a dialog or menu is open); it goes in once the prompt is back and empty",
  'old-host':
    "its PTY host is older than this Dirigent and can't see typing; it goes in once no terminal has it open and its prompt is empty, or with the next message sent there (`dirigent pty-host --restart` fixes this)",
};

/** What `how` means, in a line. */
export function sendHowText(how: SendHow, held?: HeldWhy): string {
  switch (how) {
    case 'typed':
      return 'sent: typed into its terminal';
    case 'held':
      return `queued: ${HELD_TEXT[held ?? 'draft']}`;
    case 'next-turn':
      return 'queued: it is working, so it gets this when the turn ends';
    case 'outside':
      return 'queued: its Claude runs in a terminal outside Dirigent, and gets this on its next turn there';
    case 'started':
      return 'sent: its Claude was started (resuming its conversation) with this as the first message';
  }
}

export interface TurnStatus {
  state: AgentState;
  /** When it entered that state (ISO). */
  since: string;
  summary?: string;
}

export interface WaitDeps {
  status: (id: string) => TurnStatus | null;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export type WaitResult = { ok: true; status: TurnStatus } | { ok: false; reason: 'timeout'; status: TurnStatus | null };

/**
 * Wait until the session isn't working: its turn ended (idle) or it asks
 * you something (needs input). With `after` (when a message was sent), only
 * a state entered after it counts — the turn that message started, not the
 * one before.
 */
export async function waitForTurn(
  id: string,
  deps: WaitDeps,
  opts: { after?: string; timeoutMs: number; pollMs?: number },
): Promise<WaitResult> {
  const deadline = deps.now() + opts.timeoutMs;
  const after = opts.after ? Date.parse(opts.after) : null;
  for (;;) {
    const s = deps.status(id);
    const fresh = after === null || (!!s && Date.parse(s.since) > after);
    if (s && s.state !== 'working' && fresh) return { ok: true, status: s };
    if (deps.now() >= deadline) return { ok: false, reason: 'timeout', status: s };
    await deps.sleep(opts.pollMs ?? 1000);
  }
}

/** The permission prompt it is waiting on, if any (what `dirigent answer` shows, and must send back). */
export function pendingRequest(status: { state: AgentState; request?: PermissionRequest } | null): PermissionRequest | null {
  return status?.state === 'needs_input' && status.request ? status.request : null;
}

/** Parse "15m", "90s", "2h", or a number of seconds. */
export function parseDuration(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(s|m|h)?\s*$/i.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? 's').toLowerCase();
  return Math.round(n * (unit === 'h' ? 3_600_000 : unit === 'm' ? 60_000 : 1000));
}

/** The question menu it waits on, if any (what `dirigent answer` shows, and must send back). */
export function pendingQuestions(status: { state: AgentState; questions?: SessionQuestion[] } | null): SessionQuestion[] | null {
  return status?.state === 'needs_input' && status.questions?.length ? status.questions : null;
}

export const MAX_ANSWER_CHARS = 2000;

type Answers = { ok: true; answers: QuestionAnswer[] } | { ok: false; error: string };

/**
 * What `--choose` says, one per question in order: a number among its options picks that option; anything else is
 * your own words (the menu's "Type something"). Pure.
 */
export function answersFromChoices(questions: SessionQuestion[], choices: readonly string[]): Answers {
  return checkAnswers(
    questions,
    choices.map((c, i) => {
      const n = /^\s*(\d+)\s*$/.exec(c);
      const opts = questions[i]?.options.length ?? 0;
      return n && Number(n[1]) >= 1 && Number(n[1]) <= opts ? { option: Number(n[1]) } : { text: c };
    }),
  );
}

/** Answers as sent (the route's body, unknown), checked against the questions: one each, an option it has or words. Pure. */
export function checkAnswers(questions: SessionQuestion[], answers: unknown): Answers {
  if (questions.some((q) => q.multiSelect))
    return { ok: false, error: 'a question there takes several options: answer it in its terminal' };
  if (!Array.isArray(answers) || answers.length !== questions.length)
    return {
      ok: false,
      error: `it asks ${questions.length} question${questions.length === 1 ? '' : 's'}: give one answer for each, in order`,
    };
  const out: QuestionAnswer[] = [];
  for (const [i, a] of (answers as unknown[]).entries()) {
    const q = questions[i];
    const option = (a as { option?: unknown } | null)?.option;
    const text = (a as { text?: unknown } | null)?.text;
    if (typeof option === 'number') {
      if (!Number.isInteger(option) || option < 1 || option > q.options.length)
        return { ok: false, error: `"${q.question}" has options 1 to ${q.options.length}` };
      out.push({ option });
    } else if (typeof text === 'string' && text.trim()) {
      if (text.length > MAX_ANSWER_CHARS) return { ok: false, error: `an answer is over ${MAX_ANSWER_CHARS} characters` };
      out.push({ text: text.replace(/[\r\n]+/g, ' ').trim() });
    } else return { ok: false, error: `no answer for "${q.question}"` };
  }
  return { ok: true, answers: out };
}

/** The questions as `dirigent answer` prints them: each with its numbered options. */
export function questionsText(questions: SessionQuestion[]): string {
  return questions
    .map((q, i) => {
      const head = `${questions.length > 1 ? `${i + 1}. ` : ''}${q.question}${q.multiSelect ? ' (several may be picked: answer it in its terminal)' : ''}`;
      const opts = q.options.map((o, j) => `   ${j + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`);
      return [head, ...opts, `   or your own words`].join('\n');
    })
    .join('\n');
}
