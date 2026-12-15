import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';
import type { TimeGraphWire } from '../../src/core/api-types.js';

/** `dirigent time graph [connect [--wait] | disconnect]`: thin front-ends over /api/time/graph…, dirigent web faked. */
const calls: Array<{ method: string; route: string }> = [];
let answer: (method: string, route: string) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string) => {
    calls.push({ method, route });
    return answer(method, route);
  }),
}));

const { timeCommand } = await import('../../src/commands/time.js');

const wire = (over: Partial<TimeGraphWire> = {}): TimeGraphWire => ({
  ready: true,
  why: null,
  account: null,
  problem: null,
  login: null,
  error: null,
  ...over,
});
const login = { userCode: 'ABCD-1234', verificationUri: 'https://microsoft.com/devicelogin', expiresAt: '2099-01-01T00:00:00.000Z' };

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  calls.length = 0;
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void err.push(String(m)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.exitCode = 0;
});

const run = (args: string[]) =>
  yargs(['time', 'graph', ...args])
    .command(timeCommand)
    .strict()
    .fail(false)
    .parseAsync();

describe('dirigent time graph', () => {
  it('says who is signed in, or why not; --json is the wire', async () => {
    answer = () => ({ ok: true, body: wire({ account: 'me@corp.hr' }) });
    await run([]);
    expect(out.join('\n')).toContain('connected as me@corp.hr');
    answer = () => ({ ok: true, body: wire({ ready: false, why: 'No app registration' }) });
    out.length = 0;
    await run(['--json']);
    expect(JSON.parse(out.join('\n'))).toMatchObject({ ready: false, why: 'No app registration' });
    answer = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
    await run([]);
    expect(err.join('\n')).toContain('dirigent web is not running: Outlook & Teams are connected through dirigent web.');
    expect(process.exitCode).toBe(1);
  });

  it('connect prints the address and code for the user, and returns', async () => {
    answer = () => ({ ok: true, body: wire({ login }) });
    await run(['connect']);
    expect(calls).toEqual([{ method: 'POST', route: '/api/time/graph/connect' }]);
    expect(out.join('\n')).toContain('Open https://microsoft.com/devicelogin and enter the code ABCD-1234');
  });

  it('connect --wait follows it until signed in', async () => {
    vi.useFakeTimers();
    let polls = 0;
    answer = (m) =>
      m === 'POST'
        ? { ok: true, body: wire({ login }) }
        : { ok: true, body: ++polls < 2 ? wire({ login }) : wire({ account: 'me@corp.hr' }) };
    const p = run(['connect', '--wait']);
    await vi.advanceTimersByTimeAsync(10_000);
    await p;
    expect(out.join('\n')).toContain('Outlook & Teams connected as me@corp.hr');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('connect --wait: a failed sign-in exits 1 with why; the time up exits 2', async () => {
    vi.useFakeTimers();
    answer = (m) => (m === 'POST' ? { ok: true, body: wire({ login }) } : { ok: true, body: wire({ error: 'expired_token' }) });
    let p = run(['connect', '--wait']);
    await vi.advanceTimersByTimeAsync(5000);
    await p;
    expect(err.join('\n')).toContain('Not signed in: expired_token');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    answer = () => ({ ok: true, body: wire({ login }) });
    p = run(['connect', '--wait', '--timeout', '5s']);
    await vi.advanceTimersByTimeAsync(10_000);
    await p;
    expect(process.exitCode).toBe(2);
  });

  it('disconnect signs out', async () => {
    answer = () => ({ ok: true, body: wire() });
    await run(['disconnect']);
    expect(calls).toEqual([{ method: 'POST', route: '/api/time/graph/disconnect' }]);
    expect(out.join('\n')).toContain('signed out');
  });
});
