import path from 'node:path';
import type { CommandModule } from 'yargs';
import {
  findSessionForCwd,
  formatPendingForPrompt,
  claimForDelivery,
  readPendingForWorktree,
  realThroughExisting,
  resolveAddressed,
  sessionIdFor,
} from '../core/comments/pending-delivery.js';
import { isInternalRun } from '../core/platform/internal-run.js';
import { isOwnCheckout, ownCheckoutNote } from '../core/worktree/own-checkout.js';
import { workSessionIntro } from '../core/sessions/work-intro.js';
import { workSessionsSkillText } from '../core/agents/skills.js';
import { loadConfig, type WorkConfig } from '../core/platform/config.js';
import { sessionAliases, sessionRoots } from '../core/sessions/session-repos.js';
import type { PlanMode, PlanRecord } from '../core/plan/plan-types.js';
import { callWorkWeb, readWebUrl } from '../core/platform/web-discovery.js';
import {
  CHILD_ASKS_BY_REPORT,
  childPromptMessage,
  childStoppedMessage,
  parentOf,
  turnFailedText,
} from '../core/sessions/session-children.js';
import { questionsText } from '../core/sessions/session-control.js';
import type { WorktreeSession } from '../core/sessions/session-types.js';
import { agentEnded, markAgentEnded, readStatus, recordStatusEvent, type StatusEvent } from '../core/status/session-status.js';
import { recordCheckedOutBranches } from '../core/sessions/session-branches.js';
import { bestEffort, bestEffortAsync, logSwallowed } from '../core/platform/best-effort.js';
import { assistantContextDay, assistantContextMonth, assistantContextReview, readAssistantContext } from '../core/agents/assistant.js';
import { agentById, type AgentAdapter, type TurnEdge } from '../core/agents/index.js';

/**
 * `dirigent hook prompt-submit` / `dirigent hook stop` — invoked by Claude Code's
 * UserPromptSubmit / Stop hooks (registered by `dirigent web` on startup).
 * Reads pending review comments for the worktree the user is currently
 * in, prints them in the format Claude Code expects for that event, and
 * marks them delivered so they don't repeat.
 *
 * Exits silently when:
 *   - cwd isn't a `dirigent`-managed worktree
 *   - there are no pending comments
 *   - Claude isn't actively running in this worktree (paranoia — the hook
 *     only fires from inside a running Claude, but we double-check)
 */
export type HookEvent =
  | 'prompt-submit'
  | 'stop'
  | 'checkpoint'
  | 'checkpoint-seal'
  | 'status-prompt'
  | 'status-stop'
  | 'status-notify'
  | 'assistant-context'
  /** One hook per turn edge: delivery + status + checkpoint (the full dashboard). */
  | 'turn-start'
  | 'turn-end'
  /** A conversation starts (or resumes, clears, compacts): what its agent is told about work (work-intro.ts). */
  | 'session-start'
  /** Its agent exits: a turn or question it was in is over (session-status.ts `markAgentEnded`). */
  | 'session-end'
  /** Its turn ended on an API error (Claude Code's StopFailure, fired instead of Stop): idle, said, its coordinator told. */
  | 'stop-failure'
  /** Its question menu is about to open (Claude's PreToolUse on AskUserQuestion): waiting on you — or, a coordinator's session, refused. */
  | 'question-open'
  /** Its question menu was answered (PostToolUse): working again. */
  | 'question-done'
  /** It is about to edit a file (Claude's PreToolUse on Edit/Write/NotebookEdit): refused while its plan waits on you. */
  | 'edit-gate';

const STATUS_EVENTS = new Set<HookEvent>(['status-prompt', 'status-stop', 'status-notify']);

/**
 * Fire-and-forget POST to the running `dirigent web`. Shared by the two
 * checkpoint hooks: `checkpoint` (Stop) hits `api/checkpoint` to refresh the
 * instruction's live step; `checkpoint-seal` (UserPromptSubmit) hits
 * `api/checkpoint/seal` to close it so the next prompt opens a fresh step.
 * Silent + best-effort — no dirigent web running, or cwd not a tracked scope, is
 * a no-op, and we never block Claude's turn on it.
 */
