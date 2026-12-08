import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mountTimeRoutes } from '../../../src/server/routes/time-routes.js';
import type { TempoConnectDeps } from '../../../src/core/time/tempo-connect.js';
import { DEFAULT_TIME_SETTINGS } from '../../../src/core/time/allocate.js';
import type { TimeDeps } from '../../../src/core/time/time-days.js';
import type { TimeDaysWire, TimeDayWire, TimeGraphWire, TimeMonthWire, TimePostWire } from '../../../src/core/api-types.js';
import type { GraphAccess } from '../../../src/server/routes/time-routes.js';
import type { TempoApi, TempoWorklog } from '../../../src/core/time/tempo.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';

// Each test file has its own HOME (tests/setup): state.db is a throwaway.
const deps: TimeDeps = {
  sessions: () => [
    { target: 'api', branch: 'feat/APP-1-x', isGroup: false, paths: [], createdAt: '', lastAccessedAt: '' } as WorktreeSession,
  ],
  minutesOn: async () => 30,
  commits: async () => [],
  jiraMoved: async () => [],
  titles: async () => ({ 'APP-1': 'One' }),
  settings: () => ({ ...DEFAULT_TIME_SETTINGS, gapTicket: 'APP-434' }),
  issueId: async (k) => ({ 'APP-1': 1, 'APP-434': 434, 'APP-9': 9 })[k] ?? null,
};

