import { describe, expect, it } from 'vitest';
import {
  anchor,
  canonicalJson,
  elementIds,
  elementLabel,
  labelFor,
  labelledLint,
  planElements,
} from '../../../src/core/plan/plan-elements.js';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import type { Plan } from '../../../src/core/plan/plan-types.js';

/** Element id → signature, for comparing two versions of a plan. */
const signatures = (plan: Plan) => new Map(planElements(plan).map((e) => [e.id, e.signature]));

/** The ids whose signature differs after `edit`. */
function changedBy(edit: (p: Plan) => void): string[] {
  const before = signatures(examplePlan());
  const plan = examplePlan();
  edit(plan);
  return [...signatures(plan)].filter(([id, sig]) => before.get(id) !== sig).map(([id]) => id);
}

describe('planElements: ids', () => {
  const plan = examplePlan();
  const elements = planElements(plan);
  const ids = elements.map((e) => e.id);

  it('gives every form of id', () => {
    expect(ids).toEqual(
      expect.arrayContaining([
        'intent',
        'alternative:a1',
        'entity:ScheduledMessage',
        'field:ScheduledMessage.sendAt',
        'index:ScheduledMessage.ix_scheduled_due',
        'relation:r1',
        'step:m1',
        'behaviour:b1',
        'call:b1/c1',
        'contract:k1',
        'decision:d1',
        'risk:x1',
      ]),
    );
    expect(new Set(elements.map((e) => e.kind))).toEqual(
      new Set([
        'intent',
        'alternative',
        'entity',
        'field',
        'index',
        'relation',
        'step',
        'behaviour',
        'call',
        'contract',
        'decision',
        'risk',
      ]),
    );
  });

  it('lists every element once, each id unique', () => {
    const { intent, dataModel: d, code, decisions, risks } = plan;
    const expected =
      1 +
      intent.alternatives.length +
      d.entities.reduce((n, e) => n + 1 + e.fields.length + e.indexes.length, 0) +
      d.relations.length +
      d.migration.length +
      code.behaviours.reduce((n, b) => n + 1 + b.calls.length, 0) +
      code.contracts.length +
      decisions.length +
      risks.length;
    expect(elements).toHaveLength(expected);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('lists them in the order the page shows them, children after their parent', () => {
    const at = (id: string) => ids.indexOf(id);
    expect(at('intent')).toBe(0);
    expect(at('alternative:a2')).toBeLessThan(at('entity:ScheduledMessage'));
    expect(at('entity:ScheduledMessage')).toBeLessThan(at('field:ScheduledMessage.id'));
    expect(at('index:ScheduledMessage.ix_scheduled_due')).toBeLessThan(at('entity:Message'));
    expect(at('step:m3')).toBeLessThan(at('behaviour:b1'));
    expect(at('behaviour:b1')).toBeLessThan(at('call:b1/c1'));
    expect(at('call:b3/c4')).toBeLessThan(at('contract:k1'));
    expect(at('contract:k5')).toBeLessThan(at('decision:d1'));
    expect(at('decision:d3')).toBeLessThan(at('risk:x1'));
  });

  it('builds ids as anchor does', () => {
    expect(ids).toContain(anchor.field('Message', 'sendAfter'));
    expect(ids).toContain(anchor.index('Message', 'ux_messages_scheduled'));
    expect(ids).toContain(anchor.call('b2', 'c6'));
    expect(anchor.intent).toBe('intent');
  });

  it('elementIds is the same set', () => {
    expect(elementIds(plan)).toEqual(new Set(ids));
  });
});

describe('planElements: labels', () => {
  const plan = examplePlan();

  it.each([
    ['intent', 'Intent'],
    ['alternative:a2', 'Alternative: Delayed jobs in a queue (BullMQ)'],
    ['entity:Message', 'Entity Message'],
    ['field:ScheduledMessage.sendAt', 'ScheduledMessage.sendAt'],
    ['index:Message.ux_messages_scheduled', 'Index Message.ux_messages_scheduled'],
    ['relation:r1', 'Relation ScheduledMessage → User (userId)'],
    ['step:m1', 'Step m1: Add scheduled_messages'],
    ['behaviour:b3', 'Behaviour: Its author can see and cancel a message while it waits.'],
    ['call:b1/c1', 'Call: POST /api/channels/:id/scheduled'],
    ['contract:k3', 'Contract: DELETE /api/scheduled/:id'],
    ['decision:d2', 'Decision: How far ahead may a message be scheduled?'],
    ['risk:x1', 'Risk: Two workers could send the same message twice.'],
  ])('labels %s as %s', (id, label) => {
    expect(elementLabel(plan, id)).toBe(label);
  });

  it('cuts long text at a word, on one line', () => {
    const p = examplePlan();
    p.decisions[0].question =
      'Should a message whose time passed\nwhile the worker was down be sent late, skipped, or sent only when it is less than an hour late?';
    const label = elementLabel(p, 'decision:d1');
    expect(label).toBe('Decision: Should a message whose time passed while the worker was down be sent late,…');
    for (const e of planElements(examplePlan())) {
      expect(e.label).not.toBe('');
      expect(e.label).not.toMatch(/\n/);
    }
  });

  it('has no label for an id the plan does not have', () => {
    expect(elementLabel(plan, 'entity:Nobody')).toBeUndefined();
    expect(elementLabel(plan, '')).toBeUndefined();
  });
});

describe('planElements: signatures', () => {
  it('is the same for the same plan', () => {
    expect(changedBy(() => {})).toEqual([]);
  });

  it("changes a field's alone when a field changes, not its entity's", () => {
    expect(changedBy((p) => (p.dataModel.entities[0].fields[4].type = 'timestamp'))).toEqual(['field:ScheduledMessage.sendAt']);
  });

  it("changes an index's alone when an index changes", () => {
    expect(changedBy((p) => (p.dataModel.entities[0].indexes[0].unique = true))).toEqual(['index:ScheduledMessage.ix_scheduled_due']);
  });

  it("changes an entity's when its own content changes", () => {
    expect(changedBy((p) => (p.dataModel.entities[1].summary = 'A post.'))).toEqual(['entity:Message']);
    expect(changedBy((p) => p.dataModel.entities[1].readBy.push({ where: 'search.index()' }))).toEqual(['entity:Message']);
  });

  it("changes a call's alone when a call changes, not its behaviour's", () => {
    expect(changedBy((p) => (p.code.behaviours[1].calls[1].note = 'Batches of 100.'))).toEqual(['call:b2/c2']);
  });

  it("changes a behaviour's when its claim or files change", () => {
    expect(changedBy((p) => (p.code.behaviours[1].claim = 'Due messages are sent.'))).toEqual(['behaviour:b2']);
    expect(changedBy((p) => p.code.behaviours[1].files.push({ path: 'src/x.ts', change: 'new' }))).toEqual(['behaviour:b2']);
  });

  it("changes the intent's for its own text, not for an alternative", () => {
    expect(changedBy((p) => p.intent.outOfScope.push('Emoji reactions'))).toEqual(['intent']);
    expect(changedBy((p) => (p.intent.alternatives[0].whyNot = 'Slow.'))).toEqual(['alternative:a1']);
  });

  it("changes a decision's when one of its options changes", () => {
    expect(changedBy((p) => (p.decisions[1].options[2].label = 'Unlimited'))).toEqual(['decision:d2']);
  });

  it('does not depend on the order keys were written in, nor on keys set to undefined', () => {
    const plan = examplePlan();
    const field = plan.dataModel.entities[0].fields[4];
    const reversed = Object.fromEntries(Object.entries(field).reverse()) as typeof field;
    plan.dataModel.entities[0].fields[4] = { ...reversed, was: undefined };
    expect(signatures(plan)).toEqual(signatures(examplePlan()));
  });
});

describe('canonicalJson', () => {
  it('sorts keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: null } })).toBe('{"a":{"c":null,"d":[3,1]},"b":1}');
  });

  it('leaves out undefined values in objects, as JSON does', () => {
    expect(canonicalJson({ a: undefined, b: 'x' })).toBe('{"b":"x"}');
    expect(canonicalJson([undefined, 1])).toBe('[null,1]');
  });
});

describe('labelFor and labelledLint: how an element reads', () => {
  it("its label in the plan, else its id (an element the plan doesn't have, or no plan)", () => {
    const p = examplePlan();
    expect(labelFor(p, 'entity:ScheduledMessage')).toBe(elementLabel(p, 'entity:ScheduledMessage'));
    expect(labelFor(p, 'entity:Gone')).toBe('entity:Gone');
    expect(labelFor(null, 'intent')).toBe('intent');
    expect(labelFor(undefined, 'intent')).toBe('intent');
  });

  it('labels each lint finding the same way', () => {
    const p = examplePlan();
    const lint = [
      { id: 'a', anchor: 'entity:ScheduledMessage', level: 'warn' as const, text: 'x' },
      { id: 'b', anchor: 'entity:Gone', level: 'note' as const, text: 'y' },
    ];
    expect(labelledLint(p, lint)).toEqual([
      { ...lint[0], label: labelFor(p, 'entity:ScheduledMessage') },
      { ...lint[1], label: 'entity:Gone' },
    ]);
  });
});