async function postToWeb(route: string, cwd: string): Promise<void> {
  const base = readWebUrl();
  if (!base) return; // no dirigent web running
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await fetch(`${base}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd }),
      signal: controller.signal,
    });
  } catch {
    /* best-effort — never block Claude's turn on a checkpoint */
  } finally {
    clearTimeout(timer);
  }
}

export interface HookInput {
  event: HookEvent;
  cwd: string;
}

export interface HookOutput {
  /** Plain text appended to the user's prompt (prompt-submit) or
   *  raw JSON `{decision:'block', reason}` that prevents stop (stop). */
  stdout: string;
  /** The comment ids surfaced — caller marks them delivered. */
  deliveredIds: string[];
  /** The session id that produced the output, when there was something
   *  to deliver. Null otherwise (so the caller knows to skip markDelivered). */
  sessionId: string | null;
}

/**
 * Pure transformation: given an event and cwd, produce the stdout payload
 * Claude Code expects plus the ids to mark delivered. Returns null when
 * there's nothing to surface. No I/O on stdin/stdout — the caller wraps.
 */
export function computeHookOutput(
  input: HookInput,
  /** Which of these ids this caller may deliver. The real hook claims them
   *  atomically (claimForDelivery) so a racing PTY push can't send them too;
   *  the default keeps this function pure for tests. */
  claim: (sessionId: string, ids: string[]) => string[] = (_s, ids) => ids,
  /** The agent that ran the hook: it says how notes are handed over (its hook output format). */
  agent: AgentAdapter = agentById('claude'),
): HookOutput | null {
  const session = findSessionForCwd(input.cwd);
  if (!session) return null;

  // No look at how lately its conversation was written: the hook firing IS an agent in this folder, now. A session
  // quiet for five minutes, or a new one whose conversation file isn't there yet at its first message, was called
  // stale here and got nothing — the notes its first message said were attached came at the end of that turn.
  const sessionId = sessionIdFor(session);
  const unclaimed = readPendingForWorktree(session);
  if (unclaimed.length === 0) return null;
  const mine = new Set(
    claim(
      sessionId,
      unclaimed.map((c) => c.id),
    ),
  );
  const pending = unclaimed.filter((c) => mine.has(c.id));
  if (pending.length === 0) return null;

  const text = formatPendingForPrompt(pending);
  if (!text) return null;

  const ids = pending.map((c) => c.id);
  // The agent's way of taking notes from a hook (Claude: added to the prompt; at Stop, `decision: block`).
  const edge = input.event === 'prompt-submit' ? 'turn-start' : 'turn-end';
  const stdout = agent.events ? agent.events.handOver(edge, text) : text + '\n';
  return { stdout, deliveredIds: ids, sessionId };
}

/** What an agent sends a hook on stdin: its own shape, read by its adapter (agents/). */
type HookPayload = Record<string, unknown>;

/** The turn edge a status hook is for. */
const STATUS_EDGE: Partial<Record<HookEvent, TurnEdge>> = {
  'status-prompt': 'turn-start',
  'status-stop': 'turn-end',
  'status-notify': 'notify',
};

/** Map a status hook + its payload to a status event, through the agent that ran it. Exported for tests. */
export function statusEventFor(event: HookEvent, payload: HookPayload, agent: AgentAdapter = agentById('claude')): StatusEvent | null {
  const edge = STATUS_EDGE[event];
  return edge && agent.events ? agent.events.read(edge, payload).status : null;
}

/** The folder a hook fired in: what the agent says, else the hook's own. */
function hookCwd(payload: HookPayload, agent: AgentAdapter): string {
  return agent.events?.read('turn-start', payload).cwd ?? (typeof payload.cwd === 'string' ? payload.cwd : process.cwd());
}

async function readStdinJson(): Promise<HookPayload> {
  if (process.stdin.isTTY) return {};
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let resolved = false;
    // No payload after 1 s (stdin never closed): carry on without one.
    const fallback = setTimeout(() => done({}), 1000);
    const done = (val: HookPayload) => {
      if (resolved) return;
      resolved = true;
      // The fallback timer kept every hook process alive a full second
      // after its work was done — on each of several hooks per turn.
      clearTimeout(fallback);
      resolve(val);
    };
    process.stdin.on('data', (c: Buffer) => chunks.push(c));
    process.stdin.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8').trim();
        done(raw ? (JSON.parse(raw) as HookPayload) : {});
      } catch {
        done({});
      }
    });
    process.stdin.on('error', () => done({}));
  });
}

const HOOK_EVENTS = [
  'prompt-submit',
  'stop',
  'checkpoint',
  'checkpoint-seal',
  'status-prompt',
  'status-stop',
  'status-notify',
  'assistant-context',
  'turn-start',
  'turn-end',
  'session-start',
  'session-end',
  'stop-failure',
  'question-open',
  'question-done',
  'edit-gate',
] as const;

/** `dirigent hook <event> [--agent <id>]` without the yargs router (bin.ts's fast path). An
 *  unknown event is ignored: a hook must never fail an agent's turn. The agent
 *  that runs it says so with --agent (Claude Code's hooks, installed before
 *  agents had a name here, don't: Claude is the default). */
export async function runHookEvent(event: string | undefined, args: readonly string[] = []): Promise<void> {
  if (!event || !(HOOK_EVENTS as readonly string[]).includes(event)) return;
  await handleHook(event as HookEvent, hookAgentArg(args));
}

/** The agent a hook names (`--agent <id>`; Claude when it names none). */
export function hookAgentArg(args: readonly string[]): string {
  const i = args.indexOf('--agent');
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('-') ? args[i + 1] : 'claude';
}

export const hookCommand: CommandModule = {
  command: 'hook <event>',
  describe: false, // hidden — humans don't call this directly
  builder: (y) =>
    y
      .positional('event', {
        type: 'string',
        choices: HOOK_EVENTS,
        describe: 'Hook event name',
      })
      .option('agent', { type: 'string', default: 'claude', describe: 'The agent running the hook' }),
  handler: async (argv) => handleHook(argv.event as HookEvent, String(argv.agent ?? 'claude')),
};

export interface TurnHookIo {
  write: (text: string) => void;
  post: (route: string, cwd: string) => Promise<void>;
  /** The own-checkout note for a folder (tests); default: from the session and config. */
  ownCheckoutNote?: (cwd: string) => string | null;
  /** Record the branches the session's repos have checked out (tests); default: session-branches.ts. */
  recordBranches?: (cwd: string) => void;
}

/** The turn-end step: the branch each repo of the cwd's session is on now, recorded (HEAD files, no git). */
export function recordBranchesFor(cwd: string): void {
  const session = findSessionForCwd(cwd);
  if (session) recordCheckedOutBranches(session);
}

/** The agent of the session for `cwd` exited (`reason`: SessionEnd's); nothing outside a work session. */
export async function sessionEnded(cwd: string, reason: unknown, now: Date = new Date()): Promise<boolean> {
  if (!agentEnded(reason)) return false;
  const session = findSessionForCwd(cwd);
  if (!session) return false;
  await markAgentEnded(sessionIdFor(session), now);
  return true;
}

/**
 * A turn in `cwd` ended on an API error (StopFailure): no Stop hook comes, so without this the session stayed "working"
 * until its next prompt — and a coordinator waiting on it waited for good. Recorded as a stop whose line says what
 * happened, and the coordinator that started it (if any) is told. Nothing outside a work session; never throws.
 */
export async function turnFailed(
  payload: HookPayload,
  cwd: string,
  io: {
    record?: (id: string, event: StatusEvent) => Promise<void>;
    post?: (route: string, cwd: string) => Promise<void>;
    tell?: (parentId: string, text: string) => Promise<unknown>;
  } = {},
): Promise<{ sessionId: string; told: string | null } | null> {
  const session = findSessionForCwd(cwd);
  if (!session) return null;
  const id = sessionIdFor(session);
  const text = turnFailedText(payload.error, payload.error_details);
  await bestEffortAsync(`record the failed turn of ${session.target}:${session.branch}`, async () => {
    // Its kind too: a switch to another account carries that turn on (`failedTurn`); `unknown` (a network error) when unsaid.
    await (io.record ?? recordStatusEvent)(id, { kind: 'stop', lastMessage: text, failed: failedKind(payload.error) });
    return true;
  });
  await (io.post ?? postToWeb)('api/status-changed', cwd);
  const link = bestEffort('read who started this session', () => parentOf(id), null);
  if (!link) return { sessionId: id, told: null };
  const label = session.title?.trim() || `${session.target} · ${session.branch}`;
  const message = childStoppedMessage(label, session.target, session.branch, text);
  const tell = io.tell ?? ((to: string, t: string) => callWorkWeb('POST', `/api/sessions/${to}/send`, { text: t }, 5000));
  await bestEffortAsync(`tell ${link.parentId} its child stopped`, async () => {
    await tell(link.parentId, message);
    return true;
  });
  return { sessionId: id, told: link.parentId };
}

/** StopFailure's `error` as a stored kind: Claude Code's word (`rate_limit`, …), `unknown` when it gives none. Pure. */
export function failedKind(error: unknown): string {
  return typeof error === 'string' && /^[a-z_]{1,40}$/.test(error.trim()) ? error.trim() : 'unknown';
}

/** Its coordinator answers its prompts for you (`childPromptsToCoordinator`): the coordinator's id, else null. */
export function answeringCoordinator(
  sessionId: string,
  io: { parentOf?: typeof parentOf; config?: () => { childPromptsToCoordinator?: boolean } | null } = {},
): string | null {
  if ((io.config ?? loadConfig)()?.childPromptsToCoordinator !== true) return null;
  return bestEffort('read who started this session', () => (io.parentOf ?? parentOf)(sessionId), null)?.parentId ?? null;
}

const labelOf = (s: WorktreeSession) => s.title?.trim() || `${s.target} · ${s.branch}`;
const tellOver = (to: string, text: string) => callWorkWeb('POST', `/api/sessions/${to}/send`, { text }, 5000);

/**
 * Its question menu is about to open (PreToolUse on AskUserQuestion). A session whose coordinator answers for you:
 * refused — the question goes to the coordinator by `dirigent report` (the hook's output says so to the agent). Any other:
 * recorded as waiting on you with what it asks (no notification comes for a menu), and dirigent web nudged. Returns the
 * hook's output; null: nothing to say. Never throws.
 */
export async function questionOpens(
  payload: HookPayload,
  cwd: string,
  agent: AgentAdapter,
  io: {
    record?: (id: string, event: StatusEvent) => Promise<void>;
    post?: (route: string, cwd: string) => Promise<void>;
    coordinator?: (id: string) => string | null;
  } = {},
): Promise<string | null> {
  const session = findSessionForCwd(cwd);
  const q = agent.events?.question;
  if (!session || !q) return null;
  const id = sessionIdFor(session);
  if ((io.coordinator ?? answeringCoordinator)(id)) return q.refuse(CHILD_ASKS_BY_REPORT);
  const questions = bestEffort('read the question it asks', () => q.read(payload), null);
  if (!questions) return null;
  const recorded = await bestEffortAsync(`record the question of ${session.target}:${session.branch}`, async () => {
    await (io.record ?? recordStatusEvent)(id, { kind: 'notification', type: 'question', message: questions[0].question, questions });
    return true;
  });
  if (recorded) await (io.post ?? postToWeb)('api/status-changed', cwd);
  return null;
}

/** Its question menu was answered (PostToolUse): working again — unless it was answered from outside (already so). */
export async function questionDone(cwd: string): Promise<void> {
  const session = findSessionForCwd(cwd);
  if (!session) return;
  const id = sessionIdFor(session);
  if (!readStatus(id)?.questions) return;
  const recorded = await bestEffortAsync(`record the answered question of ${session.target}:${session.branch}`, async () => {
    await recordStatusEvent(id, { kind: 'answered', answer: 'question' });
    return true;
  });
  if (recorded) await postToWeb('api/status-changed', cwd);
}

/**
 * It is about to write a file (PreToolUse on Edit/Write/NotebookEdit): the hook's output that refuses it while a plan
 * mode holds for its session and its plan isn't approved (`editGate`, plan-gate.ts, says when), else null — nothing
 * printed, so the call goes on to the agent's own permission check (an "allow" here would skip it). Fails open: an
 * error of its own lets the edit through, logged — a broken gate must not stop every session's edits. The one
 * exception is a plan record this work can't read (plan-store.ts, logged there): it must not open a gate the user
 * set, so the repo's or global mode holds as with no record, and the refusal says the record can't be read. The
 * plan's modules load only here, so the other hooks pay nothing for them.
 */
export async function editGateOutput(
  payload: HookPayload,
  cwd: string,
  agent: AgentAdapter,
  io: { readPlan?: (sessionId: string) => PlanRecord | null; config?: () => WorkConfig | null } = {},
): Promise<string | null> {
  const gate = agent.events?.editGate;
  if (!gate) return null;
  try {
    const { filePath } = gate.read(payload);
    if (!filePath) return null;
    // The session the agent runs in, and the one the file is in: the agent's cwd follows `cd` into any of its working
    // folders (a scratch folder, a coordinator's), so the file's own session is asked too, and either may refuse.
    const file = path.resolve(cwd, filePath);
    const sessions = [findSessionForCwd(cwd), findSessionForCwd(file) ?? findSessionForCwd(realThroughExisting(file))].filter(
      (s, i, all): s is WorktreeSession => !!s && all.findIndex((o) => !!o && sessionIdFor(o) === sessionIdFor(s)) === i,
    );
    if (!sessions.length) return null;
    const [{ readPlan, UnreadablePlanError }, { editGate }] = await Promise.all([
      import('../core/plan/plan-store.js'),
      import('../core/plan/plan-gate.js'),
    ]);
    const config = (io.config ?? loadConfig)();
    for (const session of sessions) {
      let record: PlanRecord | null | 'unreadable';
      try {
        record = (io.readPlan ?? readPlan)(sessionIdFor(session));
      } catch (err) {
        if (!(err instanceof UnreadablePlanError)) throw err;
        record = 'unreadable';
      }
      const decision = editGate({
        record,
        config,
        aliases: sessionAliases(session, config),
        // A group's own folder (its repos' parent, where its agent runs) is the session's too, as findSessionForCwd counts it.
        sessionFolders: sessionRoots(session),
        filePath,
        cwd,
        real: realThroughExisting,
      });
      if (!decision.allow) return gate.refuse(decision.reason);
    }
    return null;
  } catch (err) {
    logSwallowed(`the plan's edit gate in ${cwd} (the edit is let through)`, err);
    return null;
  }
}

