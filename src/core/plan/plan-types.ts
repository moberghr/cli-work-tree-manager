/**
 * TYPES ONLY — a session's plan (format v1), the record work keeps of it, and the parts the wire carries. The browser
 * SPA and the demo import this file, so it holds no runtime code and imports nothing.
 *
 * A plan is written by the session's agent as JSON and read strictly by `plan-schema.ts`; the types below are its
 * shape after parsing, with every list present (an omitted list is an empty one). Every element that can be
 * commented on has an id (`plan-elements.ts`).
 */

/** Whether a session must plan before it edits: never, always, or only for files that look like the data model. */
export type PlanMode = 'off' | 'always' | 'data-model';

/** Where a session's plan stands: none submitted, waiting on the user, sent back with comments, or approved. */
export type PlanStatus = 'none' | 'review' | 'changes' | 'approved';

/** What a field, index, call's file or contract does in this change. Absent on a field or index: unchanged. */
export type MemberChange = 'new' | 'changed' | 'removed';

/** What an entity or relation does in this change; `existing` is an unchanged neighbour, shown for context. */
export type EntityChange = 'new' | 'changed' | 'removed' | 'existing';

/** A call in a behaviour's tree: added, changed, removed, or there already and shown for context. */
export type CallMark = 'new' | 'changed' | 'removed' | 'context';

export type FieldKey = 'pk' | 'fk' | 'unique';
export type RelationKind = 'n-1' | '1-1' | '1-n' | 'n-n';
export type ContractKind = 'endpoint' | 'command' | 'event' | 'type' | 'setting';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface PlanAlternative {
  id: string;
  title: string;
  whyNot: string;
}

export interface PlanConfidence {
  level: ConfidenceLevel;
  why: string;
}

export interface PlanIntent {
  /** The user's own words. */
  ask: string;
  /** One paragraph: what will be built and how. */
  approach: string;
  alternatives: PlanAlternative[];
  outOfScope: string[];
  confidence?: PlanConfidence;
}

export interface PlanField {
  name: string;
  type: string;
  /** Absent: unchanged. */
  change?: MemberChange;
  /** Absent: not said. */
  nullable?: boolean;
  key?: FieldKey;
  default?: string;
  /** The definition before, for a changed field. */
  was?: string;
  note?: string;
}

export interface PlanIndex {
  name: string;
  fields: string[];
  unique?: boolean;
  /** Absent: unchanged. */
  change?: MemberChange;
}

/** Where an entity is read or written: a function's name, and its file (`path:line`) when known. */
export interface PlanCodeRef {
  where: string;
  file?: string;
}

export interface PlanEntity {
  /** Its name in code; part of element ids, so it holds no whitespace, `.`, `:` or `/`. */
  name: string;
  change: EntityChange;
  table?: string;
  /** Where it is defined (`path:line`). */
  source?: string;
  summary?: string;
  fields: PlanField[];
  indexes: PlanIndex[];
  readBy: PlanCodeRef[];
  writtenBy: PlanCodeRef[];
}

export interface PlanRelation {
  id: string;
  /** Entity names. One that names no entity of the plan is a lint warning, not an error. */
  from: string;
  to: string;
  kind: RelationKind;
  via?: string;
  onDelete?: string;
  /** Absent: an existing relation, shown for context. */
  change?: EntityChange;
  note?: string;
}

/** A migration step, in the order they run. */
export interface PlanStep {
  id: string;
  title: string;
  detail?: string;
  sql?: string;
  file?: string;
  /** It drops or narrows something that holds data. */
  destructive: boolean;
  backfill?: string;
  lock?: string;
  rollback?: string;
}

export interface PlanDataModel {
  entities: PlanEntity[];
  relations: PlanRelation[];
  migration: PlanStep[];
}

export interface PlanCall {
  id: string;
  /** 0 for the first call; each at most one deeper than the call before it. */
  depth: number;
  mark: CallMark;
  text: string;
  file?: string;
  line?: number;
  note?: string;
}

export interface PlanFile {
  path: string;
  change: MemberChange;
}

export interface PlanBehaviour {
  id: string;
  /** One sentence: what is true once it is built. */
  claim: string;
  calls: PlanCall[];
  files: PlanFile[];
}

export interface PlanContract {
  id: string;
  kind: ContractKind;
  signature: string;
  change: MemberChange;
}

export interface PlanTest {
  path: string;
  covers: string;
}

export interface PlanCode {
  behaviours: PlanBehaviour[];
  contracts: PlanContract[];
  tests: PlanTest[];
}

