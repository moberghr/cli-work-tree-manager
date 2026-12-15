/**
 * PURE — what is given of a session's plan record: to the page (`planWire`, an earlier revision: `planRevisionWire`),
 * to the session's row (`sessionPlanWire`), the size line (`planSize`, `planSizeLine`), the threads as the user sees
 * them (`planThreads`), and the agent's own view (`planAgentView`, `dirigent plan status`). Built from the record by the
 * same transitions the routes run (`plan-state.ts`), so what a page or the agent is shown can't disagree with them.
 */

import { diffPlans } from './plan-diff.js';
import { elementLabel, labelFor, labelledLint, planElements } from './plan-elements.js';
import type { PlanModeSource } from './plan-mode.js';
import { answerOf, chosenOption, currentPlan, currentRevision } from './plan-record.js';
import { approve, readableByAgent, requestChanges, unansweredDecisions, unsentForAgent } from './plan-state.js';
import type {
  EntityChange,
  LintFinding,
  MemberChange,
  Plan,
  PlanMessageWire,
  PlanMode,
  PlanRecord,
  PlanRevisionWire,
  PlanSize,
  PlanStatus,
  PlanThreadWire,
  PlanWire,
  SessionPlanWire,
  Thread,
  ThreadAuthor,
} from './plan-types.js';

