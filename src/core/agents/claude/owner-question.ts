import type { OwnerQuestionScreen } from '../types.js';

/**
 * Claude Code's question when a conversation another login started is resumed on this one, as its terminal shows it
 * (measured on Claude Code 2.1.345, a conversation of one login moved to another login's folder and `--continue`d):
 *
 *   This session belongs to another account
 *   Started as    another account
 *   Logged in as  ana@example.com (Acme)
 *   ❯ Exit Claude Code
 *     Change login
 *     Copy to ana@example.com (Acme) and continue
 *   enter to confirm · esc to exit
 *
 * It shows as soon as the conversation is resumed, before any message, with the cursor on Exit (Enter or Esc there ends
 * Claude Code; typed letters don't move it). Copy opens a second step, with the cursor on Go Back:
 *
 *   Copy this session to ana@example.com (Acme)?
 *   Continuing this conversation in a new account shares its history, …
 *     Continue
 *   ❯ Go Back
 *   enter to confirm · esc to cancel
 *
 * Continue copies the conversation into a new one (a new id, "(Branch)") owned by this login; the original stays as
 * it was, and the next `--continue` resumes the copy (the newest). Recognised only when its lines are the last thing on
 * the screen, the footer last: a conversation that only mentions it ends with Claude's prompt. Pure.
 */

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const ENTER = '\r';

const CURSOR = String.raw`^\s*([❯>])?\s*`;
const TITLE = /^\s*This session belongs to another account\s*$/;
const LOGGED_IN = /^\s*Logged in as\s+(\S.*?)\s*$/;
const EXIT = new RegExp(`${CURSOR}Exit Claude Code\\s*$`);
const CHANGE = new RegExp(`${CURSOR}Change login\\s*$`);
const COPY = new RegExp(`${CURSOR}Copy to (\\S.*?) and continue\\s*$`);
const CONFIRM_TITLE = /^\s*Copy this session to (\S.*?)\?\s*$/;
const CONTINUE = new RegExp(`${CURSOR}Continue\\s*$`);
const GO_BACK = new RegExp(`${CURSOR}Go Back\\s*$`);
const FOOTER = /^\s*enter to confirm\b/i;
/** How many of the screen's last lines it must be among (title, two facts, three options, footer, and some slack). */
const TAIL_LINES = 12;

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The screen's last non-blank lines, box borders blanked. */
function tail(screen: string): string[] {
  return screen
    .split(/\r?\n/)
    .map((l) => l.replace(/[│┃|]/g, ' ').trimEnd())
    .filter((l) => l.trim())
    .slice(-TAIL_LINES);
}

/** The index of the first line matching `re` at or after `from`; -1: none. */
const find = (lines: string[], re: RegExp, from = 0) => {
  for (let i = from; i < lines.length; i++) if (re.test(lines[i])) return i;
  return -1;
};

const marked = (line: string, re: RegExp) => !!re.exec(line)?.[1];

export function claudeOwnerQuestion(screen: string): OwnerQuestionScreen | null {
  const lines = tail(screen);
  // The footer is the last line, under everything else.
  if (!lines.length || !FOOTER.test(lines[lines.length - 1])) return null;

  const title = find(lines, TITLE);
  if (title >= 0) {
    const who = find(lines, LOGGED_IN, title + 1);
    const exit = find(lines, EXIT, title + 1);
    const change = find(lines, CHANGE, title + 1);
    const copy = find(lines, COPY, title + 1);
    if (who < 0 || exit < 0 || copy < 0 || !(who < exit && exit < copy)) return null;
    const login = squash(LOGGED_IN.exec(lines[who])![1]);
    // The option must name the login the screen says it is logged in as: anything else is not this menu.
    if (squash(COPY.exec(lines[copy])![2]) !== login) return null;
    const onCopy = marked(lines[copy], COPY);
    const elsewhere = marked(lines[exit], EXIT) || (change >= 0 && marked(lines[change], CHANGE));
    // No cursor at all: a screen half drawn. Nothing is typed until one shows.
    if (!onCopy && !elsewhere) return null;
    return { step: 'choose', login, key: onCopy ? ENTER : DOWN, submits: onCopy };
  }

  const confirm = find(lines, CONFIRM_TITLE);
  if (confirm >= 0) {
    const go = find(lines, CONTINUE, confirm + 1);
    const back = find(lines, GO_BACK, confirm + 1);
    if (go < 0 || back < 0) return null;
    const onContinue = marked(lines[go], CONTINUE);
    if (!onContinue && !marked(lines[back], GO_BACK)) return null;
    // Continue is above Go Back (measured): Up reaches it; were it below, Down would.
    const toward = go < back ? UP : DOWN;
    return {
      step: 'confirm',
      login: squash(CONFIRM_TITLE.exec(lines[confirm])![1]),
      key: onContinue ? ENTER : toward,
      submits: onContinue,
    };
  }
  return null;
}

/** What the session's status says while it shows (startup-question.ts). */
export const OWNER_QUESTION = 'Claude Code asks whether to copy this conversation to the login it now runs on: answer in its terminal';
