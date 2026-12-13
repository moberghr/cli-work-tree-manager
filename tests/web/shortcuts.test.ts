// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  dispatchKey,
  keyLabel,
  leaderWait,
  registerKeyCommand,
  resetKeyboard,
  runCommand,
  setKeyPlatform,
  shortcutGroups,
  takeKeysConfig,
  type KeyCommandOptions,
  type KeyHandler,
} from '../../src/web/src/state/keyboard.js';
import {
  runSessionKey,
  SESSION_ACTIONS,
  sessionKey,
  type SessionAction,
  type SessionKeyHandlers,
} from '../../src/web/src/state/shortcuts.js';
import { COMMANDS } from '../../src/core/settings/keymap.js';

/** The dashboard's key dispatcher (state/keyboard.ts) over the keymap (core/settings/keymap.ts). */

const reg = (id: string, handler: KeyHandler, opts: KeyCommandOptions = {}) =>
  registerKeyCommand(id, { handler: { current: handler }, opts: { current: opts } });

/** A keydown as the window's capture listener sees it; returns the event (defaultPrevented: taken). */
function press(code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean; meta?: boolean; key?: string } = {}): KeyboardEvent {
  const e = new KeyboardEvent('keydown', {
    code,
    key: mods.key ?? code.replace(/^(Key|Digit)/, '').toLowerCase(),
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    shiftKey: !!mods.shift,
    metaKey: !!mods.meta,
    bubbles: true,
    cancelable: true,
  });
  dispatchKey(e);
  return e;
}

/** Focus an element made for the test (removed after it). */
function focus(html: string): HTMLElement {
  document.body.insertAdjacentHTML('beforeend', html);
  const el = document.body.lastElementChild as HTMLElement;
  el.setAttribute('tabindex', '0');
  el.focus();
  return el;
}

beforeEach(() => {
  setKeyPlatform(false);
  resetKeyboard();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  resetKeyboard();
});

