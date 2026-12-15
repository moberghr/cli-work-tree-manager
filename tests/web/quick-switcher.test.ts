// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import { switcherLabel, switcherResults } from '../../src/web/src/state/quick-switch.js';
import { QuickSwitcher, useQuickSwitcher } from '../../src/web/src/components/Dashboard/QuickSwitcher.js';
import { dispatchKey, registerKeyCommand, resetKeyboard, takeKeysConfig } from '../../src/web/src/state/keyboard.js';
import { paletteCommands } from '../../src/web/src/state/palette-commands.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
const session = (id: string, branch: string, minAgo: number, extra: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id,
    target: 'acme',
    branch,
    isGroup: false,
    paths: [`C:\\wt\\${id}`],
    createdAt: at(minAgo),
    lastAccessedAt: at(minAgo),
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
    ...extra,
  }) as SessionSummary;

const SESSIONS = [
  session('a', 'fix/pdf-generation-speed', 30, { title: 'PDF speed', titleIsYours: true }),
  session('b', 'feat/stored-cards', 5),
  session('c', 'task/notes-split', 600, { archivedAt: at(500) }),
  session('d', 'chore/update-pdf-lib', 90),
];

describe('switcherResults', () => {
  it('nothing typed: the ones used last, no archived', () => {
    expect(switcherResults(SESSIONS, '  ').map((s) => s.id)).toEqual(['b', 'a', 'd']);
  });

  it('nothing typed: the session you were on before (Alt+O’s) first, so Enter goes back; never an archived one', () => {
    expect(switcherResults(SESSIONS, '', 'd').map((s) => s.id)).toEqual(['d', 'b', 'a']);
    expect(switcherResults(SESSIONS, '', 'c').map((s) => s.id)).toEqual(['b', 'a', 'd']);
    expect(switcherResults(SESSIONS, 'pdf', 'd').map((s) => s.id)).toEqual(['a', 'd']); // typed: as before
  });

  it('typed: a name or branch starting with it first, then anything that has it, archived last', () => {
    expect(switcherResults(SESSIONS, 'pdf').map((s) => s.id)).toEqual(['a', 'd']); // "PDF speed" starts with it; "update-pdf-lib" has a part that does too, used later
    expect(switcherResults(SESSIONS, 'notes').map((s) => s.id)).toEqual(['c']); // found, though archived
    expect(switcherResults(SESSIONS, 'acm cards').map((s) => s.id)).toEqual(['b']); // every word, anywhere
  });

  it('several words rank by each word: the one where every word starts a name part comes first', () => {
    // Both match "pdf spe" (x has "speedier" in its status summary), but only y's name parts start with both words.
    const summary = {
      state: 'idle' as const,
      seen: true,
      since: at(1),
      updatedAt: at(1),
      summary: 'made the export speedier',
      stale: false,
    };
    const two = [
      session('x', 'fix/old-pdf-thing', 1, { target: 'misc', attention: summary }),
      session('y', 'feat/pdf-speed', 50, { target: 'misc' }),
    ];
    expect(switcherResults(two, 'pdf spe').map((s) => s.id)).toEqual(['y', 'x']);
  });

  it('labels: your name, else the branch', () => {
    expect(switcherLabel(SESSIONS[0])).toBe('PDF speed');
    expect(switcherLabel(SESSIONS[1])).toBe('feat/stored-cards');
  });
});

