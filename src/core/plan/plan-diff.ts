/**
 * PURE — what changed between two revisions of a plan, element by element: compared by id and by each element's own
 * signature (`plan-elements.ts`), so a changed field marks that field and not its entity. The page shows it as
 * "since revision n−1".
 */

import { planElements } from './plan-elements.js';
import type { Plan, PlanDiff, PlanDiffItem, PlanElement } from './plan-types.js';

/** Added and changed in `after`'s order, removed in `before`'s; a changed element carries its label in `after`. */
export function diffPlans(before: Plan, after: Plan): PlanDiff {
  const was = new Map(planElements(before).map((e) => [e.id, e]));
  const now = planElements(after);
  const nowIds = new Set(now.map((e) => e.id));
  const diff: PlanDiff = { added: [], removed: [], changed: [] };
  for (const e of now) {
    const old = was.get(e.id);
    if (!old) diff.added.push(item(e));
    else if (old.signature !== e.signature) diff.changed.push(item(e));
  }
  for (const e of was.values()) if (!nowIds.has(e.id)) diff.removed.push(item(e));
  return diff;
}

/** `2 added, 1 changed, 1 removed` (an empty count left out), or `no changes`. */
export function diffSummary(d: PlanDiff): string {
  const parts = [
    [d.added.length, 'added'],
    [d.changed.length, 'changed'],
    [d.removed.length, 'removed'],
  ] as const;
  const said = parts.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`);
  return said.length > 0 ? said.join(', ') : 'no changes';
}

function item(e: PlanElement): PlanDiffItem {
  return { id: e.id, kind: e.kind, label: e.label };
}
