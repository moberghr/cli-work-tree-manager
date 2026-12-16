import { contentBlocks, type TranscriptEntry } from './transcript.js';
import { DRAFT_OVER_DIALOG_RE } from './permission.js';
import type { QuestionAnswer, SessionQuestion } from '../../api-types.js';
import type { MenuCheck } from '../types.js';

/**
 * Claude Code's question menu (its AskUserQuestion tool): what it asks, read from the call's input; whether the screen
 * shows that menu now; and the keys that answer it. Measured on Claude Code 2.1.323 in a real terminal:
 *
 * - an option's number picks it — one question: picked and submitted at once;
 * - the number after the options ("Type something."), then the words, then Enter: your own answer;
 * - several questions: one answer each in turn, then "Review your answers" with "1. Submit answers" — 1 sends them.
 *
 * A question that takes several options (multiSelect) isn't answered by keystroke: answered in its terminal.
 */

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** The questions of an AskUserQuestion call's input; null when it isn't one work can read. */
export function parseQuestions(input: unknown): SessionQuestion[] | null {
  const raw = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(raw) || !raw.length) return null;
  const out: SessionQuestion[] = [];
  for (const q of raw as Array<Record<string, unknown>>) {
    const question = str(q?.question);
    if (!question || !Array.isArray(q.options) || !q.options.length) return null;
    const options = (q.options as Array<Record<string, unknown>>).map((o) => {
      const description = str(o?.description);
      return { label: str(o?.label) ?? '', ...(description ? { description } : {}) };
    });
    if (options.some((o) => !o.label)) return null;
    const header = str(q.header);
    out.push({ question, ...(header ? { header } : {}), multiSelect: q.multiSelect === true, options });
  }
  return out;
}

/** The question menu Claude waits on: the newest AskUserQuestion call with no result yet; null when there's none. */
export function pendingQuestions(entries: TranscriptEntry[]): SessionQuestion[] | null {
  const answered = new Set<string>();
  for (const e of entries)
    for (const b of contentBlocks(e)) if (b.type === 'tool_result' && typeof b.tool_use_id === 'string') answered.add(b.tool_use_id);
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === 'user') {
      // A user line holding only tool results belongs to the run; a prompt ends it.
      if (contentBlocks(e).some((b) => b.type !== 'tool_result')) return null;
      continue;
    }
    if (e.type !== 'assistant') continue;
    const blocks = contentBlocks(e);
    for (let j = blocks.length - 1; j >= 0; j--) {
      const b = blocks[j];
      if (b.type !== 'tool_use' || b.name !== 'AskUserQuestion') continue;
      if (typeof b.id === 'string' && answered.has(b.id)) return null;
      return parseQuestions(b.input);
    }
  }
  return null;
}

const squash = (s: string) => s.replace(/[\s\u2500-\u257f]+/g, '');

/**
 * May it be answered by keystroke now? Only while the screen shows this menu at its first question, untouched: its
 * question and options on screen, the menu's footer, and the first question not yet answered (no ☒ in the tabs).
 */
export function checkQuestionMenu(screen: string, questions: SessionQuestion[]): MenuCheck {
  if (questions.some((q) => q.multiSelect)) return { ok: false, reason: 'multi-select' };
  if (DRAFT_OVER_DIALOG_RE.test(screen)) return { ok: false, reason: 'draft' };
  if (!/Enter to select/.test(screen)) return { ok: false, reason: 'no-menu' };
  const flat = squash(screen);
  const first = questions[0];
  if (!flat.includes(squash(first.question).slice(0, 60)) || !first.options.every((o) => flat.includes(squash(o.label).slice(0, 40))))
    return { ok: false, reason: 'other-menu' };
  if (questions.length > 1 && /☒/.test(screen)) return { ok: false, reason: 'other-menu' };
  return { ok: true };
}

/** The keys that give these answers, one step each (typed with a pause between: the menu redraws). */
export function questionMenuKeys(questions: SessionQuestion[], answers: QuestionAnswer[]): string[] {
  const keys: string[] = [];
  questions.forEach((q, i) => {
    const a = answers[i];
    if ('option' in a) keys.push(String(a.option));
    else keys.push(String(q.options.length + 1), a.text.replace(/[\r\n]+/g, ' ').trim(), '\r');
  });
  if (questions.length > 1) keys.push('1'); // "Review your answers" → 1. Submit answers
  return keys;
}
