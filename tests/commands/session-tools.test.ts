import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandModule } from 'yargs';

/** `work dev | processes | revert | update --pull/--rebase`: a session's processes and git from a terminal. work web is faked. */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (route: string, body: unknown) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(route, body);
  }),
}));
const pulls = { fetchAndPull: vi.fn(), rebaseOnParent: vi.fn() };
vi.mock('../../src/core/worktree/session-pull.js', () => ({
  fetchAndPull: (...a: unknown[]) => pulls.fetchAndPull(...a) as unknown,
  rebaseOnParent: (...a: unknown[]) => pulls.rebaseOnParent(...a) as unknown,
}));

const { upsertSession } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { recordStatusEvent } = await import('../../src/core/status/session-status.js');
const { saveConfig } = await import('../../src/core/platform/config.js');
const { devCommand } = await import('../../src/commands/dev.js');
const { processesCommand } = await import('../../src/commands/processes.js');
const { revertCommand, parseLines, diffRepoName } = await import('../../src/commands/revert.js');
const { updateCommand } = await import('../../src/commands/update.js');

let home: string;
let wt: string;
const out: string[] = [];
const errors: string[] = [];
const id = sessionIdFor({ target: 'api', branch: 'feat/x' });
const NOT_RUNNING = { ok: false, status: 0, error: 'work web is not running (start it with `work web`, or open the desktop app)' };

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-tools-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: true, body: {} });
  pulls.fetchAndPull.mockReset();
  pulls.rebaseOnParent.mockReset();
  wt = path.join(home, 'wt', 'api', 'feat-x');
  fs.mkdirSync(wt, { recursive: true });
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'repos', 'api') }, groups: {}, copyFiles: [] });
  await upsertSession('api', false, 'feat/x', [wt]);
  vi.spyOn(process, 'cwd').mockReturnValue(wt);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (cmd: CommandModule, argv: Record<string, unknown> = {}) => (cmd.handler as (argv: unknown) => unknown)({ _: [], ...argv });

describe('work dev', () => {
  const state = {
    port: 4123,
    listening: true,
    url: 'http://localhost:4123/',
    command: 'npm run dev',
    repo: 'api',
    running: { pid: 77, startedAt: '2026-12-03T09:00:00Z' },
  };

  it('no action: where it stands, with its URL; --json the state', async () => {
    answer = () => ({ ok: true, body: state });
    await run(devCommand, {});
    expect(calls).toEqual([{ method: 'GET', route: `/api/sessions/${id}/dev`, body: undefined }]);
    expect(out.join('\n')).toContain('http://localhost:4123/');
    out.length = 0;
    await run(devCommand, { json: true });
    expect(JSON.parse(out.join(''))).toEqual(state);
  });

  it('a session named without an action is a status of that session', async () => {
    answer = () => ({ ok: true, body: state });
    await run(devCommand, { action: 'api', target: 'feat/x' });
    expect(calls[0].route).toBe(`/api/sessions/${id}/dev`);
  });

  it('start and stop go to their routes', async () => {
    answer = (route) => (route.endsWith('/start') ? { ok: true, body: { ok: true, pid: 9 } } : { ok: true, body: state });
    await run(devCommand, { action: 'start' });
    expect(calls[0]).toMatchObject({ method: 'POST', route: `/api/sessions/${id}/dev/start` });
    expect(out.join('\n')).toContain('started (pid 9) on http://localhost:4123/');
    calls.length = 0;
    answer = () => ({ ok: true, body: { ok: true, stopped: true } });
    await run(devCommand, { action: 'stop' });
    expect(calls[0]).toMatchObject({ method: 'POST', route: `/api/sessions/${id}/dev/stop` });
    expect(out.join('\n')).toContain('dev server stopped');
  });

  it('a refusal, or no work web, is said on stderr with exit 1', async () => {
    answer = () => ({ ok: false, status: 409, error: 'already running (pid 9)' });
    await run(devCommand, { action: 'start' });
    expect(errors.join('\n')).toContain('already running');
    expect(process.exitCode).toBe(1);
    errors.length = 0;
    answer = () => NOT_RUNNING;
    await run(devCommand, {});
    expect(errors.join('\n')).toContain('work web is not running');
  });
});