export interface PlanOption {
  id: string;
  label: string;
  detail?: string;
  /** What changes in the plan if it is chosen. */
  effect?: string;
}

export interface PlanDecision {
  id: string;
  question: string;
  /** The id of the element it changes (`field:Message.sendAt`). */
  anchor?: string;
  options: PlanOption[];
  /** The id of the option the agent would take. */
  default: string;
  why?: string;
}

export interface PlanRisk {
  id: string;
  text: string;
  mitigation?: string;
}

export interface Plan {
  version: 1;
  title: string;
  intent: PlanIntent;
  dataModel: PlanDataModel;
  code: PlanCode;
  decisions: PlanDecision[];
  risks: PlanRisk[];
}

/** What a problem in a submitted plan is: where it is (`dataModel.entities[2].fields[0].type`; '' for the plan as a whole) and what is wrong. */
export interface PlanIssue {
  path: string;
  message: string;
}

export type PlanElementKind =
  'intent' | 'alternative' | 'entity' | 'field' | 'index' | 'relation' | 'step' | 'behaviour' | 'call' | 'contract' | 'decision' | 'risk';

/** An element of a plan that can be commented on. */
export interface PlanElement {
  /** Its anchor: `entity:Message`, `field:Message.sendAt`, `call:b1/c2`, … */
  id: string;
  kind: PlanElementKind;
  /** How a person reads it: `Message.sendAt`, `Step m1: Add scheduled_messages`. */
  label: string;
  /** Its own content (not its children's) as canonical JSON: equal in two revisions when it did not change. */
  signature: string;
}

/** An element in a revision diff (`plan-diff.ts`): its id, and how a person reads it. */
export interface PlanDiffItem {
  id: string;
  kind: PlanElementKind;
  label: string;
}

/** What changed between two revisions, by element id; each list in the order the elements appear in the plan. */
export interface PlanDiff {
  added: PlanDiffItem[];
  removed: PlanDiffItem[];
  changed: PlanDiffItem[];
}

/** A check's finding on a plan (`plan-lint.ts`), on the element it is about. */
export interface LintFinding {
  id: string;
  anchor: string;
  level: 'warn' | 'note';
  text: string;
}

export type ThreadAuthor = 'user' | 'agent' | 'critic';

/** A comment on an element of a plan, or a reply to one (`parentId`). */
export interface Thread {
  id: string;
  /** The element's id. */
  anchor: string;
  /** The revision it was written on. */
  rev: number;
  author: ThreadAuthor;
  body: string;
  at: string;
  parentId?: string;
  resolved?: boolean;
  /** When it went to the agent; absent: not yet. */
  sentAt?: string;
  /** A critic's doubt: how grave the critic calls it. Neither holds approval: only an unanswered decision does. */
  level?: 'blocking' | 'question';
}

export interface PlanRevision {
  n: number;
  at: string;
  plan: Plan;
  lint: LintFinding[];
}

export interface PlanAnswer {
  option: string;
  note?: string;
}

export type PlanCriticStatus = 'running' | 'done' | 'failed' | 'off';

/** A session's plan as work keeps it (state.db `session_plans`). */
export interface PlanRecord {
  /** The session's own choice; null: the repo's, else the global setting. */
  mode: PlanMode | null;
  /** The last 10. */
  revisions: PlanRevision[];
  status: PlanStatus;
  /** The user looked since it last came in for review. */
  seen: boolean;
  threads: Thread[];
  /** By decision id. */
  answers: Record<string, PlanAnswer>;
  approved: { rev: number; at: string } | null;
  critic: { rev: number; status: PlanCriticStatus; error?: string } | null;
}

// ---------------------------------------------------------------------------------------------------------------
// What the wire carries (`plan-wire.ts` builds them: `sessionPlanWire`, `planWire`)

/** A session's plan as its row says it (`SessionWire.plan`): where it stands, in a line. Absent: no plan. */
export interface SessionPlanWire {
  /** Never `none` (no plan: no row field). */
  status: PlanStatus;
  /** The user looked since it last came in for review. */
  seen: boolean;
  /** The current revision's number. */
  rev: number;
  /** "Plan to review · revision 2 · 3 decisions to answer", "Changes asked · revision 2", "Plan approved · revision 3". */
  line: string;
}

/** An element of the current revision as the page needs it: its id, its kind, and how a person reads it. */
export interface PlanElementWire {
  id: string;
  kind: PlanElementKind;
  label: string;
}

