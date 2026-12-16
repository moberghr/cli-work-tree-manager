/**
 * PURE — a session's plan record (`PlanRecord`, kept in state.db by `plan-store.ts`) and how it moves: a revision
 * submitted, a comment or a reply, a thread resolved, a decision answered, changes requested, the plan approved, the
 * critic's doubts; and what of its threads reaches the agent (`unsentForAgent`, `readableByAgent`). The notes those
 * hand the agent are `plan-notes.ts`'s; what the page, the row and the agent are given, `plan-wire.ts`'s.
 *
 * Every transition takes a record and returns a new one — the one it was given is never changed — or a refusal that
 * says why. The time and new ids are passed in, so the same call always gives the same record. Imports only the plan's
 * own pure modules: no database, no `node:*`, so the routes, the CLI and the demo run the same transitions.
 */

import { PLAN_LIMITS, anchor, elementIds } from './plan-elements.js';
import { approvalNote, changesNote } from './plan-notes.js';
import { chosenOption, currentPlan, currentRevision, differingAnswers } from './plan-record.js';
import type {
  LintFinding,
  Plan,
  PlanAnswer,
  PlanCriticStatus,
  PlanMode,
  PlanRecord,
  PlanStatus,
  Thread,
  ThreadAuthor,
} from './plan-types.js';

/** Revisions a record keeps (the last ones); numbering goes on past those dropped. */
export const MAX_REVISIONS = 10;
/** A comment's or a reply's characters, and a critic's doubt's. */
export const MAX_COMMENT_CHARS = 4000;
/** The characters of a note given with a decision's answer. */
const MAX_ANSWER_NOTE_CHARS = 2000;
/** Doubts the critic may raise on one revision. */
export const MAX_CRITIC_DOUBTS = 8;

type PlanRefusal = { ok: false; error: string };
/** A transition's result: the new record (and what else the transition says), or why it was refused. */
export type PlanChange<X extends object = object> = ({ ok: true; record: PlanRecord } & X) | PlanRefusal;

const refuse = (error: string): PlanRefusal => ({ ok: false, error });

/** A session with no plan: no mode of its own, nothing submitted. */
export function emptyRecord(): PlanRecord {
  return { mode: null, revisions: [], status: 'none', seen: true, threads: [], answers: {}, approved: null, critic: null };
}

/** Holds nothing worth keeping — no revision, no mode of its own — so its row is deleted rather than written. */
export function isEmptyRecord(record: PlanRecord): boolean {
  return record.revisions.length === 0 && record.mode === null;
}

/**
 * The agent submitted a plan (validated and linted by the caller): it becomes the next revision and waits on the
 * user. Approval is lifted — a plan changed after approval is reviewed again (SC4) — the critic's run is for the
 * revision before, and the answers to decisions (or options) the new revision no longer has are dropped. Threads stay,
 * also those on elements that are gone: the view says so.
 */
export function submitRevision(record: PlanRecord, plan: Plan, lint: LintFinding[], now: string): PlanChange<{ rev: number }> {
  const n = (currentRevision(record)?.n ?? 0) + 1;
  const answers = Object.fromEntries(
    Object.entries(record.answers).filter(([id, a]) => {
      const d = plan.decisions.find((x) => x.id === id);
      return !!d && d.options.some((o) => o.id === a.option);
    }),
  );
  return {
    ok: true,
    rev: n,
    record: {
      ...record,
      revisions: [...record.revisions, { n, at: now, plan, lint }].slice(-MAX_REVISIONS),
      status: 'review',
      seen: false,
      answers,
      approved: null,
      critic: null,
    },
  };
}

export interface CommentInput {
  /** The element commented on; a reply takes its thread's. */
  anchor?: string;
  body: string;
  /** The thread replied to (a top-level comment's id). */
  parentId?: string;
}

/**
 * A comment on an element of the current revision, or a reply in a thread — the user's or the agent's. Refused once
 * the record holds `PLAN_LIMITS.threadMessages` messages (the critic's doubts among them).
 */
