import { describe, expect, it } from 'vitest';
import {
  chordsOf,
  BROWSER_KEEPS,
  COMMANDS,
  DEFAULT_KEYS_CONFIG,
  RESERVED_ALT,
  bindingLabel,
  canonicalBinding,
  checkKeys,
  chordOf,
  fixedLabel,
  isBare,
  keysToWrite,
  parseChord,
  resolveKeymap,
  shadowed,
} from '../../../src/core/settings/keymap.js';

describe('the command list', () => {
  it('has unique ids, and every default key is a valid chord or leader sequence', () => {
    const ids = COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of COMMANDS) {
      for (const k of c.keys) expect(canonicalBinding(k, false), `${c.id} ${k}`).not.toBeNull();
      for (const l of c.leader ?? []) expect(canonicalBinding(`Leader ${l}`, false), `${c.id} Leader ${l}`).not.toBeNull();
    }
  });

  it('no default is a bare key: each must fire from inside a terminal', () => {
    for (const c of COMMANDS) for (const k of c.keys) expect(isBare(k), `${c.id} ${k}`).toBe(false);
  });

  it('no Alt default takes a key a terminal or the browser needs', () => {
    for (const c of COMMANDS)
      for (const k of c.keys) {
        const ch = parseChord(k)!;
        if (ch.alt && !ch.shift && !ch.mod && !ch.ctrl) expect(RESERVED_ALT, `${c.id} ${k}`).not.toContain(ch.code);
      }
  });

  it('the defaults have no conflict, on either platform, with or without a leader', () => {
    for (const mac of [false, true])
      for (const leader of [null, 'Ctrl+Space']) expect(resolveKeymap({ ...DEFAULT_KEYS_CONFIG, leader }, mac).conflicts).toEqual([]);
  });

  it('every command the dispatcher runs is bound by default, apart from the ones only the palette and menus run', () => {
    const km = resolveKeymap(DEFAULT_KEYS_CONFIG, false);
    for (const id of [
      'palette.sessions',
      'palette.commands',
      'ask',
      'nav.next',
      'nav.prev',
      'nav.next-wants-you',
      'nav.prev-wants-you',
      'nav.last-session',
      'session.focus',
      'nav.new-worktree',
      'help.shortcuts',
    ])
      expect(km.bindings.get(id)!.length, id).toBeGreaterThan(0);
    expect(km.bindings.get('session.archive')).toEqual([]); // the leader's only, off by default
  });
});

describe('chords', () => {
  it('parses modifiers in any order and any case, and writes them in one order', () => {
    expect(canonicalBinding('shift+alt+keyj', false)).toBe('Alt+Shift+KeyJ');
    expect(canonicalBinding('Alt+bracketright', false)).toBe('Alt+BracketRight');
    expect(canonicalBinding('F2', false)).toBe('F2');
  });

  it('off macOS Ctrl is Mod; on macOS they are two keys', () => {
    expect(canonicalBinding('Ctrl+KeyP', false)).toBe('Mod+KeyP');
    expect(canonicalBinding('Ctrl+KeyP', true)).toBe('Ctrl+KeyP');
    expect(canonicalBinding('Mod+KeyP', true)).toBe('Mod+KeyP');
  });

  it('refuses what is not a key', () => {
    for (const bad of ['', 'Hyper+KeyA', 'Alt+Alt+KeyA', 'Alt+', 'j', 'Leader', 'Leader KeyA KeyB KeyC', 'Alt+KeyJ Alt+KeyK'])
      expect(canonicalBinding(bad, false), bad).toBeNull();
    expect(canonicalBinding('Leader KeyG KeyI', false)).toBe('Leader KeyG KeyI');
  });

  it('reads a letter by the letter it types: Z snoozes on QWERTZ too', () => {
    // Croatian QWERTZ: the key US calls Y types z, and is Z.
    expect(chordOf({ code: 'KeyY', key: 'z' }, false)).toBe('KeyZ');
    expect(chordOf({ code: 'KeyZ', key: 'Y', shiftKey: true }, false)).toBe('Shift+KeyY');
    expect(chordOf({ code: 'KeyY', key: 'z', altKey: true }, false)).toBe('Alt+KeyZ');
    // No Latin letter typed (Cyrillic): its position.
    expect(chordOf({ code: 'KeyZ', key: 'я' }, false)).toBe('KeyZ');
  });

  it('a punctuation key also runs as the character it types, Shift implied', () => {
    expect(chordsOf({ code: 'Minus', key: '?', shiftKey: true }, false)).toEqual(['?', 'Shift+Minus']);
    expect(chordsOf({ code: 'BracketRight', key: 'đ', altKey: true }, false)).toEqual(['Alt+BracketRight']);
    expect(chordsOf({ code: 'KeyE', key: 'e' }, false)).toEqual(['KeyE']);
    expect(canonicalBinding('Leader ?', false)).toBe('Leader ?');
    expect(canonicalBinding('Leader +', false)).toBeNull();
  });

  it('reads any other key by its physical key, so a layout does not change it', () => {
    // Croatian: the key right of P types š, and is still BracketLeft.
    expect(chordOf({ code: 'BracketLeft', key: 'š', altKey: true }, false)).toBe('Alt+BracketLeft');
    // macOS Option+J types ∆: still Alt+KeyJ.
    expect(chordOf({ code: 'KeyJ', key: '∆', altKey: true }, true)).toBe('Alt+KeyJ');
    expect(chordOf({ code: 'KeyP', key: 'p', ctrlKey: true }, false)).toBe('Mod+KeyP');
    expect(chordOf({ code: 'KeyP', key: 'p', metaKey: true }, true)).toBe('Mod+KeyP');
    expect(chordOf({ code: 'KeyP', key: 'p', ctrlKey: true }, true)).toBe('Ctrl+KeyP');
  });

  it('a modifier alone, AltGr typing, and the Windows key are no chord', () => {
    expect(chordOf({ code: 'AltLeft', key: 'Alt', altKey: true }, false)).toBeNull();
    expect(chordOf({ code: 'KeyF', key: 'AltGraph', ctrlKey: true, altKey: true }, false)).toBeNull();
    expect(chordOf({ code: 'KeyE', key: 'e', metaKey: true }, false)).toBeNull();
  });
});

