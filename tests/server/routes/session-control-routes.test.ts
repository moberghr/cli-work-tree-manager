import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

// The running agents and the host's pids, for the legacy --unsafe closure (legacy-unsafe-io.ts; remove next release).
const live = vi.hoisted(() => ({ agents: [] as Array<{ pid: number; cwd: string }>, hostPids: new Set<number>() }));
vi.mock('../../../src/core/agents/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/index.js')>()),
  liveAgents: () =>
    live.agents.map((a) => ({ ...a, conversationId: 'c', busy: false, state: 'idle', stateAt: null, waitingFor: null, startedAt: null })),
}));
vi.mock('../../../src/core/pty/pty-pool.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/pty/pty-pool.js')>()),
  ptyPids: () => live.hostPids,
}));
import { mountSessionControlRoutes, type ControlDeps } from '../../../src/server/routes/session-control-routes.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { dbPtySessions } from '../../../src/core/pty/pty-sessions-file.js';
import { stillUnsafeMessage } from '../../../src/core/sessions/legacy-unsafe.js';

/** POST …/send, …/agent/start, …/agent/stop and GET …/screen, with the PTY host and comment route faked. */

const s: WorktreeSession = { target: 'api', branch: 'feat/x', isGroup: false, paths: ['/wt/x'], createdAt: 'x', lastAccessedAt: 'x' };
const id = sessionIdFor(s);
const REPLY = '## Done\n\nThe build passes.';

function app(over: Partial<ControlDeps> = {}) {
  const events: string[] = [];
  const deps: Partial<ControlDeps> = {
    post: vi.fn(async () => ({ delivery: null })),
    hostRuns: () => false,
    runningOutside: () => false,
    start: vi.fn(async () => true),
    resume: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
    screen: vi.fn(async () => '❯ Done.'),
    lastReply: () => ({ text: REPLY }),
    state: () => 'idle',
    archived: () => null,
    ...over,
  };
  const a = new Hono();
  mountSessionControlRoutes(a, { broadcast: (e) => events.push(e), deps });
  return { a, deps, events };
}
const post = (a: Hono, url: string, body: unknown = {}) =>
  a.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('POST /api/sessions/:id/send', () => {
  it('queues the message, says how it went, and tells the dashboard', async () => {
    saveHistory([s]);
    const { a, deps, events } = app({ hostRuns: () => true, post: vi.fn(async () => ({ delivery: 'typed' as const })) });
    const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ how: 'typed', sentAt: expect.any(String) });
    expect(deps.post).toHaveBeenCalledWith(id, 'Run the tests');
    expect(events).toContain('sessions-changed');
  });

  it("refuses an agent an older host still runs as started --unsafe (its restore entry), until a current host's entry says otherwise (remove next release)", async () => {
    saveHistory([s]);
    const tool = { cmd: 'claude', flags: [], resumeFlag: '--continue' };
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'x', ...{ unsafe: true } } as never });
    const { a, deps } = app({ hostRuns: () => true });
    const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: stillUnsafeMessage('old-host') });
    expect(deps.post).not.toHaveBeenCalled();
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'y' } as never }); // restarted by a current host
    expect((await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' })).status).toBe(200);
    dbPtySessions.write({});
  });

  it('refuses while a direct launch from before still runs outside the host, a current host entry beside it or not (remove next release)', async () => {
    saveHistory([{ ...s, launchedUnsafe: true }]);
    const tool = { cmd: 'claude', flags: [], resumeFlag: '--continue' };
    dbPtySessions.write({ [id]: { cwd: '/wt/x', tool, startedAt: 'y' } as never });
    live.agents = [
      { pid: 100, cwd: '/wt/x' },
      { pid: 200, cwd: '/wt/x' },
    ];
    live.hostPids = new Set([200]);
    try {
      const { a, deps } = app({ hostRuns: () => true });
      const res = await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: stillUnsafeMessage('outside') });
      expect(deps.post).not.toHaveBeenCalled();
      live.agents = [{ pid: 200, cwd: '/wt/x' }]; // the old one was quit
      expect((await post(a, `/api/sessions/${id}/send`, { text: 'Run the tests' })).status).toBe(200);
    } finally {
      live.agents = [];
      live.hostPids = new Set();
      dbPtySessions.write({});
    }
  });

  it('refusals keep their reason; an unknown session is 404; a failed queue is 502', async () => {
    saveHistory([s]);
    expect((await post(app().a, '/api/sessions/nope/send', { text: 'x' })).status).toBe(404);
    expect((await post(app().a, `/api/sessions/${id}/send`, {})).status).toBe(400);
    // A `force` from an older `dirigent send` is taken and changes nothing.
    expect((await post(app().a, `/api/sessions/${id}/send`, { text: 'x', force: true })).status).toBe(200);
    const broken = await post(
      app({
        post: async () => {
          throw new Error('queueing the message failed (500)');
        },
      }).a,
      `/api/sessions/${id}/send`,
      { text: 'x' },
    );
    expect(broken.status).toBe(502);
  });
});

