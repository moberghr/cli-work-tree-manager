import { describe, expect, it } from 'vitest';
import {
  appendPhrase,
  applyPhrase,
  DICTATED_MARKER,
  dictationInput,
  interimTail,
  isDictationShortcut,
  osDictationHint,
  trailingCommand,
} from '../../src/web/src/state/dictation.js';

describe('dictation: voice commands at the end of a phrase', () => {
  it('"send it", "cancel", "new line" as whole trailing phrases, any case or punctuation after', () => {
    expect(trailingCommand('run the tests send it')).toEqual({ text: 'run the tests', command: 'send' });
    expect(trailingCommand('Run the tests. Send it.')).toEqual({ text: 'Run the tests.', command: 'send' });
    expect(trailingCommand('fix the build, send it!')).toEqual({ text: 'fix the build', command: 'send' });
    expect(trailingCommand('cancel')).toEqual({ text: '', command: 'cancel' });
    expect(trailingCommand('never mind cancel')).toEqual({ text: 'never mind', command: 'cancel' });
    expect(trailingCommand('first point new line')).toEqual({ text: 'first point', command: 'newline' });
    expect(trailingCommand('first point newline')).toEqual({ text: 'first point', command: 'newline' });
  });

  it('only whole words at the very end: not mid-phrase, not inside a word', () => {
    expect(trailingCommand('send it to the reviewer')).toEqual({ text: 'send it to the reviewer', command: null });
    expect(trailingCommand('resend it')).toEqual({ text: 'resend it', command: null });
    expect(trailingCommand('the job was cancelled')).toEqual({ text: 'the job was cancelled', command: null });
    expect(trailingCommand('  plain words ')).toEqual({ text: 'plain words', command: null });
  });
});

describe('dictation: a final phrase into the box', () => {
  it('joins with a space, except at the start or after a space or line break', () => {
    expect(appendPhrase('', ' Run the tests ')).toBe('Run the tests');
    expect(appendPhrase('Run the tests', 'and push')).toBe('Run the tests and push');
    expect(appendPhrase('Run the tests\n', 'and push')).toBe('Run the tests\nand push');
    expect(appendPhrase('Typed by hand ', 'then said')).toBe('Typed by hand then said');
    expect(appendPhrase('kept', '   ')).toBe('kept');
  });

  it('a command: "new line" breaks the line and the box goes on; send and cancel are the box’s to do', () => {
    expect(applyPhrase('one', 'two new line')).toEqual({ text: 'one two\n', command: null });
    expect(applyPhrase('one two\n', 'three')).toEqual({ text: 'one two\nthree', command: null });
    expect(applyPhrase('fix it', 'now send it')).toEqual({ text: 'fix it now', command: 'send' });
    expect(applyPhrase('fix it', 'send it')).toEqual({ text: 'fix it', command: 'send' });
    expect(applyPhrase('fix it', 'cancel')).toEqual({ text: 'fix it', command: 'cancel' });
  });

  it('the phrase being heard shows where it will land', () => {
    expect(interimTail('', 'hello')).toBe('hello');
    expect(interimTail('one', 'two')).toBe(' two');
    expect(interimTail('one\n', 'two')).toBe('two');
    expect(interimTail('one', '  ')).toBe('');
  });
});

describe('dictation: what reaches the terminal', () => {
  it('Send: the text, then Enter as a write of its own', () => {
    expect(dictationInput('run the tests', { bracketed: false, submit: true })).toEqual(['run the tests', '\r']);
  });

  it('Insert: the text only', () => {
    expect(dictationInput('run the tests', { bracketed: false, submit: false })).toEqual(['run the tests']);
  });

  it('as a paste is: bracketed when the program asked for it, line breaks as CR — so lines are not each submitted', () => {
    expect(dictationInput('first\nsecond\r\nthird', { bracketed: true, submit: true })).toEqual([
      '\x1b[200~first\rsecond\rthird\x1b[201~',
      '\r',
    ]);
    expect(dictationInput('one line', { bracketed: true, submit: false })).toEqual(['\x1b[200~one line\x1b[201~']);
  });

  it('no ESC from the text (a paste can’t end itself early), no trailing line breaks (Send presses Enter once)', () => {
    expect(dictationInput('a\x1b[201~b\n\n', { bracketed: true, submit: true })).toEqual(['\x1b[200~a[201~b\x1b[201~', '\r']);
  });

  it('dictated: the marker before the text, inside the same paste (one prompt); nothing for an empty box', () => {
    expect(dictationInput('fix the bild', { bracketed: true, submit: true, dictated: true })).toEqual([
      `\x1b[200~${DICTATED_MARKER}fix the bild\x1b[201~`,
      '\r',
    ]);
    expect(dictationInput('a\nb', { bracketed: false, submit: false, dictated: true })).toEqual([`${DICTATED_MARKER}a\rb`]);
    expect(dictationInput(' \n', { bracketed: true, submit: true, dictated: true })).toEqual([]);
    expect(DICTATED_MARKER).not.toMatch(/[\r\n]/);
    expect(DICTATED_MARKER).not.toMatch(/^[/!#]/);
  });

  it('an empty box sends nothing — no Enter alone, which would take a permission prompt’s default — and Insert types nothing', () => {
    expect(dictationInput('  \n', { bracketed: true, submit: true })).toEqual([]);
    expect(dictationInput('', { bracketed: true, submit: false })).toEqual([]);
  });
});

describe('dictation: the shortcut and the system’s own dictation', () => {
  const key = (o: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({
    code: 'Quote',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...o,
  });

  it("⌘' on a Mac, Ctrl+' elsewhere, by the physical key (ć on a Croatian layout is the same key)", () => {
    expect(isDictationShortcut(key({ metaKey: true }), true)).toBe(true);
    expect(isDictationShortcut(key({ ctrlKey: true }), true)).toBe(false);
    expect(isDictationShortcut(key({ ctrlKey: true }), false)).toBe(true);
    expect(isDictationShortcut(key({ metaKey: true }), false)).toBe(false);
    expect(isDictationShortcut(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
    expect(isDictationShortcut(key({ metaKey: true, code: 'KeyK' }), true)).toBe(false);
    expect(isDictationShortcut(key({}), true)).toBe(false);
  });

  it('the hint where nothing recognizes speech', () => {
    expect(osDictationHint('mac')).toMatch(/Fn twice/);
    expect(osDictationHint('windows')).toMatch(/Win\+H/);
    expect(osDictationHint('other')).toBeNull();
  });
});