describe('checkKeys', () => {
  it('nothing written is the defaults', () => {
    expect(checkKeys(undefined)).toEqual({ config: DEFAULT_KEYS_CONFIG, dropped: [] });
  });

  it('keeps what fits, drops the rest with why', () => {
    const r = checkKeys({ leader: 'KeyE', labels: 'de', bind: { a: 'Alt+KeyA', b: ['Alt+KeyB', 7], c: 3 } });
    expect(r.config).toEqual({ leader: null, labels: 'auto', bind: { a: ['Alt+KeyA'], b: ['Alt+KeyB'] } });
    expect(r.dropped).toEqual([
      'leader: "KeyE" needs Ctrl, Mod or Alt (a bare key is typed into the terminal)',
      'labels: "de" is not auto, us or hr',
      'b: "7" is not a key',
      'c: not a key or a list of keys',
    ]);
  });

  it('keysToWrite keeps only what differs, and the defaults are null', () => {
    expect(keysToWrite({ leader: null, labels: 'auto', bind: {} })).toEqual({ ok: true, value: null });
    expect(keysToWrite({ labels: 'hr' })).toEqual({ ok: true, value: { labels: 'hr' } });
    expect(keysToWrite({ leader: 'x' })).toMatchObject({ ok: false });
  });
});

describe('resolveKeymap', () => {
  it("the user's list replaces a command's; [] removes its keys; an unknown id runs nothing", () => {
    const km = resolveKeymap({ ...DEFAULT_KEYS_CONFIG, bind: { 'nav.next': ['Alt+KeyH'], 'nav.prev': [], 'nope.x': ['Alt+KeyQ'] } }, false);
    expect(km.bindings.get('nav.next')!.map((b) => b.text)).toEqual(['Alt+KeyH']);
    expect(km.bindings.get('nav.prev')).toEqual([]);
    expect(km.bindings.has('nope.x')).toBe(false);
  });

  it('leader sequences count only while a leader is set', () => {
    expect(resolveKeymap(DEFAULT_KEYS_CONFIG, false).bindings.get('session.archive')).toEqual([]);
    const km = resolveKeymap({ ...DEFAULT_KEYS_CONFIG, leader: 'Ctrl+Space' }, false);
    expect(km.leader).toBe('Mod+Space');
    expect(km.bindings.get('session.archive')!.map((b) => b.text)).toEqual(['Leader KeyE']);
    expect(km.bindings.get('go.inbox')!.map((b) => b.text)).toEqual(['Leader KeyG KeyI']);
  });

  it('a chord a browser keeps fires in the app only', () => {
    const nw = resolveKeymap(DEFAULT_KEYS_CONFIG, false).bindings.get('nav.new-worktree')!;
    expect(nw).toEqual([
      { text: 'Mod+KeyN', appOnly: true },
      { text: 'Alt+KeyN', appOnly: false },
    ]);
    expect(BROWSER_KEEPS).toContain('Mod+KeyT');
  });

  it('reports a clash where both can be active; the earlier command wins', () => {
    const km = resolveKeymap({ ...DEFAULT_KEYS_CONFIG, bind: { 'session.archive': ['Alt+KeyJ'] } }, false);
    expect(km.conflicts).toEqual([{ binding: 'Alt+KeyJ', ids: ['nav.next', 'session.archive'] }]);
    expect(shadowed(km).get('session.archive')).toEqual(new Set(['Alt+KeyJ']));
  });

  it('no clash between scopes that are never active together (a diff and an open review)', () => {
    const km = resolveKeymap({ ...DEFAULT_KEYS_CONFIG, bind: { 'diff.next-comment': ['Alt+Shift+KeyO'] } }, false);
    expect(km.conflicts).toEqual([]); // review.overview is Alt+Shift+KeyO, in a review only
  });

  it('a binding that is the leader itself is a clash', () => {
    const km = resolveKeymap({ ...DEFAULT_KEYS_CONFIG, leader: 'Alt+KeyJ' }, false);
    expect(km.conflicts).toContainEqual({ binding: 'Alt+KeyJ', ids: ['leader', 'nav.next'] });
  });
});

describe('labels', () => {
  it('the same physical key reads as its layout', () => {
    expect(fixedLabel('BracketRight', 'us')).toBe(']');
    expect(fixedLabel('BracketRight', 'hr')).toBe('Đ');
    expect(fixedLabel('KeyZ', 'hr')).toBe('Z');
    expect(fixedLabel('KeyJ', 'hr')).toBe('J');
  });

  it('writes a binding for its platform', () => {
    const us = (c: string) => fixedLabel(c, 'us');
    expect(bindingLabel('Alt+Shift+Digit1', false, us)).toBe('Alt+Shift+1');
    expect(bindingLabel('Mod+KeyP', false, us)).toBe('Ctrl+P');
    expect(bindingLabel('Mod+KeyP', true, us)).toBe('⌘P');
    expect(bindingLabel('Alt+KeyJ', true, us)).toBe('⌥J');
    expect(bindingLabel('Leader KeyG KeyI', false, us, 'Ctrl+Space')).toBe('Ctrl+Space then G then I');
  });
});
