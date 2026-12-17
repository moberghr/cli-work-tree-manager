import type { IssuesWire } from '../../core/api-types.js';
import { demoReview, demoReviewFiles } from './demo-reviews.js';
import type { SessionLocalReviewWire, SessionReviewWire } from '../../core/api-types.js';
import { stopRefusal } from '../../core/sessions/process-stop.js';
import { switchAllSummary } from '../../core/sessions/account-switch-all.js';
import type { SessionProcessesWire } from '../../core/api-types.js';
import { Hono, type Context } from 'hono';
import { snoozeActive, snoozeFor, snoozeUntil, type Snooze } from '../../core/rail/snooze.js';
import { streamSSE } from 'hono/streaming';
import { WebSocketServer } from 'ws';
import { launch, type DiffServerHandle } from '../local-server.js';
import { refuseReason } from '../local-origin.js';
import { serveSpa } from '../spa-handler.js';
import { commentInputSchema } from '../../core/comments/comment-schemas.js';
import { DemoScenario, type DemoEvent } from './scenario.js';
import { markedTurn, nextSeen } from '../../core/diff/diff-looks.js';
import { clickedPrUrl } from '../../core/pr/pr-watch.js';
import type {
  AgentsWire,
  RestartWire,
  AnswerRequest,
  BranchCandidate,
  BuildFolderCandidate,
  CatchUpWire,
  CleanupApplyRequest,
  BlockerWire,
  HostHealth,
  TimelineWire,
  WorklogWire,
  ForkWire,
  AddRepoWire,
  JiraDecision,
  JiraWatchState,
  NoteWire,
  UpdateFromMainWire,
  WorkTimeWire,
  DiffSeen,
  SetupWire,
  UpdateWire,
  ReleaseNote,
  SessionHistoryWire,
  PrStartWire,
  UsageWire,
  AccountsWire,
  PtyHostRestartWire,
  TerminalTicketWire,
  TerminalPathsWire,
  TourStartWire,
  TourWire,
} from '../../core/api-types.js';
import type { ConnectionsWire } from '../../core/connections/connection-types.js';
import { DEMO_NO_LOGIN, demoConnections } from './demo-connections.js';
import { demoUsage } from './demo-usage.js';
import { dayKey } from '../../core/conversations/work-time-view.js';
import { parsePoint } from '../../core/diff/diff-points.js';
import { demoCodeFile, demoCodeFiles, demoCodeSearch } from './demo-code.js';
import { DEFAULT_PROMPTS } from '../../core/sessions/saved-prompts.js';
import { buildStamp } from '../../core/platform/build-stamp.js';
import { cleanOrder } from '../../core/rail/session-order.js';
import {
  applyPlacePatch,
  applySectionOp,
  asRailView,
  cleanPlacePatch,
  cleanSectionOp,
  PLACE_PATCH_EXPECTED,
  type RailLayout,
} from '../../core/rail/rail-layout.js';
import { prUrl } from '../../core/rail/blocks.js';
import { buildTimeline } from '../../core/conversations/timeline.js';
import { createDemoActivity } from './demo-activity.js';
import { createDemoTime } from './demo-time.js';
import { dayChange, DEFAULT_CATCH_UP_DAYS, isDay, localDay, timeRange } from '../../core/time/time-view.js';
import { monthRange } from '../../core/time/time-month.js';
import { mountDemoReplies } from './demo-replies.js';
import { mountDemoReviews, type DemoReviewSessions } from './demo-reviews.js';
import { cleanStageRef } from '../../core/pr/pr-stage.js';
import { parsePrRef } from '../../core/pr/pr-ref.js';
import { DemoRepoError } from './demo-repos.js';
import { createDemoSettings, mountDemoSettings } from './demo-settings.js';
import { mountDemoPlans } from './demo-plan.js';
import type { PlanMode } from '../../core/plan/plan-types.js';

/**
 * `dirigent web --demo`: the real dashboard SPA against an in-memory API.
 *
 * Same routes and wire shapes as dirigent web (api-types.ts), backed only by
 * DemoScenario — no git, no ~/.work, no PTY host, no Claude, no gh. That
 * makes it both a safe place for screenshots and UI work, and a standing
 * check that the UI depends only on the API contract (the architecture
 * test keeps this directory free of real I/O modules, and the contract test
 * checks every endpoint the SPA calls exists here).
 *
 * Actions have simulated effects: answering a blocked agent resumes it,
 * a comment gets a reply, Create PR opens one whose checks go green,
 * Merge merges, and the scripted day moves on while you watch.
 */

export interface DemoServerOptions {
  webRoot: string;
  scenario?: DemoScenario;
  /**
   * Started by dirigent web for the guided tour (guided-tour.md): the dashboard to go back to when the tour ends. The page
   * reads it from `/api/context` (`tour.returnTo`), never from its own URL, so no link can send it elsewhere.
   */
  tour?: { returnTo: string };
}

/**
 * Fix it myself's sessions in the demo: the live one on the PR's branch, or a new one — made with no first prompt (the
 * instruction comes as its start's note; the demo has no session names, so the name is left out) — told by a note it
 * answers.
 */
export function demoReviewSessions(scenario: DemoScenario, broadcast: (e: DemoEvent) => void): DemoReviewSessions {
  return {
    liveOn: (alias, branch) => {
      const s = scenario.list().find((x) => x.target === alias && x.branch === branch && !x.archive);
      return s ? { id: s.id, label: `${s.target} · ${s.branch}` } : null;
    },
    create: (alias, branch) => {
      const s = scenario.create(alias, branch);
      return { id: s.id, label: `${s.target} · ${s.branch}` };
    },
    note: (id, body) => {
      const store = scenario.comments(id);
      if (!store) throw new Error('unknown session');
      const comment = store.post({ side: 'general', status: 'published', author: 'user', body });
      scenario.replyLater(id, comment.id);
      broadcast({ event: 'comments-changed', data: { sessionId: id, id: comment.id } } as DemoEvent);
    },
  };
}

