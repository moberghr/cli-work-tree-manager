import { describe, expect, it, vi } from 'vitest';
import { COALESCE_MS, createAtlasHeal, createPageAtlas, HIDDEN_MS } from '../../src/web/src/state/atlas-heal.js';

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

describe("the page's atlas: one terminal's clear is every terminal's", () => {
  it('a terminal that throws does not stop the others from clearing, and its failure is said', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const timers: Array<() => void> = [];
    const page = createPageAtlas({ set: (fn) => void timers.push(fn) });
    const clear = vi.fn();
    page.join(() => {
      throw new Error('disposed');
    });
    page.join(clear);
    page.clearAll();
    expect(clear).not.toHaveBeenCalled();
    timers.shift()!();
    expect(clear).toHaveBeenCalledTimes(1);
    page.clearAll();
    timers.shift()!();
    expect(clear).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]![1])).toContain('disposed');
    warn.mockRestore();
  });

  it('every terminal on the page cleared together, once for asks close together; one that left is not', () => {
    const timers: Array<() => void> = [];
    let t = 0;
    const page = createPageAtlas({ set: (fn) => void timers.push(fn), now: () => t });
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    page.join(a);
    page.join(b);
    const leaveC = page.join(c);
    leaveC();
    // Reported: after a PTY host restart each terminal replayed and cleared the shared atlas in turn.
    page.clearAll();
    page.clearAll();
    expect(timers).toHaveLength(1);
    timers.shift()!();
    expect([a.mock.calls.length, b.mock.calls.length, c.mock.calls.length]).toEqual([1, 1, 0]);
    page.clearAll();
    expect(timers).toHaveLength(1);
    // Its timer never fired (a frozen page): a later ask isn't held back for good.
    t += 2 * COALESCE_MS;
    page.clearAll();
    expect(timers).toHaveLength(2);
  });
});
