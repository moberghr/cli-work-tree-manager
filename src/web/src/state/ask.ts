/**
 * "Are you sure?" as the page's own dialog, never `window.confirm`: the desktop app's
 * macOS webview (WKWebView) shows no dialog for it and answers false, so every button
 * behind one did nothing there ("It's not running — start it here…", Archive).
 *
 * `ask` resolves true on OK, false on Cancel / Esc / a click outside. `AskHost`
 * (mounted once by `App`) shows the questions one at a time, in the order asked;
 * with no host mounted (a component tested alone) it falls back to `window.confirm`.
 */
export interface Question {
  /** What it asks, as the dialog's title ("Archive “feat/x”?"); none: "Are you sure?". */
  title?: string;
  /** What it says (its own line breaks kept). */
  text: string;
  /** What it lists (what still waits), one a line under the text. */
  items?: string[];
  /** The OK button's label (default "OK"). */
  ok?: string;
  /** OK throws work away (Revert, Discard, Leave without saving): it is the danger button, not the primary one. */
  danger?: boolean;
}

interface Pending extends Question {
  answer: (yes: boolean) => void;
}

type Listener = (current: Question | null) => void;

const queue: Pending[] = [];
let host: Listener | null = null;

/** How a question reads besides its text: a title, a list, its OK. */
export type AskOptions = Omit<Question, 'text'>;

/** The question as one string, for `window.confirm` (no host) and anything that can show only text. */
export function questionText(text: string, opts: AskOptions = {}): string {
  return [opts.title, text, opts.items?.map((i) => `• ${i}`).join('\n')].filter(Boolean).join('\n\n');
}

/**
 * A question's title and what it says besides. Given a title, the text is all body. Else the question that
 * starts the text is the title: up to its first paragraph break, or its first "?" ("Revert a.ts back to
 * HEAD?\n\nThis discards…", "Reopen the approved plan? Your answers go…"); a text with neither is all body,
 * under "Are you sure?". Pure.
 */
export function splitQuestion(q: Pick<Question, 'title' | 'text'>): { title: string; text: string } {
  if (q.title) return { title: q.title, text: q.text };
  const text = q.text.trim();
  const para = text.indexOf('\n\n');
  const mark = /\?(\s|$)/.exec(text);
  const end = mark && (para < 0 || mark.index < para) ? mark.index + 1 : para;
  if (end <= 0) return { title: 'Are you sure?', text };
  return { title: text.slice(0, end).trim(), text: text.slice(end).trim() };
}

export function ask(text: string, opts: AskOptions = {}): Promise<boolean> {
  if (!host) return Promise.resolve(typeof window !== 'undefined' && window.confirm(questionText(text, opts)));
  return new Promise((resolve) => {
    queue.push({ ...opts, text, answer: resolve });
    if (queue.length === 1) host?.(queue[0]);
  });
}

/** The host's answer to the question on screen; the next one (if any) shows. */
export function answer(yes: boolean): void {
  const done = queue.shift();
  done?.answer(yes);
  host?.(queue[0] ?? null);
}

/** `AskHost` registers here; returns its removal, which answers what's left with no. */
export function attachAskHost(listener: Listener): () => void {
  host = listener;
  listener(queue[0] ?? null);
  return () => {
    if (host !== listener) return;
    host = null;
    for (const p of queue.splice(0)) p.answer(false);
  };
}