describe('QuickSwitcher', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });
  const input = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (k: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  it('focused on open; type, ↓, Enter opens that one and closes', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    act(() => root.render(createElement(QuickSwitcher, { sessions: SESSIONS, onOpen, onClose })));
    expect(document.activeElement).toBe(input());
    act(() => type('pdf'));
    act(() => void key('ArrowDown'));
    act(() => void key('Enter'));
    expect(onOpen).toHaveBeenCalledWith('d');
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('Esc closes without opening; no match says so', () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    act(() => root.render(createElement(QuickSwitcher, { sessions: SESSIONS, onOpen, onClose })));
    act(() => type('zzz'));
    expect(container.textContent).toContain('No session matches “zzz”');
    act(() => void key('Escape'));
    expect(onClose).toHaveBeenCalledWith(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('a session with a color: a square before its name', () => {
    act(() =>
      root.render(
        createElement(QuickSwitcher, {
          sessions: SESSIONS,
          onOpen: () => {},
          onClose: () => {},
          layout: { places: { b: { color: 'purple' } } },
        }),
      ),
    );
    const marks = [...container.querySelectorAll('.wd-switcher-item')].map(
      (li) => li.querySelector('.wd-color-mark')?.getAttribute('aria-label') ?? null,
    );
    expect(marks).toEqual(['Purple', null, null]);
  });

  it('Tab stays in the switcher', () => {
    act(() => root.render(createElement(QuickSwitcher, { sessions: SESSIONS, onOpen: () => {}, onClose: () => {} })));
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => void input().dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe('useQuickSwitcher (Ctrl+P)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let api!: ReturnType<typeof useQuickSwitcher>;
  function Host() {
    api = useQuickSwitcher();
    return createElement('span', null, api.open ? 'open' : 'closed');
  }
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.addEventListener('keydown', dispatchKey, true);
    act(() => root.render(createElement(Host)));
  });
  afterEach(() => {
    act(() => root.unmount());
    window.removeEventListener('keydown', dispatchKey, true);
    container.remove();
    document.querySelectorAll('.stray').forEach((n) => n.remove());
  });
  const ctrlP = () => {
    const ev = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(ev));
    return ev;
  };

  it('opens and closes, never letting the print dialog through; closing puts focus back (the terminal)', async () => {
    const term = document.createElement('textarea');
    term.className = 'stray';
    document.body.appendChild(term);
    term.focus();
    expect(ctrlP().defaultPrevented).toBe(true);
    expect(container.textContent).toBe('open');
    term.blur();
    ctrlP();
    expect(container.textContent).toBe('closed');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(term);
  });

  it('not over another dialog (a confirmation in progress)', () => {
    const dialog = document.createElement('div');
    dialog.className = 'stray';
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    expect(ctrlP().defaultPrevented).toBe(true);
    expect(container.textContent).toBe('closed');
  });
});

describe('useQuickSwitcher: / no longer opens it; leader then / does', () => {
  let container: HTMLDivElement;
  let root: Root;
  function Host() {
    const api = useQuickSwitcher();
    return createElement('span', null, api.open ? 'open' : 'closed');
  }
  beforeEach(() => {
    resetKeyboard();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.addEventListener('keydown', dispatchKey, true);
    act(() => root.render(createElement(Host)));
  });
  afterEach(() => {
    act(() => root.unmount());
    window.removeEventListener('keydown', dispatchKey, true);
    container.remove();
    resetKeyboard();
  });
  const key = (code: string, extra: KeyboardEventInit = {}) => {
    const ev = new KeyboardEvent('keydown', { code, key: code === 'Slash' ? '/' : ' ', bubbles: true, cancelable: true, ...extra });
    act(() => void window.dispatchEvent(ev));
    return ev;
  };

  it('a bare / is typed, not taken (no bare-key defaults)', () => {
    expect(key('Slash').defaultPrevented).toBe(false);
    expect(container.textContent).toBe('closed');
  });

  it('with a leader set: the leader, then /', () => {
    takeKeysConfig({ leader: 'Ctrl+Space', labels: 'auto', bind: {} });
    key('Space', { ctrlKey: true });
    expect(key('Slash').defaultPrevented).toBe(true);
    expect(container.textContent).toBe('open');
  });
});

describe('paletteCommands', () => {
  const has = (ids: string[]) => (id: string) => ids.includes(id);
  const keys = (id: string) => (id === 'nav.next' ? ['Alt+J'] : []);
  const ALL = [
    'nav.next',
    'go.settings',
    'go.inbox',
    'session.archive',
    'session.snooze',
    'session.rename',
    'nav.rail-1',
    'palette.commands',
  ];

  it('only what something runs now; never the palette itself or Alt+1…9', () => {
    const ids = paletteCommands('', { session: null, has: has(['nav.next', 'nav.rail-1', 'palette.commands']), keys }).map((c) => c.id);
    expect(ids).toEqual(['nav.next']);
  });

  it('the open session’s only with one open; an archived one’s only what it still does', () => {
    const none = paletteCommands('', { session: null, has: has(ALL), keys }).map((c) => c.id);
    expect(none).not.toContain('session.archive');
    const live = paletteCommands('', { session: { archived: false }, has: has(ALL), keys }).map((c) => c.id);
    expect(live).toEqual(expect.arrayContaining(['session.archive', 'session.snooze', 'session.rename']));
    const archived = paletteCommands('', { session: { archived: true }, has: has(ALL), keys }).map((c) => c.id);
    expect(archived).toContain('session.archive'); // Restore
    expect(archived).toContain('session.rename');
    expect(archived).not.toContain('session.snooze');
  });

  it('every word starts a word of the title or group; a title starting with the query first; keys carried', () => {
    const ctx = { session: { archived: false }, has: has(ALL), keys };
    expect(paletteCommands('go set', ctx).map((c) => c.id)).toEqual(['go.settings']);
    expect(paletteCommands('sett', ctx).map((c) => c.id)).toEqual(['go.settings']);
    expect(paletteCommands('xyz', ctx)).toEqual([]);
    expect(paletteCommands('next', ctx)[0]).toEqual({
      id: 'nav.next',
      title: 'Next session in the rail',
      group: 'Navigate',
      keys: ['Alt+J'],
    });
  });
});

describe('the command palette', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    resetKeyboard();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetKeyboard();
  });
  const input = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const type = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const key = (k: string) => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  const names = () => [...container.querySelectorAll('.wd-switcher-name')].map((n) => n.textContent);

  it('> lists the registered commands with their keys; words filter; Enter closes, then runs it', async () => {
    const next = vi.fn();
    const settings = vi.fn();
    const offs = [
      registerKeyCommand('nav.next', { handler: { current: next }, opts: { current: {} } }),
      registerKeyCommand('go.settings', { handler: { current: settings }, opts: { current: {} } }),
    ];
    const onClose = vi.fn();
    act(() => root.render(createElement(QuickSwitcher, { sessions: SESSIONS, onOpen: () => {}, onClose, initial: '>' })));
    expect(names()).toEqual(['Next session in the rail', 'Go to Settings']);
    expect(container.querySelector('.wd-switcher-key')?.textContent).toBe('Alt+J');
    act(() => type('>go set'));
    expect(names()).toEqual(['Go to Settings']);
    act(() => void key('Enter'));
    expect(onClose).toHaveBeenCalledWith(false);
    expect(settings).not.toHaveBeenCalled(); // after the focus is back
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(settings).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    offs.forEach((off) => off());
  });

  it('deleting the > goes back to the sessions', () => {
    act(() => root.render(createElement(QuickSwitcher, { sessions: SESSIONS, onOpen: () => {}, onClose: () => {}, initial: '>' })));
    expect(container.textContent).toContain('No command applies here.');
    act(() => type('pdf'));
    expect(names()).toEqual(['PDF speed', 'chore/update-pdf-lib']);
  });
});

describe('useQuickSwitcher: Ctrl+Shift+P', () => {
  let container: HTMLDivElement;
  let root: Root;
  function Host() {
    const api = useQuickSwitcher();
    return createElement('span', null, api.open ? `open:${api.initial}` : 'closed');
  }
  beforeEach(() => {
    resetKeyboard();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    window.addEventListener('keydown', dispatchKey, true);
    act(() => root.render(createElement(Host)));
  });
  afterEach(() => {
    act(() => root.unmount());
    window.removeEventListener('keydown', dispatchKey, true);
    container.remove();
    resetKeyboard();
  });
  const press = (shiftKey: boolean) => {
    const ev = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', ctrlKey: true, shiftKey, bubbles: true, cancelable: true });
    act(() => void window.dispatchEvent(ev));
    return ev;
  };

  it('opens on the commands; Ctrl+P then switches to the sessions; again closes', () => {
    expect(press(true).defaultPrevented).toBe(true);
    expect(container.textContent).toBe('open:>');
    press(false);
    expect(container.textContent).toBe('open:');
    press(false);
    expect(container.textContent).toBe('closed');
  });
});