/** A message of a thread as the page shows it. */
export interface PlanMessageWire {
  id: string;
  author: ThreadAuthor;
  body: string;
  at: string;
  /** It reached the agent: the agent's own, or one Request changes sent. */
  sent: boolean;
}

/** A thread (a top-level comment) with its replies, as the page shows it. */
export interface PlanThreadWire extends PlanMessageWire {
  /** The element's id. */
  anchor: string;
  /** The element's label in the current revision, else in the revision it was written on, else its id. */
  label: string;
  /** The current revision still has the element. */
  inPlan: boolean;
  /** The revision it was written on. */
  rev: number;
  resolved: boolean;
  /** A critic's doubt: how grave the critic calls it (neither holds approval). */
  level?: 'blocking' | 'question';
  /** In the order they were written. */
  replies: PlanMessageWire[];
}

/** A plan's size, as its size line says it. Files: the behaviours' files, each path once. */
export interface PlanSize {
  entities: { total: number; new: number; changed: number; removed: number };
  steps: { total: number; destructive: number };
  files: { total: number; new: number; changed: number; removed: number };
  decisions: number;
  behaviours: number;
}

/** GET /api/sessions/:id/plan — the mode and the plan, with what the page shows already computed. */
export interface PlanWire {
  mode: {
    /** The mode that holds. */
    effective: PlanMode;
    /** The session's own choice; null: the repo's or the global setting. */
    own: PlanMode | null;
    /** Where `effective` came from. */
    source: 'session' | 'repo' | 'global' | 'default';
    /** `effective` in words. */
    label: string;
  };
  status: PlanStatus;
  critic: PlanRecord['critic'];
  /** The current revision; null before the first submit. */
  current: null | {
    rev: number;
    at: string;
    plan: Plan;
    /** Its checks, each with its element's label. */
    lint: Array<LintFinding & { label: string }>;
    /** Every element of it, in the order the page shows them. */
    elements: PlanElementWire[];
    /** What changed since the revision before; null for the first one kept. */
    diff: PlanDiff | null;
    size: PlanSize;
  };
  /** Every revision kept, oldest first. */
  revisions: Array<{ n: number; at: string }>;
  /** Every thread, in the order they were started. */
  threads: PlanThreadWire[];
  /** By decision id. */
  answers: Record<string, PlanAnswer>;
  /** The current revision's decisions with no answer yet (their ids). */
  unanswered: string[];
  /** The comments Request changes would send the agent. */
  unsent: number;
  approved: PlanRecord['approved'];
  /** Approve would be taken now (the server's own rule). */
  canApprove: boolean;
  /** Request changes would be taken now (the server's own rule). */
  canRequestChanges: boolean;
  /** Why Approve would be refused, in words; empty when it wouldn't be. */
  blockers: string[];
}

/** GET /api/sessions/:id/plan/revision/:n — an earlier revision, to read. */
export interface PlanRevisionWire {
  rev: number;
  at: string;
  plan: Plan;
  /** Its checks, each with its element's label. */
  lint: Array<LintFinding & { label: string }>;
  elements: PlanElementWire[];
}

/** A file the plan names, and what the plan says it does to it (null: the plan doesn't say — a test, a migration step's file). */
export interface PlanResultFile {
  path: string;
  change: MemberChange | null;
}

/**
 * The plan against what the session changed (`plan-result.ts`, SC12). The file lists are exact; whether an entity's
 * or a field's name was seen in the added lines is a hint only.
 */
export interface PlanResult {
  /** The files the plan names, each once. */
  plannedFiles: number;
  /** Of those, the ones the changes touch. */
  touchedFiles: number;
  /** Planned files the changes don't touch. */
  untouched: PlanResultFile[];
  /** Changed files the plan doesn't name; `dataModel`: one that looks like the data model. */
  unplanned: Array<{ path: string; dataModel: boolean }>;
  /** The paths of `unplanned` that look like the data model. */
  unplannedDataModel: string[];
  /** The new and changed entities, and their new and changed fields: whether the name shows in the added lines (a hint). */
  entities: Array<{
    name: string;
    change: 'new' | 'changed';
    seen: boolean;
    fields: Array<{ name: string; change: 'new' | 'changed'; seen: boolean }>;
  }>;
  /** The migration steps, each with whether its file was touched (null: it names none). */
  steps: Array<{ id: string; title: string; file?: string; fileTouched: boolean | null }>;
  /** `9 of 11 planned files touched · 2 files outside the plan (1 in the data model)`. */
  summary: string;
}
