/**
 * While you type in a terminal, nothing else on the page animates.
 *
 * Chromium runs the frame that follows a key press before it hands the page anything else, a socket's message
 * included, whenever a frame is on its way — and one always is while any animation runs, even one the compositor
 * draws by itself (a status spinner). The key's echo then arrives after that frame and is drawn in the one after:
 * a whole frame late (measured: 13.9 ms instead of 2.2 ms at 120 Hz; terminal-rendering.md, "A key's echo").
 * So the first key of a burst pauses every CSS animation (`.wd-typing`, global.css), and they go on
 * `TYPING_QUIET_MS` after the last one. Pure: the element and the timers are passed in.
 */

/** How long after the last key the animations stay paused: longer than the gap between two keys of someone typing. */
export const TYPING_QUIET_MS = 1000;

export const TYPING_CLASS = 'wd-typing';

interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

const REAL_TIMERS: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export class TypingQuiet {
  private timer: unknown = null;

  constructor(
    private readonly root: { classList: { add(name: string): void; remove(name: string): void } },
    private readonly timers: Timers = REAL_TIMERS,
  ) {}

  /** A key was pressed in the terminal. */
  key(): void {
    if (this.timer === null) this.root.classList.add(TYPING_CLASS);
    else this.timers.clear(this.timer);
    this.timer = this.timers.set(() => this.end(), TYPING_QUIET_MS);
  }

  /** The terminal is gone, or no longer the one typed in: the animations go on at once. */
  end(): void {
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
    this.root.classList.remove(TYPING_CLASS);
  }
}