export function addComment(
  record: PlanRecord,
  input: CommentInput,
  author: Exclude<ThreadAuthor, 'critic'>,
  now: string,
  id: string,
): PlanChange<{ thread: Thread }> {
  const cur = currentRevision(record);
  if (!cur) return refuse('There is no plan to comment on yet.');
  const body = input.body.trim();
  if (!body) return refuse('A comment needs some text.');
  if (body.length > MAX_COMMENT_CHARS) {
    return refuse(`A comment holds at most ${MAX_COMMENT_CHARS} characters; this one has ${body.length}.`);
  }
  if (record.threads.some((t) => t.id === id)) return refuse(`There is a comment with the id ${id} already.`);
  const max = PLAN_LIMITS.threadMessages;
  if (record.threads.length >= max) {
    return refuse(`This plan holds ${max} comments and replies, the most it keeps: no more can be added to it.`);
  }

  let on: string;
  if (input.parentId !== undefined) {
    const parent = record.threads.find((t) => t.id === input.parentId && t.parentId === undefined);
    if (!parent) return refuse(`There is no thread ${input.parentId} to reply to.`);
    on = parent.anchor;
  } else {
    if (!input.anchor || !elementIds(cur.plan).has(input.anchor)) {
      return refuse(`Revision ${cur.n} of the plan has no element ${input.anchor ? `"${input.anchor}"` : '(none given)'} to comment on.`);
    }
    on = input.anchor;
  }
  const thread: Thread = {
    id,
    anchor: on,
    rev: cur.n,
    author,
    body,
    at: now,
    ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
  };
  return { ok: true, thread, record: { ...record, threads: [...record.threads, thread] } };
}

/** Resolve a thread (a top-level comment), or open it again. */
export function resolveThread(record: PlanRecord, id: string, resolved: boolean): PlanChange {
  if (!record.threads.some((t) => t.id === id && t.parentId === undefined)) return refuse(`There is no thread ${id}.`);
  return {
    ok: true,
    record: {
      ...record,
      threads: record.threads.map((t) => {
        if (t.id !== id) return t;
        const { resolved: _was, ...rest } = t;
        return resolved ? { ...rest, resolved: true } : rest;
      }),
    },
  };
}

/** These comments went to the agent now; one sent before keeps when it went. Unknown ids are passed over. */
export function markThreadsSent(record: PlanRecord, ids: Iterable<string>, now: string): PlanChange {
  const sent = new Set(ids);
  return { ok: true, record: { ...record, threads: record.threads.map((t) => (sent.has(t.id) && !t.sentAt ? { ...t, sentAt: now } : t)) } };
}

export interface AnswerInput {
  /** The decision's id (`d1`, not `decision:d1`). */
  decision: string;
  option: string;
  note?: string;
}

/** The user's answer to a decision of the current revision. Not while it is approved: request changes first. */
export function answerDecision(record: PlanRecord, input: AnswerInput): PlanChange {
  const cur = currentRevision(record);
  if (!cur) return refuse('There is no plan to answer.');
  if (record.status === 'approved') {
    return refuse(`Revision ${cur.n} is approved; request changes to reopen it before changing an answer.`);
  }
  const d = cur.plan.decisions.find((x) => x.id === input.decision);
  if (!d) return refuse(`Revision ${cur.n} of the plan has no decision ${input.decision}.`);
  if (!d.options.some((o) => o.id === input.option)) return refuse(`Decision ${d.id} has no option ${input.option}.`);
  const note = input.note?.trim() ?? '';
  if (note.length > MAX_ANSWER_NOTE_CHARS) {
    return refuse(`A note on an answer holds at most ${MAX_ANSWER_NOTE_CHARS} characters; this one has ${note.length}.`);
  }
  const answer: PlanAnswer = note ? { option: input.option, note } : { option: input.option };
  return { ok: true, record: { ...record, answers: { ...record.answers, [d.id]: answer } } };
}

/** The ids of the current revision's decisions with no answer (or one naming an option it no longer has). */
export function unansweredDecisions(record: PlanRecord): string[] {
  const plan = currentPlan(record);
  return plan ? plan.decisions.filter((d) => !chosenOption(record, d)).map((d) => d.id) : [];
}

/**
 * What Request changes would send the agent: the user's comments not sent yet, and the critic's doubts not sent yet
 * that the user left unresolved (resolving one is how it is kept back) — on any revision.
 */
export function unsentForAgent(record: PlanRecord): Thread[] {
  return record.threads.filter((t) => !t.sentAt && (t.author === 'user' || (t.author === 'critic' && !t.resolved)));
}

/**
 * What the agent may read of the threads (`dirigent plan status`, `planAgentView`): its own messages, and the user's and
 * the critic's once Request changes sent them — until then they are the user's drafts ("nothing reaches the agent
 * yet") — or once the plan is approved.
 */
export function readableByAgent(record: PlanRecord, t: Thread): boolean {
  return t.author === 'agent' || !!t.sentAt || record.status === 'approved';
}

