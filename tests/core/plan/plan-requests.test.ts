import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { planMarkdown } from '../../../src/core/plan/plan-markdown.js';
import {
  parseAnswerBody,
  parseChangedBody,
  parseCommentBody,
  parseExportFormat,
  parsePlanModeBody,
  parseResolveBody,
  parseRevisionNumber,
  planExport,
} from '../../../src/core/plan/plan-requests.js';
import { answerDecision, emptyRecord, submitRevision, type PlanChange } from '../../../src/core/plan/plan-state.js';
import type { PlanRecord } from '../../../src/core/plan/plan-types.js';

/** What the plan routes are asked, read the same way by dirigent web's routes, the demo's and `dirigent plan export`. */
const NOW = '2026-12-09T10:00:00.000Z';

function ok<X extends object>(r: PlanChange<X>): PlanRecord {
  if (!r.ok) throw new Error(`refused: ${r.error}`);
  return r.record;
}

describe('the request bodies', () => {
  it('a comment: its body, and an anchor or a thread only when given as text', () => {
    expect(parseCommentBody({ body: 'Why?', anchor: 'intent' })).toEqual({ ok: true, value: { body: 'Why?', anchor: 'intent' } });
    expect(parseCommentBody({ body: 'Yes.', parentId: 't1', extra: 1 })).toEqual({ ok: true, value: { body: 'Yes.', parentId: 't1' } });
    const refusal = { ok: false, error: 'expected {body: string, anchor?: string, parentId?: string}' };
    for (const bad of [null, [], 'text', {}, { body: 1 }, { body: 'x', anchor: 2 }, { body: 'x', parentId: null }])
      expect(parseCommentBody(bad)).toEqual(refusal);
  });

  it('a resolve: a thread id and a flag', () => {
    expect(parseResolveBody({ id: 't1', resolved: false })).toEqual({ ok: true, value: { id: 't1', resolved: false } });
    for (const bad of [null, { id: 't1' }, { id: 1, resolved: true }, { id: 't1', resolved: 'yes' }])
      expect(parseResolveBody(bad)).toEqual({ ok: false, error: 'expected {id: string, resolved: boolean}' });
  });

  it('an answer: a decision, an option, a note only when given as text', () => {
    expect(parseAnswerBody({ decision: 'd1', option: 'o2' })).toEqual({ ok: true, value: { decision: 'd1', option: 'o2' } });
    expect(parseAnswerBody({ decision: 'd1', option: 'o2', note: 'n' })).toEqual({
      ok: true,
      value: { decision: 'd1', option: 'o2', note: 'n' },
    });
    for (const bad of [null, { decision: 'd1' }, { decision: 'd1', option: 'o1', note: 3 }])
      expect(parseAnswerBody(bad)).toEqual({ ok: false, error: 'expected {decision: string, option: string, note?: string}' });
  });

  it('a mode: one of the three, or null to take it back — the key must be there', () => {
    for (const mode of ['off', 'always', 'data-model', null]) expect(parsePlanModeBody({ mode })).toEqual({ ok: true, value: mode });
    for (const bad of [null, {}, { mode: 'default' }, { mode: undefined }, { mode: 'ALWAYS' }])
      expect(parsePlanModeBody(bad)).toEqual({ ok: false, error: "expected {mode: 'off' | 'always' | 'data-model' | null}" });
  });

  it("the CLI's nudge: submit, reply or mode", () => {
    for (const kind of ['submit', 'reply', 'mode']) expect(parseChangedBody({ kind })).toEqual({ ok: true, value: kind });
    for (const bad of [null, {}, { kind: 'approve' }])
      expect(parseChangedBody(bad)).toEqual({ ok: false, error: 'kind: submit | reply | mode' });
  });

  it("a revision's number: a whole number from 1", () => {
    expect(parseRevisionNumber('2')).toEqual({ ok: true, value: 2 });
    for (const bad of ['0', '-1', '1.5', 'x', undefined])
      expect(parseRevisionNumber(bad)).toEqual({ ok: false, error: 'n: a revision number' });
  });

  it("the export's format: md unless json is asked", () => {
    expect(parseExportFormat(undefined)).toEqual({ ok: true, value: 'md' });
    expect(parseExportFormat('json')).toEqual({ ok: true, value: 'json' });
    expect(parseExportFormat('pdf')).toEqual({ ok: false, error: 'format: md | json' });
  });
});

describe('planExport', () => {
  const twoRevisions = (): PlanRecord => {
    let r = ok(submitRevision(emptyRecord(), examplePlan(), [], NOW));
    r = ok(answerDecision(r, { decision: 'd1', option: 'o3' }));
    const second = examplePlan();
    second.title = 'Scheduled sends, revised';
    return ok(submitRevision(r, second, [], NOW));
  };

  it('no plan, or no such revision kept: says which', () => {
    expect(planExport(null, 'md')).toEqual({ ok: false, why: 'none' });
    expect(planExport(emptyRecord(), 'json')).toEqual({ ok: false, why: 'none' });
    expect(planExport(twoRevisions(), 'md', 5)).toEqual({ ok: false, why: 'not-kept', kept: [1, 2] });
  });

  it('the current revision by default; Markdown with the answers and status only for the current one', () => {
    const r = twoRevisions();
    const current = r.revisions[1];
    expect(planExport(r, 'md')).toEqual({
      ok: true,
      rev: 2,
      format: 'md',
      markdown: planMarkdown(current.plan, { answers: r.answers, status: r.status, rev: 2 }),
    });
    expect(planExport(r, 'md', 1)).toEqual({ ok: true, rev: 1, format: 'md', markdown: planMarkdown(r.revisions[0].plan, { rev: 1 }) });
    expect(planExport(r, 'json', 1)).toEqual({ ok: true, rev: 1, format: 'json', plan: r.revisions[0].plan });
  });
});
