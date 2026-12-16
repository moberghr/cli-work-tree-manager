import { describe, expect, it } from 'vitest';
import { orderAfterMove, railListing, railOrder } from '../../../src/core/rail/rail-listing.js';
import type { RailLayout } from '../../../src/core/rail/rail-layout.js';

/** `dirigent rail` / `dirigent order`: the rail's Mine view and a move in its order, as the dashboard makes them. */

const s = (id: string, target: string, lastAccessedAt: string) => ({ id, target, branch: `b-${id}`, lastAccessedAt });
const live = [s('a', 'web', '2026-12-01'), s('b', 'api', '2026-11-01'), s('c', 'api', '2026-12-02'), s('d', 'web', '2026-10-01')];

describe('railOrder', () => {
  it('by project, the last entered first; then your order over it, unplaced first', () => {
    expect(railOrder(live, []).map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(railOrder(live, ['d', 'b', 'c']).map((x) => x.id)).toEqual(['a', 'd', 'b', 'c']);
  });
});

describe('railListing', () => {
  it('Pinned, each section in your order (empty ones too), the rest; colours own or the project’s', () => {
    const layout: RailLayout = {
      sections: [
        { id: 's1', name: 'Today' },
        { id: 's2', name: 'Empty' },
      ],
      places: { a: { pinned: true, color: 'red' }, b: { section: 's1' }, d: { section: 'gone' } },
      projectColors: { api: 'blue' },
      view: 'state',
    };
    const l = railListing(live, layout, []);
    expect(l.view).toBe('state');
    expect(l.groups.map((g) => [g.key, g.sessionIds])).toEqual([
      ['pinned', ['a']],
      ['section:s1', ['b']],
      ['section:s2', []],
      ['rest', ['c', 'd']],
    ]);
    expect(l.sections).toEqual([
      { id: 's1', name: 'Today', count: 1 },
      { id: 's2', name: 'Empty', count: 0 },
    ]);
    const by = Object.fromEntries(l.sessions.map((x) => [x.id, x]));
    expect(by.a).toMatchObject({ pinned: true, color: 'red', ownColor: 'red' });
    expect(by.b).toMatchObject({ section: 's1', color: 'blue', ownColor: null });
    expect(by.d.section).toBeNull(); // its section is gone: the rest
  });

  it('no view picked yet: mine', () => {
    expect(railListing([], { sections: [], places: {} }, []).view).toBe('mine');
  });
});

describe('orderAfterMove', () => {
  const shown = ['a', 'b', 'c', 'd'];
  it('before, after, top, bottom', () => {
    expect(orderAfterMove(shown, 'd', { before: 'b' }, [])).toEqual({ ok: true, order: ['a', 'd', 'b', 'c'] });
    expect(orderAfterMove(shown, 'a', { after: 'c' }, [])).toEqual({ ok: true, order: ['b', 'c', 'a', 'd'] });
    expect(orderAfterMove(shown, 'a', { after: 'd' }, [])).toEqual({ ok: true, order: ['b', 'c', 'd', 'a'] });
    expect(orderAfterMove(shown, 'c', { to: 'top' }, [])).toEqual({ ok: true, order: ['c', 'a', 'b', 'd'] });
    expect(orderAfterMove(shown, 'a', { to: 'bottom' }, ['x'])).toEqual({ ok: true, order: ['b', 'c', 'd', 'a', 'x'] });
  });
  it('refuses a session not on the rail, and itself', () => {
    expect(orderAfterMove(shown, 'z', { to: 'top' }, []).ok).toBe(false);
    expect(orderAfterMove(shown, 'a', { before: 'z' }, []).ok).toBe(false);
    expect(orderAfterMove(shown, 'a', { before: 'a' }, []).ok).toBe(false);
  });
});
