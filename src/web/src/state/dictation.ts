/**
 * Dictation into a terminal (the dictation box, components/Terminal/DictationBox.tsx): the pure parts — what a
 * recognized phrase adds to the box, the voice commands at its end, and what reaches the terminal. Engines are in
 * dictation-engine.ts. See .claude/references/work/session-navigation.md, "Dictation".
 */

/** A voice command said at the end of a phrase. */
export type VoiceCommand = 'send' | 'cancel' | 'newline';

/** The phrases, whole and at the very end of what was said (shown in the box's hint). */
export const VOICE_COMMANDS: ReadonlyArray<{ phrase: string; command: VoiceCommand; what: string }> = [
  { phrase: 'send it', command: 'send', what: 'sends' },
  { phrase: 'cancel', command: 'cancel', what: 'discards' },
  { phrase: 'new line', command: 'newline', what: 'starts a line' },
];

// "send it", "Send it.", "… and send it!" — the phrase as whole words at the end, any punctuation the recognizer
// put after it. "newline" in one word too (a recognizer writes it either way). Not "resend it", not "cancelled".
const TRAILING = /(^|[\s,;:.!?])(send it|cancel|new ?line)[\s.,;:!?]*$/i;

/** A phrase split into its words and the voice command at its end, if it ends with one. */
export function trailingCommand(phrase: string): { text: string; command: VoiceCommand | null } {
  const m = TRAILING.exec(phrase);
  if (!m) return { text: phrase.trim(), command: null };
  const said = m[2].toLowerCase().replace(/\s+/g, ' ');
  const command: VoiceCommand = said === 'send it' ? 'send' : said === 'cancel' ? 'cancel' : 'newline';
  // What came before it, without the comma or space that led into the command.
  const text = phrase
    .slice(0, m.index + m[1].length)
    .replace(/[\s,;:]+$/, '')
    .trim();
  return { text, command };
}

/**
 * The box's text with a recognized phrase added at its end: a space between them unless the text is empty or ends
 * in a space or a new line. What you typed or fixed in the box stays as it is.
 */
export function appendPhrase(text: string, phrase: string): string {
  const p = phrase.trim();
  if (!p) return text;
  if (!text || /\s$/.test(text)) return text + p;
  return `${text} ${p}`;
}

/**
 * What a final phrase does to the box: its words added, then its command. `newline` adds a line break (the box goes
 * on); `send` and `cancel` are for the box to do, with the text as it then is.
 */
export function applyPhrase(text: string, phrase: string): { text: string; command: Exclude<VoiceCommand, 'newline'> | null } {
  const { text: words, command } = trailingCommand(phrase);
  const next = appendPhrase(text, words);
  if (command === 'newline') return { text: next + '\n', command: null };
  return { text: next, command };
}

/** What the box shows greyed after its text: the phrase being heard, where it will land. */
export function interimTail(text: string, interim: string): string {
  const p = interim.trim();
  if (!p) return '';
  return !text || /\s$/.test(text) ? p : ` ${p}`;
}

/**
 * Put before a dictated message to an agent (`dictationInput`'s `dictated`): the user dictates, so the agent should read
 * a wrong word as what it sounds like. One line, before the text in the same paste: it stays one prompt. Starts with
 * neither `/`, `!` nor `#`, which Claude Code would take as a command, a shell line or a memory.
 */
export const DICTATED_MARKER = '(dictated: may contain speech-to-text errors) ';

/**
 * What the terminal is sent for the box's text: exactly what pasting it does (xterm's `paste`: line breaks as CR, in
 * bracketed paste — ESC[200~ … ESC[201~ — when the program asked for it, as Claude Code does, so a multi-line text
 * arrives as one paste and its lines are not each submitted), then, for Send, Enter on its own. ESC is taken out of
 * the text: a paste can't end itself early or carry a key. `dictated` puts `DICTATED_MARKER` before the text, inside
 * the same paste (the caller decides: speech went into it, the terminal is an agent's, the setting is on). Each item is
 * one write to the terminal.
 */
export function dictationInput(text: string, opts: { bracketed: boolean; submit: boolean; dictated?: boolean }): string[] {
  // Trailing line breaks would be Enters of their own (or blank lines in the prompt): Send presses Enter once.
  const clean = text.replace(/\x1b/g, '').replace(/\s+$/, '');
  const out: string[] = [];
  if (clean) {
    const body = (opts.dictated ? DICTATED_MARKER : '') + clean.replace(/\r?\n/g, '\r');
    out.push(opts.bracketed ? `\x1b[200~${body}\x1b[201~` : body);
  }
  // § Nothing to send, no Enter: an Enter alone would take a permission prompt's default answer.
  if (opts.submit && out.length) out.push('\r');
  return out;
}

/** The shortcut that opens the box (and, open, turns the mic on and off): ⌘' on a Mac, Ctrl+' elsewhere. */
export interface ShortcutKeyLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Is this the dictation shortcut? The key right of L's row (`Quote` — where ' is on a US keyboard, ć on a Croatian
 * one: the physical key, so every layout has it), with ⌘ on a Mac and Ctrl elsewhere — the right hand alone has both
 * (right ⌘, right Ctrl). Nothing a terminal or an agent needs: xterm sends nothing for ⌘, and Ctrl+' is no control
 * character.
 */
export function isDictationShortcut(e: ShortcutKeyLike, mac: boolean): boolean {
  if (e.code !== 'Quote' || e.altKey || e.shiftKey) return false;
  return mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

/** The shortcut, written for this system. */
export const dictationShortcutText = (mac: boolean): string => (mac ? "⌘'" : "Ctrl+'");

/** The system's own dictation, said where no engine recognizes speech (the box is a plain text box then). */
export function osDictationHint(platform: 'mac' | 'windows' | 'other'): string | null {
  if (platform === 'mac') return 'Press Fn twice (macOS Dictation) to dictate here.';
  if (platform === 'windows') return 'Press Win+H to dictate here.';
  return null;
}
