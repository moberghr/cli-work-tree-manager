// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { RailLayout, SectionOp } from '../../src/core/rail/rail-layout.js';
import { SessionRail } from '../../src/web/src/components/Dashboard/SessionRail.js';
import { withKeyDispatcher } from './keyboard-dispatcher.js';
import { colorSwatches, railMenuItems, sharedColor } from '../../src/web/src/state/rail-menu.js';
import { OLDER_GROUP, railGroups } from '../../src/web/src/state/session-display.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
withKeyDispatcher();

const now = new Date().toISOString();
const old = new Date(Date.now() - 60 * 24 * 3600_000).toISOString();
const session = (id: string, lastAccessedAt = now): SessionSummary =>
  ({
    id,
    target: 'api',
    branch: `feat/${id}`,
    isGroup: false,
    paths: [`/wt/${id}`],
    createdAt: lastAccessedAt,
    lastAccessedAt,
    draftCount: 0,
    commentCount: 0,
    claudeCount: 0,
    ptyStatus: 'idle',
    lastActivity: null,
    activityState: 'stale',
    pendingForClaudeCount: 0,
    attention: null,
    diffStat: null,
    archivedAt: null,
    port: null,
  }) as SessionSummary;
const SESSIONS = [session('a'), session('b'), session('c'), session('d'), session('old', old)];
const LAYOUT: RailLayout = {
  sections: [
    { id: 'x', name: 'Client X' },
    { id: 'y', name: 'Waiting' },
  ],
  places: { c: { pinned: true }, old: { pinned: true }, b: { section: 'x' } },
};

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(over: Partial<Parameters<typeof SessionRail>[0]> = {}) {
  const props = {
    sessions: SESSIONS,
    activeSessionId: null,
    onSelect: vi.fn(),
    onNewWorktree: () => {},
    layout: LAYOUT,
    onPlace: vi.fn(),
    onSections: vi.fn(async (_op: SectionOp) => {}),
    onReorder: vi.fn(),
    ...over,
  };
  act(() => root.render(createElement(SessionRail, props)));
  return props;
}
/** The list as shown: headings as `# name`, rows by branch. */
const shown = () =>
  [...container.querySelectorAll('.wd-dash-rail-group-name, .wd-dash-rail-name')].map((n) =>
    n.classList.contains('wd-dash-rail-group-name') ? `# ${n.textContent}` : n.textContent,
  );
const heading = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.wd-dash-rail-group-toggle')].find((b) => b.textContent?.includes(name))!;
const row = (branch: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('.wd-dash-rail-item')].find(
    (b) => b.querySelector('.wd-dash-rail-name')?.textContent === branch,
  )!;
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.includes(label));
function rightClick(el: Element) {
  act(() => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
  });
}
function drag(el: Element, type: string) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { setData: () => {}, effectAllowed: '' } });
  act(() => {
    el.dispatchEvent(ev);
  });
}

