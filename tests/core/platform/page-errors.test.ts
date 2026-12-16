import { describe, expect, it } from 'vitest';
import { cleanPageError, PAGE_ERROR_BURST, PageErrorLimiter, pageErrorLine, plainLine } from '../../../src/core/platform/page-errors.js';

/** What went wrong in the page, for the debug log (a black window after a move of all sessions left no trace). */

const ok = { kind: 'render', message: 'Cannot read properties of undefined', route: '#/accounts', version: '3.0.2' };

describe('cleanPageError', () => {
  it('takes a well-formed report, stack and terminal included', () => {
    expect(cleanPageError({ ...ok, stack: 'at A\nat B', sessionId: 'abc' })).toEqual({ ...ok, stack: 'at A ⏎ at B', sessionId: 'abc' });
    expect(cleanPageError({ ...ok, kind: 'webgl-lost' })?.kind).toBe('webgl-lost');
  });

  it('refuses anything off its shape', () => {
    for (const bad of [
      null,
      [],
      'x',
      { ...ok, kind: 'other' },
      { ...ok, message: 1 },
      { ...ok, route: undefined },
      { ...ok, version: null },
      { ...ok, stack: {} },
      { ...ok, sessionId: 5 },
    ])
      expect(cleanPageError(bad)).toBeNull();
  });

  it('makes text plain and short: no terminal escapes, no newlines, cut', () => {
    const r = cleanPageError({ ...ok, message: 'a\x1b[31mred\x07\r\nb' + 'x'.repeat(5000), route: '#/\u2028s' });
    expect(r?.message).not.toMatch(/[\u0000-\u001f]/);
    expect(r?.message.startsWith('a [31mred  ⏎ b')).toBe(true);
    expect(r?.message.endsWith('… (cut)')).toBe(true);
    expect(r?.message.length).toBeLessThan(2_100);
    expect(r?.route).toBe('#/ s');
  });
});

describe('pageErrorLine', () => {
  it('one line: kind, version, route, terminal, message, stack', () => {
    expect(pageErrorLine({ ...ok, kind: 'webgl-lost', sessionId: 's1', message: 'context lost', stack: 'at x' } as never)).toBe(
      'page-error webgl-lost (v3.0.2, route #/accounts, terminal s1): context lost | stack: at x',
    );
    expect(pageErrorLine({ ...ok, route: '' } as never)).toBe('page-error render (v3.0.2, route #/): Cannot read properties of undefined');
    expect(plainLine('a\nb', 10)).toBe('a ⏎ b');
  });
});

describe('PageErrorLimiter', () => {
  it('lets PAGE_ERROR_BURST through a minute, counts the rest, and says them with the next one written', () => {
    const l = new PageErrorLimiter();
    for (let i = 0; i < PAGE_ERROR_BURST; i++) expect(l.take(1000 + i)).toEqual({ ok: true, dropped: 0 });
    expect(l.take(2000)).toEqual({ ok: false });
    expect(l.take(3000)).toEqual({ ok: false });
    expect(l.take(1000 + 60_000)).toEqual({ ok: true, dropped: 2 });
    expect(l.take(1000 + 60_001)).toEqual({ ok: true, dropped: 0 });
  });
});
