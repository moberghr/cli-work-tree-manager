import { describe, expect, it } from 'vitest';
import { claudeOwnerQuestion, OWNER_QUESTION } from '../../../../src/core/agents/claude/owner-question.js';
import { claudeStartupQuestion, TRUST_QUESTION } from '../../../../src/core/agents/claude/startup-question.js';

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const LOGIN = 'ana@example.com (Acme)';

const HISTORY = [
  ' ▐▛███▛█   Claude Code v2.1.345',
  '▝▜██████▀  Opus 5.5 · Claude Team',
  '❯ Reply with just the word hi',
  '⏺ hi',
  '✻ Cooked for 1s · done 5:11 PM',
  '▔'.repeat(60),
];

/** The menu as Claude Code 2.1.345 drew it (measured), the cursor on option `at` (0 Exit, 1 Change login, 2 Copy). */
const choose = (at: number, login = LOGIN, copyLogin = login) =>
  [
    ...HISTORY,
    '  This session belongs to another account',
    '  Started as    another account',
    `  Logged in as  ${login}`,
    `  ${at === 0 ? '❯' : ' '} Exit Claude Code`,
    `  ${at === 1 ? '❯' : ' '} Change login`,
    `  ${at === 2 ? '❯' : ' '} Copy to ${copyLogin} and continue`,
    '  enter to confirm · esc to exit',
    '',
    '',
  ].join('\n');

/** Its second step (measured), the cursor on Continue or on Go Back. */
const confirm = (onContinue: boolean, login = LOGIN) =>
  [
    ...HISTORY,
    `  Copy this session to ${login}?`,
    '  Continuing this conversation in a new account shares its history, including the files that',
    "  Claude read, with that account. Its organization's admins may be able to read it.",
    `  ${onContinue ? '❯' : ' '} Continue`,
    `  ${onContinue ? ' ' : '❯'} Go Back`,
    '  enter to confirm · esc to cancel',
  ].join('\n');

describe('claudeOwnerQuestion', () => {
  it('the menu, cursor on Exit (as it opens): Down, never Enter', () => {
    expect(claudeOwnerQuestion(choose(0))).toEqual({ step: 'choose', login: LOGIN, key: DOWN, submits: false });
    expect(claudeOwnerQuestion(choose(1))).toEqual({ step: 'choose', login: LOGIN, key: DOWN, submits: false });
  });

  it('cursor on Copy: Enter', () => {
    expect(claudeOwnerQuestion(choose(2))).toEqual({ step: 'choose', login: LOGIN, key: '\r', submits: true });
  });

  it('the reported layout (">" for the cursor, wider gaps)', () => {
    const screen = [
      'This session belongs to another account',
      'Started as     another account',
      'Logged in as   ana@example.com (Moberg)',
      '  Exit Claude Code',
      '  Change login',
      '> Copy to ana@example.com (Moberg) and continue',
      'enter to confirm · esc to exit',
    ].join('\n');
    expect(claudeOwnerQuestion(screen)).toEqual({ step: 'choose', login: 'ana@example.com (Moberg)', key: '\r', submits: true });
  });

  it('the confirm step: Up to Continue, then Enter', () => {
    expect(claudeOwnerQuestion(confirm(false))).toEqual({ step: 'confirm', login: LOGIN, key: UP, submits: false });
    expect(claudeOwnerQuestion(confirm(true))).toEqual({ step: 'confirm', login: LOGIN, key: '\r', submits: true });
  });

  it('near misses: not this menu', () => {
    // The conversation only mentions it (this very test's text, repainted): it ends with Claude's prompt.
    expect(
      claudeOwnerQuestion(choose(2).replace('  enter to confirm · esc to exit', '  enter to confirm · esc to exit\n❯ \n  ? for shortcuts')),
    ).toBeNull();
    // The option names another login than the one it is logged in as.
    expect(claudeOwnerQuestion(choose(2, LOGIN, 'eve@example.com (Acme)'))).toBeNull();
    // No footer: still drawing.
    expect(claudeOwnerQuestion(choose(2).replace('  enter to confirm · esc to exit', ''))).toBeNull();
    // No cursor anywhere: half drawn.
    expect(claudeOwnerQuestion(choose(2).replace('❯ Copy', '  Copy'))).toBeNull();
    // No Copy option (only Exit and Change login): nothing work would pick.
    expect(claudeOwnerQuestion(choose(0).replace(/.*Copy to.*\n/, ''))).toBeNull();
    // Options out of order.
    expect(
      claudeOwnerQuestion(
        [
          'This session belongs to another account',
          'Logged in as  a@b.c',
          '❯ Copy to a@b.c and continue',
          '  Exit Claude Code',
          'enter to confirm · esc to exit',
        ].join('\n'),
      ),
    ).toBeNull();
    // A confirm with no Go Back, or no cursor.
    expect(claudeOwnerQuestion(confirm(true).replace(/.*Go Back\n/, ''))).toBeNull();
    expect(claudeOwnerQuestion(confirm(true).replace('❯ Continue', '  Continue'))).toBeNull();
    // Other menus.
    expect(claudeOwnerQuestion('Do you want to proceed?\n❯ 1. Yes\n  2. No\nenter to confirm · esc to cancel')).toBeNull();
    expect(claudeOwnerQuestion('')).toBeNull();
  });

  it("is the session's startup question (status: needs you), the trust question still too", () => {
    expect(claudeStartupQuestion(choose(0))).toBe(OWNER_QUESTION);
    expect(claudeStartupQuestion(confirm(false))).toBe(OWNER_QUESTION);
    expect(
      claudeStartupQuestion('Is this a project you trust?\n❯ No, exit\n  Yes, I trust this folder\nenter to confirm · esc to cancel'),
    ).toBe(TRUST_QUESTION);
    expect(OWNER_QUESTION).toMatch(/copy this conversation.*answer in its terminal/);
  });
});