describe('POST /api/sessions/:id/agent/start | stop', () => {
  it('start: resumes it; already running says so; archived and unknown are refused', async () => {
    saveHistory([s]);
    const { a, deps } = app();
    expect(await (await post(a, `/api/sessions/${id}/agent/start`)).json()).toEqual({ how: 'started' });
    expect(deps.resume).toHaveBeenCalledWith(id);
    expect(await (await post(app({ hostRuns: () => true }).a, `/api/sessions/${id}/agent/start`)).json()).toEqual({ how: 'running' });
    expect((await post(app({ resume: async () => false }).a, `/api/sessions/${id}/agent/start`)).status).toBe(502);
    expect((await post(a, '/api/sessions/nope/agent/start')).status).toBe(404);
    saveHistory([{ ...s, archivedAt: '2026-10-01T00:00:00Z' }]);
    const refused = await post(a, `/api/sessions/${id}/agent/start`);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain('`dirigent start api feat/x`');
  });

  it('start: never a second Claude on a conversation running outside work, unless forced', async () => {
    saveHistory([s]);
    const outside = app({ runningOutside: () => true });
    const res = await post(outside.a, `/api/sessions/${id}/agent/start`);
    expect(res.status).toBe(409);
    expect(outside.deps.resume).not.toHaveBeenCalled();
    expect(await (await post(outside.a, `/api/sessions/${id}/agent/start`, { force: true })).json()).toEqual({ how: 'started' });
  });

  it('stop: stops a host Claude; nothing running says so; one outside work is stopped there', async () => {
    saveHistory([s]);
    const running = app({ hostRuns: () => true });
    expect(await (await post(running.a, `/api/sessions/${id}/agent/stop`)).json()).toEqual({ how: 'stopped' });
    expect(running.deps.stop).toHaveBeenCalledWith(id);
    expect(await (await post(app().a, `/api/sessions/${id}/agent/stop`)).json()).toEqual({ how: 'not-running' });
    expect((await post(app({ runningOutside: () => true }).a, `/api/sessions/${id}/agent/stop`)).status).toBe(409);
  });
});

describe('GET /api/sessions/:id/screen', () => {
  it('the terminal as text when the host runs it; null otherwise — and it never starts one', async () => {
    saveHistory([s]);
    expect(await (await app({ hostRuns: () => true }).a.request(`/api/sessions/${id}/screen`)).json()).toEqual({ text: '❯ Done.' });
    const idle = app();
    expect(await (await idle.a.request(`/api/sessions/${id}/screen`)).json()).toEqual({ text: null });
    expect(idle.deps.screen).not.toHaveBeenCalled();
    expect(idle.deps.resume).not.toHaveBeenCalled();
    expect((await idle.a.request('/api/sessions/nope/screen')).status).toBe(404);
  });
});

describe('GET /api/sessions/:id/last-reply', () => {
  it("its agent's newest message as written; none yet is null; an agent work can't read is 409; unknown 404", async () => {
    saveHistory([s]);
    expect(await (await app().a.request(`/api/sessions/${id}/last-reply`)).json()).toEqual({ text: REPLY });
    expect(await (await app({ lastReply: () => ({ text: null }) }).a.request(`/api/sessions/${id}/last-reply`)).json()).toEqual({
      text: null,
    });
    const cant = await app({ lastReply: () => ({ error: "work can't read opencode's conversations yet" }) }).a.request(
      `/api/sessions/${id}/last-reply`,
    );
    expect(cant.status).toBe(409);
    expect((await app().a.request('/api/sessions/nope/last-reply')).status).toBe(404);
  });
});

describe('POST /api/sessions/:id/background/stop', () => {
  it('stops its agent’s background commands, says which, and tells the dashboard', async () => {
    saveHistory([s]);
    const stopBackground = vi.fn(async () => ({ stopped: [{ pid: 30, what: 'dotnet run' }] }));
    const { a, events } = app({ stopBackground });
    const res = await post(a, `/api/sessions/${id}/background/stop`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: [{ pid: 30, what: 'dotnet run' }] });
    expect(stopBackground).toHaveBeenCalledWith(id);
    expect(events).toContain('sessions-changed');
  });

  it('mid-turn: refused with why (409); an unknown session: 404', async () => {
    saveHistory([s]);
    const { a } = app({ stopBackground: vi.fn(async () => ({ error: 'its agent is in the middle of a turn' })) });
    const res = await post(a, `/api/sessions/${id}/background/stop`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'its agent is in the middle of a turn' });
    expect((await post(a, '/api/sessions/nope/background/stop')).status).toBe(404);
  });

  it('is a POST: a GET from another page can’t stop anything', async () => {
    saveHistory([s]);
    const stopBackground = vi.fn();
    const { a } = app({ stopBackground });
    expect((await a.request(`/api/sessions/${id}/background/stop`)).status).toBe(404);
    expect(stopBackground).not.toHaveBeenCalled();
  });
});