/** The plan mode that holds for `session`, with its words; null when `off`. Its modules load here, not in every hook. */
async function planModeOf(session: WorktreeSession): Promise<{ mode: Exclude<PlanMode, 'off'>; label: string } | null> {
  const [{ readPlan, UnreadablePlanError }, { planModeFor }] = await Promise.all([
    import('../core/plan/plan-store.js'),
    import('../core/plan/plan-mode.js'),
  ]);
  const config = loadConfig();
  // A record this work can't read has no own mode it can see: the repo's or global one holds, as at the edit gate.
  let record: PlanRecord | null = null;
  try {
    record = readPlan(sessionIdFor(session));
  } catch (err) {
    if (!(err instanceof UnreadablePlanError)) throw err;
  }
  const { mode, label } = planModeFor(record, config, sessionAliases(session, config));
  return mode === 'off' ? null : { mode, label };
}

/** What a conversation starting in `cwd` is told about work (and, when a plan mode holds, to plan first): null outside a work session. */
export async function sessionStartNote(cwd: string): Promise<string | null> {
  const session = findSessionForCwd(cwd);
  if (!session) return null;
  // An intro without the plan's paragraph beats none: the edit gate still says what to do when it refuses an edit.
  const plan = await bestEffortAsync(`read the plan mode of ${session.target}:${session.branch}`, () => planModeOf(session), null);
  return workSessionIntro(session, workSessionsSkillText(), plan ?? null);
}

