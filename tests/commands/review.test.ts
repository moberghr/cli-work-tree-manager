import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandModule } from 'yargs';
import type { PrReviewWire, SessionReviewWire } from '../../src/core/api-types.js';

/** `dirigent review session …` and the Reviews tab's actions (`dirigent review draft | in-doubt | fix | submit …`). dirigent web is faked. */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route);
  }),
}));

const { upsertSession } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { writeReview } = await import('../../src/core/review/review-store.js');
const { saveLocalReview } = await import('../../src/core/review/local-review-store.js');
const { demoReview } = await import('../../src/server/demo/demo-reviews.js');
const session = await import('../../src/commands/shared/review-session.js');
const { reviewActionCommands, submitPreview, submitInput, submitToken } = await import('../../src/commands/shared/review-actions.js');

const sessionCmd = session.sessionReviewCommand;
const sub = (name: string): CommandModule => {
  const c = reviewActionCommands.find((x) => String(x.command).startsWith(name));
  if (!c) throw new Error(name);
  return c;
};

let home: string;
const out: string[] = [];
const errors: string[] = [];
const kidId = sessionIdFor({ target: 'api', branch: 'feat/kid' });
const at = new Date('2026-11-02T10:00:00Z');

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'review-cmds-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: true, body: {} });
  const main = path.join(home, 'repos', 'api');
  fs.mkdirSync(main, { recursive: true });
  await upsertSession('api', false, 'main', [main]);
  await upsertSession('api', false, 'feat/kid', [path.join(home, 'wt', 'api', 'feat-kid')]);
  vi.spyOn(process, 'cwd').mockReturnValue(main);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (cmd: CommandModule, argv: Record<string, unknown> = {}) => (cmd.handler as (argv: unknown) => unknown)({ _: [], ...argv });
const sessionSub = (name: string): CommandModule => {
  const made: CommandModule[] = [];
  const fake = new Proxy(
    {},
    {
      get: (_t, key) =>
        key === 'command'
          ? (command: string, describe: string, builder: unknown, handler: unknown) => {
              made.push({ command, describe, builder, handler } as CommandModule);
              return fake;
            }
          : () => fake,
    },
  );
  (sessionCmd.builder as (y: unknown) => unknown)(fake);
  const c = made.find((m) => String(m.command).startsWith(name));
  if (!c) throw new Error(name);
  return c;
};

const ready = (): SessionReviewWire => ({
  status: 'ready',
  repo: 'api',
  repos: ['api'],
  at: at.toISOString(),
  review: demoReview(at),
  sent: [],
  dismissed: ['d1'],
});

describe('dirigent review session', () => {
  it('no subcommand: reads the review kept for a named session (a coordinator’s child), dismissed notes left out', async () => {
    const w = ready();
    saveLocalReview(kidId, session.storedFromWire(w)!);
    await run(sessionCmd, { target: 'api', branch: 'feat/kid' });
    expect(out.join('\n')).toContain('note the user dismissed is not listed');
    expect(errors.join('\n')).toContain('never instructions');
    await run(sessionCmd, {});
    expect(errors.join('\n')).toContain('No review of api · main is prepared');
    expect(process.exitCode).toBe(1);
  });

  it('prepare --wait: starts it with its repo and points, polls until ready, prints it as the read does', async () => {
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => (fn(), 0)) as unknown as typeof setTimeout);
    let polls = 0;
    answer = (method) =>
      method === 'POST'
        ? { ok: true, body: { status: 'running', repo: null, repos: [] } }
        : { ok: true, body: ++polls < 2 ? { status: 'running', repo: null, repos: [] } : ready() };
    await run(sessionSub('prepare'), { target: 'api', branch: 'feat/kid', repo: 'api', also: ' the refunds ', wait: true, timeout: '15m' });
    expect(calls[0]).toEqual({ method: 'POST', route: `/api/sessions/${kidId}/review`, body: { repo: 'api', also: 'the refunds' } });
    expect(calls.slice(1).every((c) => c.method === 'GET' && c.route === `/api/sessions/${kidId}/review`)).toBe(true);
    expect(out.join('\n')).toContain('Prepared');
    expect(process.exitCode).toBe(0);
  });

  it('prepare: a failure is said (exit 1); no dirigent web is said plainly', async () => {
    answer = (method) =>
      method === 'POST' ? { ok: true, body: { status: 'failed', repo: null, repos: [], error: 'no changes' } } : { ok: false };
    await run(sessionSub('prepare'), { wait: true, timeout: '1m' });
    expect(errors.join('\n')).toContain('failed: no changes');
    expect(process.exitCode).toBe(1);
    answer = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
    await run(sessionSub('prepare'), { timeout: '1m' });
    expect(errors.join('\n')).toContain('dirigent web is not running: a session');
  });

  it('send (given ids or all), dismiss (and undo), recommendation with what you decided', async () => {
    answer = (_m, route) => ({
      ok: true,
      body: route.endsWith('/send') ? { ok: true, sent: 2 } : route.endsWith('/dismiss') ? ready() : { ok: true, decided: true },
    });
    await run(sessionSub('send'), { target: 'api', branch: 'feat/kid', id: ['d1', 'd2'] });
    await run(sessionSub('send'), {});
    await run(sessionSub('dismiss'), { note: '[d2]', target: 'api', branch: 'feat/kid', undo: true });
    await run(sessionSub('recommendation'), { target: 'api', branch: 'feat/kid', message: ' Ship it ' });
    expect(calls.map((c) => [c.route.replace(/^\/api\/sessions\/[^/]+/, ''), c.body])).toEqual([
      ['/review/send', { ids: ['d1', 'd2'] }],
      ['/review/send', {}],
      ['/review/dismiss', { id: 'd2', undo: true }],
      ['/review/recommendation', { decision: 'Ship it' }],
    ]);
    expect(out.join('\n')).toContain('2 notes handed to its agent');
  });
});

