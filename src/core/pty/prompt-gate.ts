import type { PromptState } from '../agents/types.js';

/**
 * Dirigent typing into an agent's prompt by itself (a note's one line, `continue` after a restart, a first prompt typed
 * in after the start) — never over what you are writing there. Reported: a message half typed in a session's terminal
 * was cut in the middle, joined with "Dirigent has new notes for you (…)" and sent.
 *
 * The PTY host is the one place that sees both: your keys (every terminal attached to it — the Terminal tab, `dirigent
 * attach`, dirigent web's relay) and Dirigent's writes. So the check and the typing are one step here (`type`):
 *
 * 1. Not while you type: no key of yours in the last `QUIET_MS`, nor one the agent hasn't drawn yet (no output since
 *    it, for up to `ECHO_WAIT_MS`).
 * 2. Not over a draft: the agent's own reading of its screen (`AgentInput.promptState`: Claude's prompt box, measured),
 *    once the screen has parsed everything written to it; an agent with no reader: the keystroke record (`DraftRecord`)
 *    — anything it can't follow counts as a draft until you submit or clear the line. Unsure is a no.
 * 3. While Dirigent types (the text, `SUBMIT_DELAY_MS`, Enter, `AFTER_ENTER_MS`) your keys are held, and written after it
 *    in order: none can be merged into its text or submitted with it (measured: a key right behind the Enter lands in
 *    the next prompt, at any gap).
 *
 * Nothing of yours is ever cleared or put back. What wasn't typed is said (`TypeRefusal`), and the caller waits.
 */

/** No key of yours for this long before Dirigent types (a pause in typing is not the end of it). */
export const QUIET_MS = 2000;
/** A key the agent hasn't drawn (no output since): still being taken in, for up to this long. */
export const ECHO_WAIT_MS = 10_000;
/** After Dirigent's Enter, your held keys wait this long more: never in the same read as the Enter. */
export const AFTER_ENTER_MS = 100;
/** Right after Dirigent typed into it, it doesn't again for this long: the agent hasn't said it is busy yet. */
export const AFTER_TYPED_MS = 3000;

/** Why nothing was typed: you are typing; a draft is there; the prompt can't be read (a dialog, a menu, another screen);
 *  Dirigent typed into it a moment ago or is typing now; the terminal is gone. */
export type TypeRefusal = 'typing' | 'draft' | 'unreadable' | 'dirigent' | 'gone';
export type TypeOutcome = { typed: true; done: Promise<boolean> } | { typed: false; why: TypeRefusal };

/** Answers to the agent's queries and reports nobody typed (terminal-replies.ts), and mouse clicks and the wheel. */
const NOT_TYPING = new RegExp(
  [
    String.raw`\x1b\[[IO]`,
    String.raw`\x1b\[<\d+;\d+;\d+[Mm]`,
    String.raw`\x1b\[M[\s\S]{3}`,
    String.raw`\x1b\[[?>=][\d;]*c`,
    String.raw`\x1b\[\??\d+;\d+(?:;\d+)?R`,
    String.raw`\x1b\[\??\d*n`,
    String.raw`\x1b\[\?\d*u`,
    String.raw`\x1b\[\??[\d;]*\$y`,
    String.raw`\x1b\[\d+(?:;\d+)*t`,
    String.raw`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`,
    String.raw`\x1b[P_][\s\S]*?\x1b\\`,
  ].join('|'),
  'g',
);

/** What of a client's input is someone typing (keys, a paste, dictation), with replies, focus and mouse reports taken out. Pure. */
export function typedPart(data: string): string {
  return data.replace(NOT_TYPING, '');
}

/**
 * The prompt line as your keys left it, for an agent whose screen Dirigent can't read: empty, n characters, or unknown.
 * Enter (a lone `\r`) or Ctrl+C empties it; printable keys, a paste, Backspace and Ctrl+U are counted; anything else —
 * an arrow (history), a line break inside it, a key it doesn't know — makes it unknown until the next Enter or Ctrl+C.
 */
export class DraftRecord {
  private chars: number | null = 0;
  private pasting = false;
  /** The last key fed (a `\` then Enter may come in two frames). */
  private last = '';

