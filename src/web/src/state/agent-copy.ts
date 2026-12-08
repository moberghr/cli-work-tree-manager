/**
 * What the agent copied when you dragged over it. Claude Code runs full screen and takes the mouse, so a plain drag
 * selects in Claude Code, not in the terminal: it copies the text itself (plain text only, pbcopy) and also tells the
 * terminal with OSC 52 (`ESC ] 52 ; c ; <base64> BEL`). Pasted as plain text, a box-drawn table falls apart in Teams'
 * proportional font. So the text an OSC 52 carries right after your own mouse-up is kept, and your Cmd+C (the
 * browser's copy event, with nothing selected in the terminal) puts it on the clipboard again with its HTML beside it
 * (terminal-copy.ts makes a box-drawn table a real one).
 *
 * Only after your own drag: a program can send OSC 52 whenever it likes, and what it sends must never reach your
 * clipboard unless you just selected something and then copied. Anything typed in between forgets it. Pure apart from
 * the clock it is given.
 */

/** How soon after your mouse-up the agent's OSC 52 must come to count as the copy of what you dragged over. */
export const AFTER_MOUSE_UP_MS = 5_000;
/** How long a kept copy waits for your Cmd+C. */
export const KEPT_MS = 5 * 60_000;

/** The text of an OSC 52 payload (`c;<base64>`, any selection letters), or null: a query (`?`), empty, or not base64. */
export function osc52Text(data: string): string | null {
  const semi = data.indexOf(';');
  if (semi < 0) return null;
  const b64 = data.slice(semi + 1).trim();
  if (!b64 || b64 === '?' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return null;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return text || null;
  } catch {
    return null;
  }
}

export class AgentCopy {
  private mouseUpAt = Number.NEGATIVE_INFINITY;
  private kept: { text: string; at: number } | null = null;

  /** A new drag starts: what was kept is not what this one will select. */
  mouseDown(): void {
    this.kept = null;
  }

  mouseUp(now: number): void {
    this.mouseUpAt = now;
  }

  /** The agent's OSC 52: kept when it follows your mouse-up closely, else ignored. Returns whether it was kept. */
  received(text: string, now: number): boolean {
    if (now - this.mouseUpAt > AFTER_MOUSE_UP_MS || now < this.mouseUpAt) return false;
    this.kept = { text, at: now };
    return true;
  }

  /** A key that isn't a copy: you moved on. */
  forget(): void {
    this.kept = null;
  }

  /** The text to copy now, or null. */
  current(now: number): string | null {
    if (!this.kept || now - this.kept.at > KEPT_MS) return null;
    return this.kept.text;
  }
}