/** The note for a turn starting in a repo's own checkout (the session for that folder), or null. */
export function ownCheckoutNoteFor(cwd: string): string | null {
  const session = findSessionForCwd(cwd);
  if (!session || session.isGroup) return null;
  const repos = loadConfig()?.repos ?? {};
  return isOwnCheckout(session, repos) ? ownCheckoutNote(session) : null;
}

/**
 * `turn-start` / `turn-end`: what three hooks did, in one process. Pending
 * comments are written for Claude first (prompt-submit / stop output), then
 * the checkpoint nudge and the status record run side by side.
 */
export async function runTurnHook(
  start: boolean,
  payload: HookPayload,
  io: TurnHookIo = { write: (t) => void process.stdout.write(t), post: postToWeb },
  agent: AgentAdapter = agentById('claude'),
): Promise<void> {
  const cwd = hookCwd(payload, agent);
  const result = computeHookOutput({ event: start ? 'prompt-submit' : 'stop', cwd }, claimForDelivery, agent);
  if (result?.sessionId) io.write(result.stdout);
  // On a repo's own checkout: stay on its branch — branches are work's (own-checkout.ts).
  if (start) {
    const note = io.ownCheckoutNote ? io.ownCheckoutNote(cwd) : ownCheckoutNoteFor(cwd);
    if (note) io.write(note + '\n');
  }
  // A Stop that just handed Claude your comments (`decision: block`) is no
  // end of the turn: Claude goes on with them, and its real Stop comes later
  // (recorded as a stop then, so you hear when it is done).
  const handedOn = !start && !!result?.sessionId;
  // The turn's real end: what Claude was handed is done — resolved, not left
  // to pile up on the Diff tab (resolveAddressed). Before the status nudge,
  // so the refresh it causes shows it.
  if (!start && !handedOn) {
    const session = findSessionForCwd(cwd);
    if (session) bestEffort(`resolve addressed comments for ${session.target}:${session.branch}`, () => resolveAddressed(session));
  }
  // Every branch the session works on, recorded as it goes (session-branches.ts): Claude may have made a new
  // one this turn (a PR merged, the next fix on a branch of its own). Before the status nudge, so its refresh shows it.
  if (!start) bestEffort(`record the branches of ${cwd}`, () => (io.recordBranches ?? recordBranchesFor)(cwd));
  await Promise.all([
    io.post(start ? 'api/checkpoint/seal' : 'api/checkpoint', cwd),
    handedOn
      ? recordStatus('status-stop', payload, cwd, io.post, { kind: 'continue', what: 'Working on the comments you sent' }, agent)
      : recordStatus(start ? 'status-prompt' : 'status-stop', payload, cwd, io.post, undefined, agent),
  ]);
}

