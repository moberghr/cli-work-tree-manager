import { describe, expect, it, vi } from 'vitest';
import { COALESCE_MS, createAtlasHeal, HIDDEN_MS } from '../../src/web/src/state/atlas-heal.js';

/** Reported: a terminal in the macOS app with most of its characters missing — a stale glyph atlas. */
function rig() {
  let t = 0;
  const timers: Array<{ at: number; fn: () => void; live: boolean }> = [];
  const clear = vi.fn();
  const heal = createAtlasHeal({
    clear,
    now: () => t,
    set: (fn, ms) => {
      const h = { at: t + ms, fn, live: true };
      timers.push(h);
      return h;
    },
    cancel: (h) => void ((h as { live: boolean }).live = false),
  });
  const advance = (ms: number) => {
    t += ms;
    for (const h of timers) {
      if (!h.live || h.at > t) continue;
      h.live = false;
      h.fn();
    }
  };
  return { heal, clear, advance };
}

describe('the glyph atlas drawn again where it goes stale', () => {
  it('back from hidden (app hidden, sleep) long enough: drawn again; a glance away: not', () => {
    const { heal, clear, advance } = rig();
    heal.pageHidden();
    advance(HIDDEN_MS - 1);
    heal.pageVisible();
    advance(COALESCE_MS);
    expect(clear).not.toHaveBeenCalled();
    heal.pageHidden();
    advance(60_000);
    heal.pageVisible();
    advance(COALESCE_MS);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('a reconnect (a PTY host restart) draws it again; asks close together are one clear', () => {
    const { heal, clear, advance } = rig();
    heal.redrawn();
    heal.redrawn();
    advance(COALESCE_MS - 1);
    heal.redrawn();
    advance(1);
    expect(clear).toHaveBeenCalledTimes(1);
    heal.redrawn();
    advance(COALESCE_MS);
    expect(clear).toHaveBeenCalledTimes(2);
  });

  it('visible with no hidden before it: nothing; disposed: nothing more', () => {
    const { heal, clear, advance } = rig();
    heal.pageVisible();
    heal.redrawn();
    heal.dispose();
    advance(COALESCE_MS * 4);
    expect(clear).not.toHaveBeenCalled();
  });
});
