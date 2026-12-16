import { describe, it, expect, afterEach } from 'vitest';
import { ScreenMirror } from '../../../../src/core/pty/screen-mirror.js';
import { claudePromptState } from '../../../../src/core/agents/claude/prompt-state.js';

/**
 * Claude Code's prompt box as it drew it on 2.1.345 (measured in the PTY host's screen copy: rows, dim cells, cursor),
 * written into the real screen copy and read back the way the host reads it (`promptScreen`).
 */
const W = 60;
const RULE = '─'.repeat(W);
const dim = (s: string) => `\x1b[2m${s}\x1b[22m`;
const blue = (s: string) => `\x1b[38;5;12m${s}\x1b[39m`;
const FOOTER = `  ⏵⏵ auto mode on${dim(' (shift+tab to cycle)')}`;

const mirrors: ScreenMirror[] = [];
afterEach(() => mirrors.splice(0).forEach((m) => m.dispose()));

/** The rows (from the top), the cursor (column, row), hidden or not: what the screen copy makes of them. */
async function read(rows: string[], cursor: [number, number] | null) {
  const m = new ScreenMirror(W, rows.length);
  mirrors.push(m);
  const at = cursor ? `\x1b[${cursor[1] + 1};${cursor[0] + 1}H\x1b[?25h` : '\x1b[?25l';
  m.write(`\x1b[H\x1b[2J${rows.join('\r\n')}${at}`);
  await m.settled();
  return claudePromptState(m.promptScreen()!);
}

/** Transcript above, the box at rows 3..: what most screens look like. */
const box = (...inside: string[]) => ['⏺ ok', '', RULE, ...inside, RULE, FOOTER];

describe("claudePromptState: Claude Code's prompt box", () => {
  it('empty: nothing in it, or only its dim placeholder (not a draft)', async () => {
    expect(await read(box('❯ '), [2, 3])).toBe('empty');
    expect(await read(box(`❯ ${dim('Try "how do I log an error?"')}`), [2, 3])).toBe('empty');
    // While it works, the ❯ is dim too.
    expect(await read(box(`${dim('❯ ')}`), [2, 3])).toBe('empty');
    // The upper rule may carry a label (history browsing ended back at an empty prompt).
    expect(await read(['', '', `─── ${dim('History 1/1')} ───`, '❯ ', RULE, FOOTER], [2, 3])).toBe('empty');
    // A long dim placeholder wrapped over two rows.
    expect(await read(box(`❯ ${dim('Try "refactor the')}`, `  ${dim('payment module"')}`), [2, 3])).toBe('empty');
    // Cursor hidden (not known): the box alone decides.
    expect(await read(box(`❯ ${dim('Try "x"')}`), null)).toBe('empty');
  });

  it('a draft: typed, recalled, pasted, a lone space, a line break, shell mode', async () => {
    expect(await read(box('❯ hello'), [7, 3])).toBe('draft');
    expect(await read(box('❯ abc'), [5, 3])).toBe('draft'); // recalled with ↑, drawn like typed text
    expect(await read(box('❯ [Pasted text #1 +4 lines]'), [27, 3])).toBe('draft');
    expect(await read(box('❯ '), [3, 3])).toBe('draft'); // one space: the cursor moved past it
    expect(await read(box('❯ line one', '  line two'), [10, 4])).toBe('draft');
    expect(await read(box('❯ ', ''), [2, 4])).toBe('draft'); // a line break typed at its end
    expect(await read(box(`${blue('!')} ${dim('Try "x"')}`), [2, 3])).toBe('draft'); // `!`: shell mode
    expect(await read(box('❯ /'), [3, 3])).toBe('draft'); // a command being typed (its menu above)
    expect(await read(box('❯    abc'), [2, 3])).toBe('draft'); // cursor at the start, text after it
  });

  it('a permission dialog waiting over your draft: the draft is still yours', async () => {
    const rows = [
      ' Do you want to proceed?',
      `   ${dim('1. Yes')}`,
      `   ${dim('4. No')}`,
      `  ${dim('Send or clear your message to answer · ctrl+s to stash')}`,
      RULE,
      `${dim('❯')} my dra`,
      RULE,
      FOOTER,
    ];
    expect(await read(rows, [8, 5])).toBe('draft');
  });

  it('no box on screen, or the cursor elsewhere: unknown — never typed into', async () => {
    // The history search (Ctrl+R): no rule under the row.
    expect(await read(['  ❯ 13s ago  abc', '  ⌕ Filter history…', '', '  ↑/↓ to navigate'], [4, 0])).toBeNull();
    // A dialog with the box gone.
    expect(await read([' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'], null)).toBeNull();
    // The trust question before the first prompt.
    expect(await read(['  Quick safety check', '  ❯ No, exit', '    Yes, I trust this folder'], [1, 1])).toBeNull();
    // A box whose cursor is somewhere else (a menu of its own has the keys).
    expect(await read(box('❯ '), [4, 0])).toBeNull();
    expect(await read([], null)).toBeNull();
  });

  it('a transcript line that looks like the box is not taken for it: the bottom-most box decides', async () => {
    const rows = [RULE, '❯ say just ok', '', '⏺ ok', RULE, `❯ ${dim('Try "x"')}`, RULE, FOOTER];
    expect(await read(rows, [2, 5])).toBe('empty');
  });
});