describe('the rail in groups', () => {
  it('Pinned on top (an older pinned one too), your sections in order — empty ones say what to do — then Other', () => {
    render();
    expect(shown()).toEqual(['# Pinned', 'feat/c', 'feat/old', '# Client X', 'feat/b', '# Waiting', '# Other', 'feat/a', 'feat/d']);
    expect(container.querySelector('.wd-dash-rail-group-empty')?.textContent).toContain('Move to “Waiting”');
  });

  it('nothing placed: no headings but Older (the old one, unpinned now, under it), as before', () => {
    render({ layout: { sections: [], places: {} } });
    expect(shown()).toEqual(['feat/a', 'feat/b', 'feat/c', 'feat/d', '# Older']);
  });

  it('a heading folds its rows away (still showing the open one), remembered in this browser', () => {
    render({ activeSessionId: 'old' });
    act(() => heading('Pinned').click());
    expect(shown()).toEqual(['# Pinned', 'feat/old', '# Client X', 'feat/b', '# Waiting', '# Other', 'feat/a', 'feat/d']);
    expect(heading('Pinned').getAttribute('aria-expanded')).toBe('false');
    act(() => root.unmount());
    root = createRoot(container);
    render();
    expect(shown().slice(0, 2)).toEqual(['# Pinned', '# Client X']);
  });

  it('right-click a row: Pin to top, Move to each section, New section… names one and moves it there', async () => {
    const p = render();
    rightClick(row('feat/a'));
    expect([...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)).toEqual(
      expect.arrayContaining(['Pin to top', 'Move to “Client X”', 'Move to “Waiting”', 'New section…']),
    );
    act(() => menuItem('Move to “Waiting”')!.click());
    expect(p.onPlace).toHaveBeenCalledWith('a', { pinned: false, section: 'y' });

    rightClick(row('feat/a'));
    act(() => menuItem('New section…')!.click());
    const input = container.querySelector<HTMLInputElement>('input[aria-label="New section name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Hotfixes');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    const op = vi.mocked(p.onSections).mock.calls[0][0];
    expect(op).toMatchObject({ op: 'add', name: 'Hotfixes' }); // one change, not the whole list
    expect(p.onPlace).toHaveBeenLastCalledWith('a', { pinned: false, section: op.id });
  });

  it('a colored row: a bar down its edge (its place in the rail unchanged), its name in the card and for screen readers', () => {
    render({ layout: { ...LAYOUT, places: { ...LAYOUT.places, a: { color: 'orange' }, b: { section: 'x', color: 'blue' } } } });
    expect(shown()).toEqual(['# Pinned', 'feat/c', 'feat/old', '# Client X', 'feat/b', '# Waiting', '# Other', 'feat/a', 'feat/d']);
    const li = (branch: string) => row(branch).closest('li')!;
    expect(li('feat/a').className).toContain('wd-dash-rail-colored wd-tag-orange');
    expect(li('feat/b').className).toContain('wd-tag-blue');
    expect(li('feat/d').className).not.toContain('wd-dash-rail-colored');
    expect(row('feat/a').querySelector('.wd-visually-hidden')?.textContent).toBe('Color: Orange');
    const cardOf = (branch: string) => {
      vi.useFakeTimers();
      try {
        act(() => {
          row(branch).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          vi.advanceTimersByTime(400);
        });
        return document.querySelector('.wd-rail-card')!.textContent!;
      } finally {
        act(() => {
          row(branch).dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
          vi.advanceTimersByTime(400);
        });
        vi.useRealTimers();
      }
    };
    expect(cardOf('feat/a')).toContain('Color: Orange');
    expect(cardOf('feat/d')).not.toContain('Color:');
  });

  it('right-click → Color: a swatch colors the row, No color takes it off', () => {
    const p = render({ layout: { ...LAYOUT, places: { ...LAYOUT.places, a: { color: 'orange' } } } });
    rightClick(row('feat/a'));
    const swatch = (label: string) => document.querySelector<HTMLButtonElement>(`[role="menuitemradio"][aria-label="${label}"]`)!;
    expect(swatch('Orange').getAttribute('aria-checked')).toBe('true');
    act(() => swatch('Purple').click());
    expect(p.onPlace).toHaveBeenCalledWith('a', { color: 'purple' });
    expect(document.querySelector('[role="menu"]')).toBeNull(); // a pick closes the menu
    rightClick(row('feat/a'));
    act(() => swatch('No color').click());
    expect(p.onPlace).toHaveBeenLastCalledWith('a', { color: null });
  });

  it('dragging a row onto a heading moves it into that group', () => {
    const p = render();
    drag(row('feat/a').parentElement!, 'dragstart');
    const h = heading('Client X').parentElement!;
    drag(h, 'dragover');
    expect(h.className).toContain('wd-dash-rail-group-drop');
    drag(h, 'drop');
    expect(p.onPlace).toHaveBeenCalledWith('a', { pinned: false, section: 'x' });
    expect(p.onReorder).not.toHaveBeenCalled(); // a heading has no place among rows
  });

  it('dragging a row onto a row of another group: into that group, and in front of that row', () => {
    const p = render();
    drag(row('feat/a').parentElement!, 'dragstart');
    const target = row('feat/b').parentElement!; // in Client X
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40 } as DOMRect);
    const ev = (type: string) => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { setData: () => {}, effectAllowed: '' } });
      Object.defineProperty(e, 'clientY', { value: 5 });
      act(() => {
        target.dispatchEvent(e);
      });
    };
    ev('dragover');
    ev('drop');
    expect(p.onPlace).toHaveBeenCalledWith('a', { pinned: false, section: 'x' });
    expect(p.onReorder).toHaveBeenCalledWith(['c', 'old', 'a', 'b', 'd']);
  });

  it('a row dropped in its own group only moves (no place change)', () => {
    const p = render();
    drag(row('feat/d').parentElement!, 'dragstart');
    const target = row('feat/a').parentElement!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40 } as DOMRect);
    for (const type of ['dragover', 'drop']) {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { setData: () => {}, effectAllowed: '' } });
      Object.defineProperty(e, 'clientY', { value: 5 });
      act(() => {
        target.dispatchEvent(e);
      });
    }
    expect(p.onPlace).not.toHaveBeenCalled();
    expect(p.onReorder).toHaveBeenCalledWith(['c', 'old', 'b', 'd', 'a']);
  });

  it('with every row placed, Other stays, empty, as somewhere to drag a row out of its section', () => {
    render({
      sessions: [session('a'), session('b')],
      layout: { sections: [{ id: 'x', name: 'Client X' }], places: { a: { section: 'x' }, b: { pinned: true } } },
    });
    expect(shown()).toEqual(['# Pinned', 'feat/b', '# Client X', 'feat/a', '# Other']);
    expect(container.textContent).toContain('Drag a session here to unpin it or take it out of its section.');
  });

  it("a section's menu: rename, reorder, remove (its sessions stay, in the rest)", () => {
    const p = render();
    rightClick(heading('Client X'));
    act(() => menuItem('Move down')!.click());
    expect(p.onSections).toHaveBeenLastCalledWith({ op: 'move', id: 'x', by: 1 });
    rightClick(heading('Client X'));
    act(() => menuItem('Remove section')!.click());
    expect(p.onSections).toHaveBeenLastCalledWith({ op: 'remove', id: 'x' });
  });

  it('Alt+1…9 opens the rows as shown, pinned first — a terminal included, not while typing in a field', () => {
    const p = render();
    const alt = (code: string, target: EventTarget = window) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.slice(-1), altKey: true, bubbles: true, cancelable: true }));
      });
    alt('Digit1');
    expect(p.onSelect).toHaveBeenLastCalledWith('c');
    alt('Digit3');
    expect(p.onSelect).toHaveBeenLastCalledWith('b');
    alt('Digit9'); // no ninth row
    expect(p.onSelect).toHaveBeenCalledTimes(2);

    const term = document.createElement('textarea');
    term.className = 'xterm-helper-textarea';
    document.body.appendChild(term);
    term.focus();
    alt('Digit2', term);
    expect(p.onSelect).toHaveBeenLastCalledWith('old');
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    alt('Digit1', field);
    expect(p.onSelect).toHaveBeenCalledTimes(3);
    term.remove();
    field.remove();
  });
});