/**
 * Send the plan back: one note with every unsent comment and the decisions answered away from the agent's default,
 * those comments marked sent, the status `changes`. Also after approval, which it lifts. Refused with nothing to send
 * (SC6).
 */
export function requestChanges(record: PlanRecord, now: string): PlanChange<{ note: string; sent: string[] }> {
  const cur = currentRevision(record);
  if (!cur) return refuse('There is no plan to send back.');
  const threads = unsentForAgent(record);
  if (threads.length === 0 && differingAnswers(record).length === 0) {
    return refuse("There is nothing to send: comment on the plan, or answer a decision differently from the agent's default, first.");
  }
  const note = changesNote(record, threads);
  const sent = threads.map((t) => t.id);
  const marked = markThreadsSent(record, sent, now);
  if (!marked.ok) return marked;
  return { ok: true, note, sent, record: { ...marked.record, status: 'changes', approved: null, seen: true } };
}

/** Approve the current revision: every decision must have an answer (SC7). Returns the note for the agent. */
export function approve(record: PlanRecord, now: string): PlanChange<{ note: string }> {
  const cur = currentRevision(record);
  if (!cur) return refuse('There is no plan to approve.');
  if (record.approved?.rev === cur.n) return refuse(`Revision ${cur.n} is approved already.`);
  const missing = unansweredDecisions(record);
  if (missing.length > 0) {
    const one = missing.length === 1;
    return refuse(
      `${missing.length} decision${one ? ' still needs' : 's still need'} an answer (${missing.join(', ')}): answer every decision before approving.`,
    );
  }
  const next: PlanRecord = { ...record, status: 'approved', approved: { rev: cur.n, at: now }, seen: true };
  return { ok: true, record: next, note: approvalNote(next) };
}

/** The user has looked at it since it came in. */
export function markSeen(record: PlanRecord): PlanChange {
  return { ok: true, record: { ...record, seen: true } };
}

const PLAN_MODES: readonly PlanMode[] = ['off', 'always', 'data-model'];

/** The session's own mode; null: the repo's, else the global setting. */
export function setMode(record: PlanRecord, mode: PlanMode | null): PlanChange {
  if (mode !== null && !PLAN_MODES.includes(mode)) return refuse(`There is no plan mode ${String(mode)}.`);
  return { ok: true, record: { ...record, mode } };
}

export function setCritic(record: PlanRecord, critic: PlanRecord['critic']): PlanChange {
  return { ok: true, record: { ...record, critic } };
}

export interface CriticDoubt {
  anchor: string;
  level: 'blocking' | 'question';
  text: string;
}

/**
 * The critic's doubts on revision `rev` become threads by `critic` — only while `rev` is still the current revision
 * (a later one makes them moot: the record is returned as it was). A doubt on an element the revision doesn't have is
 * put on `intent`; empty ones are skipped and at most `MAX_CRITIC_DOUBTS` are kept. The critic is then `done`.
 *
 * Run again on the same revision, its new doubts replace that revision's earlier ones the user hasn't acted on — not
 * sent, not resolved, no reply (`replaced`: their ids); a doubt the user acted on is kept.
 */
export function addCriticDoubts(
  record: PlanRecord,
  rev: number,
  doubts: readonly CriticDoubt[],
  now: string,
  newId: () => string,
): PlanChange<{ added: Thread[]; replaced: string[] }> {
  const cur = currentRevision(record);
  if (!cur || cur.n !== rev) return { ok: true, record, added: [], replaced: [] };
  const replied = new Set(record.threads.flatMap((t) => (t.parentId !== undefined ? [t.parentId] : [])));
  const replaced = record.threads
    .filter((t) => t.author === 'critic' && t.rev === rev && t.parentId === undefined && !t.sentAt && !t.resolved && !replied.has(t.id))
    .map((t) => t.id);
  const kept = replaced.length > 0 ? record.threads.filter((t) => !replaced.includes(t.id)) : record.threads;
  const ids = elementIds(cur.plan);
  const added: Thread[] = [];
  for (const d of doubts) {
    if (added.length >= MAX_CRITIC_DOUBTS) break;
    const body = d.text.trim().slice(0, MAX_COMMENT_CHARS);
    if (!body) continue;
    added.push({
      id: newId(),
      anchor: ids.has(d.anchor) ? d.anchor : anchor.intent,
      rev,
      author: 'critic',
      body,
      at: now,
      level: d.level === 'blocking' ? 'blocking' : 'question',
    });
  }
  return { ok: true, added, replaced, record: { ...record, threads: [...kept, ...added], critic: { rev, status: 'done' } } };
}

