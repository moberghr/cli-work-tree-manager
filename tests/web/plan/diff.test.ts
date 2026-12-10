import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import type { PlanDiff } from '../../../src/core/plan/plan-types.js';
import { SINCE_ROW_MAX, diffMarks, diffSummary } from '../../../src/web/src/state/plan/diff.js';
import { submitted, wireOf } from './helpers.js';

describe('the revision diff', () => {
  const diff: PlanDiff = {
    added: [{ id: 'entity:A', kind: 'entity', label: 'A' }],
    changed: [{ id: 'field:B.x', kind: 'field', label: 'B.x' }],
    removed: [{ id: 'risk:r9', kind: 'risk', label: 'Old risk' }],
  };
  it('marks added and changed elements', () => {
    expect([...diffMarks(diff)]).toEqual([
      ['entity:A', 'added'],
      ['field:B.x', 'changed'],
    ]);
    expect(diffMarks(null).size).toBe(0);
  });
  it('summarises since the revision before; nothing for the first revision or an empty diff; long rows cut short', () => {
    const first = wireOf(submitted());
    expect(diffSummary(first)).toBeNull();
    const plan = examplePlan();
    const second = submitted({ ...plan, risks: [...plan.risks, { id: 'x9', text: 'A new risk' }] }, submitted());
    const s = diffSummary(wireOf(second));
    expect(s?.since).toBe(1);
    expect(s?.rows.map((r) => r.kind)).toEqual(['added']);
    expect(s?.rows[0].items.map((i) => i.id)).toEqual(['risk:x9']);
    expect(s?.rows[0].more).toBe(0);
    expect(diffSummary(wireOf(submitted(plan, submitted())))).toBeNull();
    const many = Array.from({ length: SINCE_ROW_MAX + 3 }, (_, i) => ({ id: `risk:n${i}`, kind: 'risk' as const, label: `n${i}` }));
    const w = wireOf(second);
    const big = diffSummary({ ...w, current: { ...w.current!, diff: { added: many, changed: [], removed: [] } } });
    expect(big?.rows[0].items).toHaveLength(SINCE_ROW_MAX);
    expect(big?.rows[0].more).toBe(3);
  });
});