function app() {
  const a = new Hono();
  const broadcast = vi.fn();
  mountTimeRoutes(a, { deps, broadcast });
  return { a, broadcast };
}
const send = (a: Hono, method: string, url: string, body?: unknown) =>
  a.request(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

describe('connecting Outlook and Teams', () => {
  const graphApp = (over: Partial<GraphAccess> = {}) => {
    let account: string | null = null;
    let finish: (v: string) => void = () => {};
    let fail: (e: Error) => void = () => {};
    let cancelled: () => boolean = () => false;
    const access: GraphAccess = {
      app: () => ({ clientId: 'c', tenantId: 't' }),
      start: async () => ({
        userCode: 'ABCD-1234',
        verificationUri: 'https://microsoft.com/devicelogin',
        deviceCode: 'd',
        expiresAt: Date.parse('2026-10-08T12:15:00Z'),
        intervalMs: 5000,
      }),
      finish: (_app, _login, isCancelled) =>
        new Promise<string>((res, rej) => {
          cancelled = isCancelled;
          finish = (v) => {
            account = v;
            res(v);
          };
          fail = rej;
        }),
      account: () => account,
      problem: () => null,
      signOut: () => (account = null),
      ...over,
    };
    const a = new Hono();
    const broadcast = vi.fn();
    const onGraphChanged = vi.fn();
    mountTimeRoutes(a, { deps, broadcast, graph: access, onGraphChanged });
    return {
      a,
      broadcast,
      onGraphChanged,
      finish: (v: string) => finish(v),
      fail: (e: Error) => fail(e),
      cancelled: () => cancelled(),
    };
  };
  const status = async (a: Hono) => (await (await a.request('/api/time/graph')).json()) as TimeGraphWire;

  it('connect shows the code; once entered: signed in, the tab told, today rebuilt; disconnect signs out', async () => {
    const g = graphApp();
    expect(await status(g.a)).toEqual({ ready: true, why: null, account: null, problem: null, login: null, error: null });
    const started = (await (await send(g.a, 'POST', '/api/time/graph/connect')).json()) as TimeGraphWire;
    expect(started.login).toEqual({
      userCode: 'ABCD-1234',
      verificationUri: 'https://microsoft.com/devicelogin',
      expiresAt: '2026-10-08T12:15:00.000Z',
    });
    g.finish('you@example.com');
    await new Promise((r) => setTimeout(r, 0));
    expect(await status(g.a)).toMatchObject({ account: 'you@example.com', login: null });
    expect(g.broadcast).toHaveBeenCalledWith('time-graph-changed', {});
    expect(g.onGraphChanged).toHaveBeenCalled();
    expect(((await (await send(g.a, 'POST', '/api/time/graph/disconnect')).json()) as TimeGraphWire).account).toBeNull();
  });

  it('disconnect while waiting for the code gives that sign-in up (it keeps nothing, and says nothing)', async () => {
    const g = graphApp();
    await send(g.a, 'POST', '/api/time/graph/connect');
    expect(g.cancelled()).toBe(false);
    await send(g.a, 'POST', '/api/time/graph/disconnect');
    expect(g.cancelled()).toBe(true);
    g.fail(new Error('The sign-in was cancelled.'));
    await new Promise((r) => setTimeout(r, 0));
    expect(await status(g.a)).toMatchObject({ login: null, error: null });
  });

  it('signed in but it stopped working: the line says why', async () => {
    const g = graphApp({ account: () => 'you@example.com', problem: () => 'The Microsoft sign-in stopped working' });
    expect(await status(g.a)).toMatchObject({ account: 'you@example.com', problem: 'The Microsoft sign-in stopped working' });
  });

  it("a sign-in that fails says why; no app registration: refused with it; GET /api/time/graph isn't a day", async () => {
    const g = graphApp();
    await send(g.a, 'POST', '/api/time/graph/connect');
    g.fail(new Error('The sign-in code expired: connect again.'));
    await new Promise((r) => setTimeout(r, 0));
    expect(await status(g.a)).toMatchObject({ login: null, error: 'The sign-in code expired: connect again.' });
    const none = graphApp({ app: () => ({ why: 'No app to sign in with' }) });
    expect((await send(none.a, 'POST', '/api/time/graph/connect')).status).toBe(409);
    expect(await status(none.a)).toMatchObject({ ready: false, why: 'No app to sign in with' });
  });
});

describe('posting a day to Tempo', () => {
  const tempoApp = (api: TempoApi | null) => {
    const a = new Hono();
    mountTimeRoutes(a, {
      deps,
      broadcast: vi.fn(),
      tempo: () => (api ? { api, accountId: 'acc-1' } : { why: 'No Tempo token: set TEMPO_API_TOKEN' }),
    });
    return a;
  };
  const fake = () => {
    let next = 100;
    return {
      list: vi.fn(async (): Promise<TempoWorklog[]> => []),
      create: vi.fn(async () => next++),
      remove: vi.fn(async () => {}),
    } satisfies TempoApi;
  };

  it('not set up: the day says why, and a post is refused with it', async () => {
    const a = tempoApp(null);
    expect(((await (await a.request('/api/time/2026-10-06')).json()) as TimeDayWire).posting).toEqual({
      ready: false,
      why: 'No Tempo token: set TEMPO_API_TOKEN',
    });
    const res = await send(a, 'POST', '/api/time/2026-10-06/post');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'No Tempo token: set TEMPO_API_TOKEN' });
  });

  it('posts the day as shown; it reads "in Tempo"; an edit makes it "changed", and posting again removes and adds only what changed', async () => {
    const api = fake();
    const a = tempoApp(api);
    await send(a, 'POST', '/api/time/2026-10-06/rebuild');
    const r = (await (await send(a, 'POST', '/api/time/2026-10-06/post')).json()) as TimePostWire;
    expect(r).toMatchObject({ posted: 2, removed: 0, failed: [] });
    expect(r.day.status).toBe('posted');
    expect(api.create).toHaveBeenCalledTimes(2);
    // Tempo now has them (as work posted them).
    api.list.mockResolvedValue([
      { tempoWorklogId: 100, issueId: 1, timeSpentSeconds: 9000, startDate: '2026-10-06', startTime: '09:00:00' },
      { tempoWorklogId: 101, issueId: 434, timeSpentSeconds: 18000, startDate: '2026-10-06', startTime: '11:30:00' },
    ]);
    const edited = (await (
      await send(a, 'PUT', '/api/time/2026-10-06', {
        entries: [
          { key: 'APP-1', hours: 2.5 },
          { key: 'APP-9', hours: 5 },
        ],
      })
    ).json()) as TimeDayWire;
    expect(edited.status).toBe('changed');
    const again = (await (await send(a, 'POST', '/api/time/2026-10-06/post')).json()) as TimePostWire;
    expect(again).toMatchObject({ kept: 1, removed: 1, posted: 1 });
    expect(api.remove).toHaveBeenCalledWith(101);
    expect(again.day.status).toBe('posted');
  });

  /** Tempo as it would be: what's created is listed, what's removed isn't. */
  const tempoWithState = () => {
    let next = 100;
    const day: TempoWorklog[] = [];
    return {
      list: vi.fn(async (): Promise<TempoWorklog[]> => {
        await new Promise((r) => setTimeout(r, 5));
        return [...day];
      }),
      create: vi.fn(async (b: { issueId: number; timeSpentSeconds: number; startDate: string; startTime: string }) => {
        day.push({
          tempoWorklogId: next,
          issueId: b.issueId,
          timeSpentSeconds: b.timeSpentSeconds,
          startDate: b.startDate,
          startTime: b.startTime,
        });
        return next++;
      }),
      remove: vi.fn(async (id: number) => {
        day.splice(
          day.findIndex((w) => w.tempoWorklogId === id),
          1,
        );
      }),
      day,
    };
  };

  it('two posts of a day at once (two windows, or the assistant and a click): the second waits, and Tempo has each row once', async () => {
    const api = tempoWithState();
    const a = tempoApp(api);
    await send(a, 'POST', '/api/time/2026-10-02/rebuild');
    const [one, two] = await Promise.all([send(a, 'POST', '/api/time/2026-10-02/post'), send(a, 'POST', '/api/time/2026-10-02/post')]);
    expect([one.status, two.status]).toEqual([200, 200]);
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.day).toHaveLength(2);
    expect(((await two.json()) as TimePostWire).kept).toBe(2);
  });

  it("an old worklog that couldn't be removed: no second one for that ticket, and the day reads changed (post again)", async () => {
    const api = tempoWithState();
    const a = tempoApp(api);
    await send(a, 'POST', '/api/time/2026-10-01/rebuild');
    await send(a, 'POST', '/api/time/2026-10-01/post');
    await send(a, 'PUT', '/api/time/2026-10-01', {
      entries: [
        { key: 'APP-1', hours: 3 },
        { key: 'APP-434', hours: 4.5 },
      ],
    });
    api.remove.mockRejectedValueOnce(new Error('Tempo delete: 429'));
    const r = (await (await send(a, 'POST', '/api/time/2026-10-01/post')).json()) as TimePostWire;
    expect(r.failed.map((f) => f.key)).toEqual(['APP-1']);
    expect(api.day.filter((w) => w.issueId === 1)).toHaveLength(1); // the old 2.5 h only
    expect(r.day.status).toBe('changed');
    const again = (await (await send(a, 'POST', '/api/time/2026-10-01/post')).json()) as TimePostWire;
    expect(again.failed).toEqual([]);
    expect(again.day.status).toBe('posted');
    expect(api.day.filter((w) => w.issueId === 1).map((w) => w.timeSpentSeconds)).toEqual([10800]);
  });

  it('a posted suggestion is pinned as your rows: a later rebuild with more Claude time shows a new suggestion, the day stays in Tempo', async () => {
    let minutes = 30;
    const a = new Hono();
    mountTimeRoutes(a, {
      deps: { ...deps, minutesOn: async () => minutes },
      broadcast: vi.fn(),
      tempo: () => ({ api: tempoWithState(), accountId: 'acc-1' }),
    });
    await send(a, 'POST', '/api/time/2026-09-30/rebuild');
    const posted = (await (await send(a, 'POST', '/api/time/2026-09-30/post')).json()) as TimePostWire;
    expect(posted.day).toMatchObject({ status: 'posted', edited: true });
    minutes = 60;
    const rebuilt = (await (await send(a, 'POST', '/api/time/2026-09-30/rebuild')).json()) as TimeDayWire;
    expect(rebuilt.status).toBe('posted');
    expect(rebuilt.entries).toEqual(posted.day.entries);
    expect(rebuilt.suggested).not.toEqual(posted.day.entries);
  });

  it('rows saved while a post was calling Tempo stay yours: the post pins its rows only on a day that still had none', async () => {
    const api = tempoWithState();
    let saveDuring: (() => Promise<unknown>) | null = null;
    const slow = {
      ...api,
      list: vi.fn(async () => {
        await saveDuring?.();
        return api.list();
      }),
    };
    const a = tempoApp(slow);
    await send(a, 'POST', '/api/time/2026-09-28/rebuild');
    saveDuring = async () => {
      await send(a, 'PUT', '/api/time/2026-09-28', { entries: [{ key: 'APP-1', hours: 7.5 }] });
    };
    await send(a, 'POST', '/api/time/2026-09-28/post');
    const day = (await (await a.request('/api/time/2026-09-28')).json()) as TimeDayWire;
    expect(day.entries).toEqual([{ key: 'APP-1', hours: 7.5 }]); // the save, not the rows the post started with
    expect(day.status).toBe('changed'); // Tempo has the earlier rows: post again
  });

  it('a post that put nothing in Tempo (every row refused) pins nothing: the day stays the suggestion', async () => {
    const api = tempoWithState();
    api.create.mockRejectedValue(new Error('Tempo post: 403 no permission'));
    const a = tempoApp(api);
    await send(a, 'POST', '/api/time/2026-09-25/rebuild');
    const r = (await (await send(a, 'POST', '/api/time/2026-09-25/post')).json()) as TimePostWire;
    expect(r.posted).toBe(0);
    expect(r.day.edited).toBe(false);
  });

  it("Tempo's day can't be read: nothing changed, and it says why", async () => {
    const api = fake();
    api.list.mockRejectedValue(new Error('Tempo list: 401 Unauthorized'));
    const a = tempoApp(api);
    const res = await send(a, 'POST', '/api/time/2026-10-05/post');
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'Tempo list: 401 Unauthorized' });
    expect(api.create).not.toHaveBeenCalled();
  });
});