export async function startDemoServer(opts: DemoServerOptions): Promise<DiffServerHandle & { scenario: DemoScenario }> {
  const scenario = opts.scenario ?? new DemoScenario();
  const app = new Hono();
  const notFound = (c: { json: (b: unknown, s: 404) => Response }) => c.json({ error: 'unknown session' }, 404);
  const json = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

  app.get('/api/context', (c) =>
    c.json({
      mode: 'dashboard',
      pid: process.pid,
      demo: true,
      lean: false,
      build: buildStamp(),
      ...(opts.tour ? { tour: { returnTo: opts.tour.returnTo } } : {}),
    }),
  );
  // The guided tour (guided-tour.md). The demo never offers it by itself (nothing is remembered here); started from
  // the demo, it runs right here, on this page's own world.
  app.get('/api/tour', (c) => c.json({ offer: false } satisfies TourWire));
  app.post('/api/tour', (c) => c.json({ offer: false } satisfies TourWire));
  app.post('/api/tour/start', (c) => c.json({ url: `${new URL(c.req.url).origin}/?tour=1` } satisfies TourStartWire));
  app.post('/api/tour/stop', (c) => c.json({ ok: true }));
  // The demo is not the singleton and has nothing to clean up; refuse.
  app.post('/api/shutdown', (c) => c.json({ error: 'the demo is stopped with Ctrl+C' }, 501));
  // PR reviews prepared in the background (demo-reviews.ts).
  mountDemoReviews(
    app,
    (event, data) => broadcast({ event, data } as DemoEvent),
    demoReviewSessions(scenario, (e) => broadcast(e)),
  );
  // Reply drafts on review threads (demo-replies.ts).
  const draftsFor = mountDemoReplies(app, scenario, (sessionId) => {
    broadcast({ event: 'replies-changed', data: { sessionId } });
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } });
  });
  // Update from main: nothing to update in the demo.
  app.post('/api/sessions/:id/update-from-main', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    return c.json({
      results: [{ ok: true, repo: w.target, how: 'nothing', base: 'origin/main', commits: 0 }],
    } satisfies UpdateFromMainWire);
  });

  // "Catch me up": a canned summary (the demo runs no Claude).
  const caughtUp = new Map<string, { text: string; at: string }>();
  // What a session waits on, in memory (a demo PR never merges; a session blocker is done when archived).
  const blocks = new Map<string, BlockerWire[]>();
  app.post('/api/sessions/:id/blocks', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const body = await json(c);
    let ref: BlockerWire | null = null;
    if (body.kind === 'session' && typeof body.id === 'string') {
      const other = scenario.list().find((x) => x.id === body.id && !x.archivedAt);
      if (other && other.id !== w.id)
        ref = { key: `session:${other.id}`, kind: 'session', label: other.title ?? other.branch, sessionId: other.id };
    } else if (body.kind === 'pr' && typeof body.url === 'string') {
      const pr = prUrl(body.url);
      if (pr) ref = { key: `pr:${pr.url}`, kind: 'pr', label: pr.label, url: pr.url, state: 'OPEN' };
    }
    if (!ref)
      return c.json({ error: "expected {kind: 'session', id} of a live session, or {kind: 'pr', url} of a GitHub pull request" }, 400);
    blocks.set(w.id, [...(blocks.get(w.id) ?? []).filter((b) => b.key !== ref!.key), ref]);
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } });
    return c.json({ ok: true });
  });
  app.delete('/api/sessions/:id/blocks', (c) => {
    const key = c.req.query('key');
    const id = c.req.param('id');
    const left = key ? (blocks.get(id) ?? []).filter((b) => b.key !== key) : [];
    if (left.length) blocks.set(id, left);
    else blocks.delete(id);
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } });
    return c.json({ ok: true });
  });

  // Restarting agents: none outdated (the card would sit in the corner over the demo's pages); the routes answer as
  // the real ones do, for a restart asked by id.
  const claudeUpdatedAt = new Date(Date.now() - 60 * 60_000).toISOString();
  const outdated = new Set<string>();
  app.get('/api/agents', (c) =>
    c.json({
      installedAt: claudeUpdatedAt,
      outdated: [...outdated].map((id) => ({
        id,
        tool: 'claude',
        startedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
        busy: false,
      })),
      queued: [],
    } satisfies AgentsWire),
  );
  app.post('/api/agents/restart', async (c) => {
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { ids?: unknown; outdated?: unknown; all?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.filter((i): i is string => typeof i === 'string') : [...outdated];
    for (const id of ids) outdated.delete(id);
    broadcast({ event: 'agents-changed', data: { ts: Date.now() } });
    return c.json({ now: ids, later: [], failed: [] } satisfies RestartWire);
  });

  // The PTY host's heartbeat: the demo's never stalls.
  app.get('/api/pty-host/health', (c) =>
    c.json({ state: 'ok', latencyMs: 4, quietMs: 1000, error: null, outdated: null } satisfies HostHealth),
  );
  // Nothing to restart in the demo: say it was done.
  app.post('/api/pty-host/restart', (c) => c.json({ outcome: 'stopped', pid: 4242 } satisfies PtyHostRestartWire));

  // Jira worklogs, simulated: set up, and a log is remembered (in memory).
  const worklogs = new Map<string, Record<string, number>>();
  app.get('/api/sessions/:id/worklog', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    return w
      ? c.json({ configured: true, issueKey: w.issueKey ?? null, logged: worklogs.get(w.id) ?? {} } satisfies WorklogWire)
      : notFound(c);
  });
  app.post('/api/sessions/:id/worklog', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    if (!w.issueKey) return c.json({ error: 'this session has no Jira issue' }, 409);
    const day = dayKey(scenario.clockMs());
    worklogs.set(w.id, { ...(worklogs.get(w.id) ?? {}), [day]: 3600 });
    return c.json({ ok: true, logged: 3600, total: 3600, text: `1h logged on ${w.issueKey} for ${day}` });
  });

  // A session's timeline: built by the real buildTimeline from what the demo has.
  app.get('/api/sessions/:id/timeline', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const t = scenario.clockMs();
    const iso = (minAgo: number) => new Date(t - minAgo * 60_000).toISOString();
    const events = buildTimeline({
      createdAt: w.createdAt,
      archivedAt: w.archivedAt,
      prompts: w.attention?.summary ? [{ ts: iso(50), text: w.attention.summary }] : [],
      checkpoints: (scenario.checkpoints(w.id) ?? []).map((e) => ({ id: e.id, ts: e.ts, label: e.label })),
      commits: [{ repo: w.target, sha: 'c0ffee1', at: iso(30), subject: `Work on ${w.branch}` }],
      prs: [],
    });
    return c.json({ events } satisfies TimelineWire);
  });

  // The pane beside a session's terminal: its made-up Diff, Code and Review open there (in memory, as dirigent web's);
  // a file is never shown (its files are made up).
  // Its own small map: core/sessions/shown-file.ts reads files, which the demo never loads (demo-separation.test.ts).
  const paneViews = new Map<string, { tab: 'diff' | 'code' | 'review'; at: string }>();
  const panes = {
    pane: (id: string) => paneViews.get(id) ?? null,
    open: (id: string, tab: 'diff' | 'code' | 'review') => void paneViews.set(id, { tab, at: new Date(scenario.clockMs()).toISOString() }),
    close: (id: string) => void paneViews.delete(id),
  };
  const known = (id: string) => scenario.list().some((x) => x.id === id);
  app.get('/api/sessions/:id/show', (c) =>
    known(c.req.param('id')) ? c.json({ shown: null, pane: panes.pane(c.req.param('id')) }) : notFound(c),
  );
  app.post('/api/sessions/:id/show', async (c) => {
    const id = c.req.param('id');
    if (!known(id)) return notFound(c);
    const body = (await c.req.json().catch(() => ({}))) as { view?: unknown; close?: unknown };
    if (body.close === true) {
      panes.close(id);
      return c.json({ shown: null, pane: null });
    }
    if (body.view === 'diff' || body.view === 'code' || body.view === 'review') {
      panes.open(id, body.view);
      return c.json({ shown: null, pane: panes.pane(id) });
    }
    return c.json({ error: 'The demo has no files to show.' }, 404);
  });
  app.delete('/api/sessions/:id/show', (c) => {
    if (!known(c.req.param('id'))) return notFound(c);
    panes.close(c.req.param('id'));
    return c.json({ shown: null, pane: null });
  });
  app.get('/api/sessions/:id/show/image', (c) => c.json({ error: 'it shows no image' }, 404));
  app.get('/api/sessions/:id/show/text', (c) => c.json({ error: 'it shows no scratch file' }, 404));
  app.get('/api/sessions/:id/show/page', (c) => c.json({ error: 'it shows no page' }, 404));
  // A session's own changes as a review (made up: the demo's PR review, as local changes), prepared on a click.
  // One session's review is ready before you look (no PR yet): what its Needs-you bar says, and where it points.
  const localReviews = new Set<string>(['demo-api-feat-invoice-export']);
  const demoLocalReview = (w: { id: string; branch: string }): SessionReviewWire => {
    if (!localReviews.has(w.id)) return { status: 'none', repo: null, repos: [] };
    const r = demoReview(new Date(scenario.clockMs()));
    return {
      status: 'ready',
      repo: r.repo,
      repos: [r.repo],
      at: new Date(scenario.clockMs()).toISOString(),
      review: { ...r, number: 0, url: '', author: 'you', title: `Local changes on ${w.branch}`, branch: w.branch, discussion: undefined },
    };
  };
  app.get('/api/sessions/:id/review', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    return w ? c.json(demoLocalReview(w)) : notFound(c);
  });
  app.post('/api/sessions/:id/review', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    if (w.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    localReviews.add(w.id);
    localReviewsSeen.delete(w.id);
    broadcast({ event: 'session-review-changed', data: { sessionId: w.id } } as DemoEvent);
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } } as DemoEvent);
    return c.json(demoLocalReview(w));
  });
  // Ready at once, and it waits on you (its row's line, the Needs-you bar) until its Review tab is opened.
  const localReviewsSeen = new Set<string>();
  const demoLocalReviewRow = (w: { id: string; branch: string }): SessionLocalReviewWire | undefined => {
    const r = demoLocalReview(w).review;
    if (!r) return undefined;
    const notes = r.drafts.filter((d) => d.state === 'draft').length;
    const line = `Review ready: ${r.stories.length} ${r.stories.length === 1 ? 'story' : 'stories'} · ${notes} note${notes === 1 ? '' : 's'}`;
    return { status: 'ready', seen: localReviewsSeen.has(w.id), line };
  };
  app.post('/api/sessions/:id/review/seen', (c) => {
    const id = c.req.param('id');
    if (!scenario.list().some((x) => x.id === id)) return notFound(c);
    if (localReviews.has(id) && !localReviewsSeen.has(id)) {
      localReviewsSeen.add(id);
      broadcast({ event: 'sessions-changed', data: { ts: Date.now() } } as DemoEvent);
    }
    return c.json({ ok: true });
  });
  // A note dismissed (or brought back): kept for the demo's run.
  const demoDismissed = new Map<string, Set<string>>();
  app.post('/api/sessions/:id/review/dismiss', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const body = await json(c);
    const review = demoLocalReview(w).review;
    if (typeof body.id !== 'string' || !review?.drafts.some((d) => d.id === body.id))
      return c.json({ error: 'no such note in the review prepared for it' }, 404);
    const set = demoDismissed.get(w.id) ?? new Set<string>();
    if (body.undo === true) set.delete(body.id);
    else set.add(body.id);
    demoDismissed.set(w.id, set);
    return c.json({ ...demoLocalReview(w), sent: [], dismissed: [...set] });
  });
  // The demo's changes never move.
  app.get('/api/sessions/:id/review/current', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    return localReviews.has(w.id) ? c.json({ current: true }) : c.json({ error: 'no review of it is prepared' }, 404);
  });
  app.get('/api/sessions/:id/review/diff', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    return localReviews.has(w.id) ? c.json({ files: demoReviewFiles() }) : c.json({ error: 'no review of it is prepared' }, 404);
  });
  // The demo hands nothing to anyone: it answers as the real route does.
  app.post('/api/sessions/:id/review/recommendation', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    if (w.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    const review = demoLocalReview(w).review;
    if (!review) return c.json({ error: 'no review of it is prepared' }, 409);
    if (!review.recommendation) return c.json({ error: 'It has no recommendation to hand over.' }, 409);
    const body = await json(c);
    return c.json({ ok: true, decided: typeof body.decision === 'string' && !!body.decision.trim() });
  });
  app.post('/api/sessions/:id/review/send', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const review = demoLocalReview(w).review;
    if (!review) return c.json({ error: 'no review of it is prepared' }, 409);
    const body = await json(c);
    const ids = Array.isArray(body.ids) ? new Set(body.ids) : null;
    const sent = review.drafts.filter((d) => d.state === 'draft' && (!ids || ids.has(d.id))).length;
    return sent ? c.json({ ok: true, sent }) : c.json({ error: 'It has no notes to hand over.' }, 409);
  });

  // What a session holds in memory (made up): its agent, a test run, and a dev server left running two days.
  const stoppedProcs = new Set<string>();
  const demoProcesses = (id: string): SessionProcessesWire => {
    const at = scenario.clockMs();
    const base = 4000 + (parseInt(id.slice(0, 4), 16) % 3000);
    const all: SessionProcessesWire['processes'] = [
      { pid: base, what: 'claude --continue', memBytes: 760 * 1048576, startedAt: at - 3 * 3_600_000, agent: true },
      {
        pid: base + 1,
        what: 'node …/node_modules/vite/bin/vite.js --mode mock',
        memBytes: 1340 * 1048576,
        startedAt: at - 50 * 3_600_000,
        leftover: true,
      },
      { pid: base + 2, what: 'dotnet test', memBytes: 510 * 1048576, startedAt: at - 12 * 60_000 },
    ];
    const processes = all.filter((p) => !stoppedProcs.has(`${id}:${p.pid}`));
    return {
      at,
      totalBytes: processes.reduce((n, p) => n + (p.memBytes ?? 0), 0),
      leftovers: processes.filter((p) => p.leftover).length,
      processes,
    };
  };
  app.get('/api/sessions/:id/processes', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    return w ? c.json(demoProcesses(w.id)) : notFound(c);
  });
  app.post('/api/sessions/:id/processes/stop', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const body = await json(c);
    if (typeof body.pid !== 'number') return c.json({ error: 'expected {pid, startedAt}' }, 400);
    const why = stopRefusal(demoProcesses(w.id), body.pid, typeof body.startedAt === 'number' ? body.startedAt : null);
    if (why) return c.json({ error: `Not stopped: ${why}.` }, 409);
    stoppedProcs.add(`${w.id}:${body.pid}`);
    return c.json(demoProcesses(w.id));
  });

  // Your notes on a session, in memory.
  const notes = new Map<string, { text: string; updatedAt: string }>();
  app.get('/api/sessions/:id/note', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    return w ? c.json({ note: notes.get(w.id) ?? null } satisfies NoteWire) : notFound(c);
  });
  app.put('/api/sessions/:id/note', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const body = await json(c);
    if (typeof body.text !== 'string') return c.json({ error: 'expected {text}' }, 400);
    if (body.text.trim()) notes.set(w.id, { text: body.text.slice(0, 20_000), updatedAt: new Date(scenario.clockMs()).toISOString() });
    else notes.delete(w.id);
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } });
    return c.json({ note: notes.get(w.id) ?? null } satisfies NoteWire);
  });

  // Time worked: a believable figure from the session's id (the demo keeps no transcripts).
  app.get('/api/sessions/:id/time', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const seed = [...w.id].reduce((n, ch) => n + ch.charCodeAt(0), 0);
    const today = (20 + (seed % 70)) * 60_000;
    const yesterday = (seed % 3) * 25 * 60_000;
    const d = (offset: number) => dayKey(Date.now() - offset * 24 * 3_600_000);
    const byDay = [{ day: d(0), ms: today }, ...(yesterday ? [{ day: d(1), ms: yesterday }] : [])];
    return c.json({
      workedMs: today + yesterday,
      prompts: 3 + (seed % 9),
      byDay,
      firstAt: w.createdAt,
      lastAt: new Date().toISOString(),
    } satisfies WorkTimeWire);
  });
  app.get('/api/sessions/:id/catch-up', (c) => c.json({ catchUp: caughtUp.get(c.req.param('id')) ?? null } satisfies CatchUpWire));
  app.post('/api/sessions/:id/catch-up', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const v = {
      text: `You asked Claude to work on ${w.branch}; ${w.attention?.summary ?? 'it made a first pass'}. Nothing is waiting on you right now; next is reviewing the diff and opening a PR.`,
      at: new Date().toISOString(),
    };
    caughtUp.set(w.id, v);
    return c.json({ catchUp: v } satisfies CatchUpWire);
  });

  // Snoozes, in memory, by the real rules (snooze.ts).
  const snoozes = new Map<string, Snooze>();
  /** Sessions you asked to keep once their PR merges. */
  const kept = new Set<string>();
  // Live sessions; ?archived=1 adds the archived ones (as dirigent web).
  app.get('/api/sessions', (c) =>
    c.json({
      sessions: scenario
        .list()
        .filter((w) => c.req.query('archived') === '1' || !w.archivedAt)
        .map((w) => {
          const drafted = draftsFor(w.id) ? { ...w, replyDrafts: draftsFor(w.id) } : { ...w };
          const reviewRow = demoLocalReviewRow(w);
          const reviewed = reviewRow ? { ...drafted, localReview: reviewRow } : drafted;
          const planRow = w.archivedAt ? undefined : demoPlans.row(w.id);
          const out = planRow ? { ...reviewed, plan: planRow } : reviewed;
          const z = snoozes.get(w.id);
          const waiting = (blocks.get(w.id) ?? []).filter(
            (b) => b.kind === 'pr' || scenario.list().some((x) => x.id === b.sessionId && !x.archivedAt),
          );
          const withBlocks = waiting.length ? { ...out, blockedBy: waiting } : out;
          const withNote = notes.has(w.id) ? { ...withBlocks, hasNote: true } : withBlocks;
          const noted = kept.has(w.id) && !w.archivedAt ? { ...withNote, keepAfterMerge: true as const } : withNote;
          return z && snoozeActive(z, noted) ? { ...noted, snoozed: { until: z.until } } : noted;
        }),
    }),
  );
  app.post('/api/sessions/:id/snooze', async (c) => {
    const body = await json(c);
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    let z: Snooze | null;
    if (typeof body.until === 'string') z = snoozeUntil(body.until, new Date(scenario.clockMs()));
    else if (body.for === '2h' || body.for === 'tomorrow' || body.for === 'change') z = snoozeFor(body.for, w);
    else return c.json({ error: "for: '2h', 'tomorrow' or 'change', or until: a time" }, 400);
    if (!z) return c.json({ error: 'not a time to snooze until: give one in the next 30 days' }, 400);
    snoozes.set(w.id, z);
    return c.json({ ok: true, snooze: z });
  });
  app.delete('/api/sessions/:id/snooze', (c) => {
    snoozes.delete(c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/sessions/:id/checkpoints', (c) => {
    const entries = scenario.checkpoints(c.req.param('id'));
    const commits = scenario.commits(c.req.param('id')) ?? [];
    return entries ? c.json({ scopeHash: `demo-${c.req.param('id')}`, entries, commits } satisfies SessionHistoryWire) : notFound(c);
  });

  // How far you have looked at a session's diff, and your looks: in memory, moving forward only (nextSeen, as diff-seen.ts).
  const diffSeen = new Map<string, DiffSeen>();
  app.get('/api/sessions/:id/diff-seen', (c) =>
    scenario.checkpoints(c.req.param('id')) ? c.json({ seen: diffSeen.get(c.req.param('id')) ?? null }) : notFound(c),
  );
  // A session's diff on a page of its own: the demo has no wd pages, so the dashboard's own Diff tab.
  app.post('/api/sessions/:id/diff-page', (c) => {
    const id = c.req.param('id');
    const s = scenario.sessions.get(id);
    if (!s) return c.json({ error: 'unknown session' }, 404);
    // As the real route: an archived session has no diff page.
    if (s.archivedAt) return c.json({ error: 'archived: restore it to see its diff' }, 409);
    return c.json({ url: `/#/s/${encodeURIComponent(id)}/diff` });
  });
  app.post('/api/sessions/:id/diff-seen', async (c) => {
    const id = c.req.param('id');
    if (!scenario.checkpoints(id)) return notFound(c);
    const body = (await c.req.json().catch(() => null)) as { checkpointId?: unknown; ts?: unknown; marked?: unknown } | null;
    const cp = body?.checkpointId;
    if (typeof cp !== 'number' || !Number.isInteger(cp) || cp < 0) return c.json({ error: 'expected {checkpointId}' }, 400);
    const ts = typeof body?.ts === 'string' && Number.isFinite(Date.parse(body.ts)) ? body.ts : undefined;
    const marked = markedTurn(body?.marked);
    diffSeen.set(id, nextSeen(diffSeen.get(id) ?? null, cp, new Date(), ts, marked));
    return c.json({ seen: diffSeen.get(id)! });
  });

  app.get('/api/sessions/:id/diff', (c) => {
    const from = c.req.query('from');
    const to = c.req.query('to');
    if (from !== undefined && to !== undefined) {
      const f = parsePoint(from);
      const t = parsePoint(to);
      if (!f || !t) return c.json({ error: 'from and to must each be cp:<id>, c:<repo>:<sha>, p:<repo>:<sha>, head or working' }, 400);
      const d = scenario.pointDiff(c.req.param('id'), f, t);
      return d ? c.json(d) : notFound(c);
    }
    const base = c.req.query('base') === 'branch' ? 'branch' : 'uncommitted';
    const d = scenario.diff(c.req.param('id'), base);
    return d ? c.json(d) : notFound(c);
  });

  // The Code tab: the changed files' new side, and a few every project has (demo-code.ts).
  const demoRepos = (id: string) => {
    const d = scenario.diff(id, 'branch');
    const w = scenario.list().find((x) => x.id === id);
    return d && w ? { repos: d.repos.map((r) => ({ name: r.name, changed: r.files })), group: w.isGroup } : null;
  };
  app.get('/api/sessions/:id/files', (c) => {
    const r = demoRepos(c.req.param('id'));
    return r ? c.json(demoCodeFiles(r.repos, r.group)) : notFound(c);
  });
  app.get('/api/sessions/:id/code-search', (c) => {
    const r = demoRepos(c.req.param('id'));
    return r ? c.json(demoCodeSearch(r.repos, r.group, c.req.query('q') ?? '')) : notFound(c);
  });
  app.get('/api/sessions/:id/file', (c) => {
    const r = demoRepos(c.req.param('id'));
    if (!r) return notFound(c);
    const f = demoCodeFile(r.repos, r.group, c.req.query('repo') ?? '', c.req.query('path') ?? '');
    return f ? c.json(f) : c.json({ error: 'not listed' }, 404);
  });

  app.get('/api/sessions/:id/ci', (c) => {
    const d = scenario.ci(c.req.param('id'));
    return d ? c.json(d) : notFound(c);
  });
  app.post('/api/sessions/:id/ci/fix', async (c) => {
    const id = c.req.param('id');
    if (!scenario.ci(id)) return notFound(c);
    const url = clickedPrUrl(await c.req.json().catch(() => null));
    return scenario.fixCi(id, url) ? c.json({ ok: true }) : c.json({ error: 'no failing checks right now' }, 409);
  });

  app.get('/api/sessions/:id/dev', (c) => {
    const d = scenario.devState(c.req.param('id'));
    return d ? c.json(d) : notFound(c);
  });
  app.post('/api/sessions/:id/dev/start', (c) => {
    const id = c.req.param('id');
    if (!scenario.devState(id)) return notFound(c);
    return scenario.devStart(id)
      ? c.json({ ok: true, pid: scenario.devState(id)!.running!.pid })
      : c.json({ error: 'already running' }, 409);
  });
  app.post('/api/sessions/:id/dev/stop', (c) => {
    const id = c.req.param('id');
    if (!scenario.devState(id)) return notFound(c);
    return c.json({ ok: true, stopped: scenario.devStop(id) });
  });
  app.get('/api/sessions/:id/dev/log', (c) => {
    const d = scenario.devState(c.req.param('id'));
    if (!d) return notFound(c);
    return c.text(d.running ? `$ npm run dev   (PORT=${d.port})\n\n  VITE ready — Local: ${d.url}\n` : '(no output yet)');
  });

  // Setup scripts: the demo runs none (stubs: no repo has one).
  app.get('/api/sessions/:id/setup', (c) => {
    if (!scenario.devState(c.req.param('id'))) return notFound(c);
    return c.json({ configured: false, run: null });
  });
  app.get('/api/sessions/:id/setup/log', (c) => (scenario.devState(c.req.param('id')) ? c.text('(no output yet)') : notFound(c)));
  app.post('/api/sessions/:id/setup/run', (c) =>
    scenario.devState(c.req.param('id')) ? c.json({ error: 'no repo of this session has a setup script' }, 400) : notFound(c),
  );
  app.post('/api/sessions/:id/setup/stop', (c) =>
    scenario.devState(c.req.param('id')) ? c.json({ ok: true, stopped: false }) : notFound(c),
  );

  app.post('/api/presence', async (c) => {
    const body = await json(c);
    if (typeof body.clientId !== 'string' || !body.clientId) return c.json({ error: 'clientId required' }, 400);
    if (body.gone) scenario.presence.drop(body.clientId);
    else
      scenario.presence.report({
        clientId: body.clientId,
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
        visible: body.visible === true,
        focused: body.focused === true,
        canNotify: body.canNotify === true,
      });
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/revert', async (c) => {
    const body = await json(c);
    if (typeof body.repo !== 'string' || typeof body.path !== 'string') return c.json({ error: 'repo and path are required' }, 400);
    const lines = body.lines as { start?: unknown; end?: unknown } | undefined;
    const out = scenario.revert(c.req.param('id'), {
      repo: body.repo,
      path: body.path,
      lines: lines && typeof lines.start === 'number' && typeof lines.end === 'number' ? { start: lines.start, end: lines.end } : undefined,
    });
    return out.ok ? c.json(out) : c.json({ error: out.error }, out.status);
  });

  // -- comments (the real in-memory comment model) ---------------------------
  app.get('/api/sessions/:id/comments', (c) => {
    const store = scenario.comments(c.req.param('id'));
    return store ? c.json({ comments: store.snapshot() }) : notFound(c);
  });
  app.post('/api/sessions/:id/comments', async (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    const parsed = commentInputSchema.safeParse(await json(c));
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const comment = store.post(parsed.data);
    if (comment.author === 'user' && comment.status !== 'draft') scenario.replyLater(id, comment.id);
    broadcast({ event: 'comments-changed', data: { sessionId: id, id: comment.id } });
    return c.json({ comment, comments: store.snapshot() });
  });
  app.delete('/api/sessions/:id/comments/:cid', (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    store.remove(c.req.param('cid'));
    broadcast({ event: 'comments-changed', data: { sessionId: id } });
    return c.json({ comments: store.snapshot() });
  });
  app.post('/api/sessions/:id/comments/:cid/resolve', async (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    store.setResolved(c.req.param('cid'), (await json(c)).resolved === true);
    broadcast({ event: 'comments-changed', data: { sessionId: id } });
    return c.json({ comments: store.snapshot() });
  });
  app.post('/api/sessions/:id/submit-review', async (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    const body = await json(c);
    const result = store.submit(typeof body.summary === 'string' ? body.summary : undefined);
    for (const d of result.drafts) scenario.replyLater(id, d.id);
    broadcast({ event: 'comments-changed', data: { sessionId: id } });
    return c.json({ count: result.drafts.length, comments: store.snapshot() });
  });
  app.post('/api/sessions/:id/discard-review', (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    const discarded = store.discardDrafts();
    broadcast({ event: 'comments-changed', data: { sessionId: id } });
    return c.json({ discarded, comments: store.snapshot() });
  });

  // -- status / ship / archive -----------------------------------------------
  app.post('/api/sessions/:id/seen', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { prStage?: unknown } | null;
    const stage = cleanStageRef(body?.prStage);
    return scenario.markSeen(c.req.param('id'), stage?.key) ? c.json({ ok: true }) : notFound(c);
  });
  // Build folders in idle worktrees (simulated sizes; nothing on disk).
  let demoFolders: BuildFolderCandidate[] = [
    {
      sessionId: 'demo-web-fix-old-banner',
      target: 'web',
      branch: 'fix/old-banner',
      lastActive: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      bytes: 812_000_000,
      folders: [
        { path: 'C:/worktrees/web/fix-old-banner/node_modules', bytes: 790_000_000 },
        { path: 'C:/worktrees/web/fix-old-banner/.next', bytes: 22_000_000 },
      ],
    },
  ];
  const folderState = () => ({
    scanning: false,
    checked: demoFolders.length,
    total: demoFolders.length,
    scannedAt: new Date().toISOString(),
    candidates: demoFolders,
  });
  app.get('/api/cleanup/build-folders', (c) => c.json(folderState()));
  app.post('/api/cleanup/build-folders/scan', (c) => c.json(folderState()));
  app.post('/api/cleanup/build-folders/apply', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { sessionIds?: unknown } | null;
    const ids = Array.isArray(body?.sessionIds) ? body.sessionIds.filter((x): x is string => typeof x === 'string') : [];
    if (ids.length === 0) return c.json({ error: 'sessionIds: [...]' }, 400);
    const results = ids.map((id) => ({
      sessionId: id,
      ok: demoFolders.some((f) => f.sessionId === id),
      removed: 1,
      message: 'Removed (simulated)',
    }));
    demoFolders = demoFolders.filter((f) => !ids.includes(f.sessionId));
    return c.json({ results, state: folderState() });
  });

  // Keeping a session once its PR merges.
  app.post('/api/sessions/:id/keep', async (c) => {
    const id = c.req.param('id');
    if (!scenario.list().some((w) => w.id === id)) return c.json({ error: 'unknown session' }, 404);
    const body = (await c.req.json().catch(() => null)) as { keep?: unknown } | null;
    if (typeof body?.keep !== 'boolean') return c.json({ error: 'keep: boolean' }, 400);
    if (body.keep) kept.add(id);
    else kept.delete(id);
    broadcast({ event: 'sessions-changed', data: { ts: Date.now() } } as DemoEvent);
    return c.json({ ok: true, keep: body.keep });
  });

  // Naming a session: accepted, not kept (the demo names them after their prompt).
  app.post('/api/sessions/:id/title', (c) => c.json({ ok: true }));

  // Merged local branches (simulated).
  let demoBranches: BranchCandidate[] = [
    { repo: 'api', repoPath: 'C:/repos/api', branch: 'feat/old-export', tip: '0f3c2a91d4', reason: 'squash-merged', prNumber: 41 },
    { repo: 'web', repoPath: 'C:/repos/web', branch: 'fix/typo', tip: '9a1b2c3d4e', reason: 'merged' },
  ];
  const branchState = () => ({ scanning: false, scannedAt: new Date().toISOString(), candidates: demoBranches });
  app.get('/api/cleanup/branches', (c) => c.json(branchState()));
  app.post('/api/cleanup/branches/scan', (c) => c.json(branchState()));
  app.post('/api/cleanup/branches/apply', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { items?: Array<{ repo: string; branch: string }> } | null;
    const items = Array.isArray(body?.items) ? body.items : [];
    if (items.length === 0) return c.json({ error: 'items: [{repo, branch}]' }, 400);
    demoBranches = demoBranches.filter((b) => !items.some((i) => i.repo === b.repo && i.branch === b.branch));
    return c.json({
      results: items.map((i) => ({ repo: i.repo, branch: i.branch, ok: true, message: 'Deleted (simulated)' })),
      state: branchState(),
    });
  });

  // Search in kept conversations: the demo keeps none.
  app.get('/api/conversations/search', (c) => c.json({ hits: [] }));

  // The sessions list's manual order, in memory.
  let sessionOrder: string[] = [];
  app.get('/api/session-order', (c) => c.json({ order: sessionOrder }));
  app.put('/api/session-order', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { order?: unknown } | null;
    const order = cleanOrder(body?.order);
    if (!order) return c.json({ error: 'order must be an array of session ids' }, 400);
    sessionOrder = order;
    return c.json({ order });
  });

  // The rail's pins, sections and colors, in memory, by the real rules (rail-layout.ts).
  let rail: RailLayout = { sections: [], places: {} };
  const railChanged = () => broadcast({ event: 'rail-changed', data: { ts: Date.now() } });
  // Its settings (made here so the rail can read a repo's colour; mounted with the other settings below).
  const demoSettings = createDemoSettings(
    (alias) => scenario.repos.inventory().repos.find((r) => r.alias === alias && r.status !== 'new')?.path ?? null,
  );
  // Sessions' plans (demo-plan.ts): one in review, one approved; their mode from the settings above.
  const isMode = (v: unknown): v is PlanMode => v === 'off' || v === 'always' || v === 'data-model';
  const demoPlans = mountDemoPlans(app, {
    session: (id) => scenario.list().find((x) => x.id === id) ?? null,
    modeInputs: (id) => {
      const global = demoSettings.read().values['plan.mode'];
      const repoMode = (alias: string) => {
        try {
          return demoSettings.readRepo(alias).planMode ?? undefined;
        } catch {
          return undefined; // not one of the demo's repos: no mode of its own
        }
      };
      return {
        repoModes: (scenario.list().find((x) => x.id === id)?.repos ?? []).map(repoMode),
        global: isMode(global) ? global : undefined,
      };
    },
    broadcast: (event, data) => broadcast({ event, data }),
    clockMs: () => scenario.clockMs(),
  });
  /** The rail as it is answered: with each repo's colour, as dirigent web's (rail-store.ts readRailLayout). */
  const railView = (): RailLayout => {
    const projectColors: NonNullable<RailLayout['projectColors']> = {};
    for (const r of scenario.repos.inventory().repos) {
      if (r.status === 'new' || !r.alias) continue;
      const color = demoSettings.readRepo(r.alias).color;
      if (color) projectColors[r.alias] = color;
    }
    return { ...rail, ...(Object.keys(projectColors).length ? { projectColors } : {}) };
  };
  app.get('/api/rail', (c) => c.json(railView()));
  app.post('/api/rail/sections', async (c) => {
    const op = cleanSectionOp(await json(c));
    if (!op) return c.json({ error: 'expected {op: add|rename|move|remove, id, name?, by?}' }, 400);
    const r = applySectionOp(rail.sections, op);
    if (!r.ok) return c.json({ error: r.error }, 409);
    const sections = r.sections;
    const known = new Set(sections.map((s) => s.id));
    const places: RailLayout['places'] = {};
    for (const [id, p] of Object.entries(rail.places)) {
      const next = p.section && !known.has(p.section) ? applyPlacePatch(p, { section: null }) : p;
      if (next) places[id] = next;
    }
    rail = { ...rail, sections, places };
    railChanged();
    return c.json(railView());
  });
  app.put('/api/rail/view', async (c) => {
    const view = asRailView((await json(c)).view);
    if (!view) return c.json({ error: 'expected {view: mine|state|project}' }, 400);
    rail = { ...rail, view };
    return c.json(railView());
  });
  app.put('/api/sessions/:id/rail', async (c) => {
    const id = c.req.param('id');
    if (!scenario.list().some((x) => x.id === id)) return notFound(c);
    const patch = cleanPlacePatch(await json(c));
    if (!patch) return c.json({ error: PLACE_PATCH_EXPECTED }, 400);
    if (patch.section && !rail.sections.some((s) => s.id === patch.section)) return c.json({ error: 'no such section' }, 409);
    const places = { ...rail.places };
    const next = applyPlacePatch(places[id], patch);
    if (next) places[id] = next;
    else delete places[id];
    rail = { ...rail, places };
    railChanged();
    return c.json(railView());
  });

  // Driving a session from outside (session-control-routes.ts): a message is a published comment, as for real.
  app.post('/api/sessions/:id/send', async (c) => {
    const id = c.req.param('id');
    const store = scenario.comments(id);
    if (!store) return notFound(c);
    const body = await json(c);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return c.json({ error: 'the message is empty' }, 400);
    const comment = store.post({ side: 'general', status: 'published', body: text });
    scenario.replyLater(id, comment.id);
    broadcast({ event: 'comments-changed', data: { sessionId: id, id: comment.id } });
    return c.json({ how: 'typed', sentAt: new Date(scenario.clockMs()).toISOString() });
  });
  app.post('/api/sessions/:id/agent/start', (c) => (scenario.comments(c.req.param('id')) ? c.json({ how: 'running' }) : notFound(c)));
  app.post('/api/sessions/:id/agent/stop', (c) => (scenario.comments(c.req.param('id')) ? c.json({ how: 'stopped' }) : notFound(c)));
  // Nothing really runs in the demo: Stop on a background command finds none.
  app.post('/api/sessions/:id/background/stop', (c) => (scenario.comments(c.req.param('id')) ? c.json({ stopped: [] }) : notFound(c)));
  app.get('/api/sessions/:id/last-reply', (c) =>
    scenario.comments(c.req.param('id')) ? c.json({ text: scenario.lastReply(c.req.param('id')) }) : notFound(c),
  );
  app.get('/api/sessions/:id/screen', (c) =>
    scenario.comments(c.req.param('id')) ? c.json({ text: scenario.screen(c.req.param('id')) }) : notFound(c),
  );

  app.post('/api/sessions/:id/answer', async (c) => {
    const raw = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    // The demo's sessions ask no questions: only its permission prompts are answered.
    if (raw && 'answers' in raw) return c.json({ error: 'No question to answer — it has moved on.' }, 409);
    const body = raw as Partial<Extract<AnswerRequest, { answer: unknown }>> | null;
    if (!body || (body.answer !== 'allow' && body.answer !== 'deny')) return c.json({ error: 'answer must be allow or deny' }, 400);
    const error = scenario.answer(c.req.param('id'), body.answer, body.request);
    return error ? c.json({ error }, 409) : c.json({ ok: true });
  });
  app.get('/api/sessions/:id/ship', (c) => {
    const p = scenario.preflight(c.req.param('id'));
    return p ? c.json(p) : notFound(c);
  });
  app.post('/api/sessions/:id/ship', async (c) => {
    const id = c.req.param('id');
    const body = await json(c);
    if (body.action === 'merge') {
      const repos = Array.isArray(body.repos) ? (body.repos as Array<{ name: string; headSha: string }>) : null;
      if (!repos?.length) return c.json({ error: 'merge needs repos: [{ name, headSha }] — the PR heads you reviewed' }, 400);
      const method = body.method === 'merge' || body.method === 'rebase' ? body.method : 'squash';
      const out = scenario.merge(id, repos, method);
      return out ? c.json(out) : notFound(c);
    }
    if (body.action !== 'push' && body.action !== 'create-pr') return c.json({ error: 'action must be push, create-pr or merge' }, 400);
    const results = scenario.ship(id, body.action, body.draft === true);
    return results ? c.json({ results, archived: false }) : notFound(c);
  });
  app.post('/api/sessions/:id/archive', async (c) => {
    const body = await json(c);
    if (typeof body.archived !== 'boolean') return c.json({ error: 'archived (boolean) required' }, 400);
    return scenario.setArchived(c.req.param('id'), body.archived) ? c.json({ ok: true }) : notFound(c);
  });

  // -- worktree actions (simulated) -----------------------------------------
  // Onto main once its parent merged: the demo has no real stacks to move, so it just says it did.
  app.post('/api/sessions/:id/retarget', (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    if (!w.stackParentMerged) return c.json({ error: 'it is not stacked on a merged session' }, 409);
    scenario.retarget(w.id);
    return c.json({ results: [{ ok: true, repo: w.target, how: 'rebase', base: 'origin/main', commits: 3 }] } satisfies UpdateFromMainWire);
  });

  // Fork: a new demo session on the new branch, started with a canned summary.
  app.post('/api/sessions/:id/fork', async (c) => {
    const w = scenario.list().find((x) => x.id === c.req.param('id'));
    if (!w) return notFound(c);
    const body = await json(c);
    const branch = typeof body.branch === 'string' ? body.branch.trim() : '';
    if (!branch || branch === w.branch) return c.json({ error: 'the fork needs a branch of its own' }, 400);
    if (scenario.list().some((x) => x.target === w.target && x.branch === branch))
      return c.json({ error: `${branch} already exists: pick another name` }, 409);
    const prompt =
      typeof body.prompt === 'string' && body.prompt.trim()
        ? body.prompt.trim()
        : `Forked from ${w.branch}: read the summary and wait for my instruction.`;
    const s = scenario.create(w.target, branch, prompt, w.branch);
    return c.json({ sessionId: s.id, paths: s.paths, summarized: true } satisfies ForkWire);
  });

  // Add a repo to a session folder: the same answers as the real route (session-repo-routes.ts).
  app.post('/api/sessions/:id/repos', async (c) => {
    const body = await json(c);
    if (typeof body.alias !== 'string' || !body.alias) return c.json({ error: 'alias is required' }, 400);
    const base = typeof body.base === 'string' && body.base.trim() ? body.base.trim() : undefined;
    const r = scenario.addRepo(c.req.param('id'), body.alias, base);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    return c.json(r.wire satisfies AddRepoWire);
  });

  // New worktree's pasted images: taken and forgotten (nothing is written; the demo's sessions run no agent).
  let demoImages = 0;
  app.post('/api/pasted-images', (c) => c.json({ id: `00000000-0000-4000-8000-${String(++demoImages).padStart(12, '0')}` }));
  app.delete('/api/pasted-images/:id', (c) => c.json({ ok: true }));
  app.post('/api/worktrees', async (c) => {
    const body = await json(c);
    if (typeof body.target !== 'string' || !body.target) return c.json({ error: 'target is required' }, 400);
    // No branch: the repo as it is (its default branch, in the demo).
    const branch = typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : 'main';
    const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : undefined;
    // New worktree's More options may pick another Claude account: recorded, as the real one does (an unknown one refused).
    const account = typeof body.account === 'string' && body.account ? body.account : undefined;
    if (account !== undefined && !scenario.accounts.has(account)) return c.json({ error: `Unknown Claude Code account: ${account}` }, 400);
    const s = scenario.create(body.target, branch, prompt, undefined, account);
    return c.json({ sessionId: s.id, launchDir: s.paths[0], paths: s.paths, ...(prompt ? { started: 'started' } : {}) });
  });
  // The Time tab: a month of made-up days (demo-time.ts), edits in memory.
  const demoTime = createDemoTime(() => scenario.clockMs());
  app.get('/api/time', (c) => {
    const r = timeRange({ from: c.req.query('from'), to: c.req.query('to') }, localDay(scenario.clockMs()), DEFAULT_CATCH_UP_DAYS);
    if ('error' in r) return c.json({ error: r.error }, 400);
    return c.json(demoTime.days(r.from, r.to));
  });
  // Outlook and Teams: a pretend sign-in that "completes" a few seconds after the code is shown.
  let demoGraph: { account: string | null; login: { userCode: string; verificationUri: string; expiresAt: string } | null } = {
    account: null,
    login: null,
  };
  const graphWire = () => ({ ready: true, why: null, ...demoGraph, problem: null, error: null });
  app.get('/api/time/graph', (c) => c.json(graphWire()));
  app.post('/api/time/graph/connect', (c) => {
    demoGraph = {
      account: null,
      login: {
        userCode: 'DEMO-1234',
        verificationUri: 'https://microsoft.com/devicelogin',
        expiresAt: new Date(scenario.clockMs() + 900_000).toISOString(),
      },
    };
    setTimeout(() => {
      demoGraph = { account: 'you@example.com', login: null };
      broadcast({ event: 'time-graph-changed', data: {} });
    }, 4000).unref?.();
    return c.json(graphWire());
  });
  app.post('/api/time/graph/disconnect', (c) => {
    demoGraph = { account: null, login: null };
    broadcast({ event: 'time-graph-changed', data: {} });
    return c.json(graphWire());
  });

  app.get('/api/time/month/:month', (c) => {
    const month = c.req.param('month');
    if (!monthRange(month, localDay(scenario.clockMs()))) return c.json({ error: 'month: YYYY-MM, one that has started' }, 400);
    return c.json(demoTime.month(month));
  });
  // Nothing to gather: every day the demo has is gathered already.
  app.post('/api/time/month/:month/gather', (c) => {
    const month = c.req.param('month');
    if (!monthRange(month, localDay(scenario.clockMs()))) return c.json({ error: 'month: YYYY-MM, one that has started' }, 400);
    return c.json(demoTime.month(month), 202);
  });
  // Setting Tempo up from the app: the demo keeps nothing, and its days already say posting is ready.
  app.get('/api/time/tempo', (c) => c.json({ ready: true, why: null, accountId: 'demo-account', fromApp: true }));
  app.post('/api/time/tempo', (c) => c.json({ ok: true, accountId: 'demo-account' }));
  app.delete('/api/time/tempo', (c) => c.json({ ok: true }));

  app.get('/api/time/:day', (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: YYYY-MM-DD' }, 400);
    return c.json(demoTime.day(day));
  });
  app.put('/api/time/:day', async (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: YYYY-MM-DD' }, 400);
    const change = dayChange(await c.req.json().catch(() => null), demoTime.settings.stepHours);
    if ('error' in change) return c.json({ error: change.error }, 400);
    const w = demoTime.update(day, change);
    broadcast({ event: 'time-changed', data: { day } });
    return c.json(w);
  });
  app.post('/api/time/:day/post', (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: YYYY-MM-DD' }, 400);
    const r = demoTime.post(day);
    broadcast({ event: 'time-changed', data: { day } });
    return c.json(r);
  });
  app.post('/api/time/:day/rebuild', (c) => {
    const day = c.req.param('day');
    if (!isDay(day)) return c.json({ error: 'day: YYYY-MM-DD' }, 400);
    return c.json(demoTime.day(day));
  });

  // A PR to start a session on: from the demo's PR list, by number (in `target`) or link.
  app.get('/api/pr-start', (c) => {
    const ref = parsePrRef(c.req.query('ref') ?? '');
    const target = c.req.query('target') || undefined;
    if (!ref) return c.json<PrStartWire>({ error: 'Give a pull request link (as your browser shows it), or its number with a repo.' }, 400);
    const pr = scenario
      .prs()
      .find((p) => p.number === ref.number && (ref.repo ? ref.repo.endsWith(`/${p.repoAlias}`) : !target || p.repoAlias === target));
    if (!pr) return c.json<PrStartWire>({ error: `PR #${ref.number} isn't open in your repos.` }, 400);
    if (pr.fork)
      return c.json<PrStartWire>(
        { error: `PR #${ref.number} comes from a fork: its branch isn't on origin, so a session couldn't push to it.` },
        400,
      );
    return c.json<PrStartWire>({
      pr: {
        alias: pr.repoAlias,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        branch: pr.branch,
        base: 'main',
        author: pr.author || 'dana',
      },
    });
  });
  app.delete('/api/sessions/:id/worktree', (c) =>
    scenario.remove(c.req.param('id')) ? c.json({ ok: true, worktreeRemoved: true }) : notFound(c),
  );
  app.post('/api/sessions/:id/sync', (c) => c.json({ results: [{ path: 'demo', fetched: true, pulled: true }] }));
  app.post('/api/sessions/:id/rebase', (c) => c.json({ results: [{ path: 'demo', ok: true, parent: 'origin/main' }] }));
  const noLocalApps = (c: { json: (b: unknown, s: 501) => Response }) =>
    c.json({ error: 'Demo mode: opening local apps is simulated — there is no real worktree.' }, 501);
  app.post('/api/sessions/:id/open-editor', (c) => noLocalApps(c));
  app.post('/api/sessions/:id/open-terminal', (c) => noLocalApps(c));
  // No real files behind the demo's terminals: no path in them exists, and none is opened.
  app.post('/api/sessions/:id/terminal-paths/resolve', async (c) => {
    const body: unknown = await c.req.json().catch(() => ({}));
    const asked = body && typeof body === 'object' && 'paths' in body && Array.isArray(body.paths) ? body.paths : [];
    const paths = asked.filter((p): p is string => typeof p === 'string').slice(0, 50);
    return c.json({ results: paths.map((raw) => ({ raw, path: null, kind: 'missing', opens: null })) } satisfies TerminalPathsWire);
  });
  app.post('/api/sessions/:id/terminal-paths/open', (c) => noLocalApps(c));
  app.get('/api/sessions/:id/terminal/health', (c) => c.json({ ok: true }));
  // Its terminals are pretend ones over its own socket: the tab goes through that, as through dirigent web's relay.
  app.post('/api/terminals/:id/ticket', (c) => c.json({ fallback: true } satisfies TerminalTicketWire));
  // Its pretend terminals measure nothing worth keeping: taken and dropped (nothing is written).
  app.post('/api/terminal-perf', (c) => c.body(null, 204));
  app.post('/api/page-errors', (c) => c.body(null, 204));

  // -- side panes --------------------------------------------------------------
  app.get('/api/projects', (c) => c.json(scenario.projects()));

  // The Repos page: a pretend ~/repos, changed in memory by the real rules (demo-repos.ts).
  const repoModel = scenario.repos;
  const repoAnswer = (c: Context, fn: () => void) => {
    try {
      fn();
      broadcast({ event: 'repos-changed', data: { ts: Date.now() } });
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof DemoRepoError) return c.json({ error: err.message, sessions: err.sessions }, err.sessions.length ? 409 : 400);
      throw err;
    }
  };
  const repoBody = async (c: Context) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  app.get('/api/repos', (c) => c.json(repoModel.inventory()));
  app.post('/api/repos', async (c) => {
    const b = await repoBody(c);
    if (typeof b.alias !== 'string' || typeof b.path !== 'string') return c.json({ error: 'expected {alias, path}' }, 400);
    return repoAnswer(c, () => repoModel.enroll(b.alias as string, b.path as string));
  });
  app.delete('/api/repos/:alias', (c) => repoAnswer(c, () => repoModel.remove(c.req.param('alias'), c.req.query('force') === '1')));
  app.post('/api/repos/ignore', async (c) => {
    const b = await repoBody(c);
    if (typeof b.path !== 'string' || typeof b.ignored !== 'boolean') return c.json({ error: 'expected {path, ignored}' }, 400);
    return repoAnswer(c, () => repoModel.ignore(b.path as string, b.ignored as boolean));
  });
  app.post('/api/repos/roots', (c) => c.json({ error: 'Demo mode: the scanned folder is pretend, ~/repos only.' }, 400));
  app.post('/api/groups', async (c) => {
    const b = await repoBody(c);
    const members = Array.isArray(b.members) ? b.members.filter((m): m is string => typeof m === 'string') : null;
    if (typeof b.name !== 'string' || !members) return c.json({ error: 'expected {name, members, creating}' }, 400);
    return repoAnswer(c, () => repoModel.saveGroup(b.name as string, members, b.creating === true));
  });
  app.delete('/api/groups/:name', (c) => repoAnswer(c, () => repoModel.deleteGroup(c.req.param('name'), c.req.query('force') === '1')));
  // Settings: work's and each repo's, a pretend config.json in memory, by the real rules (demo-settings.ts).
  mountDemoSettings(app, (event, data) => broadcast({ event, data }), demoSettings);
  // Updates: the demo is current, with two releases' notes to read.
  const demoNotes: ReleaseNote[] = [
    {
      version: '2.1.0',
      name: 'Dirigent 2.1.0',
      body: '## In review\n\nA pull request waiting on reviewers keeps its session out of the Inbox; it comes back when it is **approved**, conflicts or fails its checks.\n\n- Jira has its own tab again\n- PR pills on the session list\n- `dirigent move` takes your sessions to another computer',
      publishedAt: '2026-10-05T09:00:00Z',
      url: 'https://github.com/moberghr/dirigent/releases/tag/v2.1.0',
    },
    {
      version: '2.0.0',
      name: 'Dirigent 2.0.0',
      body: 'The PTY host: Claudes survive restarts.\n\n- `dirigent attach`\n- the browser dashboard replaces `work dash`',
      publishedAt: '2026-09-20T09:00:00Z',
      url: 'https://github.com/moberghr/dirigent/releases/tag/v2.0.0',
    },
  ];
  let demoSeen = '2.1.0';
  const demoUpdates = (): UpdateWire => ({
    running: '2.1.0',
    install: 'desktop',
    latest: '2.1.0',
    checkedAt: new Date(scenario.clockMs()).toISOString(),
    checkError: null,
    desktop: { appVersion: '2.1.0', state: 'current' },
    available: null,
    whatsNew: demoSeen === '2.1.0' ? null : '2.1.0',
  });
  app.get('/api/usage', (c) => c.json(demoUsage() satisfies UsageWire));
  // Connections: everything connected, and no sign-in to open (demo-connections.ts).
  app.get('/api/connections', (c) => c.json(demoConnections(scenario.clockMs()) satisfies ConnectionsWire));
  app.post('/api/connections/:id/login', (c) => c.json({ error: DEMO_NO_LOGIN }, 409));
  app.delete('/api/connections/:id/login', (c) => c.json({ error: DEMO_NO_LOGIN }, 409));
  // Claude accounts: two made-up logins; a switch just records it (demo-accounts.ts).
  app.get('/api/accounts', (c) => c.json(scenario.accounts.wire(scenario.accountUsers()) satisfies AccountsWire));
  // The Accounts page: add, choose the default, remove (sessions on it refuse it, as the real ones do), and a pretend login terminal.
  app.post('/api/accounts', async (c) => {
    const body = await json(c);
    if (typeof body.name !== 'string' || !body.name) return c.json({ error: 'name is required' }, 400);
    const r = scenario.accounts.add(body.name, typeof body.folder === 'string' ? body.folder : undefined);
    if (!r.ok) return c.json(r.body, r.status);
    scenario.accountsChanged();
    return c.json(r.body);
  });
  app.post('/api/accounts/:name/default', (c) => {
    const r = scenario.accounts.setDefault(c.req.param('name'));
    if (!r.ok) return c.json(r.body, r.status);
    scenario.accountsChanged();
    return c.json({ ok: true });
  });
  app.delete('/api/accounts/:name', (c) => {
    const r = scenario.accounts.remove(c.req.param('name'), c.req.query('force') === '1', scenario.accountUsers());
    if (!r.ok) return c.json(r.body, r.status);
    scenario.accountsChanged();
    return c.json({ ok: true });
  });
  app.post('/api/accounts/:name/login', (c) => {
    const r = scenario.accounts.startLogin(c.req.param('name'));
    return r.ok ? c.json({ ok: true, id: r.id }) : c.json(r.body, r.status);
  });
  app.delete('/api/accounts/:name/login', (c) => {
    scenario.accountsChanged();
    return c.json({ ok: true, installingSkills: false });
  });
  // An account's setup copied to another: made up (the demo's accounts have no folders).
  const demoSetup = (from: string, to: string, done: boolean) => ({
    from,
    to,
    summary: done
      ? `Copied 3 of 3 things from ${from} to ${to}. Restart a session's Claude for it to see them.`
      : `3 things to copy from ${from} to ${to}.`,
    items: [
      { kind: 'file', name: 'CLAUDE.md', does: 'adds' as const, ...(done ? { ok: true } : {}) },
      {
        kind: 'mcp',
        name: 'atlassian',
        does: 'adds' as const,
        note: `needs its own sign-in on ${to}: /mcp → atlassian → Authenticate`,
        ...(done ? { ok: true } : {}),
      },
      {
        kind: 'plugin',
        name: 'typescript-lsp@claude-plugins-official',
        does: 'adds' as const,
        note: 'installed from its marketplace',
        ...(done ? { ok: true } : {}),
      },
    ],
  });
  app.get('/api/accounts/:name/setup', (c) => {
    const from = c.req.query('from') ?? '';
    return from ? c.json(demoSetup(from, c.req.param('name'), false)) : c.json({ error: 'from is required' }, 400);
  });
  app.post('/api/accounts/:name/setup', async (c) => {
    const from = (await json(c)).from;
    return typeof from === 'string' && from
      ? c.json(demoSetup(from, c.req.param('name'), true))
      : c.json({ error: 'from is required' }, 400);
  });
  // Every session to one account: each recorded, as one switch is.
  app.post('/api/accounts/:name/sessions', async (c) => {
    const to = c.req.param('name');
    const from = (await json(c)).from;
    const rows = scenario
      .list()
      .filter((w) => !w.archivedAt && (w.account ?? 'default') !== to && (typeof from !== 'string' || (w.account ?? 'default') === from))
      .map((w) => {
        const r = scenario.switchAccount(w.id, to);
        const label = `${w.target} · ${w.branch}`;
        return r?.ok ? { id: w.id, label, outcome: r.body.outcome } : { id: w.id, label, error: r?.error ?? 'unknown session' };
      });
    if (rows.length > 0 && rows.every((r) => 'error' in r)) return c.json({ error: (rows[0] as { error: string }).error }, 409);
    scenario.accountsChanged();
    return c.json({ ok: true, summary: switchAllSummary(rows, to), sessions: rows });
  });
  app.post('/api/sessions/:id/account', async (c) => {
    const to = (await json(c)).to;
    if (typeof to !== 'string' || !to) return c.json({ error: 'to is required' }, 400);
    const r = scenario.switchAccount(c.req.param('id'), to);
    if (!r) return notFound(c);
    return r.ok ? c.json(r.body) : c.json({ error: r.error }, r.status);
  });
  app.get('/api/updates', (c) => c.json(demoUpdates()));
  app.post('/api/updates/check', (c) => c.json(demoUpdates()));
  app.post('/api/updates/restart', (c) => c.json({ error: 'No downloaded update to restart into.' }, 409));
  app.get('/api/updates/notes', (c) => c.json({ releases: demoNotes, checkError: null }));
  app.post('/api/updates/seen', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { version?: unknown } | null;
    if (typeof b?.version !== 'string') return c.json({ error: 'expected {version}' }, 400);
    demoSeen = b.version;
    return c.json({ ok: true });
  });

  // First run: the demo is set up already (its folders are pretend).
  app.get('/api/setup', (c) =>
    c.json({
      configured: true,
      worktreesRoot: '~/worktrees',
      reposFolder: '~/repos',
      repos: repoModel.projects().singles.length,
      sessions: scenario.list().filter((w) => !w.archivedAt).length,
      suggested: { reposFolder: '~/repos', worktreesRoot: '~/worktrees' },
      tools: [
        { id: 'git', label: 'git', needed: true, ok: true, detail: 'git version 2.47.0' },
        { id: 'claude', label: 'Claude Code', needed: true, ok: true, detail: '2.1.0 (Claude Code)' },
        { id: 'gh', label: 'GitHub CLI', needed: false, ok: true, detail: 'Logged in to github.com' },
        {
          id: 'acli',
          label: 'Atlassian CLI',
          needed: false,
          ok: false,
          detail: 'Optional: install acli to start sessions from your Jira issues.',
        },
      ],
    } satisfies SetupWire),
  );
  app.post('/api/setup', (c) => c.json({ error: 'Demo mode: the folders are pretend.' }, 400));
  app.get('/api/branch-check', (c) => {
    const target = c.req.query('target') ?? '';
    const branch = c.req.query('branch') ?? '';
    if (!target.trim() || !branch.trim()) return c.json({ error: 'target and branch required' }, 400);
    return c.json(scenario.branchCheck(target.trim(), branch.trim()));
  });
  app.get('/api/prompts', (c) => c.json({ prompts: DEFAULT_PROMPTS, configured: false }));
  app.post('/api/assistant/context', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { tab?: unknown; sessionId?: unknown } | null;
    if (!body || typeof body.tab !== 'string') return c.json({ error: 'tab required' }, 400);
    scenario.setAssistantView(`the ${body.tab} tab${typeof body.sessionId === 'string' ? ` (session ${body.sessionId})` : ''}`);
    return c.json({ ok: true });
  });
  app.get('/api/cleanup', (c) => c.json(scenario.cleanup()));
  app.post('/api/cleanup/scan', (c) => c.json(scenario.cleanupScan()));
  app.post('/api/cleanup/apply', async (c) => {
    const body = (await c.req.json().catch(() => null)) as Partial<CleanupApplyRequest> | null;
    if (!Array.isArray(body?.items) || body.items.length === 0) return c.json({ error: 'items required' }, 400);
    return c.json(scenario.cleanupApply(body.items));
  });
  app.get('/api/digest', (c) => {
    const asked = Date.parse(c.req.query('since') ?? '');
    return c.json(scenario.digest(Number.isFinite(asked) ? asked : Date.now() - 24 * 3_600_000));
  });
  // What work would be doing in the background (demo-activity.ts).
  let activityTimer: NodeJS.Timeout | null = null;
  const activity = createDemoActivity(scenario, () => {
    activityTimer ??= setTimeout(() => {
      activityTimer = null;
      broadcast({ event: 'activity-changed', data: { ts: Date.now() } });
    }, 400);
  });
  app.get('/api/activity', (c) => c.json(activity.log.snapshot()));
  app.get('/api/prs', (c) => c.json({ prs: scenario.prs() }));
  app.get('/api/jira', (c) => c.json({ available: true, issues: scenario.jira() }));
  app.get('/api/issues', (c) =>
    c.json({
      sources: [{ id: 'jira', name: 'Jira', available: true }],
      issues: scenario.jira().map((i) => ({ source: 'jira', ...i })),
    } satisfies IssuesWire),
  );

  // The Jira watch, in memory: the switch works; nothing is ever started.
  let jiraWatch: JiraWatchState['settings'] = { enabled: false, since: null };
  const jiraDecisions: JiraDecision[] = [];
  const watchAt = (tail = '') => [`/api/issues/watch${tail}`, `/api/jira/watch${tail}`];
  app.on('GET', watchAt(), (c) =>
    c.json({
      settings: jiraWatch,
      decisions: jiraDecisions,
      targets: [...new Set([...scenario.sessions.values()].map((s) => s.target))],
      lastRunAt: null,
      nextRunAt: null,
    } satisfies JiraWatchState),
  );
  app.on('PUT', watchAt(), async (c) => {
    const body = await json(c);
    if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled (true/false) required' }, 400);
    jiraWatch = { enabled: body.enabled, since: body.enabled ? new Date().toISOString() : null };
    return c.json({ settings: jiraWatch });
  });
  app.on('POST', watchAt('/:key/start'), (c) => c.json({ error: 'the demo starts nothing' }, 400));
  app.on('POST', watchAt('/:key/dismiss'), (c) => {
    const d = jiraDecisions.find((x) => x.key === c.req.param('key'));
    if (!d) return c.json({ error: 'no such issue' }, 404);
    d.action = 'dismissed';
    return c.json({ ok: true });
  });
  app.get('/api/tasks', (c) => c.json({ tasks: scenario.taskList() }));
  app.post('/api/tasks', async (c) => {
    const body = await json(c);
    return typeof body.text === 'string' && body.text.trim()
      ? c.json({ tasks: scenario.addTask(body.text.trim()) })
      : c.json({ error: 'text required' }, 400);
  });
  app.patch('/api/tasks/:id', async (c) => {
    const body = await json(c);
    const patch: { text?: string; done?: boolean } = {};
    if (typeof body.text === 'string') patch.text = body.text;
    if (typeof body.done === 'boolean') patch.done = body.done;
    return c.json({ tasks: scenario.updateTask(Number(c.req.param('id')), patch) });
  });
  app.delete('/api/tasks/:id', (c) => c.json({ tasks: scenario.deleteTask(Number(c.req.param('id'))) }));

  // -- live updates ------------------------------------------------------------
  const listeners = new Set<(e: DemoEvent) => void>();
  function broadcast(e: DemoEvent): void {
    for (const cb of listeners) cb(e);
  }
  const unsubscribe = scenario.subscribe(broadcast);
  app.get('/events', (c) =>
    streamSSE(c, async (stream) => {
      const cb = (e: DemoEvent) => {
        stream.writeSSE({ event: e.event, data: JSON.stringify(e.data) }).catch(() => {
          /* client gone */
        });
      };
      listeners.add(cb);
      await stream.writeSSE({ event: 'connected', data: '' });
      await new Promise<void>((resolve) =>
        stream.onAbort(() => {
          listeners.delete(cb);
          resolve();
        }),
      );
    }),
  );

  app.get('*', (c) => serveSpa(c, opts.webRoot));

  const handle = await launch(app);
  const tick = setInterval(() => scenario.tick(), 500);
  tick.unref?.();

  // -- simulated terminal ------------------------------------------------------
  // Same framing as the real bridge: a replay frame first, binary output,
  // JSON input/resize from the browser.
  const wss = new WebSocketServer({ noServer: true });
  handle.httpServer.on('upgrade', (req, socket, head) => {
    // The tab states its flow, grid and resume point on the address (`?flow=1&cols=…`): taken and ignored, as an older host does.
    const m = (req.url ?? '').match(/^\/ws\/sessions\/([^/?]+)\/terminal(?:\?.*)?$/);
    const reason = refuseReason({ method: 'GET', upgrade: true, host: req.headers.host, origin: req.headers.origin }, handle.port);
    if (!m || reason) {
      socket.destroy();
      return;
    }
    const id = decodeURIComponent(m[1]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.send(JSON.stringify({ type: 'replay', data: scenario.screen(id), cols: 120, rows: 32 }));
      const off = scenario.onTerminal(id, (data) => {
        try {
          ws.send(Buffer.from(data), { binary: true });
        } catch {
          /* closed */
        }
      });
      let line = '';
      ws.on('message', (raw) => {
        let msg: { type?: string; data?: string };
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (msg.type !== 'input' || typeof msg.data !== 'string') return;
        for (const ch of msg.data) {
          if (ch === '\r') {
            scenario.input(id, line);
            line = '';
          } else if (ch === '\x7f') {
            if (line) {
              line = line.slice(0, -1);
              ws.send(Buffer.from('\b \b'), { binary: true });
            }
          } else if (ch >= ' ') {
            line += ch;
            ws.send(Buffer.from(ch), { binary: true });
          }
        }
      });
      ws.on('close', off);
    });
  });

  return {
    ...handle,
    scenario,
    async stop() {
      clearInterval(tick);
      activity.stop();
      unsubscribe();
      wss.close();
      await handle.stop();
    },
  };
}