/** Record a status event for the cwd's session and nudge dirigent web. No-op outside a work session. */
async function recordStatus(
  event: HookEvent,
  payload: HookPayload,
  cwd: string,
  post: (route: string, cwd: string) => Promise<void> = postToWeb,
  override?: StatusEvent,
  agent: AgentAdapter = agentById('claude'),
): Promise<void> {
  const session = findSessionForCwd(cwd);
  const read = override ?? statusEventFor(event, payload, agent);
  if (!session || !read) return;
  const id = sessionIdFor(session);
  // A prompt its coordinator answers for you: marked so (not in your Inbox), and the coordinator told what it asks.
  const coordinator = read.kind === 'notification' && (read.request || read.questions) ? answeringCoordinator(id) : null;
  const statusEvent: StatusEvent = coordinator && read.kind === 'notification' ? { ...read, forCoordinator: true } : read;
  // Best-effort — never block Claude's turn on bookkeeping — but logged,
  // so "why does the inbox not show this session?" has an answer.
  const recorded = await bestEffortAsync(`record status ${event} for ${session.target}:${session.branch}`, async () => {
    await recordStatusEvent(id, statusEvent);
    return true;
  });
  if (recorded) await post('api/status-changed', cwd);
  const now = recorded && coordinator ? readStatus(id) : null;
  if (coordinator && now?.state === 'needs_input' && now.forCoordinator && (now.request || now.questions)) {
    const prompt = now.questions ? { questions: questionsText(now.questions) } : { request: now.request! };
    await bestEffortAsync(`tell ${coordinator} its session waits on a prompt`, async () => {
      await tellOver(coordinator, childPromptMessage(labelOf(session), session.target, session.branch, prompt));
      return true;
    });
  }
}

