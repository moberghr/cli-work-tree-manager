import { describe, expect, it } from 'vitest';
import { diffPlans, diffSummary } from '../../../src/core/plan/plan-diff.js';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import type { Plan, PlanDiff } from '../../../src/core/plan/plan-types.js';

/** The diff from the example plan to the example after `edit`. */
function diffAfter(edit: (p: Plan) => void): PlanDiff {
  const after = examplePlan();
  edit(after);
  return diffPlans(examplePlan(), after);
}

const ids = (d: PlanDiff) => ({
  added: d.added.map((i) => i.id),
  removed: d.removed.map((i) => i.id),
  changed: d.changed.map((i) => i.id),
});

describe('diffPlans', () => {
  it('finds nothing between identical plans', () => {
    const d = diffPlans(examplePlan(), examplePlan());
    expect(d).toEqual({ added: [], removed: [], changed: [] });
  });

  it('names an added element by its id, kind and label', () => {
    const d = diffAfter((p) => p.risks.push({ id: 'x3', text: 'The worker falls behind.' }));
    expect(d.added).toEqual([{ id: 'risk:x3', kind: 'risk', label: 'Risk: The worker falls behind.' }]);
    expect(d.removed).toEqual([]);
    expect(d.changed).toEqual([]);
  });

  it('names a removed element with its label in the revision before', () => {
    const d = diffAfter((p) => (p.decisions = p.decisions.filter((x) => x.id !== 'd3')));
    expect(d.removed).toEqual([{ id: 'decision:d3', kind: 'decision', label: 'Decision: What happens to the pending send-later drafts?' }]);
    expect(ids(d).added).toEqual([]);
  });

  it('names a changed element with its label now', () => {
    const d = diffAfter((p) => (p.dataModel.migration[0].title = 'Create scheduled_messages'));
    expect(d.changed).toEqual([{ id: 'step:m1', kind: 'step', label: 'Step m1: Create scheduled_messages' }]);
  });

  it('marks a changed field and not its entity, a changed call and not its behaviour', () => {
    const d = diffAfter((p) => {
      p.dataModel.entities[1].fields.find((f) => f.name === 'source')!.type = 'text';
      p.code.behaviours[1].calls[2].note = 'Gone with the drafts.';
    });
    expect(ids(d)).toEqual({ added: [], removed: [], changed: ['field:Message.source', 'call:b2/c3'] });
  });

  it("lists added and changed in the new revision's order, removed in the old one's", () => {
    const d = diffAfter((p) => {
      p.risks.unshift({ id: 'x0', text: 'First.' });
      p.dataModel.entities[0].fields.push({ name: 'editedAt', type: 'timestamptz', change: 'new', nullable: true });
      p.code.contracts.pop();
      p.dataModel.relations.shift();
      p.decisions[0].why = 'Changed.';
      p.intent.approach = 'Changed too.';
    });
    expect(ids(d)).toEqual({
      added: ['field:ScheduledMessage.editedAt', 'risk:x0'],
      removed: ['relation:r1', 'contract:k5'],
      changed: ['intent', 'decision:d1'],
    });
  });

  it('sees a renamed entity as its old elements removed and its new ones added', () => {
    const d = diffAfter((p) => {
      const user = p.dataModel.entities.find((e) => e.name === 'User')!;
      user.name = 'Account';
      for (const r of p.dataModel.relations) if (r.to === 'User') r.to = 'Account';
    });
    expect(ids(d)).toEqual({
      added: ['entity:Account', 'field:Account.id', 'field:Account.displayName'],
      removed: ['entity:User', 'field:User.id', 'field:User.displayName'],
      changed: ['relation:r1'],
    });
  });
});

describe('diffSummary', () => {
  it('counts each kind of change, leaving out the empty ones', () => {
    const item = { id: 'risk:x1', kind: 'risk' as const, label: 'Risk' };
    expect(diffSummary({ added: [item, item], changed: [item], removed: [item] })).toBe('2 added, 1 changed, 1 removed');
    expect(diffSummary({ added: [item], changed: [], removed: [] })).toBe('1 added');
    expect(diffSummary({ added: [], changed: [item], removed: [item, item] })).toBe('1 changed, 2 removed');
  });

  it('says when nothing changed', () => {
    expect(diffSummary(diffPlans(examplePlan(), examplePlan()))).toBe('no changes');
  });
});
