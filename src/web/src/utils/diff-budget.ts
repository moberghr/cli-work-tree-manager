import type { ParsedFile } from '../api/client.js';

/** Changed lines drawn at once across a diff's files. Past it, the remaining files wait for "Load diff":
 *  a 2,482-file, 360k-line diff (a stale base) drew every file and the page grew to 10 GB. */
export const DIFF_DRAW_BUDGET_LINES = 20_000;

/** A file the page draws on its own (DiffFile): one over this waits for "Load diff" whatever the budget. */
export const AUTO_COLLAPSE_LINES = 500;

/**
 * The files, in the order they're drawn, that wait for "Load diff" because the ones before them used the budget.
 * Only what would be drawn counts: a deleted file starts folded, a large one waits already.
 */
export function overBudget(
  files: Pick<ParsedFile, 'path' | 'added' | 'deleted' | 'status'>[],
  budget = DIFF_DRAW_BUDGET_LINES,
): Set<string> {
  const out = new Set<string>();
  let used = 0;
  let spent = false; // once one waits, every file after it does: what's drawn is the top of the list, no holes
  for (const f of files) {
    const lines = f.added + f.deleted;
    if (f.status === 'deleted' || lines >= AUTO_COLLAPSE_LINES) continue;
    if (spent || used + lines > budget) {
      spent = true;
      out.add(f.path);
    } else used += lines;
  }
  return out;
}
