/**
 * PURE — what the plan routes are asked, read: the request bodies (a comment, a resolve, an answer, a mode, the CLI's
 * nudge), a revision's number, the export's format; and the export itself (`planExport`). dirigent web's routes
 * (`session-plan-routes.ts`), the demo's (`demo-plan.ts`) and `dirigent plan export` read them the same way. Each parser
 * takes what the request held (`unknown`) and gives the value, or the words of the 400 to answer.
 */

import { planMarkdown } from './plan-markdown.js';
import type { AnswerInput, CommentInput } from './plan-state.js';
import type { Plan, PlanMode, PlanRecord } from './plan-types.js';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const optionalString = (v: unknown) => v === undefined || typeof v === 'string';
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** POST …/plan/comment: `{body, anchor?, parentId?}` — your comment, or your reply in a thread. */
export function parseCommentBody(body: unknown): Parsed<CommentInput> {
  if (!isObj(body) || typeof body.body !== 'string' || !optionalString(body.anchor) || !optionalString(body.parentId))
    return bad('expected {body: string, anchor?: string, parentId?: string}');
  return {
    ok: true,
    value: {
      body: body.body,
      ...(typeof body.anchor === 'string' ? { anchor: body.anchor } : {}),
      ...(typeof body.parentId === 'string' ? { parentId: body.parentId } : {}),
    },
  };
}

/** POST …/plan/resolve: `{id, resolved}`. */
export function parseResolveBody(body: unknown): Parsed<{ id: string; resolved: boolean }> {
  if (!isObj(body) || typeof body.id !== 'string' || typeof body.resolved !== 'boolean')
    return bad('expected {id: string, resolved: boolean}');
  return { ok: true, value: { id: body.id, resolved: body.resolved } };
}

/** POST …/plan/answer: `{decision, option, note?}`. */
export function parseAnswerBody(body: unknown): Parsed<AnswerInput> {
  if (!isObj(body) || typeof body.decision !== 'string' || typeof body.option !== 'string' || !optionalString(body.note))
    return bad('expected {decision: string, option: string, note?: string}');
  return {
    ok: true,
    value: { decision: body.decision, option: body.option, ...(typeof body.note === 'string' ? { note: body.note } : {}) },
  };
}

const MODES: ReadonlyArray<PlanMode | null> = ['off', 'always', 'data-model', null];

/** POST …/plan/mode: `{mode}` — the session's own mode; null takes it back (the repo's, else the global setting). */
export function parsePlanModeBody(body: unknown): Parsed<PlanMode | null> {
  if (!isObj(body) || !('mode' in body) || !MODES.includes(body.mode as PlanMode | null))
    return bad("expected {mode: 'off' | 'always' | 'data-model' | null}");
  return { ok: true, value: body.mode as PlanMode | null };
}

/**
 * POST …/plan/approve and …/plan/request-changes: `{rev}` — the revision you read. Required: the act is on what you
 * saw, so the route refuses once the agent handed in another (`staleRevision`).
 */
export function parseActBody(body: unknown): Parsed<number> {
  const rev = isObj(body) ? body.rev : undefined;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) return bad('expected {rev: number}: the revision you read');
  return { ok: true, value: rev };
}

/** Why an act on revision `read` is refused when the plan is at `current` now; null when they are the same. */
export function staleRevision(read: number, current: number): string | null {
  if (read === current) return null;
  return current ? `The plan is at revision ${current} now, not the revision ${read} you read: look at it again.` : 'No plan is handed in.';
}

type PlanChangedKind = 'submit' | 'reply' | 'mode';

/** POST …/plan/changed: `{kind}` — what the CLI wrote to the record. */
export function parseChangedBody(body: unknown): Parsed<PlanChangedKind> {
  const kind = isObj(body) ? body.kind : undefined;
  if (kind !== 'submit' && kind !== 'reply' && kind !== 'mode') return bad('kind: submit | reply | mode');
  return { ok: true, value: kind };
}

/** GET …/plan/revision/:n — `n` as the path gave it. */
export function parseRevisionNumber(raw: string | undefined): Parsed<number> {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return bad('n: a revision number');
  return { ok: true, value: n };
}

type PlanExportFormat = 'md' | 'json';

/** GET …/plan/export — `?format=`, md when not given. */
export function parseExportFormat(raw: string | undefined): Parsed<PlanExportFormat> {
  const format = raw ?? 'md';
  if (format !== 'md' && format !== 'json') return bad('format: md | json');
  return { ok: true, value: format };
}

/** A revision of the plan to export, or why there is none: no plan submitted, or no revision `n` kept (`kept`: those that are). */
type PlanExport =
  | { ok: true; rev: number; format: 'md'; markdown: string }
  | { ok: true; rev: number; format: 'json'; plan: Plan }
  | { ok: false; why: 'none' }
  | { ok: false; why: 'not-kept'; kept: number[] };

/**
 * Revision `n` of the plan (the current one when not given) as Markdown (`planMarkdown`; the answers and the status
 * belong to the current revision, so only it carries them) or as the plan itself (json).
 */
export function planExport(record: PlanRecord | null, format: PlanExportFormat, n?: number): PlanExport {
  const revs = record?.revisions ?? [];
  if (!record || !revs.length) return { ok: false, why: 'none' };
  const current = revs[revs.length - 1];
  const rev = n === undefined ? current : revs.find((r) => r.n === n);
  if (!rev) return { ok: false, why: 'not-kept', kept: revs.map((r) => r.n) };
  if (format === 'json') return { ok: true, rev: rev.n, format, plan: rev.plan };
  const markdown = planMarkdown(
    rev.plan,
    rev === current ? { answers: record.answers, status: record.status, rev: rev.n } : { rev: rev.n },
  );
  return { ok: true, rev: rev.n, format, markdown };
}