/**
 * What the dashboard shows, as it is at this prompt: the Time tab's day (Save, Post or a rebuild may have changed it
 * since the tab said which), or its month on the Month view, or the Reviews tab's PR (a re-prepare or a submit since).
 * Null when the view is none of those. A reader that fails says so in the context (and the debug log) rather than
 * vanishing: the assistant would otherwise answer about a review it was never shown.
 */
export async function assistantViewNow(): Promise<string | null> {
  const day = assistantContextDay();
  const month = assistantContextMonth();
  const review = assistantContextReview();
  const said = async (what: string, read: () => Promise<string>): Promise<string> => {
    try {
      return await read();
    } catch (err) {
      logSwallowed(`assistant context: ${what}`, err);
      return `(Dirigent couldn't read ${what} now: ${(err as Error).message})`;
    }
  };
  if (month) return said(`the month ${month}`, async () => (await import('../core/time/time-actions.js')).describeMonthNow(month));
  if (day) return said(`the day ${day}`, async () => (await import('../core/time/time-actions.js')).describeDayNow(day));
  if (review)
    return said(`the review of ${review.repo} PR #${review.number}`, async () =>
      (await import('../core/review/review-now.js')).describeReviewNow(review.repo, review.number),
    );
  return null;
}

async function handleHook(event: HookEvent, agentId = 'claude'): Promise<void> {
  {
    // Bail when this hook fired from one of work's OWN internal `claude -p`
    // runs (checkpoint naming, Jira slug, CLAUDE.md gen). Those headless
    // Claudes inherit the WORK_INTERNAL_CLAUDE marker; without this guard the
    // checkpoint-naming run recursively seals + spawns checkpoints, fragmenting
    // one Claude round into many spurious steps. See internal-claude.ts.
    if (isInternalRun()) return;
    const payload = await readStdinJson();
    const agent = agentById(agentId);
    const cwd = hookCwd(payload, agent);
    // The dashboard assistant's UserPromptSubmit hook (installed only in its
    // own folder): stdout becomes context for the prompt — what the user is
    // looking at in the dashboard.
    if (event === 'assistant-context') {
      const text = readAssistantContext(Date.now(), await assistantViewNow());
      if (text) process.stdout.write(text + '\n');
      return;
    }
    // Checkpoint bridges are independent of comment delivery: just nudge work
    // web, emit nothing to Claude's context.
    if (event === 'checkpoint') {
      await postToWeb('api/checkpoint', cwd);
      return;
    }
    if (event === 'checkpoint-seal') {
      await postToWeb('api/checkpoint/seal', cwd);
      return;
    }
    // One hook per turn edge (the full dashboard installs these): delivery,
    // status and checkpoint in ONE process instead of three — each `dirigent`
    // start is a node boot, for every turn of every Claude on the machine.
    // What Claude reads (pending comments) is written first; the
    // bookkeeping runs after, side by side.
    if (event === 'turn-start' || event === 'turn-end') {
      await runTurnHook(event === 'turn-start', payload, undefined, agent);
      return;
    }
    // Its agent exited: a turn or question it was in is over.
    if (event === 'session-end') {
      await sessionEnded(cwd, payload.reason);
      return;
    }
    if (event === 'question-open') {
      const out = await questionOpens(payload, cwd, agent);
      if (out) process.stdout.write(out);
      return;
    }
    if (event === 'question-done') {
      await questionDone(cwd);
      return;
    }
    // A file edit: refused (the agent told what to do) while its plan waits on you; else nothing said.
    if (event === 'edit-gate') {
      const out = await editGateOutput(payload, cwd, agent);
      if (out) process.stdout.write(out);
      return;
    }
    // Its turn ended on an API error: no Stop comes (fire-and-forget: its output is ignored).
    if (event === 'stop-failure') {
      await turnFailed(payload, cwd);
      return;
    }
    // Its stdout becomes the conversation's context: that it runs in work, and how to reach the other sessions.
    if (event === 'session-start') {
      const note = await sessionStartNote(cwd);
      if (note) process.stdout.write(note + '\n');
      return;
    }
    // Attention inbox: record the session's state, then nudge dirigent web so
    // the dashboard (and desktop notification) updates immediately. Emits
    // nothing to Claude. Outside a work session it's a no-op.
    if (STATUS_EVENTS.has(event)) {
      await recordStatus(event, payload, cwd, postToWeb, undefined, agent);
      return;
    }
    // Claimed (= marked delivered) before printing: the process ends right
    // after this write, and a claim is what stops a PTY push racing us from
    // sending the same comments.
    const result = computeHookOutput({ event, cwd }, claimForDelivery, agent);
    if (!result || !result.sessionId) return;
    process.stdout.write(result.stdout);
  }
}
