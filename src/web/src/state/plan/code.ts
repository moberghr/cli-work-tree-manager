import type { CallMark, PlanCall } from '../../../../core/plan/plan-types.js';

/** PURE — Code added: the call trees' marks and guide lines. */

/** The mark before a call: + new, ~ changed, − removed, · there already (context). */
export const CALL_MARKS: Record<CallMark, string> = { new: '+', changed: '~', removed: '−', context: '·' };

/**
 * A call row's guide lines, drawn left of its mark: `rails[k]` — a line passes through this row at depth k (an
 * ancestor at depth k+1 has a sibling below); `last` — it is its parent's last child (└, else ├; nothing at depth 0);
 * `kids` — the next row is its child (a line runs down from its mark).
 */
export interface CallGuide {
  rails: boolean[];
  last: boolean;
  kids: boolean;
}

/** The guide lines of a call tree, row by row (`depth`: 0 for the first call, each at most one deeper than the one before). */
export function callGuides(calls: ReadonlyArray<Pick<PlanCall, 'depth'>>): CallGuide[] {
  const d = calls.map((c) => Math.max(0, c.depth));
  // Whether a row after i is at `level` before any row shallower than it: a line at that level carries on below i.
  const carriesOn = (i: number, level: number) => {
    for (let j = i + 1; j < d.length; j++) {
      if (d[j] < level) return false;
      if (d[j] === level) return true;
    }
    return false;
  };
  return d.map((depth, i) => ({
    rails: Array.from({ length: Math.max(0, depth - 1) }, (_, k) => carriesOn(i, k + 1)),
    last: depth > 0 && !carriesOn(i, depth),
    kids: i + 1 < d.length && d[i + 1] > depth,
  }));
}

/** Where a call is: `file:line`, the file, or nothing. */
export function callWhere(c: Pick<PlanCall, 'file' | 'line'>): string {
  if (!c.file) return '';
  return c.line !== undefined ? `${c.file}:${c.line}` : c.file;
}
