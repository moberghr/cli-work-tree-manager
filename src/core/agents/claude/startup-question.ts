import { claudeOwnerQuestion, OWNER_QUESTION } from './owner-question.js';

/**
 * Claude Code's question before it starts in a folder it hasn't been told to trust, as its terminal shows it:
 *
 *   Accessing workspace: <folder>
 *   Quick safety check: Is this a project you created or one you trust? …
 *   ❯ 1. Yes, I trust this folder
 *     2. No, exit
 *
 * (older versions: "Do you trust the files in this folder?" over "1. Yes, proceed"; 2.1.3xx: unnumbered, "No, exit" first
 * and the cursor on "❯ Yes, I trust this folder"; 2.1.33x also asks of each folder it is started with besides its own,
 * `--add-dir`, as "Adding a new directory: … Is this a directory you trust?" over "No, exit" and "Yes, add it"). Recognised by its two answers being the last thing on the screen, in
 * either order: a conversation that only mentions the question (a resumed one repaints its history) ends with
 * Claude's prompt, not with them. Pure.
 */
const YES = /^\s*[❯>]?\s*(?:1\.\s+)?Yes, (?:I trust this folder|proceed|add it)\s*$/;
const NO = /^\s*[❯>]?\s*(?:\d\.\s+)?No, exit\s*$/;
/** How many of the screen's last lines the answers must be among (the answers, then "Enter to confirm · Esc to cancel"). */
const TAIL_LINES = 6;

export const TRUST_QUESTION = 'Claude asks whether you trust this folder: answer in its terminal';

export function claudeStartupQuestion(screen: string): string | null {
  // A conversation another login started, resumed on this one (a switch to a different login): its own question.
  if (claudeOwnerQuestion(screen)) return OWNER_QUESTION;
  const tail = screen
    .split(/\r?\n/)
    .map((l) => l.replace(/[│┃|]/g, ' ').trimEnd())
    .filter((l) => l.trim())
    .slice(-TAIL_LINES);
  return tail.some((l) => YES.test(l)) && tail.some((l) => NO.test(l)) ? TRUST_QUESTION : null;
}