describe('work processes', () => {
  const listing = {
    at: 10_000_000,
    totalBytes: 600 * 1024 * 1024,
    leftovers: 1,
    processes: [
      { pid: 1, what: 'claude', memBytes: 400 * 1024 * 1024, startedAt: 9_000_000, agent: true },
      { pid: 2, what: 'node vite', memBytes: 150 * 1024 * 1024, startedAt: 1_000, leftover: true },
      { pid: 3, what: 'node tsc --watch', memBytes: 50 * 1024 * 1024, startedAt: 2_000 },
    ],
  };

  it('lists them, its agent marked; --json the listing', async () => {
    answer = () => ({ ok: true, body: listing });
    await run(processesCommand, {});
    const text = out.join('\n');
    expect(text).toContain('in 3 processes');
    expect(text).toContain('node vite');
    expect(text).toContain('its agent');
    out.length = 0;
    await run(processesCommand, { json: true });
    expect(JSON.parse(out.join(''))).toEqual(listing);
  });

  it('--stop sends the pid with the start time it was listed with', async () => {
    answer = () => ({ ok: true, body: listing });
    await run(processesCommand, { stop: [2] });
    expect(calls[1]).toEqual({ method: 'POST', route: `/api/sessions/${id}/processes/stop`, body: { pid: 2, startedAt: 1_000 } });
    expect(out.join('\n')).toContain('stopped 2');
  });

  it("--stop of a pid that isn't the session's is refused before asking", async () => {
    answer = () => ({ ok: true, body: listing });
    await run(processesCommand, { stop: [999] });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(process.exitCode).toBe(1);
  });

  it('--stop-all stops every one but the agent; one gone with its parent is no failure', async () => {
    answer = (route, body) =>
      route.endsWith('/stop') && (body as { pid: number }).pid === 3
        ? { ok: false, status: 409, error: 'Not stopped: it is no longer running for this session.' }
        : { ok: true, body: listing };
    await run(processesCommand, { 'stop-all': true });
    const stops = calls.filter((c) => c.method === 'POST').map((c) => (c.body as { pid: number }).pid);
    expect(stops).toEqual([2, 3]);
    expect(process.exitCode).not.toBe(1);
  });

  it("--background stops its agent's background commands", async () => {
    answer = () => ({ ok: true, body: { stopped: [{ pid: 42, what: 'npm run watch' }] } });
    await run(processesCommand, { background: true });
    expect(calls).toEqual([{ method: 'POST', route: `/api/sessions/${id}/background/stop`, body: {} }]);
    expect(out.join('\n')).toContain('npm run watch');
  });
});

describe('work revert', () => {
  it('says what it discards, then posts the repo, file and lines', async () => {
    answer = () => ({ ok: true, body: { ok: true, description: 'reverted src/a.ts lines 3–5' } });
    await run(revertCommand, { repo: 'api', file: './src/a.ts', lines: '3-5', tell: true });
    expect(errors.join('\n')).toContain('Discarding the uncommitted change to lines 3–5 of src/a.ts');
    expect(calls).toEqual([
      {
        method: 'POST',
        route: `/api/sessions/${id}/revert`,
        body: { repo: 'feat-x', path: 'src/a.ts', lines: { start: 3, end: 5 }, tell: true },
      },
    ]);
    expect(out.join('\n')).toContain('reverted src/a.ts lines 3–5');
  });

  it('a repo that is not the session’s, or a bad range, asks nothing', async () => {
    await run(revertCommand, { repo: 'web', file: 'a.ts' });
    await run(revertCommand, { repo: 'api', file: 'a.ts', lines: '9-2' });
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('parseLines and diffRepoName', () => {
    expect(parseLines('12-30')).toEqual({ start: 12, end: 30 });
    expect(parseLines('7')).toEqual({ start: 7, end: 7 });
    expect(parseLines('a-b')).toBeNull();
    const group = { target: 'full', isGroup: true, paths: ['/wt/full/x/api-repo', '/wt/full/x/web'] };
    expect(diffRepoName(group, 'web', {})).toBe('web');
    expect(diffRepoName(group, 'api', { api: '/r/api-repo' })).toBe('api-repo');
    expect(diffRepoName(group, 'nope', {})).toBeNull();
  });
});

describe('work update --pull / --rebase', () => {
  it('--pull fetches and pulls each folder; --json gives the results', async () => {
    pulls.fetchAndPull.mockReturnValue([{ path: wt, fetched: true, pulled: true }]);
    await run(updateCommand, { pull: true, json: true });
    expect(pulls.fetchAndPull).toHaveBeenCalledOnce();
    expect(JSON.parse(out.join(''))).toEqual({ results: [{ path: wt, fetched: true, pulled: true }] });
  });

  it('--rebase that stops is said, exit 1', async () => {
    pulls.rebaseOnParent.mockReturnValue([{ path: wt, ok: false, parent: 'main', error: 'CONFLICT' }]);
    await run(updateCommand, { rebase: true });
    expect(out.join('\n')).toContain('rebase onto main stopped: CONFLICT');
    expect(process.exitCode).toBe(1);
  });

  it('refused while its agent works', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'Add the export' });
    await run(updateCommand, { rebase: true });
    expect(pulls.rebaseOnParent).not.toHaveBeenCalled();
    expect(errors.join('\n')).toContain('Not now');
    expect(process.exitCode).toBe(1);
  });
});
