/**
 * When the Terminal tab tries the GPU renderer again after losing it. A
 * WebGL context is lost on a GPU reset — sleep and resume, a driver update,
 * the browser reclaiming contexts — and xterm then draws with the DOM
 * renderer, which is what makes a busy Claude feel sluggish. Before, the
 * terminal stayed on it until a reload. Now it tries again after a pause,
 * longer each time, and stops when the context keeps getting lost (a GPU
 * that can't hold one isn't helped by more tries). Pure (times passed in).
 */

/** The pause before each try again: after the first loss, the second, the third. */
export const WEBGL_RETRY_MS = [2_000, 10_000, 60_000] as const;
/** Losses older than this are forgotten: a reset once a day always recovers. */
export const WEBGL_LOSS_WINDOW_MS = 10 * 60_000;

export class WebglRecovery {
  private losses: number[] = [];

  /** The context was lost at `now`: how long to wait before trying again, or null to stay on the DOM renderer. */
  lost(now: number): number | null {
    this.losses = this.losses.filter((t) => now - t < WEBGL_LOSS_WINDOW_MS);
    this.losses.push(now);
    return WEBGL_RETRY_MS[this.losses.length - 1] ?? null;
  }
}

/**
 * A clear of the glyph atlas, done for every terminal of the page in one go. Terminals with the same font and
 * colors share ONE atlas (xterm's texture atlas), and `clearTextureAtlas()` on one of them empties it for all while
 * only that one redraws: the others keep pointing at where their glyphs were, and draw whatever is there now. So
 * whoever asks for a clear (atlas-heal.ts, a GPU reset) asks here, and every terminal clears and redraws together:
 * nothing may draw between the first clear and the last, or a later clear would empty the atlas under a terminal
 * that had already redrawn. Asks of one moment (each terminal hears of a reset by itself) are one clear.
 *
 * The GPU reset: Chromium blanks the 2D canvases the atlas is kept in and restores the WebGL context, and xterm
 * rebuilds the atlas only for a terminal that is its sole user. With two on it, each goes back to the same atlas,
 * which still lists every glyph as drawn while its image is empty: every character drawn before the reset came out
 * blank until a reload (measured: Chrome's GPU process killed under two terminals; with this, both redraw).
 */
export class GlyphCacheReset {
  private clears = new Set<() => void>();
  private pending = false;

  constructor(private later: (run: () => void) => void = (run) => setTimeout(run, 0)) {}

  /** A terminal and how to clear its glyph cache and redraw it; returns how to leave. */
  add(clear: () => void): () => void {
    this.clears.add(clear);
    return () => this.clears.delete(clear);
  }

  /** The atlas is stale (atlas-heal.ts), or a terminal's GPU context came back: every terminal clears and redraws. */
  gpuReset(): void {
    if (this.pending) return;
    this.pending = true;
    // Later: xterm's own handling of the same event (its renderer rebuilt) comes first.
    this.later(() => {
      this.pending = false;
      for (const clear of [...this.clears]) {
        try {
          clear();
        } catch {
          /* a terminal being disposed */
        }
      }
    });
  }
}

/** The one for this page: the cache is shared by every terminal on it. */
export const glyphCacheReset = new GlyphCacheReset();
