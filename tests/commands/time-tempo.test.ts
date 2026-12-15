import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';

/** `dirigent time tempo [connect | disconnect]`: thin front-ends over /api/time/tempo; the token never in argv or output. */
const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route);
  }),
}));
const prompt = vi.hoisted(() => ({ password: vi.fn(async () => ' typed-token ') }));
vi.mock('@inquirer/prompts', () => prompt);

const { timeCommand } = await import('../../src/commands/time.js');

let out: string[];
let err: string[];
const stdinTTY = process.stdin.isTTY;
beforeEach(() => {
  out = [];
  err = [];
  calls.length = 0;
  answer = () => ({ ok: true, body: {} });
  prompt.password.mockClear();
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void err.push(String(m)));
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  Object.defineProperty(process.stdin, 'isTTY', { value: stdinTTY, configurable: true });
});

const run = (args: string[]) =>
  yargs(['time', 'tempo', ...args])
    .command(timeCommand)
    .strict()
    .fail(false)
    .parseAsync();
const notRunning = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });

describe('dirigent time tempo', () => {
  it('says whether it is connected and as which account (--json: the wire); never a token', async () => {
    answer = () => ({ ok: true, body: { ready: true, why: null, accountId: '557058:me', fromApp: true } });
    await run([]);
    expect(calls[0]).toMatchObject({ method: 'GET', route: '/api/time/tempo' });
    expect(out.join('\n')).toContain('connected as Jira account 557058:me (token set up from Dirigent)');
    out.length = 0;
    await run(['--json']);
    expect(JSON.parse(out.join('\n'))).toEqual({ ready: true, why: null, accountId: '557058:me', fromApp: true });
  });

  it('dirigent web not running: says so plainly, exit 1', async () => {
    answer = notRunning;
    await run([]);
    expect(err.join('\n')).toContain('dirigent web is not running: Tempo is set up through dirigent web.');
    expect(process.exitCode).toBe(1);
  });

  it('connect asks with echo off on a terminal and sends the token to dirigent web; prints only the account', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    answer = () => ({ ok: true, body: { ok: true, accountId: '557058:me' } });
    await run(['connect']);
    expect(prompt.password).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([{ method: 'POST', route: '/api/time/tempo', body: { token: 'typed-token' } }]);
    expect(out.join('\n')).toContain('Tempo connected as Jira account 557058:me');
    expect([...out, ...err].join('\n')).not.toContain('typed-token');
  });

  it('connect --token-stdin reads it from stdin; --account-id passes the account', async () => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from(['piped-token\n']) as never);
    answer = () => ({ ok: true, body: { ok: true, accountId: 'acc-123456' } });
    await run(['connect', '--token-stdin', '--account-id', 'acc-123456']);
    expect(calls[0]!.body).toEqual({ token: 'piped-token', accountId: 'acc-123456' });
    expect(prompt.password).not.toHaveBeenCalled();
  });

  it('connect with no terminal and no --token-stdin refuses (never takes it as an argument); nothing sent', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    await run(['connect']);
    expect(calls).toEqual([]);
    expect(err.join('\n')).toContain('--token-stdin');
    expect(process.exitCode).toBe(1);
    await expect(Promise.resolve().then(() => run(['connect', '--token', 'x']))).rejects.toThrow(/Unknown argument/);
  });

  it('a refusal is said, with a hint when the account id is wanted; the token is not echoed', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    answer = () => ({ ok: false, status: 400, error: "Dirigent couldn't find your Jira account id (acli isn't signed in to Jira)." });
    await run(['connect']);
    expect(err.join('\n')).toContain('--account-id');
    expect(err.join('\n')).not.toContain('typed-token');
    expect(process.exitCode).toBe(1);
  });

  it('disconnect forgets it, and says when an environment token still connects it', async () => {
    answer = (m) =>
      m === 'DELETE' ? { ok: true, body: { ok: true } } : { ok: true, body: { ready: true, why: null, accountId: 'a', fromApp: false } };
    await run(['disconnect']);
    expect(calls.map((c) => `${c.method} ${c.route}`)).toEqual(['DELETE /api/time/tempo', 'GET /api/time/tempo']);
    expect(out.join('\n')).toContain("Still connected: the token comes from dirigent web's environment.");
  });
});
