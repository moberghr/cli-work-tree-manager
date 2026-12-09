import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { lintPlan } from '../../../src/core/plan/plan-lint.js';
import { approve, emptyRecord, submitRevision } from '../../../src/core/plan/plan-state.js';
import { planDomId } from '../../../src/web/src/state/plan/common.js';
import { lintRows, sectionHeadMeta, sectionOf, sections } from '../../../src/web/src/state/plan/sections.js';
import { AT, ok, submitted, answeredAll, wireOf, modelPlan } from './helpers.js';

describe('sections', () => {
  it('none before a plan; then in order, the data model open when it has entities', () => {
    expect(sections(wireOf(emptyRecord()))).toEqual([]);
    const list = sections(wireOf(submitted()));
    expect(list.map((s) => s.key)).toEqual([
      'intent',
      'data-model',
      'code',
      'decisions',
      'risks',
      ...(lintPlan(examplePlan()).length ? ['checks'] : []),
    ]);
    const by = Object.fromEntries(list.map((s) => [s.key, s]));
    expect(by['data-model']).toMatchObject({ count: 4, open: true });
    expect(by['data-model'].meta).toBe('4 entities (1 new, 1 changed) · 3 migration steps (1 destructive)');
    expect(by.code.open).toBe(false);
    expect(by.intent.meta).toBe('2 alternatives not taken · medium confidence');
    expect(by.decisions).toMatchObject({ count: 3, toAnswer: 3, meta: '' });
  });
  it('with no entities, Code added opens and the data model says it is untouched', () => {
    const by = Object.fromEntries(sections(wireOf(submitted(modelPlan([])))).map((s) => [s.key, s]));
    expect(by['data-model']).toMatchObject({ count: 0, open: false, meta: 'no change to the data model' });
    expect(by.code.open).toBe(true);
  });
  it('all answered, checks counted by level, the Result once approved, and none of that while reading', () => {
    const plan = examplePlan();
    const lint = [
      { id: 'l1', anchor: 'intent', level: 'warn' as const, text: 'a' },
      { id: 'l2', anchor: 'intent', level: 'note' as const, text: 'b' },
      { id: 'l3', anchor: 'intent', level: 'note' as const, text: 'c' },
    ];
    let record = ok(submitRevision(emptyRecord(), plan, lint, AT));
    record = answeredAll(record);
    const by = Object.fromEntries(sections(wireOf(record)).map((s) => [s.key, s]));
    expect(by.decisions).toMatchObject({ toAnswer: 0, meta: 'all answered' });
    expect(by.checks).toMatchObject({ count: 3, meta: '1 warning · 2 notes' });
    expect(by.result).toBeUndefined();
    const approved = ok(approve(record, AT));
    expect(sections(wireOf(approved)).map((s) => s.key)).toContain('result');
    const reading = sections(wireOf(approved), { plan, lint: [] });
    expect(reading.map((s) => s.key)).not.toContain('result');
    expect(reading.map((s) => s.key)).not.toContain('checks');
    expect(reading.find((s) => s.key === 'decisions')?.toAnswer).toBe(0);
  });
  it('a plan with no decisions or risks says so', () => {
    const plan = { ...examplePlan(), decisions: [], risks: [] };
    const by = Object.fromEntries(sections(wireOf(submitted(plan))).map((s) => [s.key, s]));
    expect(by.decisions.meta).toBe('none');
    expect(by.risks.meta).toBe('none said');
  });
});

describe('sectionHeadMeta', () => {
  it('says the count once: left out when the line starts with it', () => {
    expect(sectionHeadMeta({ count: 4, meta: '4 entities (1 new, 1 changed)' })).toBe('4 entities (1 new, 1 changed)');
    expect(sectionHeadMeta({ count: 3, meta: '3 behaviours · 7 files' })).toBe('3 behaviours · 7 files');
    expect(sectionHeadMeta({ count: 3, meta: 'all answered' })).toBe('3 · all answered');
    expect(sectionHeadMeta({ count: 2, meta: '' })).toBe('2');
    expect(sectionHeadMeta({ count: 0, meta: 'no change to the data model' })).toBe('0 · no change to the data model');
    expect(sectionHeadMeta({ count: null, meta: 'medium confidence' })).toBe('medium confidence');
    expect(sectionHeadMeta({ count: 12, meta: '1 entity' })).toBe('12 · 1 entity');
  });
});

describe('sectionOf and planDomId', () => {
  it('finds the section an element is in; intent for one it can’t tell', () => {
    expect(sectionOf('field:Message.sendAt')).toBe('data-model');
    expect(sectionOf('relation:r1')).toBe('data-model');
    expect(sectionOf('call:b1/c2')).toBe('code');
    expect(sectionOf('decision:d1')).toBe('decisions');
    expect(sectionOf('risk:x1')).toBe('risks');
    expect(sectionOf('alternative:a1')).toBe('intent');
    expect(sectionOf('nonsense')).toBe('intent');
  });
  it('makes an id an element can carry, one per anchor', () => {
    const id = planDomId('field:Message.sendAt');
    expect(id).toMatch(/^plan-el-[A-Za-z0-9_-]+$/);
    expect(id).not.toBe(planDomId('field:Message_sendAt'));
    expect(planDomId('call:b1/c2')).not.toBe(planDomId('call:b1c2'));
  });
});

describe('the checks', () => {
  it('lists the checks warnings first, each kind in the server’s order', () => {
    const rows = lintRows([
      { id: 'n1', anchor: 'intent', level: 'note' as const, text: '' },
      { id: 'w1', anchor: 'intent', level: 'warn' as const, text: '' },
      { id: 'n2', anchor: 'intent', level: 'note' as const, text: '' },
      { id: 'w2', anchor: 'intent', level: 'warn' as const, text: '' },
    ]);
    expect(rows.map((r) => r.id)).toEqual(['w1', 'w2', 'n1', 'n2']);
  });
});