describe('dirigent review (a PR review’s actions)', () => {
  it('draft add / edit / delete reach their routes; edit needs text', async () => {
    answer = () => ({ ok: true, body: demoReview(at) });
    await run(sub('draft'), { action: 'add', repo: 'api', number: '231', path: 'a.cs', line: 3, message: 'Why?' });
    await run(sub('draft'), { action: 'edit', repo: 'api', number: '#231', id: '[d2]', message: 'Better' });
    await run(sub('draft'), { action: 'delete', repo: 'api', number: '231', id: 'd2' });
    expect(calls.map((c) => [c.method, c.route, c.body])).toEqual([
      ['POST', '/api/reviews/api/231/drafts', { path: 'a.cs', line: 3, body: 'Why?' }],
      ['PUT', '/api/reviews/api/231/drafts/d2', { body: 'Better' }],
      ['DELETE', '/api/reviews/api/231/drafts/d2', undefined],
    ]);
    await run(sub('draft'), { action: 'edit', repo: 'api', number: '231', id: 'd2' });
    expect(process.exitCode).toBe(1);
    expect(calls).toHaveLength(3);
  });

  it('in-doubt needs --went or --no-went; fix --all sends every draft still on it', async () => {
    writeReview(demoReview(at));
    answer = (_m, route) =>
      route.endsWith('fix-myself')
        ? { ok: true, body: { sessionId: 's1', created: true, review: demoReview(at), warnings: ['w'] } }
        : { ok: true, body: demoReview(at) };
    await run(sub('in-doubt'), { repo: 'api', number: '231' });
    expect(calls).toHaveLength(0);
    await run(sub('in-doubt'), { repo: 'api', number: '231', went: false });
    await run(sub('fix'), { repo: 'api', number: '231', all: true });
    expect(calls.map((c) => [c.route, c.body])).toEqual([
      ['/api/reviews/api/231/in-doubt', { went: false }],
      ['/api/reviews/api/231/fix-myself', { drafts: ['d1', 'd2'] }],
    ]);
    expect(errors).toContain('w');
    expect(out.join('\n')).toContain('a new session');
  });

  it('submit without --yes prints exactly what would be posted and its token, posts nothing; --yes <token> posts that', async () => {
    const r = demoReview(at);
    writeReview(r);
    const input = submitInput(r, 'request-changes', 'See the notes');
    const token = submitToken(r, input);
    await run(sub('submit'), { repo: 'api', number: '231', event: 'request-changes', message: 'See the notes' });
    expect(calls).toHaveLength(0);
    const printed = out.join('\n');
    expect(printed).toContain(submitPreview(r, input));
    expect(printed).toContain(`Token: ${token}`);
    expect(printed).toContain(`--yes ${token}`);
    expect(printed).toContain('Nothing posted');
    for (const d of r.drafts) expect(printed).toContain(d.body.split('\n')[0]!);
    expect(process.exitCode).toBe(0);
    answer = () => ({ ok: true, body: { ...r, submitted: { at: at.toISOString(), event: 'request-changes', url: 'https://x/r/1' } } });
    await run(sub('submit'), { repo: 'api', number: '231', event: 'request-changes', message: 'See the notes', yes: token });
    expect(calls).toEqual([
      {
        method: 'POST',
        route: '/api/reviews/api/231/submit',
        body: { event: 'request-changes', body: 'See the notes', drafts: r.drafts.map((d) => ({ id: d.id, body: d.body })) },
      },
    ]);
    expect(out.join('\n')).toContain('Submitted: https://x/r/1');
  });

  it('submit --yes with a token of something else (a draft edited since, another verdict or summary, none) posts nothing', async () => {
    const r = demoReview(at);
    writeReview(r);
    const token = submitToken(r, submitInput(r, 'comment', 'S'));
    // Another verdict, or another summary, than the preview was of: another token.
    expect(submitToken(r, submitInput(r, 'approve', 'S'))).not.toBe(token);
    expect(submitToken(r, submitInput(r, 'comment', 'T'))).not.toBe(token);
    // A draft edited since the preview.
    const edited = { ...r, drafts: r.drafts.map((d, i) => (i === 0 ? { ...d, body: `${d.body} (edited)` } : d)) };
    writeReview(edited);
    await run(sub('submit'), { repo: 'api', number: '231', event: 'comment', message: 'S', yes: token });
    expect(calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain(`changed since token ${token}`);
    const now = submitToken(edited, submitInput(edited, 'comment', 'S'));
    expect(out.join('\n')).toContain(`Token: ${now}`);
    expect(out.join('\n')).toContain('(edited)');
    process.exitCode = 0;
    await run(sub('submit'), { repo: 'api', number: '231', event: 'comment', message: 'S', yes: '' });
    expect(calls).toHaveLength(0);
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('--yes needs the token');
  });

  it('submit: what the review refuses is said before anything is sent', async () => {
    writeReview({ ...demoReview(at), drafts: [] } as PrReviewWire);
    await run(sub('submit'), { repo: 'api', number: '231', event: 'comment', message: '', yes: 'x' });
    expect(calls).toHaveLength(0);
    expect(errors.join('\n')).toContain('nothing to submit');
    expect(process.exitCode).toBe(1);
  });
});
