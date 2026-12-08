/**
 * The WebGL renderer's glyph atlas drawn again from the font at the moments it is known to go stale (reported: a
 * colleague's macOS app showed a terminal with most of its characters missing — `# 8 … 6 2`, `P an` — the layout,
 * colours and selection right, the glyphs gone: the atlas texture no longer matched what the renderer looked up).
 * xterm.js (`@xterm/addon-webgl`) keeps one atlas per font and colours, shared by every terminal of the page, and
 * the macOS webview can lose what a GPU texture held while the window was hidden or the machine slept, without a
 * context loss the addon would hear. So the atlas is cleared — every terminal sharing it redraws its glyphs — when:
 *
 * - the page is visible again after being hidden for HIDDEN_MS or more (app hidden, sleep, a GPU switch);
 * - a terminal's screen was drawn again after a reconnect (a PTY host restart, a dropped connection);
 * - a terminal hidden in the deck is shown again.
 *
 * Asks close together are one clear (COALESCE_MS): a cold atlas costs a frame of a few hundred ms (measured 339 ms
 * with 2000 colour pairs), never more than once per moment. Pure apart from the timers it is given.
 */
export const HIDDEN_MS = 2_000;
export const COALESCE_MS = 250;

export interface AtlasHealDeps {
  /** Clears the atlas and redraws (term.clearTextureAtlas, then a refresh). */
  clear: () => void;
  now?: () => number;
  set?: (fn: () => void, ms: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export interface AtlasHeal {
  /** The page went hidden. */
  pageHidden(): void;
  /** The page is visible again: a clear when it was hidden long enough. */
  pageVisible(): void;
  /** A reconnect drew the screen again, or the terminal was shown in the deck again. */
  redrawn(): void;
  dispose(): void;
}

export function createAtlasHeal(deps: AtlasHealDeps): AtlasHeal {
  const now = deps.now ?? (() => Date.now());
  const set = deps.set ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.cancel ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let hiddenSince: number | null = null;
  let pending: unknown = null;
  let disposed = false;
  const ask = () => {
    if (disposed || pending !== null) return;
    pending = set(() => {
      pending = null;
      if (!disposed) deps.clear();
    }, COALESCE_MS);
  };
  return {
    pageHidden() {
      hiddenSince ??= now();
    },
    pageVisible() {
      const since = hiddenSince;
      hiddenSince = null;
      if (since !== null && now() - since >= HIDDEN_MS) ask();
    },
    redrawn: ask,
    dispose() {
      disposed = true;
      if (pending !== null) cancel(pending);
      pending = null;
    },
  };
}

/**
 * Every terminal of the page that shares the atlas, cleared together (reported: after a PTY host restart the shown
 * terminal filled with pieces of the wrong glyphs). `clearTextureAtlas` empties the SHARED atlas but drops only its
 * own terminal's cached glyph positions: each terminal replaying after the restart cleared it in turn, and the ones
 * that had already redrawn kept pointing at places now holding other glyphs. So one terminal's clear is every
 * terminal's, in the same task — before any of them draws again — and asks close together are one (COALESCE_MS).
 */
export interface PageAtlas {
  /** A terminal on the page: its clear (term.clearTextureAtlas, then a refresh); the returned function takes it off. */
  join(clear: () => void): () => void;
  /** Clear the atlas for every terminal on the page, once for asks within COALESCE_MS. */
  clearAll(): void;
}

export function createPageAtlas(deps: Pick<AtlasHealDeps, 'set' | 'now'> = {}): PageAtlas {
  const set = deps.set ?? ((fn, ms) => setTimeout(fn, ms));
  const now = deps.now ?? (() => Date.now());
  const members = new Set<() => void>();
  // When the clear waiting now was asked; a timer that never fired (a page frozen, a test's timers dropped) doesn't
  // hold every later clear back: after twice the wait, asking again schedules another.
  let pendingAt: number | null = null;
  return {
    join(clear) {
      members.add(clear);
      return () => void members.delete(clear);
    },
    clearAll() {
      if (pendingAt !== null && Math.abs(now() - pendingAt) < 2 * COALESCE_MS) return;
      pendingAt = now();
      set(() => {
        pendingAt = null;
        for (const clear of [...members]) {
          // One terminal's failure doesn't keep the others from clearing, but it is said, never hidden: a terminal
          // leaves before it is disposed (synchronously), so whatever throws here is a real fault.
          try {
            clear();
          } catch (err) {
            console.warn('work: a terminal could not clear its glyph atlas', err);
          }
        }
      }, COALESCE_MS);
    },
  };
}

/** The page's one (the atlas is shared by the page's terminals). */
export const pageAtlas: PageAtlas = createPageAtlas();