describe('the dispatcher', () => {
  it('a default key fires from the terminal (its textarea is not a field), and is taken from it', () => {
    const next = vi.fn();
    reg('nav.next', next);
    focus('<textarea class="xterm-helper-textarea"></textarea>');
    const e = press('KeyJ', { alt: true });
    expect(next).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true);
  });

  it('a physical key: Alt+] is BracketRight whatever the layout types (Đ on Croatian)', () => {
    const next = vi.fn();
    reg('diff.next-comment', next);
    press('BracketRight', { alt: true, key: 'đ' });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('nothing fires while typing in a field, unless the command asked (the palette, Ask)', () => {
    const next = vi.fn();
    const ask = vi.fn();
    reg('nav.next', next);
    reg('ask', ask, { inFields: true });
    focus('<input>');
    expect(press('KeyJ', { alt: true }).defaultPrevented).toBe(false);
    press('KeyK', { ctrl: true });
    expect(next).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('nothing fires over a dialog or a menu, unless the command asked (a toggle that closes its own)', () => {
    const next = vi.fn();
    const ask = vi.fn();
    reg('nav.next', next);
    reg('ask', ask, { overModal: true });
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
    press('KeyJ', { alt: true });
    press('KeyK', { ctrl: true });
    expect(next).not.toHaveBeenCalled();
    expect(ask).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '<div role="menu"></div>';
    press('KeyJ', { alt: true });
    expect(next).not.toHaveBeenCalled();
  });

  it('the old bare keys do nothing by default: e, j, ?', () => {
    const archive = vi.fn();
    const next = vi.fn();
    reg('session.archive', archive);
    reg('nav.next', next);
    expect(press('KeyE').defaultPrevented).toBe(false);
    press('KeyJ');
    press('Slash', { shift: true, key: '?' });
    expect(archive).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('a bare key the user bound fires outside fields only — never in a terminal, where it is typing', () => {
    takeKeysConfig({ leader: null, labels: 'auto', bind: { 'session.archive': ['KeyE'] } });
    const archive = vi.fn();
    reg('session.archive', archive);
    press('KeyE');
    expect(archive).toHaveBeenCalledTimes(1);
    focus('<textarea class="xterm-helper-textarea"></textarea>');
    expect(press('KeyE').defaultPrevented).toBe(false);
    expect(archive).toHaveBeenCalledTimes(1);
  });

  it('a handler that says false passes the key on (to the next command, or the page)', () => {
    const prevComment = vi.fn(() => false as const);
    const prevStory = vi.fn();
    reg('diff.prev-comment', prevComment);
    expect(press('BracketLeft', { alt: true }).defaultPrevented).toBe(false);
    reg('review.prev', prevStory);
    press('BracketLeft', { alt: true });
    expect(prevComment).toHaveBeenCalledTimes(2);
    expect(prevStory).toHaveBeenCalledTimes(1);
  });

  it('the latest registration is asked first; a disabled one is as if absent', () => {
    const calls: string[] = [];
    reg('nav.next', () => void calls.push('first'));
    const off = reg('nav.next', () => void calls.push('second'));
    press('KeyJ', { alt: true });
    off();
    reg('nav.next', () => void calls.push('off'), { enabled: false });
    press('KeyJ', { alt: true });
    expect(calls).toEqual(['second', 'first']);
  });

  it('a chord a browser tab keeps (Ctrl+N, Ctrl+T) fires only in the desktop app; Alt+N everywhere', () => {
    const fresh = vi.fn();
    reg('nav.new-worktree', fresh);
    expect(press('KeyN', { ctrl: true }).defaultPrevented).toBe(false);
    expect(fresh).not.toHaveBeenCalled();
    press('KeyN', { alt: true });
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(keyLabel('nav.new-worktree')).toBe('Alt+N');
  });

  it('a rebound key moves: the old one stops, the new one runs', () => {
    takeKeysConfig({ leader: null, labels: 'auto', bind: { 'nav.next': ['Alt+KeyM'] } });
    const next = vi.fn();
    reg('nav.next', next);
    press('KeyJ', { alt: true });
    press('KeyM', { alt: true });
    expect(next).toHaveBeenCalledTimes(1);
    expect(keyLabel('nav.next')).toBe('Alt+M');
  });

  it('on macOS Mod is ⌘: ⌘P is the palette, Ctrl+P is not', () => {
    setKeyPlatform(true);
    const palette = vi.fn();
    reg('palette.sessions', palette);
    press('KeyP', { ctrl: true });
    press('KeyP', { meta: true });
    expect(palette).toHaveBeenCalledTimes(1);
  });

  it('runCommand runs a registered handler without a key (the palette); false when none takes it', () => {
    const snooze = vi.fn();
    reg('session.snooze', snooze);
    expect(runCommand('session.snooze')).toBe(true);
    expect(snooze).toHaveBeenCalledTimes(1);
    expect(runCommand('session.fork')).toBe(false);
  });
});

describe('the leader', () => {
  const withLeader = () => takeKeysConfig({ leader: 'Ctrl+Space', labels: 'auto', bind: {} });

  it('off by default: Ctrl+Space is not taken', () => {
    expect(press('Space', { ctrl: true }).defaultPrevented).toBe(false);
    expect(leaderWait()).toBeNull();
  });

  it('leader then e archives — from the terminal too; the key after it is never typed', () => {
    withLeader();
    const archive = vi.fn();
    reg('session.archive', archive);
    focus('<textarea class="xterm-helper-textarea"></textarea>');
    expect(press('Space', { ctrl: true }).defaultPrevented).toBe(true);
    expect(leaderWait()?.next).toEqual(expect.arrayContaining([{ key: 'E', title: 'Archive / Restore' }]));
    expect(press('KeyE').defaultPrevented).toBe(true);
    expect(archive).toHaveBeenCalledTimes(1);
    expect(leaderWait()).toBeNull();
  });

  it('two keys after it: g then i goes to the Inbox; the strip says what g leads to', () => {
    withLeader();
    const inbox = vi.fn();
    reg('go.inbox', inbox);
    press('Space', { ctrl: true });
    expect(leaderWait()?.next).toEqual(expect.arrayContaining([{ key: 'G', title: 'Go to…' }]));
    press('KeyG');
    expect(leaderWait()?.next).toEqual([{ key: 'I', title: 'Go to Inbox' }]);
    press('KeyI');
    expect(inbox).toHaveBeenCalledTimes(1);
  });

  it('it waits with no time limit; Esc cancels; a key that leads nowhere ends the wait', () => {
    vi.useFakeTimers();
    withLeader();
    const archive = vi.fn();
    reg('session.archive', archive);
    press('Space', { ctrl: true });
    vi.advanceTimersByTime(60_000);
    expect(leaderWait()).not.toBeNull();
    press('KeyE');
    expect(archive).toHaveBeenCalledTimes(1);
    archive.mockClear();
    press('Space', { ctrl: true });
    press('Escape');
    expect(leaderWait()).toBeNull();
    press('KeyE');
    press('Space', { ctrl: true });
    press('KeyQ');
    expect(leaderWait()).toBeNull();
    expect(archive).not.toHaveBeenCalled();
  });

  it('Leader ? and Leader / go by the character, so they work on a Croatian keyboard too', () => {
    withLeader();
    const help = vi.fn();
    const sessions = vi.fn();
    reg('help.shortcuts', help);
    reg('palette.sessions', sessions);
    // US: ? is Shift+/, / is /.
    press('Space', { ctrl: true });
    press('Slash', { shift: true, key: '?' });
    press('Space', { ctrl: true });
    press('Slash', { key: '/' });
    // Croatian: ? is Shift+' (the Minus key), / is Shift+7; the Slash key types -, which runs nothing.
    press('Space', { ctrl: true });
    press('Minus', { shift: true, key: '?' });
    press('Space', { ctrl: true });
    press('Digit7', { shift: true, key: '/' });
    press('Space', { ctrl: true });
    press('Slash', { key: '-' });
    expect(help).toHaveBeenCalledTimes(2);
    expect(sessions).toHaveBeenCalledTimes(2);
    expect(leaderWait()).toBeNull();
  });

  it('a letter is the letter it types: Leader z snoozes on QWERTZ (the key US calls Y)', () => {
    withLeader();
    const snooze = vi.fn();
    reg('session.snooze', snooze);
    press('Space', { ctrl: true });
    press('KeyY', { key: 'z' });
    expect(snooze).toHaveBeenCalledTimes(1);
  });

  it('a leader key is shown after the leader’s own label', () => {
    withLeader();
    expect(sessionKey('archive')).toBe('Ctrl+Space then E');
  });
});

describe('labels', () => {
  it('the plan and branches keys follow the tab bar', () => {
    expect(sessionKey('tab-plan')).toBe('Alt+Shift+6');
    expect(sessionKey('tab-branches')).toBe('Alt+Shift+7');
    setKeyPlatform(true);
    expect(keyLabel('session.tab-plan')).toBe('⌥⇧6');
    expect(keyLabel('session.tab-branches')).toBe('⌥⇧7');
  });

  it('a session action’s hint is its key, or nothing when it has none', () => {
    expect(sessionKey('tab-diff')).toBe('Alt+Shift+2');
    expect(sessionKey('archive')).toBe('');
  });

  it('the Croatian labels where the browser can’t say: Alt+Đ', () => {
    takeKeysConfig({ leader: null, labels: 'hr', bind: {} });
    expect(keyLabel('diff.next-comment')).toBe('Alt+Đ');
  });

  it('the overlay lists every command with a key, Alt+1…9 as one row, and none without', () => {
    const rows = shortcutGroups().flatMap((g) => g.rows);
    expect(rows).toContainEqual({ keys: ['Alt+1 … Alt+9'], label: 'Open the rail’s first nine sessions' });
    expect(rows).toContainEqual({ keys: ['Alt+J'], label: 'Next session in the rail' });
    expect(rows.some((r) => r.label === 'Archive / Restore')).toBe(false);
    takeKeysConfig({ leader: 'Ctrl+Space', labels: 'auto', bind: {} });
    expect(shortcutGroups().flatMap((g) => g.rows)).toContainEqual({ keys: ['Leader E'], label: 'Archive / Restore' });
    expect(shortcutGroups().flatMap((g) => g.rows)).toContainEqual({ keys: ['Alt+J'], label: 'Next session in the rail' });
  });

  it('every session action is a command of the keymap', () => {
    const ids = new Set(COMMANDS.map((c) => c.id));
    for (const a of SESSION_ACTIONS) expect(ids.has(`session.${a}`), a).toBe(true);
  });
});

describe('runSessionKey', () => {
  const handlers = () => {
    const calls: string[] = [];
    const h: SessionKeyHandlers = {
      tab: (t) => calls.push(`tab ${t}`),
      setArchived: (a) => calls.push(`archived ${a}`),
      toggleKeep: () => calls.push('keep'),
      snoozeMenu: () => calls.push('snooze'),
      blockBy: () => calls.push('block'),
      openEditor: () => calls.push('editor'),
      copyBranch: () => calls.push('copy'),
      fork: () => calls.push('fork'),
      addRepo: () => calls.push('add-repo'),
      account: () => calls.push('account'),
      remove: () => calls.push('delete'),
      header: (a) => calls.push(`header ${a}`),
    };
    return { h, calls };
  };
  const all = SESSION_ACTIONS;

  it('each key runs what its button does; the header gets its own', () => {
    const { h, calls } = handlers();
    for (const a of all) runSessionKey(a, { archived: false }, h);
    expect(calls).toEqual([
      'tab term',
      'tab diff',
      'tab pr',
      'tab code',
      'tab branches',
      'tab review',
      'tab plan',
      'header timeline',
      'archived true',
      'keep',
      'snooze',
      'block',
      'header menu',
      'header prompt',
      'header catchup',
      'header notes',
      'header ship',
      'header terminal',
      'header reconnect',
      'editor',
      'copy',
      'header copy-reply',
      'fork',
      'add-repo',
      'account',
      'header dev',
      'delete',
    ]);
  });

  it('an archived session: e restores it; snooze, blocked by, editor, fork and add a repo do nothing', () => {
    const { h, calls } = handlers();
    for (const a of ['archive', 'snooze', 'block', 'editor', 'fork', 'add-repo', 'account', 'copy'] as SessionAction[])
      runSessionKey(a, { archived: true }, h);
    expect(calls).toEqual(['archived false', 'copy']);
  });

  it('the header hand-off is only for what the header owns', () => {
    const header = vi.fn();
    const { h } = handlers();
    for (const a of all) runSessionKey(a, { archived: false }, { ...h, header });
    expect(header.mock.calls.map((c) => c[0])).toEqual([
      'timeline',
      'menu',
      'prompt',
      'catchup',
      'notes',
      'ship',
      'terminal',
      'reconnect',
      'copy-reply',
      'dev',
    ]);
  });
});

describe('Keep after its PR merges', () => {
  it('toggles it for a live session, and does nothing for an archived one', () => {
    const calls: string[] = [];
    const handlers = new Proxy({}, { get: (_t, name) => () => void calls.push(String(name)) }) as never;
    runSessionKey('keep', { archived: false }, handlers);
    runSessionKey('keep', { archived: true }, handlers);
    expect(calls).toEqual(['toggleKeep']);
  });
});
