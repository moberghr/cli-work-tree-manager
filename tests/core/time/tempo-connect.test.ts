import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  cleanTempoToken,
  connectTempo,
  forgetTempoToken,
  readStoredTempoToken,
  storeTempoToken,
  type TempoConnectDeps,
} from '../../../src/core/time/tempo-connect.js';

/** Asked for: "why can't we set that token in the app? … we need to be able to onboard this through app". */
function deps(over: Partial<TempoConnectDeps> = {}) {
  const list = vi.fn(async () => []);
  const d: TempoConnectDeps & { list: typeof list; stored: string[]; saved: string[] } = {
    list,
    stored: [],
    saved: [],
    configured: () => null,
    detect: async () => '557058:me',
    client: () => ({ list, create: async () => 1, remove: async () => {} }),
    store: (t) => void d.stored.push(t),
    saveAccountId: async (id) => void d.saved.push(id),
    today: () => '2026-11-30',
    ...over,
  };
  return d;
}

describe('setting Tempo up from the app', () => {
  it('a pasted token: your account id found by itself, the pair tried on Tempo, then both kept', async () => {
    const d = deps();
    expect(await connectTempo('  tok-123  ', undefined, d)).toEqual({ ok: true, accountId: '557058:me' });
    expect(d.list).toHaveBeenCalledWith('557058:me', '2026-11-30');
    expect(d.stored).toEqual(['tok-123']);
    expect(d.saved).toEqual(['557058:me']);
  });

  it('an account id config already has is used, and not written again', async () => {
    const d = deps({ configured: () => '557058:cfg', detect: vi.fn(async () => 'other') });
    expect(await connectTempo('tok', undefined, d)).toEqual({ ok: true, accountId: '557058:cfg' });
    expect(d.detect).not.toHaveBeenCalled();
    expect(d.saved).toEqual([]);
  });

  it("no account id to be found (acli not signed in): asked for, nothing kept; given, it's used", async () => {
    const d = deps({ detect: async () => null });
    expect(await connectTempo('tok', undefined, d)).toMatchObject({ ok: false, needsAccountId: true });
    expect(d.stored).toEqual([]);
    expect(await connectTempo('tok', '557058:typed', d)).toEqual({ ok: true, accountId: '557058:typed' });
    expect(await connectTempo('tok', 'not an id!', d)).toMatchObject({ ok: false, error: expect.stringContaining('account id') });
  });

  it('Tempo refusing the token says why, and keeps nothing', async () => {
    for (const [status, says] of [
      ['401', 'refused the token'],
      ['403', 'Worklogs — Manage'],
      ['500', "didn't answer"],
    ] as const) {
      const fail = vi.fn(async () => {
        throw new Error(`Tempo list: ${status} nope`);
      });
      const d = deps({ client: () => ({ list: fail, create: async () => 1, remove: async () => {} }) });
      expect(await connectTempo('tok', undefined, d)).toMatchObject({ ok: false, error: expect.stringContaining(says) });
      expect(d.stored).toEqual([]);
      expect(d.saved).toEqual([]);
    }
  });

  it('review: keeping the account id fails — no token is left behind, and it says why', async () => {
    const d = deps({
      saveAccountId: async () => {
        throw new Error('config is locked');
      },
    });
    expect(await connectTempo('tok', undefined, d)).toEqual({ ok: false, error: expect.stringContaining('config is locked') });
    expect(d.stored).toEqual([]);
  });

  it('a pasted token is one line with no spaces', () => {
    expect(cleanTempoToken('  abc  ')).toEqual({ token: 'abc' });
    expect(cleanTempoToken('')).toHaveProperty('error');
    expect(cleanTempoToken('two words')).toHaveProperty('error');
    expect(cleanTempoToken(42)).toHaveProperty('error');
  });

  it.skipIf(process.platform === 'win32')('kept in ~/.work for you alone (0600), read back, forgotten', () => {
    expect(readStoredTempoToken()).toBeNull();
    storeTempoToken('kept-token');
    const file = path.join(os.homedir(), '.dirigent', 'tempo-token.json');
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(readStoredTempoToken()).toBe('kept-token');
    forgetTempoToken();
    expect(readStoredTempoToken()).toBeNull();
  });
});
