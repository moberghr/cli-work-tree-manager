/**
 * How often a terminal draws its output. The one on screen draws as output comes. One kept connected but not shown
 * (the terminal deck) gathers what arrives and draws it in one write a second: xterm parses and renders every write,
 * shown or not (the deck hides with `visibility`, which stops no renderer), so each busy agent in the background
 * costs the page a draw per frame of its output (terminal-rendering.md, "Hidden terminals draw once a second", has
 * the numbers).
 *
 * Output that asks the terminal something is never held: a hidden terminal is usually its session's only client, so
 * it is the one that answers the agent's queries (cursor position, device attributes, …), and an answer would arrive
 * up to a second late. Pure (times passed in).
 */

/** How long a terminal nobody sees holds its output. */
export const HIDDEN_PACE_MS = 1_000;
/**
 * Held past this, it draws now. What is held is not acked, and the host counts it with the frame it sends next and
 * what the ack counter has not sent yet: this + MAX_FRAME_CHARS + ACK_EVERY stays under HIGH_WATERMARK (a byte is at
 * most one character; core/pty/flow-control.ts, output-pacer.ts; a test keeps the sum), so holding never pauses the
 * PTY nor makes the host count this terminal as behind. An agent must never wait for a terminal nobody sees.
 */
export const PACE_MAX_BYTES = 24 * 1024;
/** The most of an unfinished sequence kept to read with the next chunk (a pasted-clipboard OSC can be long). */
const CARRY_MAX = 4096;

const ESC = 0x1b;
const NONE = new Uint8Array(0);

function join(parts: Uint8Array[], bytes: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(bytes);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Whether `data` holds a sequence a program expects the terminal to answer, and the unfinished sequence at its end
 * (to be read again in front of the next chunk). Loose on purpose: a wrong yes only draws a hidden terminal early.
 *  - CSI … c (device attributes), … n (status, cursor position), … $ p (mode reports), > … q (terminal version),
 *    ? … u (keyboard flags), … t (window reports);
 *  - an OSC with a `?` value (colours, clipboard);
 *  - any DCS (terminal capabilities, settings);
 *  - any of those begun with its one-character C1 form (U+009B, U+0090, U+009D), whatever follows.
 */
export function asksForAnswer(data: Uint8Array): { asks: boolean; carry: Uint8Array } {
  const n = data.length;
  let asks = false;
  let i = 0;
  const unfinished = (from: number) => ({ asks, carry: n - from <= CARRY_MAX ? data.slice(from) : NONE });
  while (i < n) {
    if (data[i] !== ESC) {
      // C1 CSI, DCS or OSC, as UTF-8.
      if (data[i] === 0xc2 && (data[i + 1] === 0x9b || data[i + 1] === 0x90 || data[i + 1] === 0x9d)) asks = true;
      i++;
      continue;
    }
    if (i + 1 >= n) return unfinished(i);
    const kind = data[i + 1];
    if (kind === 0x50 /* P */) {
      asks = true;
      i += 2;
    } else if (kind === 0x5b /* [ */) {
      let j = i + 2;
      while (j < n && data[j] >= 0x20 && data[j] <= 0x3f) j++;
      if (j >= n) return unfinished(i);
      const final = data[j];
      const prefix = data[i + 2];
      if (
        final === 0x63 /* c */ ||
        final === 0x6e /* n */ ||
        final === 0x74 /* t */ ||
        (final === 0x70 /* p */ && data[j - 1] === 0x24) /* $ */ ||
        (final === 0x71 /* q */ && prefix === 0x3e) /* > */ ||
        (final === 0x75 /* u */ && prefix === 0x3f) /* ? */
      )
        asks = true;
      // An ESC that cut it short begins the next sequence.
      i = final === ESC ? j : j + 1;
    } else if (kind === 0x5d /* ] */) {
      let j = i + 2;
      let query = false;
      let ended = false;
      for (; j < n; j++) {
        const b = data[j];
        if (b === 0x07) {
          ended = true;
          break;
        }
        if (b === ESC) {
          // ESC \ ends it; an ESC at the very end may be the first half of that.
          if (j + 1 >= n) return unfinished(i);
          ended = true;
          break;
        }
        if (b === 0x3f /* ? */ && data[j - 1] === 0x3b /* ; */) query = true;
      }
      if (!ended) return unfinished(i);
      if (query) asks = true;
      // At a BEL, past it; at an ESC, the loop reads it next (its `\` is no sequence of its own).
      i = data[j] === 0x07 ? j + 1 : j;
    } else {
      i += kind === ESC ? 1 : 2;
    }
  }
  return { asks, carry: NONE };
}

/** One terminal's held output. */
export class OutputPace {
  private held: Uint8Array[] = [];
  private bytes = 0;
  /** When the oldest held chunk arrived. */
  private since: number | null = null;
  private carry: Uint8Array = NONE;

  /**
   * Output arrived at `now`: what to write to the terminal now, or null while it is held. Shown, it is written as it
   * comes (after anything still held from while it was hidden).
   */
  push(chunk: Uint8Array, shown: boolean, now: number): Uint8Array | null {
    this.held.push(chunk);
    this.bytes += chunk.length;
    this.since ??= now;
    if (shown) {
      this.carry = NONE;
      return this.flush();
    }
    const read = asksForAnswer(this.carry.length ? join([this.carry, chunk], this.carry.length + chunk.length) : chunk);
    this.carry = read.carry;
    if (read.asks || this.bytes >= PACE_MAX_BYTES || now - this.since >= HIDDEN_PACE_MS) return this.flush();
    return null;
  }

  /** Everything held, as one write; null when nothing is. For the timer, and before anything that must come after it. */
  flush(): Uint8Array | null {
    if (this.held.length === 0) return null;
    const out = join(this.held, this.bytes);
    this.held = [];
    this.bytes = 0;
    this.since = null;
    return out;
  }

  /** How long until what is held is due, in ms; null when nothing is held. */
  dueIn(now: number): number | null {
    return this.since === null ? null : Math.max(0, this.since + HIDDEN_PACE_MS - now);
  }
}
