import type { Hono } from 'hono';
import type { TimeDaysWire, TimeDayWire, TimeGraphWire, TimeMonthWire, TimePostWire, TimeTempoWire } from '../../core/api-types.js';
import {
  finishDeviceLogin,
  graphAccount,
  graphApp,
  graphProblem,
  signOutGraph,
  startDeviceLogin,
  type DeviceLogin,
  type GraphApp,
} from '../../core/time/graph.js';
import { buildDay, dayWire, daysWire, monthWire, type TimeDeps } from '../../core/time/time-days.js';
import { createMonthGather } from '../../core/time/month-gather.js';
import { isMonth, monthRange } from '../../core/time/time-month.js';
import { dayChange, DEFAULT_CATCH_UP_DAYS, isDay, localDay, timeRange } from '../../core/time/time-view.js';
import { updateDay } from '../../core/time/time-store.js';
import { tempoClient, tempoSetup, type TempoApi } from '../../core/time/tempo.js';
import { postStoredDay } from '../../core/time/time-actions.js';
import { loadConfig } from '../../core/platform/config.js';
import {
  connectTempo,
  forgetTempoToken,
  readStoredTempoToken,
  storeTempoToken,
  type TempoConnectDeps,
} from '../../core/time/tempo-connect.js';
import { myAccountId } from '../../core/jira/jira.js';
import { writeSetting } from '../../core/settings/settings-admin.js';

/**
 * The Time tab:
 *
 *   GET  /api/time?from=&to=      — the days (this month, or `catchUpDays` back when further, by default)
 *   GET  /api/time/month/:month   — a month (YYYY-MM) up to today: tickets × days, and what posting it would do
 *   POST /api/time/month/:month/gather — gather its days the keeper didn't reach, in the background (202)
 *   GET  /api/time/:day           — a day: evidence, suggestion, what will be posted
 *   PUT  /api/time/:day           — your rows ({entries}, null = back to the suggestion), a day off ({dayOff})
 *   POST /api/time/:day/rebuild   — gather its evidence again
 *   GET  /api/time/tempo          — can it post to Tempo, as which account, whose token (never the token)
 *   POST /api/time/tempo          — set Tempo up from the app ({token, accountId?}: tempo-connect.ts; tried on Tempo first)
 *   DELETE /api/time/tempo        — forget the token kept from the app
 *   POST /api/time/:day/post      — make Tempo's day what the tab shows (tempo.ts: what's there read first)
 *   GET  /api/time/graph          — Outlook and Teams: signed in, a sign-in under way (its code), or why not
 *   POST /api/time/graph/connect  — start the device-code sign-in; it finishes in the background (`time-graph-changed`)
 *   POST /api/time/graph/disconnect
 *
 * Each change broadcasts `time-changed`.
 */

/** How to reach Tempo now, or why not: the token from the environment or the app's, never sent to the browser. */
export type TempoAccess = () => { api: TempoApi; accountId: string; fromApp?: boolean } | { why: string };

const realTempo: TempoAccess = () => {
  const s = tempoSetup(loadConfig()?.time?.tempo, process.env, readStoredTempoToken());
  return s.ready ? { api: tempoClient(s.token), accountId: s.accountId, fromApp: s.fromApp } : { why: s.why };
};

/** Setting Tempo up from the app (tempo-connect.ts), passed in for tests. */
const realConnect: TempoConnectDeps = {
  configured: () => loadConfig()?.time?.tempo?.accountId?.trim() || process.env.JIRA_ACCOUNT_ID?.trim() || null,
  detect: () => myAccountId(),
  client: (token) => tempoClient(token),
  store: storeTempoToken,
  saveAccountId: async (id) => void (await writeSetting('time.tempo.accountId', id)),
  today: () => localDay(),
};

