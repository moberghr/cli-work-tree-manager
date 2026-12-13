import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { lintPlan } from '../../../src/core/plan/plan-lint.js';
import { answerDecision, emptyRecord, submitRevision } from '../../../src/core/plan/plan-state.js';
import { planWire } from '../../../src/core/plan/plan-wire.js';
import type { Plan, PlanEntity, PlanRecord, PlanThreadWire, PlanWire } from '../../../src/core/plan/plan-types.js';

/** What the Plan tab's view-logic tests share: a submitted record, its wire, small plans and threads. */

export const AT = '2026-12-08T10:00:00.000Z';
export const MODE: PlanWire['mode'] = { effective: 'data-model', own: null, source: 'repo', label: 'When the data model is touched' };

export function ok(change: { ok: true; record: PlanRecord } | { ok: false; error: string }): PlanRecord {
  if (!change.ok) throw new Error(change.error);
  return change.record;
}
export function submitted(plan: Plan = examplePlan(), record: PlanRecord = emptyRecord()): PlanRecord {
  return ok(submitRevision(record, plan, lintPlan(plan), AT));
}
export function answeredAll(record: PlanRecord): PlanRecord {
  let r = record;
  for (const d of examplePlan().decisions) r = ok(answerDecision(r, { decision: d.id, option: d.default }));
  return r;
}
export const wireOf = (record: PlanRecord, mode: PlanWire['mode'] = MODE) => planWire(record, mode);

export function entity(name: string, change: PlanEntity['change'] = 'existing', fields = 2): PlanEntity {
  return {
    name,
    change,
    fields: Array.from({ length: fields }, (_, i) => ({ name: `f${i}`, type: 'text' })),
    indexes: [],
    readBy: [],
    writtenBy: [],
  };
}
export function modelPlan(entities: PlanEntity[], relations: Plan['dataModel']['relations'] = []): Plan {
  const p = examplePlan();
  return { ...p, dataModel: { entities, relations, migration: [] } };
}

export function thread(over: Partial<PlanThreadWire>): PlanThreadWire {
  return {
    id: 't',
    author: 'user',
    body: 'why?',
    at: AT,
    sent: false,
    anchor: 'intent',
    label: 'Intent',
    inPlan: true,
    rev: 1,
    resolved: false,
    replies: [],
    ...over,
  };
}
