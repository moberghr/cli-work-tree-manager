import type { PromptScreen, PromptState } from '../types.js';

/**
 * Claude Code's prompt box, read from its screen (measured on 2.1.345 in the PTY host's screen copy): a row starting
 * `❯ ` between two rules (`────`, the upper one may carry a label: `─── History 1/1 ──`), the cursor at its third
 * column. Empty, it shows nothing or a dim placeholder (`Try "how do I log an error?"`) — dim, so not a draft. A draft:
 * any text drawn bright in it (typed, recalled with ↑, `[Pasted text #1 +4 lines]`, a single space: the cursor moves
 * past it), or more than one row with a bare one in it (a line break typed at its end), or `!` in place of `❯` (shell
 * mode: typing there would run a command). While a permission dialog waits over a draft the draft stays in the box
 * (`❯ my dra`, the `❯` dim): a draft. The history search, a menu, a dialog without the box: no box, so unknown — never
 * typed into. Pure.
 */
const RULE = /^─{3,}/;
const isRule = (row: string | undefined) => row !== undefined && RULE.test(row);

export function claudePromptState(screen: PromptScreen): PromptState {
  const { rows, bright, cursor } = screen;
  for (let y = rows.length - 1; y >= 1; y--) {
    const head = rows[y][0];
    if ((head !== '❯' && head !== '!') || !isRule(rows[y - 1])) continue;
    let end = y + 1;
    while (end < rows.length && !isRule(rows[end])) end++;
    if (end >= rows.length) continue;
    if (head === '!') return 'draft';
    const box = Array.from({ length: end - y }, (_, i) => y + i);
    if (box.some((r) => (bright[r] ?? '').slice(2).trim() !== '')) return 'draft';
    // More rows than one: only a wrapped placeholder, every row of it dim text, is empty.
    if (box.length > 1 && box.some((r) => rows[r].slice(2).trim() === '')) return 'draft';
    if (cursor) {
      if (cursor.y < y || cursor.y >= end) return null;
      if (cursor.y !== y || cursor.x !== 2) return 'draft';
    }
    return 'empty';
  }
  return null;
}