/** A plan's size: its entities by change, its migration steps, the behaviours' files (each path once), decisions, behaviours. */
export function planSize(plan: Plan): PlanSize {
  const { entities, migration } = plan.dataModel;
  const files = new Map<string, MemberChange>();
  for (const b of plan.code.behaviours) for (const f of b.files) if (!files.has(f.path)) files.set(f.path, f.change);
  const changes = [...files.values()];
  const entitiesBy = (c: EntityChange) => entities.filter((e) => e.change === c).length;
  const filesBy = (c: MemberChange) => changes.filter((v) => v === c).length;
  return {
    entities: { total: entities.length, new: entitiesBy('new'), changed: entitiesBy('changed'), removed: entitiesBy('removed') },
    steps: { total: migration.length, destructive: migration.filter((s) => s.destructive).length },
    files: { total: files.size, new: filesBy('new'), changed: filesBy('changed'), removed: filesBy('removed') },
    decisions: plan.decisions.length,
    behaviours: plan.code.behaviours.length,
  };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `4 entities (1 new, 1 changed) · 3 migration steps (1 destructive) · 9 files (+5 ~4) · 3 decisions` */
export function planSizeLine(size: PlanSize): string {
  const { entities, steps, files } = size;
  const changes = (['new', 'changed', 'removed'] as const).filter((c) => entities[c] > 0).map((c) => `${entities[c]} ${c}`);
  const marks = (
    [
      ['new', '+'],
      ['changed', '~'],
      ['removed', '−'],
    ] as const
  )
    .filter(([c]) => files[c] > 0)
    .map(([c, mark]) => `${mark}${files[c]}`);
  return [
    `${count(entities.total, 'entity', 'entities')}${changes.length ? ` (${changes.join(', ')})` : ''}`,
    `${count(steps.total, 'migration step')}${steps.destructive ? ` (${steps.destructive} destructive)` : ''}`,
    `${count(files.total, 'file')}${marks.length ? ` (${marks.join(' ')})` : ''}`,
    count(size.decisions, 'decision'),
  ].join(' · ');
}

/**
 * The threads as the user sees them: every top-level comment, in the order they were started, with its replies in
 * order; each with its element's label (in the current revision, else in the one it was written on, else its id),
 * whether the current revision still has that element, and whether it reached the agent.
 */
export function planThreads(record: PlanRecord): PlanThreadWire[] {
  const plan = currentPlan(record);
  const message = (t: Thread): PlanMessageWire => ({
    id: t.id,
    author: t.author,
    body: t.body,
    at: t.at,
    sent: t.author === 'agent' || !!t.sentAt,
  });
  return record.threads
    .filter((t) => t.parentId === undefined)
    .map((t): PlanThreadWire => {
      const now = plan ? elementLabel(plan, t.anchor) : undefined;
      const then = record.revisions.find((r) => r.n === t.rev)?.plan;
      return {
        ...message(t),
        anchor: t.anchor,
        label: now ?? labelFor(then, t.anchor),
        inPlan: now !== undefined,
        rev: t.rev,
        resolved: t.resolved === true,
        ...(t.level ? { level: t.level } : {}),
        replies: record.threads.filter((r) => r.parentId === t.id).map(message),
      };
    });
}

/**
 * The plan as the page gets it (GET …/plan): the mode it is given, the current revision with its lint (labelled), its
 * elements, the diff against the revision before and its size; the threads; the answers; and what Approve and Request
 * changes would do — by the same transitions the routes run, so the buttons can't disagree with the server.
 */
export function planWire(record: PlanRecord, mode: PlanWire['mode']): PlanWire {
  const cur = currentRevision(record);
  const before = record.revisions.length > 1 ? record.revisions[record.revisions.length - 2] : null;
  const approval = approve(record, '');
  return {
    mode,
    status: record.status,
    critic: record.critic,
    current: cur
      ? {
          rev: cur.n,
          at: cur.at,
          plan: cur.plan,
          lint: labelledLint(cur.plan, cur.lint),
          elements: planElements(cur.plan).map(({ id, kind, label }) => ({ id, kind, label })),
          diff: before ? diffPlans(before.plan, cur.plan) : null,
          size: planSize(cur.plan),
        }
      : null,
    revisions: record.revisions.map(({ n, at }) => ({ n, at })),
    threads: planThreads(record),
    answers: Object.fromEntries(Object.entries(record.answers)),
    unanswered: unansweredDecisions(record),
    unsent: unsentForAgent(record).length,
    approved: record.approved,
    canApprove: approval.ok,
    canRequestChanges: requestChanges(record, '').ok,
    blockers: approval.ok ? [] : [approval.error],
  };
}

/** An earlier revision as the page reads it (GET …/plan/revision/:n); null when the record doesn't keep revision `n`. */
export function planRevisionWire(record: PlanRecord, n: number): PlanRevisionWire | null {
  const rev = record.revisions.find((r) => r.n === n);
  if (!rev) return null;
  const elements = planElements(rev.plan).map(({ id, kind, label }) => ({ id, kind, label }));
  return { rev: rev.n, at: rev.at, plan: rev.plan, lint: labelledLint(rev.plan, rev.lint), elements };
}

/** The session row's plan (`SessionWire.plan`); undefined with no plan. */
export function sessionPlanWire(record: PlanRecord): SessionPlanWire | undefined {
  const cur = currentRevision(record);
  if (record.status === 'none' || !cur) return undefined;
  const revision = `revision ${cur.n}`;
  let line: string;
  if (record.status === 'review') {
    const open = unansweredDecisions(record).length;
    line = ['Plan to review', revision, ...(open ? [`${count(open, 'decision')} to answer`] : [])].join(' · ');
  } else if (record.status === 'changes') line = `Changes asked · ${revision}`;
  else line = `Plan approved · ${revision}`;
  return { status: record.status, seen: record.seen, rev: cur.n, line };
}

// ---------------------------------------------------------------------------------------------------------------
// What the agent reads (`dirigent plan status`)

/** A thread as the agent reads it (`dirigent plan status --json`): the first comment, with its replies in order. */
export interface PlanAgentThread {
  id: string;
  anchor: string;
  /** The element's label in the current revision, else in the revision it was written on, else its id. */
  label: string;
  /** Whether the current revision still has the element. */
  inPlan: boolean;
  rev: number;
  author: ThreadAuthor;
  body: string;
  at: string;
  resolved: boolean;
  /** A critic's doubt: how grave the critic calls it (neither holds approval). */
  level?: 'blocking' | 'question';
  replies: Array<{ id: string; author: ThreadAuthor; body: string; at: string }>;
}

/** The plan as its agent reads it: `dirigent plan status --json`. */
export interface PlanAgentView {
  mode: { effective: PlanMode; own: PlanMode | null; source: PlanModeSource };
  status: PlanStatus;
  /** The current revision's number; null before the first submit. */
  rev: number | null;
  /** The current revision is approved: the agent may implement it. */
  approved: boolean;
  title: string | null;
  /** The threads the agent may read (`readableByAgent`): its own, and the others once they were sent to it (or the plan was approved). */
  threads: PlanAgentThread[];
  /** The current revision's decisions the user answered. */
  answers: Array<{ decision: string; question: string; option: string; label: string; isDefault: boolean; note?: string }>;
  /** The current revision's decisions with no answer yet. */
  unanswered: Array<{ decision: string; question: string }>;
  /** The current revision's checks, each with its element's label. */
  lint: Array<LintFinding & { label: string }>;
}

/**
 * What the session's agent is given of its plan (`dirigent plan status`): `mode` as it holds, the status, whether it may
 * implement, the threads it may read — grouped as the page's (`planThreads`), so the two can't drift —, the answers,
 * the decisions still open and the checks.
 */
export function planAgentView(record: PlanRecord, mode: PlanAgentView['mode']): PlanAgentView {
  const cur = currentRevision(record);
  const plan = cur?.plan ?? null;
  const readable = { ...record, threads: record.threads.filter((t) => readableByAgent(record, t)) };
  const threads = planThreads(readable).map((t): PlanAgentThread => ({
    id: t.id,
    anchor: t.anchor,
    label: t.label,
    inPlan: t.inPlan,
    rev: t.rev,
    author: t.author,
    body: t.body,
    at: t.at,
    resolved: t.resolved,
    ...(t.level ? { level: t.level } : {}),
    replies: t.replies.map((r) => ({ id: r.id, author: r.author, body: r.body, at: r.at })),
  }));
  const decisions = plan?.decisions ?? [];
  const missing = new Set(unansweredDecisions(record));
  const answers = decisions.flatMap((d) => {
    const a = answerOf(record, d.id);
    const option = chosenOption(record, d);
    if (!a || !option) return [];
    return [
      {
        decision: d.id,
        question: d.question,
        option: option.id,
        label: option.label,
        isDefault: option.id === d.default,
        ...(a.note ? { note: a.note } : {}),
      },
    ];
  });
  return {
    mode,
    status: record.status,
    rev: cur?.n ?? null,
    approved: record.status === 'approved' && record.approved?.rev === cur?.n,
    title: plan?.title ?? null,
    threads,
    answers,
    unanswered: decisions.filter((d) => missing.has(d.id)).map((d) => ({ decision: d.id, question: d.question })),
    lint: plan && cur ? labelledLint(plan, cur.lint) : [],
  };
}
