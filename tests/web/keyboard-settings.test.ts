// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SettingsWire } from '../../src/core/api-types.js';
import { DEFAULT_KEYS_CONFIG, type KeysConfig } from '../../src/core/settings/keymap.js';
import { KeyboardSettings } from '../../src/web/src/components/Dashboard/KeyboardSettings.js';
import { addBinding, keyboardGroups, removeBinding, resetBindings, writtenBindings } from '../../src/web/src/state/keyboard-settings.js';
import { dispatchKey, registerKeyCommand, resetKeyboard, setKeyPlatform } from '../../src/web/src/state/keyboard.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('keys config edits (pure)', () => {
  const cfg = DEFAULT_KEYS_CONFIG;

  it('the first change copies the defaults in (leader ones too); Reset takes the entry out', () => {
    expect(writtenBindings(cfg, 'session.archive')).toEqual(['Leader KeyE']);
    const added = addBinding(cfg, 'session.archive', 'Alt+Shift+KeyE', false);
    expect(added.bind['session.archive']).toEqual(['Leader KeyE', 'Alt+Shift+KeyE']);
    expect(addBinding(added, 'session.archive', 'alt+shift+keye', false)).toBe(added); // already there
    expect(resetBindings(added, 'session.archive').bind).toEqual({});
  });

  it('removing a key keeps the others; removing the last leaves [] (no key at all)', () => {
    const one = removeBinding(cfg, 'ask', 'Mod+KeyK', false);
    expect(one.bind.ask).toEqual([]);
    const ctrl = removeBinding(cfg, 'session.ship', 'Alt+KeyS', false);
    expect(ctrl.bind['session.ship']).toEqual(['Leader KeyS']);
  });

  it('groups by the keymap’s, filtered by words', () => {
    expect(keyboardGroups('').map((g) => g.group)).toEqual(['Navigate', 'Go to', 'Session', 'Diff', 'Review', 'Rail row']);
    expect(keyboardGroups('snooze').flatMap((g) => g.commands.map((c) => c.id))).toEqual(['session.snooze']);
  });
});

describe('Settings → Keyboard', () => {
  let host: HTMLDivElement;
  let root: Root;
  let saved: KeysConfig[];
  const wire = (keys: KeysConfig): SettingsWire => ({ values: {}, keys, configPath: '/c.json' }) as SettingsWire;
  const render = (keys: KeysConfig | undefined, filter = '') =>
    act(() =>
      root.render(
        createElement(KeyboardSettings, {
          keys,
          dropped: undefined,
          filter,
          save: async (k) => {
            saved.push(k);
            return wire(k);
          },
        }),
      ),
    );
  const row = (id: string) => host.querySelector<HTMLTableRowElement>(`tr[data-command="${id}"]`)!;
  const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const press = (init: KeyboardEventInit) => {
    const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    act(() => void window.dispatchEvent(ev));
    return ev;
  };
  beforeEach(() => {
    resetKeyboard();
    setKeyPlatform(false);
    saved = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    window.addEventListener('keydown', dispatchKey, true);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    window.removeEventListener('keydown', dispatchKey, true);
    resetKeyboard();
  });

  it('lists every command with its keys', () => {
    render(undefined);
    expect(row('nav.next').textContent).toContain('Alt+J');
    expect(row('session.archive').textContent).toContain('none'); // leader-only, and no leader
    expect(row('ask').textContent).toContain('Ctrl+K');
  });

  it('Record takes the next key — and no shortcut fires meanwhile; Esc cancels', async () => {
    const next = vi.fn();
    const off = registerKeyCommand('nav.next', { handler: { current: next }, opts: { current: {} } });
    render(undefined);
    act(() => button(row('session.archive'), 'Record').click());
    expect(row('session.archive').textContent).toContain('Press a key');
    press({ code: 'AltLeft', key: 'Alt', altKey: true }); // a modifier alone: still waiting
    press({ code: 'KeyJ', key: 'j', altKey: true });
    await act(async () => {});
    expect(next).not.toHaveBeenCalled();
    expect(saved.at(-1)!.bind['session.archive']).toEqual(['Leader KeyE', 'Alt+KeyJ']); // its leader default kept

    act(() => button(row('ask'), 'Record').click());
    press({ code: 'Escape', key: 'Escape' });
    expect(saved).toHaveLength(1);
    expect(button(row('ask'), 'Record')).toBeTruthy();
    // Recording over: the dispatcher runs again.
    press({ code: 'KeyJ', key: 'j', altKey: true });
    expect(next).toHaveBeenCalledTimes(1);
    off();
  });

  it('× removes one key; Reset shows once changed and goes back to the defaults', async () => {
    render(undefined);
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Remove Ctrl+K from Ask (the assistant)"]')!.click());
    await act(async () => {});
    expect(saved.at(-1)!.bind.ask).toEqual([]);
    render(saved.at(-1)!);
    expect(row('ask').textContent).toContain('none');
    act(() => button(row('ask'), 'Reset').click());
    await act(async () => {});
    expect(saved.at(-1)!.bind).toEqual({});
  });

  it('a key two commands share: the later one says which has it', () => {
    render({ ...DEFAULT_KEYS_CONFIG, bind: { 'go.settings': ['Alt+KeyJ'] } });
    const r = row('go.settings');
    expect(r.querySelector('.wd-keyboard-key-off')).not.toBeNull();
    expect(r.textContent).toContain('Next session in the rail has it');
  });

  it('the leader: on takes the suggested chord; then the leader’s keys show; a bare leader is refused', async () => {
    render(undefined);
    const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => box.click());
    await act(async () => {});
    expect(saved.at(-1)!.leader).toBe('Ctrl+Space');
    render(saved.at(-1)!);
    expect(row('session.archive').textContent).toContain('Ctrl+Space then E');
    act(() => button(host, 'Record').click()); // the leader's Record comes first
    press({ code: 'KeyQ', key: 'q' });
    expect(host.textContent).toContain('The leader needs Ctrl');
  });

  it('a filter shows only the matching commands', () => {
    render(undefined, 'snooze');
    expect([...host.querySelectorAll('tr[data-command]')].map((r) => r.getAttribute('data-command'))).toEqual(['session.snooze']);
    expect(host.textContent).not.toContain('Key labels');
  });
});