describe('what the time routes refuse', () => {
  it('days that are not real, and a list longer than a quarter (it would hold up every request)', async () => {
    const { a } = app();
    expect((await a.request('/api/time?from=0001-01-01&to=2026-10-08')).status).toBe(400);
    expect((await a.request('/api/time?from=2026-07-01&to=2026-10-08')).status).toBe(400); // 100 days
    expect((await a.request('/api/time?from=2026-07-09&to=2026-10-08')).status).toBe(200); // 92
    expect((await a.request('/api/time/2026-02-31')).status).toBe(400);
    expect((await send(a, 'PUT', '/api/time/2026-02-31', { dayOff: true })).status).toBe(400);
    expect((await send(a, 'POST', '/api/time/2026-02-30/rebuild')).status).toBe(400);
  });

  it('a gather that fails says why (not a bare 500)', async () => {
    const a = new Hono();
    mountTimeRoutes(a, {
      deps: {
        ...deps,
        sessions: () => {
          throw new Error('database is locked');
        },
      },
      broadcast: vi.fn(),
    });
    const res = await send(a, 'POST', '/api/time/2026-09-29/rebuild');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Couldn't gather the day: database is locked" });
  });
});

describe('time routes', () => {
  it('rebuild gathers a day; GET serves it; the list has it', async () => {
    const { a, broadcast } = app();
    const built = (await (await send(a, 'POST', '/api/time/2026-10-08/rebuild')).json()) as TimeDayWire;
    expect(built.entries).toEqual([
      { key: 'APP-1', hours: 2.5 },
      { key: 'APP-434', hours: 5 },
    ]);
    expect(broadcast).toHaveBeenCalledWith('time-changed', { day: '2026-10-08' });
    expect(((await (await a.request('/api/time/2026-10-08')).json()) as TimeDayWire).titles['APP-1']).toBe('One');
    const list = (await (await a.request('/api/time?from=2026-10-08&to=2026-10-08')).json()) as TimeDaysWire;
    expect(list.days).toEqual([{ day: '2026-10-08', status: 'draft', workday: true, total: 7.5, tickets: 2 }]);
  });

  it('PUT saves your rows, null goes back to the suggestion, dayOff marks a day off', async () => {
    const { a } = app();
    await send(a, 'POST', '/api/time/2026-10-07/rebuild');
    const mine = (await (await send(a, 'PUT', '/api/time/2026-10-07', { entries: [{ key: 'APP-9', hours: 7.5 }] })).json()) as TimeDayWire;
    expect(mine).toMatchObject({ status: 'edited', entries: [{ key: 'APP-9', hours: 7.5 }] });
    const back = (await (await send(a, 'PUT', '/api/time/2026-10-07', { entries: null })).json()) as TimeDayWire;
    expect(back.status).toBe('draft');
    expect(((await (await send(a, 'PUT', '/api/time/2026-10-07', { dayOff: true })).json()) as TimeDayWire).status).toBe('off');
  });

  it('refuses a bad day, bad rows, an empty change, a bad range', async () => {
    const { a } = app();
    expect((await a.request('/api/time/yesterday')).status).toBe(400);
    expect((await send(a, 'PUT', '/api/time/2026-10-07', { entries: [{ key: 'APP-9', hours: 1.1 }] })).status).toBe(400);
    expect((await send(a, 'PUT', '/api/time/2026-10-07', { entries: [{ key: 'nope', hours: 1 }] })).status).toBe(400);
    expect((await send(a, 'PUT', '/api/time/2026-10-07', {})).status).toBe(400);
    expect((await send(a, 'PUT', '/api/time/2026-10-07', { dayOff: 'yes' })).status).toBe(400);
    expect((await a.request('/api/time?from=2026-10-09&to=2026-10-01')).status).toBe(400);
  });
});