describe('the rows as shown (j/k walk them)', () => {
  it('reported on every change: Older unfolded, a heading folded', () => {
    const more = [...SESSIONS, session('old2', old)];
    const onShownChange = vi.fn();
    render({ sessions: more, onShownChange });
    expect(onShownChange).toHaveBeenLastCalledWith(['c', 'old', 'b', 'a', 'd']);
    act(() => heading('Older').click());
    expect(onShownChange).toHaveBeenLastCalledWith(['c', 'old', 'b', 'a', 'd', 'old2']);
    act(() => heading('Client X').click());
    expect(onShownChange).toHaveBeenLastCalledWith(['c', 'old', 'a', 'd', 'old2']);
  });
});

describe('older sessions: a heading at the bottom, folded at first', () => {
  const more = [...SESSIONS, session('old2', old), session('old3', old)];

  it('Older with its count, last and folded; it unfolds like any heading; no "+N older" or "Hide older"', () => {
    render({ sessions: more });
    expect(shown()).toEqual([
      '# Pinned',
      'feat/c',
      'feat/old',
      '# Client X',
      'feat/b',
      '# Waiting',
      '# Other',
      'feat/a',
      'feat/d',
      '# Older',
    ]);
    expect(heading('Older').getAttribute('aria-expanded')).toBe('false');
    expect(heading('Older').querySelector('.wd-dash-rail-group-count')?.textContent).toBe('2');
    act(() => heading('Older').click());
    expect(shown().slice(-3)).toEqual(['# Older', 'feat/old2', 'feat/old3']);
    expect(heading('Older').getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).not.toMatch(/\+\d+ older|Hide older/);
  });

  it('opened, it stays open in this browser; folded again, it stays folded', () => {
    render({ sessions: more });
    act(() => heading('Older').click());
    act(() => root.unmount());
    root = createRoot(container);
    render({ sessions: more });
    expect(shown().slice(-3)).toEqual(['# Older', 'feat/old2', 'feat/old3']);
    act(() => heading('Older').click());
    act(() => root.unmount());
    root = createRoot(container);
    render({ sessions: more });
    expect(shown().at(-1)).toBe('# Older');
  });

  it('with nothing placed: the rows, then Older (the selected older one stays in the list, as before)', () => {
    render({ sessions: more, layout: { sections: [], places: {} }, activeSessionId: 'old2' });
    expect(shown()).toEqual(['feat/a', 'feat/b', 'feat/c', 'feat/d', 'feat/old2', '# Older']);
    expect(heading('Older').querySelector('.wd-dash-rail-group-count')?.textContent).toBe('2'); // old, old3
  });

  it('not a section: a drag onto its heading or its rows, or from them to another group, places nothing', () => {
    const p = render({ sessions: more });
    act(() => heading('Older').click());
    // Onto the Older heading: no drop there.
    drag(row('feat/a').parentElement!, 'dragstart');
    const h = heading('Older').parentElement!;
    drag(h, 'dragover');
    expect(h.className).not.toContain('wd-dash-rail-group-drop');
    drag(h, 'drop');
    // An older row onto a heading, or onto a row of another group.
    drag(row('feat/old2').parentElement!, 'dragstart');
    drag(heading('Client X').parentElement!, 'dragover');
    drag(heading('Client X').parentElement!, 'drop');
    const target = row('feat/b').parentElement!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40 } as DOMRect);
    for (const type of ['dragover', 'drop']) {
      const e = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'dataTransfer', { value: { setData: () => {}, effectAllowed: '' } });
      Object.defineProperty(e, 'clientY', { value: 5 });
      act(() => {
        target.dispatchEvent(e);
      });
    }
    expect(target.className).not.toContain('wd-dash-rail-drop');
    expect(p.onPlace).not.toHaveBeenCalled();
    expect(p.onReorder).not.toHaveBeenCalled();
  });
});