/** Microsoft Graph sign-in (graph.ts), passed in for tests. */
export interface GraphAccess {
  app: () => GraphApp | { why: string };
  start: (app: GraphApp) => Promise<DeviceLogin>;
  /** Waits for the code; `cancelled` says when to give up and keep nothing (disconnected, or connecting again). */
  finish: (app: GraphApp, login: DeviceLogin, cancelled: () => boolean) => Promise<string>;
  account: () => string | null;
  /** Signed in, but it stopped working (a refused refresh, another app): why. */
  problem: () => string | null;
  signOut: () => void;
}

const realGraph: GraphAccess = {
  app: () => graphApp(loadConfig()?.time?.graph, process.env),
  start: (a) => startDeviceLogin(a),
  finish: (a, l, cancelled) => finishDeviceLogin(a, l, { cancelled }),
  account: graphAccount,
  problem: () => graphProblem(graphApp(loadConfig()?.time?.graph, process.env)),
  signOut: signOutGraph,
};

export function mountTimeRoutes(
  app: Hono,
  opts: {
    deps: TimeDeps;
    broadcast: (event: string, data: unknown) => void;
    tempo?: TempoAccess;
    connect?: TempoConnectDeps;
    forget?: () => void;
    graph?: GraphAccess;
    /** Signed in or out of Outlook and Teams: the days' evidence changes (dirigent web rebuilds today). */
    onGraphChanged?: () => void;
  },
): void {
  const graph = opts.graph ?? realGraph;
  let login: DeviceLogin | null = null;
  let loginError: string | null = null;
  const graphWire = (): TimeGraphWire => {
    const a = graph.app();
    return {
      ready: !('why' in a),
      why: 'why' in a ? a.why : null,
      account: graph.account(),
      problem: graph.problem(),
      login: login
        ? { userCode: login.userCode, verificationUri: login.verificationUri, expiresAt: new Date(login.expiresAt).toISOString() }
        : null,
      error: loginError,
    };
  };
  const graphChanged = () => {
    opts.broadcast('time-graph-changed', {});
    opts.onGraphChanged?.();
  };

  app.get('/api/time/graph', (c) => c.json<TimeGraphWire>(graphWire()));
  app.post('/api/time/graph/connect', async (c) => {
    const a = graph.app();
    if ('why' in a) return c.json({ error: a.why }, 409);
    let l: DeviceLogin;
    try {
      l = await graph.start(a);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 502);
    }
    login = l;
    loginError = null;
    // Finishes when the code is entered (or it expires): then today again, with meetings and chats.
    void graph
      .finish(a, l, () => login !== l)
      .then(
        () => {
          if (login === l) login = null;
          graphChanged();
        },
        (err: Error) => {
          if (login !== l) return; // given up on: disconnected, or connecting again
          login = null;
          loginError = err.message;
          graphChanged();
        },
      );
    return c.json<TimeGraphWire>(graphWire());
  });
  app.post('/api/time/graph/disconnect', (c) => {
    graph.signOut();
    login = null;
    loginError = null;
    graphChanged();
    return c.json<TimeGraphWire>(graphWire());
  });

  const changed = (day: string) => opts.broadcast('time-changed', { day });
  const tempo = opts.tempo ?? realTempo;
  const postingOf = (t: ReturnType<TempoAccess>) =>
    'why' in t ? { ready: false, why: t.why } : { ready: true, why: null, ...(t.fromApp ? { fromApp: true as const } : {}) };
  const withPosting = (w: TimeDayWire): TimeDayWire => {
    const t = tempo();
    return { ...w, posting: postingOf(t) };
  };

  app.get('/api/time', (c) => {
    const settings = opts.deps.settings();
    const r = timeRange({ from: c.req.query('from'), to: c.req.query('to') }, localDay(), settings.catchUpDays ?? DEFAULT_CATCH_UP_DAYS);
    if ('error' in r) return c.json({ error: r.error }, 400);
    return c.json<TimeDaysWire>(daysWire(r.from, r.to, settings));
  });

  const gather = createMonthGather(opts.deps, { changed });
  const monthWithState = (month: string): TimeMonthWire => {
    const t = tempo();
    return {
      ...monthWire(month, localDay(), opts.deps.settings()),
      gathering: gather.state(month).gathering,
      gatherError: gather.state(month).error,
      posting: postingOf(t),
    };
  };
  const badMonth = (month: string) =>
    !isMonth(month) ? 'month: YYYY-MM' : !monthRange(month, localDay()) ? 'month: one that has started' : null;

  app.get('/api/time/month/:month', (c) => {
    const month = c.req.param('month');
    const bad = badMonth(month);
    if (bad) return c.json({ error: bad }, 400);
    return c.json<TimeMonthWire>(monthWithState(month));
  });

  app.post('/api/time/month/:month/gather', (c) => {
    const month = c.req.param('month');
    const bad = badMonth(month);
    if (bad) return c.json({ error: bad }, 400);
    gather.start(month); // false: nothing to gather, or under way already — the view says which
    return c.json<TimeMonthWire>(monthWithState(month), 202);
  });

  // Set Tempo up from the app: the token tried on Tempo (with your account id, found by itself when config has none),
  // then kept for you alone; never sent back (tempo-connect.ts).
  app.get('/api/time/tempo', (c) => {
    const t = tempo();
    return c.json<TimeTempoWire>(
      'why' in t
        ? { ready: false, why: t.why, accountId: null, fromApp: false }
        : { ready: true, why: null, accountId: t.accountId, fromApp: t.fromApp === true },
    );
  });
  app.post('/api/time/tempo', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { token?: unknown; accountId?: unknown } | null;
    const r = await connectTempo(body?.token, body?.accountId, opts.connect ?? realConnect);
    if (!r.ok) return c.json({ error: r.error, ...(r.needsAccountId ? { needsAccountId: true } : {}) }, 400);
    changed('');
    return c.json({ ok: true, accountId: r.accountId });
  });
  app.delete('/api/time/tempo', (c) => {
    (opts.forget ?? forgetTempoToken)();
    changed('');
    return c.json({ ok: true });
  });

  app.get('/api/time/:day', (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: a real day, YYYY-MM-DD' }, 400);
    return c.json<TimeDayWire>(withPosting(dayWire(day, opts.deps.settings())));
  });

  app.post('/api/time/:day/post', async (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: a real day, YYYY-MM-DD' }, 400);
    const t = tempo();
    if ('why' in t) return c.json({ error: t.why }, 409);
    let counts;
    try {
      counts = await postStoredDay(day, opts.deps, t);
    } catch (err) {
      // Tempo's day couldn't be read: nothing was changed.
      return c.json({ error: (err as Error).message }, 502);
    }
    changed(day);
    return c.json<TimePostWire>({ ...counts, day: withPosting(dayWire(day, opts.deps.settings())) });
  });

  app.put('/api/time/:day', async (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: a real day, YYYY-MM-DD' }, 400);
    const settings = opts.deps.settings();
    const change = dayChange(await c.req.json().catch(() => null), settings.stepHours);
    if ('error' in change) return c.json({ error: change.error }, 400);
    updateDay(day, change);
    changed(day);
    return c.json<TimeDayWire>(withPosting(dayWire(day, settings)));
  });

  app.post('/api/time/:day/rebuild', async (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: a real day, YYYY-MM-DD' }, 400);
    // One build of a day at a time (buildDay): a Gather while the keeper builds gets that build.
    try {
      opts.deps.fresh?.(); // gathered again means read again
      await buildDay(day, opts.deps, { again: true }); // after a build under way, not joined to it: read since the click
    } catch (err) {
      return c.json({ error: `Couldn't gather the day: ${(err as Error).message}` }, 500);
    }
    changed(day);
    return c.json<TimeDayWire>(withPosting(dayWire(day, opts.deps.settings())));
  });
}