describe('the Month view routes', () => {
  it('a past month: Gather builds its days in the background (202), telling the tab after each; then the month has them to post', async () => {
    const a = new Hono();
    const broadcast = vi.fn();
    mountTimeRoutes(a, { deps, broadcast, tempo: () => ({ why: 'No Tempo token: set TEMPO_API_TOKEN' }) });
    const before = (await (await a.request('/api/time/month/2026-08')).json()) as TimeMonthWire;
    expect(before).toMatchObject({ month: '2026-08', missing: 31, gathering: false, gatherError: null });
    expect(before.posting).toEqual({ ready: false, why: 'No Tempo token: set TEMPO_API_TOKEN' });
    expect(before.plan.days).toEqual([]);
    expect(before.plan.leftOut.every((l) => l.why === 'not-gathered')).toBe(true);

    const res = await send(a, 'POST', '/api/time/month/2026-08/gather');
    expect(res.status).toBe(202);
    expect(((await res.json()) as TimeMonthWire).gathering).toBe(true);
    await vi.waitFor(async () => {
      expect(((await (await a.request('/api/time/month/2026-08')).json()) as TimeMonthWire).gathering).toBe(false);
    });
    expect(broadcast).toHaveBeenCalledWith('time-changed', { day: '2026-08-31' });
    const after = (await (await a.request('/api/time/month/2026-08')).json()) as TimeMonthWire;
    expect(after.missing).toBe(0);
    expect(after.plan.days).toHaveLength(21); // August 2026's workdays
    // Its weekends had Claude time, but a weekend's suggestion is a whole day: not posted unless you saved rows.
    expect(after.plan.leftOut.filter((l) => l.why === 'not-workday')).toHaveLength(10);
    expect(after.plan.tickets.map((t) => t.key)).toEqual(['APP-1', 'APP-434']);
  });

  it('refuses a month that is not one, or has not started', async () => {
    const { a } = app();
    expect((await a.request('/api/time/month/2026-13')).status).toBe(400);
    expect((await a.request('/api/time/month/october')).status).toBe(400);
    expect((await a.request('/api/time/month/2099-01')).status).toBe(400);
    expect((await send(a, 'POST', '/api/time/month/2099-01/gather')).status).toBe(400);
  });
});

