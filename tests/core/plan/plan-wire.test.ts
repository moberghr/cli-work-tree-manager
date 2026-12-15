import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import {
  addComment,
  addCriticDoubts,
  answerDecision,
  approve,
  emptyRecord,
  markThreadsSent,
  type PlanChange,
  requestChanges,
  resolveThread,
  submitRevision,
} from '../../../src/core/plan/plan-state.js';
import {
  planAgentView,
  planRevisionWire,
  planSize,
  planSizeLine,
  planThreads,
  planWire,
  sessionPlanWire,
} from '../../../src/core/plan/plan-wire.js';
import type { LintFinding, Plan, PlanRecord } from '../../../src/core/plan/plan-types.js';

const NOW = '2026-12-09T10:00:00.000Z';
const LATER = '2026-12-09T11:00:00.000Z';
const LINT: LintFinding[] = [{ id: 'l1', anchor: 'entity:Message', level: 'note', text: 'A note.' }];

/** The accepted result of a transition (fails the test on a refusal). */
function ok<X extends object>(r: PlanChange<X>): Extract<PlanChange<X>, { ok: true }> {
  if (!r.ok) throw new Error(`refused: ${r.error}`);
  return r as Extract<PlanChange<X>, { ok: true }>;
}

/** Freezes the record all the way down: a transition that changed its input would throw. */
function frozen<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) frozen((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

const plan = (edit?: (p: Plan) => void): Plan => {
  const p = examplePlan();
  edit?.(p);
  return p;
};

/** A record with the example plan submitted as revision 1. */
const submitted = (p: Plan = plan()): PlanRecord => ok(submitRevision(emptyRecord(), p, LINT, NOW)).record;

/** Every decision of the example answered with the agent's default. */
const answered = (r: PlanRecord = submitted()): PlanRecord =>
  [
    ['d1', 'o2'],
    ['d2', 'o1'],
    ['d3', 'o1'],
  ].reduce((rec, [decision, option]) => ok(answerDecision(rec, { decision, option })).record, r);

let n = 0;
const comment = (r: PlanRecord, input: Parameters<typeof addComment>[1], author: 'user' | 'agent' = 'user', id = `t${++n}`) =>
  ok(addComment(r, input, author, NOW, id));

describe('planSize and planSizeLine', () => {
  it("counts the entities by change, the steps and the destructive ones, the behaviours' files (each path once), decisions, behaviours", () => {
    expect(planSize(plan())).toEqual({
      entities: { total: 4, new: 1, changed: 1, removed: 0 },
      steps: { total: 3, destructive: 1 },
      files: { total: 7, new: 4, changed: 3, removed: 0 },
      decisions: 3,
      behaviours: 3,
    });
    expect(planSizeLine(planSize(plan()))).toBe(
      '4 entities (1 new, 1 changed) · 3 migration steps (1 destructive) · 7 files (+4 ~3) · 3 decisions',
    );
  });

  it('says one in the singular and leaves out empty counts', () => {
    const one = plan((p) => {
      p.dataModel.entities = p.dataModel.entities.filter((e) => e.change === 'existing').slice(0, 1);
      p.dataModel.migration = p.dataModel.migration.filter((s) => !s.destructive).slice(0, 1);
      p.code.behaviours = [{ ...p.code.behaviours[0], files: [{ path: 'a.ts', change: 'removed' }] }];
      p.decisions = p.decisions.slice(0, 1);
    });
    expect(planSizeLine(planSize(one))).toBe('1 entity · 1 migration step · 1 file (−1) · 1 decision');
  });
});

describe('planThreads', () => {
  it("gives each thread with its replies, its element's label, whether the element is still there, and what reached the agent", () => {
    let r = submitted();
    r = comment(r, { anchor: 'entity:ScheduledMessage', body: 'Why a table?' }, 'user', 'u1').record;
    r = comment(r, { parentId: 'u1', body: 'It needs a worker.' }, 'agent', 'a1').record;
    r = ok(markThreadsSent(r, ['u1'], NOW)).record;
    r = comment(r, { parentId: 'u1', body: 'And then?' }, 'user', 'u2').record;
    r = comment(r, { anchor: 'step:m3', body: 'Risky.' }, 'user', 'u3').record;
    r = ok(resolveThread(r, 'u3', true)).record;
    r = ok(addCriticDoubts(r, 1, [{ anchor: 'intent', level: 'blocking', text: 'Doubt.' }], NOW, () => 'k1')).record;
    // Revision 2 drops step m3: its thread keeps the label it had.
    r = ok(
      submitRevision(
        r,
        plan((p) => (p.dataModel.migration = p.dataModel.migration.filter((s) => s.id !== 'm3'))),
        [],
        LATER,
      ),
    ).record;

    const threads = planThreads(r);
    expect(threads.map((t) => t.id)).toEqual(['u1', 'u3', 'k1']);
    expect(threads[0]).toMatchObject({
      anchor: 'entity:ScheduledMessage',
      label: 'Entity ScheduledMessage',
      inPlan: true,
      rev: 1,
      author: 'user',
      body: 'Why a table?',
      sent: true,
      resolved: false,
    });
    expect(threads[0].replies).toEqual([
      { id: 'a1', author: 'agent', body: 'It needs a worker.', at: NOW, sent: true },
      { id: 'u2', author: 'user', body: 'And then?', at: NOW, sent: false },
    ]);
    expect(threads[1]).toMatchObject({ anchor: 'step:m3', inPlan: false, resolved: true, sent: false });
    expect(threads[1].label).toMatch(/^Step m3: /);
    expect(threads[2]).toMatchObject({ author: 'critic', level: 'blocking', label: 'Intent', inPlan: true });
    expect('level' in threads[0]).toBe(false);
  });

  it("falls back to the element's id when no revision kept has it", () => {
    const r: PlanRecord = {
      ...submitted(),
      threads: [{ id: 'x', anchor: 'entity:Gone', rev: 0, author: 'user', body: 'b', at: NOW }],
    };
    expect(planThreads(r)[0]).toMatchObject({ label: 'entity:Gone', inPlan: false });
  });
});

describe('planWire', () => {
  const MODE = { effective: 'always' as const, own: null, source: 'global' as const, label: 'Always' };

  it('with no plan: no current revision, nothing to approve or send, why', () => {
    const w = planWire(emptyRecord(), MODE);
    expect(w).toMatchObject({
      mode: MODE,
      status: 'none',
      current: null,
      revisions: [],
      threads: [],
      unanswered: [],
      unsent: 0,
      canApprove: false,
      canRequestChanges: false,
    });
    expect(w.blockers).toEqual([expect.stringMatching(/no plan/)]);
  });

  it('the first revision: its lint labelled, its elements, no diff, its size; approval blocked by the decisions, in words', () => {
    const w = planWire(frozen(submitted()), MODE);
    expect(w.current?.rev).toBe(1);
    expect(w.current?.diff).toBeNull();
    expect(w.current?.lint).toEqual([{ ...LINT[0], label: 'Entity Message' }]);
    expect(w.current?.elements[0]).toEqual({ id: 'intent', kind: 'intent', label: 'Intent' });
    expect(w.current?.elements.every((e) => !('signature' in e))).toBe(true);
    expect(w.current?.size).toEqual(planSize(plan()));
    expect(w.revisions).toEqual([{ n: 1, at: NOW }]);
    expect(w.unanswered).toEqual(['d1', 'd2', 'd3']);
    expect(w.canApprove).toBe(false);
    expect(w.blockers).toEqual([expect.stringMatching(/3 decisions still need an answer/)]);
    expect(w.canRequestChanges).toBe(false);
  });

  it('a later revision: the diff against the one before; comments make Request changes possible; answers make Approve', () => {
    let r = ok(
      submitRevision(
        submitted(),
        plan((p) => (p.title = 'Scheduled sends, revised')),
        [],
        LATER,
      ),
    ).record;
    r = comment(r, { anchor: 'intent', body: 'Hm.' }, 'user', 'w1').record;
    r = answered(r);
    const w = planWire(r, MODE);
    expect(w.current?.rev).toBe(2);
    expect(w.current?.diff).toEqual({ added: [], removed: [], changed: [] }); // the title is no element
    expect(w.revisions.map((x) => x.n)).toEqual([1, 2]);
    expect(w.unsent).toBe(1);
    expect(w.canRequestChanges).toBe(true);
    expect(w.canApprove).toBe(true);
    expect(w.blockers).toEqual([]);
    expect(w.answers).toEqual(r.answers);

    const approvedW = planWire(ok(approve(r, LATER)).record, MODE);
    expect(approvedW.canApprove).toBe(false);
    expect(approvedW.blockers).toEqual([expect.stringMatching(/approved already/)]);
    expect(approvedW.approved).toEqual({ rev: 2, at: LATER });
  });

  it('a changed element shows in the diff', () => {
    const r = ok(
      submitRevision(
        submitted(),
        plan((p) => (p.risks = [])),
        [],
        LATER,
      ),
    ).record;
    const diff = planWire(r, MODE).current?.diff;
    expect(diff?.removed.length).toBeGreaterThan(0);
    expect(diff?.removed.every((d) => d.kind === 'risk')).toBe(true);
  });
});

describe('sessionPlanWire', () => {
  it('is undefined with no plan', () => {
    expect(sessionPlanWire(emptyRecord())).toBeUndefined();
    expect(sessionPlanWire({ ...emptyRecord(), mode: 'always' })).toBeUndefined();
  });

  it('says where it stands in a line', () => {
    const r = submitted();
    expect(sessionPlanWire(r)).toEqual({
      status: 'review',
      seen: false,
      rev: 1,
      line: 'Plan to review · revision 1 · 3 decisions to answer',
    });
    const one = ok(answerDecision(ok(answerDecision(r, { decision: 'd1', option: 'o1' })).record, { decision: 'd2', option: 'o1' })).record;
    expect(sessionPlanWire(one)?.line).toBe('Plan to review · revision 1 · 1 decision to answer');
    expect(sessionPlanWire(answered(r))?.line).toBe('Plan to review · revision 1');

    const asked = ok(requestChanges(comment(r, { anchor: 'intent', body: 'x' }).record, NOW)).record;
    expect(sessionPlanWire(asked)).toEqual({ status: 'changes', seen: true, rev: 1, line: 'Changes asked · revision 1' });

    const again = ok(submitRevision(answered(), plan(), [], LATER)).record;
    const approvedR = ok(approve(answered(again), LATER)).record;
    expect(sessionPlanWire(approvedR)).toEqual({ status: 'approved', seen: true, rev: 2, line: 'Plan approved · revision 2' });
  });
});

describe('planRevisionWire', () => {
  it('an earlier revision as the page reads it, its lint labelled; null for one not kept', () => {
    const r = ok(submitRevision(submitted(), plan(), [], LATER)).record;
    const wire = planRevisionWire(r, 1);
    expect(wire).toMatchObject({ rev: 1, at: NOW, lint: [{ ...LINT[0], label: 'Entity Message' }] });
    const mode = { effective: 'off' as const, own: null, source: 'default' as const, label: 'Off' };
    expect(wire?.elements).toEqual(planWire(submitted(), mode).current?.elements);
    expect(planRevisionWire(r, 3)).toBeNull();
  });
});

describe('planAgentView: what the agent reads (dirigent plan status)', () => {
  const mode = { effective: 'always' as const, own: null, source: 'global' as const };

  it("its own messages, and the user's and the critic's only once they were sent", () => {
    let r = submitted();
    r = comment(r, { anchor: 'entity:ScheduledMessage', body: 'Why a new table?' }, 'user', 't1').record;
    r = ok(markThreadsSent(r, ['t1'], NOW)).record;
    r = comment(r, { anchor: 'intent', body: 'a draft, not sent yet' }, 'user', 't2').record;
    r = comment(r, { parentId: 't1', body: 'Retries.' }, 'agent', 't3').record;
    r = ok(addCriticDoubts(r, 1, [{ anchor: 'intent', level: 'blocking', text: 'Doubt.' }], NOW, () => 'k1')).record;
    r = ok(answerDecision(r, { decision: 'd1', option: 'o3', note: 'never late' })).record;

    const view = planAgentView(r, mode);
    expect(view).toMatchObject({
      mode,
      status: 'review',
      rev: 1,
      approved: false,
      title: 'Scheduled sends from the composer',
      answers: [{ decision: 'd1', option: 'o3', label: 'Never send it late', isDefault: false, note: 'never late' }],
      unanswered: [{ decision: 'd2' }, { decision: 'd3' }],
      lint: [{ ...LINT[0], label: 'Entity Message' }],
    });
    expect(view.threads).toEqual([
      {
        id: 't1',
        anchor: 'entity:ScheduledMessage',
        label: 'Entity ScheduledMessage',
        inPlan: true,
        rev: 1,
        author: 'user',
        body: 'Why a new table?',
        at: NOW,
        resolved: false,
        replies: [{ id: 't3', author: 'agent', body: 'Retries.', at: NOW }],
      },
    ]);
    // Grouped as the page's threads are: the same label and replies.
    expect(planThreads(r).find((t) => t.id === 't1')).toMatchObject({ label: view.threads[0].label, replies: [{ id: 't3' }] });
  });

  it('every thread once the plan is approved, and approved is said', () => {
    let r = answered();
    r = comment(r, { anchor: 'intent', body: 'Never sent.' }, 'user', 'u1').record;
    r = ok(approve(r, LATER)).record;
    const view = planAgentView(r, mode);
    expect(view.approved).toBe(true);
    expect(view.threads.map((t) => t.id)).toEqual(['u1']);
  });

  it('no plan yet', () => {
    expect(planAgentView(emptyRecord(), mode)).toEqual({
      mode,
      status: 'none',
      rev: null,
      approved: false,
      title: null,
      threads: [],
      answers: [],
      unanswered: [],
      lint: [],
    });
  });
});
