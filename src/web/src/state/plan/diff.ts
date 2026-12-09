import type { PlanDiff, PlanDiffItem, PlanWire } from '../../../../core/plan/plan-types.js';
import { type PlanMark } from './common.js';

/** PURE — The revision diff: the marks it puts on elements and "Since revision n". */

/** The marks the diff puts on elements of the current revision: added or changed, by element id. */
export function diffMarks(diff: PlanDiff | null | undefined): Map<string, PlanMark> {
  const out = new Map<string, PlanMark>();
  if (!diff) return out;
  for (const d of diff.added) out.set(d.id, 'added');
  for (const d of diff.changed) out.set(d.id, 'changed');
  return out;
}

/** How many elements a row of "Since revision n" names before it says how many more. */
export const SINCE_ROW_MAX = 8;

/**
 * "Since revision n": the diff as short rows (added, changed, removed; empty ones left out), each naming at most
 * `SINCE_ROW_MAX` elements and how many more; null for the first revision kept or a revision that changed nothing.
 */
export function diffSummary(
  wire: PlanWire,
): { since: number; rows: Array<{ kind: 'added' | 'changed' | 'removed'; items: PlanDiffItem[]; more: number }> } | null {
  const cur = wire.current;
  if (!cur?.diff) return null;
  const diff = cur.diff;
  const rows = (['added', 'changed', 'removed'] as const)
    .map((kind) => ({ kind, items: diff[kind].slice(0, SINCE_ROW_MAX), more: Math.max(0, diff[kind].length - SINCE_ROW_MAX) }))
    .filter((r) => r.items.length > 0);
  if (rows.length === 0) return null;
  const before = wire.revisions.filter((r) => r.n < cur.rev).pop();
  return { since: before?.n ?? cur.rev - 1, rows };
}