  /** Nothing typed since the last submit, as far as it can tell. */
  get empty(): boolean {
    return this.chars === 0 && !this.pasting;
  }

  /** Your keys, as typed (`typedPart`). */
  feed(keys: string): void {
    this.feedKeys(keys);
    if (keys) this.last = keys[keys.length - 1];
  }

  private feedKeys(keys: string): void {
    let i = 0;
    while (i < keys.length) {
      if (this.pasting) {
        const end = keys.indexOf('\x1b[201~', i);
        const part = end < 0 ? keys.slice(i) : keys.slice(i, end);
        if (this.chars !== null && part) this.chars += part.length;
        if (end < 0) return;
        this.pasting = false;
        i = end + 6;
        continue;
      }
      if (keys.startsWith('\x1b[200~', i)) {
        this.pasting = true;
        if (this.chars !== null) this.chars += 1;
        i += 6;
        continue;
      }
      if (keys.startsWith('\x1b[13u', i)) {
        this.chars = 0;
        i += 5;
        continue;
      }
      const ch = keys[i];
      if (ch === '\r') {
        // `\` then Enter is a line break in several agents: unknown, not sent.
        this.chars = (i > 0 ? keys[i - 1] : this.last) === '\\' ? null : 0;
      } else if (ch === '\x03') this.chars = 0;
      else if (ch === '\x7f' || ch === '\b') {
        if (this.chars !== null) this.chars = Math.max(0, this.chars - 1);
      } else if (ch === '\x15') {
        if (this.chars !== null) this.chars = 0;
      } else if (ch >= ' ' && ch !== '\x7f') {
        if (this.chars !== null) this.chars++;
      } else {
        // Esc sequences (arrows, history, Alt+Enter), Tab, line feeds…: not followed.
        this.chars = null;
        if (ch === '\x1b') {
          const m = /^\x1b(?:\[[\d;?]*[ -/]*[@-~]|O.|.)?/.exec(keys.slice(i));
          i += m ? m[0].length : 1;
          continue;
        }
      }
      i++;
    }
  }
}

export interface GateIo {
  /** Straight to the PTY. */
  write(data: string): void;
  exited(): boolean;
  /** Its agent's reading of the prompt on the screen as it is now; absent: it can't read one (the keystroke record decides). */
  read?: () => PromptState;
  /** Resolves once the screen has parsed everything written to it so far. */
  settled(): Promise<void>;
  /** When it last printed anything (ms). */
  lastOutputAt(): number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Why Dirigent may not act on the screen now (`act`). */
export type ActRefusal = 'typing' | 'dirigent' | 'gone';

export class PromptGate {
  private held: string[] | null = null;
  private lastKeyAt = -Infinity;
  private typedAt = -Infinity;
  private readonly record = new DraftRecord();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly io: GateIo) {
    this.now = io.now ?? Date.now;
    this.sleep = io.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Someone's input from an attached terminal: to the PTY now, or after Dirigent's Enter while it types. */
  input(data: string): void {
    const keys = typedPart(data);
    if (keys) {
      this.lastKeyAt = this.now();
      this.record.feed(keys);
    }
    this.write(data);
  }

  /** Anything else for the PTY (a reply, dirigent web's `/write`): kept in order behind Dirigent's typing. */
  write(data: string): void {
    if (this.held) this.held.push(data);
    else this.io.write(data);
  }

  /** You typed in it since it started (or the screen can't tell you didn't). */
  get touched(): boolean {
    return this.lastKeyAt > -Infinity;
  }

  /** Dirigent is typing into it now. */
  get typing(): boolean {
    return this.held !== null;
  }

  /**
   * Why Dirigent may not type into it now, or null. `unreadableOk`: a screen the agent can't read counts as free when you
   * never typed in it (a first prompt, when the agent's prompt isn't one it knows).
   */
  refusal(o: { unreadableOk?: boolean } = {}): TypeRefusal | null {
    if (this.io.exited()) return 'gone';
    const now = this.now();
    if (this.held || now - this.typedAt < AFTER_TYPED_MS) return 'dirigent';
    if (now - this.lastKeyAt < QUIET_MS) return 'typing';
    if (this.io.lastOutputAt() < this.lastKeyAt && now - this.lastKeyAt < ECHO_WAIT_MS) return 'typing';
    if (!this.io.read) return this.record.empty ? null : 'draft';
    const state = this.io.read();
    if (state === 'empty') return null;
    if (state === 'draft') return 'draft';
    return o.unreadableOk && !this.touched ? null : 'unreadable';
  }

  /**
   * Dirigent acts on what the screen shows (an answer to its permission prompt): refused while you type in it or Dirigent
   * types, else `act` runs on a settled screen with your keys held until it is done (and `AFTER_ENTER_MS` after), so no
   * key of yours lands between its check of the screen and its keys. `act` checks the screen first thing, before any await.
   */
  async act<T>(
    act: (write: (data: string) => Promise<boolean>) => Promise<T>,
  ): Promise<{ acted: true; value: T } | { acted: false; why: ActRefusal }> {
    if (this.held) return { acted: false, why: 'dirigent' };
    await this.io.settled();
    const why = this.busy();
    if (why) return { acted: false, why };
    const held: string[] = [];
    this.held = held;
    try {
      const value = await act((data) => {
        if (this.io.exited()) return Promise.resolve(false);
        this.io.write(data);
        return Promise.resolve(true);
      });
      await this.sleep(AFTER_ENTER_MS);
      return { acted: true, value };
    } finally {
      this.held = null;
      for (const d of held) if (!this.io.exited()) this.io.write(d);
    }
  }

  private busy(): ActRefusal | null {
    if (this.io.exited()) return 'gone';
    if (this.held) return 'dirigent';
    const now = this.now();
    if (now - this.lastKeyAt < QUIET_MS) return 'typing';
    if (this.io.lastOutputAt() < this.lastKeyAt && now - this.lastKeyAt < ECHO_WAIT_MS) return 'typing';
    return null;
  }

  /**
   * Check, then — unless refused — `submit` (the agent's own: text, pause, Enter) with your keys held until it is done.
   * Typed: `done` settles once the Enter is in (false: the terminal went away).
   */
  async type(
    submit: (write: (data: string) => Promise<boolean>) => Promise<boolean>,
    o: { unreadableOk?: boolean } = {},
  ): Promise<TypeOutcome> {
    if (this.held) return { typed: false, why: 'dirigent' };
    await this.io.settled();
    // From here to the hold, nothing awaits: no key gets between the check and the typing.
    const why = this.refusal(o);
    if (why) return { typed: false, why };
    const held: string[] = [];
    this.held = held;
    const raw = (data: string) => {
      if (this.io.exited()) return Promise.resolve(false);
      this.io.write(data);
      return Promise.resolve(true);
    };
    const done = submit(raw)
      .catch(() => false)
      .then(async (ok) => {
        if (ok) await this.sleep(AFTER_ENTER_MS);
        return ok;
      })
      .finally(() => {
        this.typedAt = this.now();
        this.held = null;
        for (const d of held) if (!this.io.exited()) this.io.write(d);
      });
    return { typed: true, done };
  }
}

/** How often, and how long, a message Dirigent must type by itself is tried again while its prompt isn't free. */
export const RETRY_EVERY_MS = 3000;
export const RETRY_FOR_MS = 30 * 60_000;

/**
 * Type `text` once its prompt is free (`type`: one attempt, e.g. `PtyRegistry.typeIn`), trying again every `everyMs`
 * while `ready()` (still the moment for it: for `continue`, its agent still idle — once you sent something of your own,
 * it isn't) and for at most `forMs`. `typed`; `left` — not the moment any more (you sent something) or held past
 * `forMs` by what you are writing, whose own send carries the turn on; `failed` — its terminal gone, or the typing failed.
 */
export type FreeOutcome = 'typed' | 'left' | 'failed';

export async function typeWhenFree(
  type: (text: string) => Promise<TypeOutcome>,
  text: string,
  o: { ready: () => boolean; everyMs?: number; forMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<FreeOutcome> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const until = now() + (o.forMs ?? RETRY_FOR_MS);
  for (;;) {
    if (!o.ready()) return 'left';
    const r = await type(text);
    if (r.typed) return (await r.done) ? 'typed' : 'failed';
    if (r.why === 'gone') return 'failed';
    if (now() >= until) return 'left';
    await sleep(o.everyMs ?? RETRY_EVERY_MS);
  }
}
