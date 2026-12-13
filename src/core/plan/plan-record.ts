/**
 * PURE — reading a session's plan record: its current revision and plan, a decision's answer and the option chosen,
 * and the answers that differ from the agent's default. The transitions (`plan-state.ts`), the notes to the agent
 * (`plan-notes.ts`) and what the page is given (`plan-wire.ts`) all read a record through these, so this imports only
 * types: the three can each import it without importing one another in a circle.
 */

import type { Plan, PlanAnswer, PlanDecision, PlanOption, PlanRecord, PlanRevision } from './plan-types.js';

export function currentRevision(record: PlanRecord): PlanRevision | null {
  return record.revisions.at(-1) ?? null;
}

export function currentPlan(record: PlanRecord): Plan | null {
  return currentRevision(record)?.plan ?? null;
}

/** A decision's answer: the record's own entry only (a decision id may read like an object's built-in key). */
export function answerOf(record: PlanRecord, decisionId: string): PlanAnswer | undefined {
  return Object.hasOwn(record.answers, decisionId) ? record.answers[decisionId] : undefined;
}

/** The option the user chose for `d`, if they answered with one it has. */
export function chosenOption(record: PlanRecord, d: PlanDecision): PlanOption | undefined {
  const a = answerOf(record, d.id);
  return a ? d.options.find((o) => o.id === a.option) : undefined;
}

/** The current revision's decisions answered with another option than the agent's default, in the plan's order. */
export function differingAnswers(
  record: PlanRecord,
): Array<{ decision: PlanDecision; chosen: PlanOption; fallback: PlanOption; note?: string }> {
  const plan = currentPlan(record);
  if (!plan) return [];
  return plan.decisions.flatMap((decision) => {
    const chosen = chosenOption(record, decision);
    const fallback = decision.options.find((o) => o.id === decision.default);
    if (!chosen || !fallback || chosen.id === fallback.id) return [];
    const note = answerOf(record, decision.id)?.note;
    return [{ decision, chosen, fallback, ...(note ? { note } : {}) }];
  });
}