describe('setting Tempo up from the app (POST / DELETE /api/time/tempo)', () => {
  const connectDeps = (over: Partial<TempoConnectDeps> = {}): TempoConnectDeps => ({
    configured: () => '557058:me',
    detect: async () => null,
    client: () => ({ list: async () => [], create: async () => 1, remove: async () => {} }),
    store: vi.fn(),
    saveAccountId: vi.fn(async () => {}),
    today: () => '2026-11-30',
    ...over,
  });

  it('connects with a token Tempo accepts, tells the tab, and never sends the token back', async () => {
    const a = new Hono();
    const broadcast = vi.fn();
    const connect = connectDeps();
    mountTimeRoutes(a, { deps, broadcast, connect });
    const res = await send(a, 'POST', '/api/time/tempo', { token: 'secret-token' });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ ok: true, accountId: '557058:me' });
    expect(body).not.toContain('secret-token');
    expect(connect.store).toHaveBeenCalledWith('secret-token');
    expect(broadcast).toHaveBeenCalledWith('time-changed', expect.anything());
  });

  it('a refused token or a missing account id: 400 with why (and needsAccountId), nothing kept', async () => {
    const a = new Hono();
    const store = vi.fn();
    const fail = async () => {
      throw new Error('Tempo list: 401');
    };
    mountTimeRoutes(a, {
      deps,
      broadcast: vi.fn(),
      connect: connectDeps({ store, client: () => ({ list: fail, create: async () => 1, remove: async () => {} }) }),
    });
    const res = await send(a, 'POST', '/api/time/tempo', { token: 't' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('refused the token') });
    const b = new Hono();
    mountTimeRoutes(b, { deps, broadcast: vi.fn(), connect: connectDeps({ store, configured: () => null }) });
    expect(await (await send(b, 'POST', '/api/time/tempo', { token: 't' })).json()).toMatchObject({ needsAccountId: true });
    expect(store).not.toHaveBeenCalled();
  });

  it('GET says whether it can post and as whom, never the token', async () => {
    const api = { list: async () => [], create: async () => 1, remove: async () => {} };
    const a = new Hono();
    mountTimeRoutes(a, { deps, broadcast: vi.fn(), tempo: () => ({ api, accountId: '557058:me', fromApp: true }) });
    expect(await (await a.request('/api/time/tempo')).json()).toEqual({ ready: true, why: null, accountId: '557058:me', fromApp: true });
    const b = new Hono();
    mountTimeRoutes(b, { deps, broadcast: vi.fn(), tempo: () => ({ why: "Tempo isn't set up" }) });
    expect(await (await b.request('/api/time/tempo')).json()).toEqual({
      ready: false,
      why: "Tempo isn't set up",
      accountId: null,
      fromApp: false,
    });
  });

  it('DELETE forgets the token kept from the app; a day says when the app’s token is the one in use', async () => {
    const a = new Hono();
    const forget = vi.fn();
    const api = { list: async () => [], create: async () => 1, remove: async () => {} };
    mountTimeRoutes(a, { deps, broadcast: vi.fn(), forget, tempo: () => ({ api, accountId: 'x', fromApp: true }) });
    expect((await send(a, 'DELETE', '/api/time/tempo')).status).toBe(200);
    expect(forget).toHaveBeenCalled();
    const day = (await (await a.request('/api/time/2026-11-30')).json()) as { posting: unknown };
    expect(day.posting).toEqual({ ready: true, why: null, fromApp: true });
  });
});