// ---------------------------------------------------------------------------------------------------------------
// The stored shape

type Check = (v: unknown) => boolean;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isInt = (v: unknown): v is number => Number.isInteger(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const optional = (v: unknown, check: Check) => v === undefined || check(v);
const listOf = (v: unknown, check: Check) => Array.isArray(v) && v.every(check);
const oneOf =
  (values: readonly string[]): Check =>
  (v) =>
    isStr(v) && values.includes(v);

const STATUSES: readonly PlanStatus[] = ['none', 'review', 'changes', 'approved'];
const AUTHORS: readonly ThreadAuthor[] = ['user', 'agent', 'critic'];
const CRITIC_STATUSES: readonly PlanCriticStatus[] = ['running', 'done', 'failed', 'off'];

const isThread: Check = (v) =>
  isObj(v) &&
  isStr(v.id) &&
  isStr(v.anchor) &&
  isInt(v.rev) &&
  oneOf(AUTHORS)(v.author) &&
  isStr(v.body) &&
  isStr(v.at) &&
  optional(v.parentId, isStr) &&
  optional(v.resolved, isBool) &&
  optional(v.sentAt, isStr) &&
  optional(v.level, oneOf(['blocking', 'question']));

const isLint: Check = (v) => isObj(v) && isStr(v.id) && isStr(v.anchor) && oneOf(['warn', 'note'])(v.level) && isStr(v.text);

const named: Check = (v) => isObj(v) && isStr(v.name);
const withId =
  (...texts: string[]): Check =>
  (v) =>
    isObj(v) && isStr(v.id) && texts.every((k) => isStr(v[k]));

const isEntity: Check = (v) =>
  isObj(v) &&
  isStr(v.name) &&
  isStr(v.change) &&
  listOf(v.fields, named) &&
  listOf(v.indexes, named) &&
  Array.isArray(v.readBy) &&
  Array.isArray(v.writtenBy);

/**
 * The plan inside a stored revision, checked as far as the record's own code walks it (its elements, labels and the
 * notes): it was validated in full when it was submitted (`parsePlan`).
 */
const isStoredPlan: Check = (v) => {
  if (!isObj(v) || v.version !== 1 || !isStr(v.title)) return false;
  const { intent, dataModel, code } = v;
  return (
    isObj(intent) &&
    isStr(intent.ask) &&
    isStr(intent.approach) &&
    listOf(intent.alternatives, withId('title')) &&
    Array.isArray(intent.outOfScope) &&
    isObj(dataModel) &&
    listOf(dataModel.entities, isEntity) &&
    listOf(dataModel.relations, (r) => withId('from', 'to')(r) && optional((r as Record<string, unknown>).via, isStr)) &&
    listOf(dataModel.migration, withId('title')) &&
    isObj(code) &&
    listOf(code.behaviours, (b) => withId('claim')(b) && listOf((b as Record<string, unknown>).calls, withId('text'))) &&
    listOf(code.contracts, withId('signature')) &&
    Array.isArray(code.tests) &&
    listOf(v.decisions, (d) => withId('question', 'default')(d) && listOf((d as Record<string, unknown>).options, withId('label'))) &&
    listOf(v.risks, withId('text'))
  );
};

const isRevision: Check = (v) => isObj(v) && isInt(v.n) && isStr(v.at) && isStoredPlan(v.plan) && listOf(v.lint, isLint);

/** A stored row is read as `unknown` and shape-checked (§5.5): one that isn't a plan record is no plan. */
export function isPlanRecord(value: unknown): value is PlanRecord {
  if (!isObj(value)) return false;
  const { mode, revisions, status, seen, threads, answers, approved, critic } = value;
  return (
    (mode === null || oneOf(PLAN_MODES)(mode)) &&
    listOf(revisions, isRevision) &&
    oneOf(STATUSES)(status) &&
    isBool(seen) &&
    listOf(threads, isThread) &&
    isObj(answers) &&
    Object.values(answers).every((a) => isObj(a) && isStr(a.option) && optional(a.note, isStr)) &&
    (approved === null || (isObj(approved) && isInt(approved.rev) && isStr(approved.at))) &&
    (critic === null || (isObj(critic) && isInt(critic.rev) && oneOf(CRITIC_STATUSES)(critic.status) && optional(critic.error, isStr)))
  );
}