describe('the pure parts', () => {
  it('railMenuItems: Unpin for a pinned one; out of its own section instead of into it; its color last', () => {
    const labels = (id: string) => railMenuItems(session(id), LAYOUT, { place: () => {}, newSection: () => {} }).map((m) => m.label);
    expect(labels('c')[0]).toBe('Unpin');
    expect(labels('b')).toEqual(['Pin to top', 'Move to “Waiting”', 'Take out of “Client X”', 'New section…', 'Color']);
  });

  it('the Color row: the six then No color, what it has marked; a pick sets it, No color takes it off', () => {
    const place = vi.fn();
    const layout: RailLayout = { ...LAYOUT, places: { ...LAYOUT.places, b: { section: 'x', color: 'green' } } };
    const row = (id: string) => {
      const last = railMenuItems(session(id), layout, { place, newSection: () => {} }).at(-1)!;
      if (!('swatches' in last)) throw new Error('no Color row');
      return last.swatches;
    };
    expect(row('b').map((w) => [w.label, !!w.current])).toEqual([
      ['Red', false],
      ['Orange', false],
      ['Yellow', false],
      ['Green', true],
      ['Blue', false],
      ['Purple', false],
      ['No color', false],
    ]);
    expect(row('a').find((w) => w.current)?.label).toBe('No color');
    row('b')[4].run();
    expect(place).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { color: 'blue' });
    row('b')[6].run();
    expect(place).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }), { color: null });
    // Several sessions that differ: none marked.
    expect(colorSwatches(undefined, () => {}).swatches.some((w) => w.current)).toBe(false);
  });

  it('sharedColor: their one color, null when none has one, undefined when they differ', () => {
    const places: RailLayout['places'] = { a: { color: 'red' }, b: { color: 'red' }, c: { pinned: true }, d: { color: 'blue' } };
    expect(sharedColor(['a', 'b'], { places })).toBe('red');
    expect(sharedColor(['c', 'x'], { places })).toBeNull();
    expect(sharedColor(['a', 'd'], { places })).toBeUndefined();
    expect(sharedColor(['a', 'c'], { places })).toBeUndefined();
  });

  it('railGroups (j/k walk this): pinned older ones and the open one stay in their groups; the rest are the Older group, last', () => {
    const more = [...SESSIONS, session('old2', old), session('old3', old)];
    const { groups } = railGroups(more, { layout: LAYOUT, activeId: 'old2' });
    expect(groups.filter((g) => g.key !== OLDER_GROUP).flatMap((g) => g.sessions.map((s) => s.id))).toEqual([
      'c',
      'old',
      'b',
      'a',
      'd',
      'old2',
    ]);
    expect(groups.at(-1)).toMatchObject({ key: OLDER_GROUP, title: 'Older' });
    expect(groups.at(-1)!.sessions.map((s) => s.id)).toEqual(['old3']);
    // None older but the kept ones: no Older group at all.
    expect(railGroups(SESSIONS, { layout: LAYOUT }).groups.map((g) => g.key)).not.toContain(OLDER_GROUP);
  });

  it('railGroups: only older sessions and nothing placed is Older alone, not under an empty Other', () => {
    const none: RailLayout = { sections: [], places: {} };
    expect(railGroups([session('old2', old), session('old3', old)], { layout: none }).groups.map((g) => g.key)).toEqual([OLDER_GROUP]);
    // A section of yours stays, with its place to drag to.
    const mine: RailLayout = { sections: [{ id: 's1', name: 'Mine' }], places: {} };
    expect(railGroups([session('old2', old)], { layout: mine }).groups.map((g) => g.key)).toEqual(['section:s1', 'rest', OLDER_GROUP]);
  });
});
