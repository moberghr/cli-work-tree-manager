import { lastSkillsRefresh, noteSkillsRefresh, skillsDue, skillsKey } from '../core/agents/skills-refresh.js';
import { agentOf } from '../core/agents/index.js';
import { createStartupQuestions } from '../core/status/startup-question.js';
import type { SessionLocalReviewWire, SessionPlanWire } from '../core/api-types.js';
import fs from 'node:fs';
import { mountSessionControlRoutes } from './routes/session-control-routes.js';
import { defaultRunner } from '../core/pr/ship.js';
import type { NotifyEvent } from '../core/api-types.js';
import { sessionStacks } from '../core/stacks/stack-sessions.js';
import { retargetChildrenOf, syncStacksAfterTurn } from '../core/stacks/stack-sync.js';
import { logSwallowed } from '../core/platform/best-effort.js';
import { shownState } from '../core/status/turn-activity.js';
import { BehindCache } from '../core/stacks/behind-main.js';
import { createSessionBranches } from '../core/stacks/branch-facts.js';
import { allSessionBranches } from '../core/sessions/session-branches.js';
import { mountUpdateRoutes } from './routes/update-routes.js';
import { mountCatchUpRoutes } from './routes/catch-up-routes.js';
import { askCatchUp, catchUpFacts } from '../core/conversations/catch-up-deps.js';
import { catchUp } from '../core/conversations/catch-up.js';
import { mountForkRoutes } from './routes/fork-routes.js';
import { mountSessionRepoRoutes, scopeReleaser } from './routes/session-repo-routes.js';
import { noteThroughComments, noteThroughCommentsDelivered } from './session-note.js';
import { addRepoInChild } from '../core/worktree/add-repo-child.js';
import { defaultForkDeps } from '../core/sessions/fork-deps.js';
import { createInChild, keyedQueue, oneAtATime, type CreateWorktree, runWorkChild, childText } from '../core/worktree/setup-child.js';
import { interruptedSetups, onSetupEnded, stopSetup } from '../core/worktree/repo-scripts.js';
import { startAgentsAfterSetup } from '../core/sessions/session-start.js';
import { removeWorktreeInChild } from '../core/worktree/remove-child.js';
import { allSnoozes } from '../core/rail/snooze-store.js';
import { sessionsWithNotes } from '../core/rail/session-notes.js';
import { mountNoteRoutes } from './routes/note-routes.js';
import { mountSessionProcessRoutes } from './routes/session-process-routes.js';
import { mountSessionReviewRoutes } from './routes/session-review-routes.js';
import { changedFiles } from '../core/plan/plan-result.js';
import { failInterruptedCritics, mountSessionPlanRoutes } from './routes/session-plan-routes.js';
import { mountSessionShowRoutes } from './routes/session-show-routes.js';
import { localSignature, prepareLocalReview } from '../core/review/local-review.js';
import { dropLocalReview, readLocalReview, saveLocalReview } from '../core/review/local-review-store.js';
import { LOCAL_TREE_TIMEOUT_MS, localTreeRun, SEVERAL_REPOS_LINE } from '../core/review/local-review-tree.js';
import { reviewFocus } from '../core/review/review-focus.js';
import { internalReadOnly, runInternal, runInternalReadOnly } from '../core/diff/checkpoint-summary.js';
import { rulesWith } from '../core/review/change-kinds.js';
import { listProcessUsage } from '../core/platform/process-usage.js';
import { leftoverSummary, sweepLeftovers } from '../core/sessions/leftover-sweep.js';

/** How often dirigent web looks for processes sessions left running. */
const LEFTOVERS_EVERY_MS = 60 * 60_000;
import { killTreeAsync } from '../core/platform/process.js';
import { mountCodeRoutes } from './routes/code-routes.js';
import { mountTerminalPathRoutes } from './routes/terminal-path-routes.js';
import { mountDiffSeenRoutes } from './routes/diff-seen-routes.js';
import { mountDiffPageRoutes } from './routes/diff-page-routes.js';
import { mountSetupRoutes } from './routes/setup-routes.js';
import { mountTourRoutes } from './routes/tour-routes.js';
import { mountAppUpdateRoutes } from './routes/app-update-routes.js';
import { wireUsage } from './routes/usage-routes.js';
import { anyOwnStatusLine, buildUsage, realUsageDeps, refreshUsage } from '../core/usage/usage-source.js';
import { createUpdates, desktopUpdatePath, lookForUpdates } from '../core/updates/update-source.js';
import { mountRepoRoutes } from './routes/repo-routes.js';
import { mountSettingsRoutes } from './routes/settings-routes.js';
import { configSettings } from '../core/settings/settings-admin.js';
import { withOwnStatusLine } from '../core/settings/settings-source.js';
import { mountTimelineRoutes } from './routes/timeline-routes.js';
import { allBlocks, blockedPrState, blockerDone, blockKey, sweepBlocks, unblockedPrompt } from '../core/rail/session-blocks.js';
import { mountBlockRoutes } from './routes/block-routes.js';
import { mountJiraWatchRoutes } from './routes/jira-watch-routes.js';
import { describeStall, watchLoop } from './loop-watch.js';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { computeDiff } from '../core/diff/diff-pipeline.js';
import { resolveRepoDiff } from '../core/diff/diff-scope.js';
import { loadHistory, takeSwitchFollowUp, type WorktreeSession } from '../core/sessions/history.js';
import { disposeAllWatchers, disposeSessionWatcher, findSession, subscribeSession } from '../core/sessions/web-state.js';
import { createFsWatcher } from '../core/platform/fs-watcher.js';
import { mountSessionCommentRoutes, watchWaitingNotes } from './routes/session-comment-routes.js';
import { mountPanesRoutes } from './routes/panes-routes.js';
import { mountWorktreeRoutes } from './routes/worktree-routes.js';
import { mountScopeRoutes } from './routes/scope-routes.js';
import { debugLog } from '../core/platform/logger.js';
import { mountTerminalRoutes } from './routes/terminal-routes.js';
import { mountPageErrorRoutes } from './routes/page-error-routes.js';
import { mountStatusRoutes } from './routes/status-routes.js';
import { mountShipRoutes } from './routes/ship-routes.js';
import { mountSessionOrderRoutes } from './routes/session-order-routes.js';
import { mountRailRoutes } from './routes/rail-routes.js';
import { onArchived } from '../core/archive/session-archive.js';
import { isRestoring, onArchivingChange } from '../core/archive/archiving.js';
import { defaultArchiveDeps, archiveMergedSession } from '../core/archive/session-archive-deps.js';
import { agentsBySession, summarizeAgents } from '../core/sessions/live-agents.js';
import { allParents } from '../core/sessions/session-children.js';
import { liveAgents, activityRoots, knownAgents } from '../core/agents/index.js';
import { branchCheckedOut, shadowedSessions } from '../core/worktree/shared-folders.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { DiffStatCache, wantsDiffStat } from '../core/diff/diff-stat.js';
import { findOverlaps } from '../core/diff/overlap.js';
import { buildStamp } from '../core/platform/build-stamp.js';
import { afterArchive } from '../core/archive/after-archive.js';
import { devPresence } from './presence.js';
import { readWebUrl } from '../core/platform/web-discovery.js';
import { VERSION } from '../version.js';
import { createArchivedRows, prStageWire, reviewThreadsOf, sessionWire, withRestoring } from '../core/sessions/session-wire.js';
import { createStageTracker, prStageOf, stageRepos } from '../core/pr/pr-stage.js';
import { stageInputOf } from '../core/pr/branch-work.js';
import { createSeenStores } from '../core/pr/pr-watch-store.js';
import { createDigestSource } from '../core/conversations/digest-source.js';
import { report } from '../core/platform/report.js';
import { mountCleanupRoutes } from './routes/cleanup-routes.js';
import { mountAssistantRoutes } from './routes/assistant-routes.js';
import type { ActivityWire, DigestResponse, SessionWire } from '../core/api-types.js';
import { createActivityLog } from '../core/platform/activity.js';
import { recentProcessTable } from '../core/platform/process.js';
import { throttleTrailing } from '../core/platform/throttle.js';
import { mountPrReplyRoutes, openThreadsOfCi } from './routes/pr-reply-routes.js';
import { applyArchiveRetention } from '../core/archive/archive-retention.js';
import { defaultTimeDeps } from '../core/time/time-deps.js';
import { createTimeKeeper, TIME_EVERY_MS } from '../core/time/time-keeper.js';
import { mountTimeRoutes } from './routes/time-routes.js';
import { mountReviewRoutes } from './routes/review-routes.js';
import { realFixIo, realReviewQueue, realReviewRouteIo } from '../core/review/review-deps.js';
import { startReviewSweeps } from '../core/review/review-keeper.js';
import { tidyLeftOverSubmits } from '../core/review/review-submit-flow.js';
import { compressQuietCopies, syncConversation, syncConversations } from '../core/conversations/conversation-store.js';
import { draftCounts } from '../core/pr/pr-replies.js';
import { bestEffort, swallow } from '../core/platform/best-effort.js';
import { sessionHistoryWire } from '../core/diff/session-history-wire.js';
import { mountRevertRoutes } from './routes/revert-routes.js';
import { mountDevRoutes } from './routes/dev-routes.js';
import { mountScriptRoutes } from './routes/script-routes.js';
import { mountCiRoutes } from './routes/ci-routes.js';
import { sweepOldDiffArtifacts } from '../core/diff/diffs-sweep.js';
import { sweepPastedImages } from '../core/sessions/pasted-images.js';
import { revision } from '../core/platform/db.js';
import { disposeAllScopes, findScope, listScopes, scopesToSweep, suppressScopeWatch } from '../core/diff/scope-manager.js';
import { computeSessionRange } from '../core/diff/session-history.js';
import { parsePoint } from '../core/diff/diff-points.js';
import { clearCheckpoints } from '../core/diff/checkpoint.js';
import { attachTerminalWs, defaultElsewhere } from './terminal-ws.js';
import {
  detachPtyPool,
  ensurePty,
  disposePty,
  getWorkBin,
  hostBeat,
  initPtyPool,
  listHostPtys,
  outputStatus,
  peekPty,
  ptyPids,
  ptyLastOutputMs,
  ptyTerminals,
  readPtyScreen,
  ptyPid,
  restartPty,
  terminalTicketUrl,
} from '../core/pty/pty-pool.js';
import {
  autoRestartIds,
  busyForRestart,
  createRestarter,
  installedAtCache,
  QUEUE_RECHECK_MS,
  restartNotesSummary,
} from '../core/pty/agent-restart.js';
import { mountAgentRestartRoutes } from './routes/agent-restart-routes.js';
import { mountAccountRoutes } from './routes/account-routes.js';
import { defaultAccountLogins } from '../core/sessions/account-login-deps.js';
import {
  accountSwitchNote,
  createAccountSwitcher,
  nextStartFollowUp,
  failedTurnWords,
  followUpNotes,
  interruptedBySwitch,
  restartedReady,
} from '../core/sessions/account-switch.js';
import {
  defaultAccountSwitchDeps,
  defaultOwnerAnswers,
  grantOwnerAnswer,
  ownerQuestionShows,
} from '../core/sessions/account-switch-deps.js';
import { followSwitch, OWNER_NOT_SHOWN } from '../core/sessions/account-switch-owner.js';
import { createAccountSwitchLink } from '../core/sessions/account-switch-link.js';
import { hostHealth, type HostHealth } from '../core/pty/host-health.js';
import { restartHost } from '../core/pty/host-control.js';
import { outcomeFromWire } from '../core/comments/note-delivery.js';
import { carriedOnNote, takeCarriedOn } from '../core/pty/restart-carry-on.js';
import { mountPtyHostRoutes } from './routes/pty-host-routes.js';
import { DEFAULT_SLEEP_AFTER_MINUTES, sleepAfterMs, sleepCandidates, sleepPlan } from '../core/pty/idle-sleep.js';
import { sleepChecks } from '../core/pty/sleep-checks.js';
import { loadConfig } from '../core/platform/config.js';
import { markAgentStopped, readStatus } from '../core/status/session-status.js';
import { resolveWebRoot } from '../core/platform/web-static.js';
import { serveSpa } from './spa-handler.js';
import { launch, type DiffServerHandle, type SseEvent } from './diff-server.js';
import type { ParsedFile } from '../core/diff/diff-parse.js';

export type WebServerHandle = DiffServerHandle;

export interface RepoData {
  name: string;
  root: string;
  files: ParsedFile[];
  /** Per-repo resolved parent for branch-mode diffs. `HEAD` for uncommitted. */
  resolvedBase: string;
}

export type DiffBase = 'uncommitted' | 'branch';

interface SessionDiffResult {
  repos: RepoData[];
  /** Primary repo's resolved parent — used for the single-line "vs X"
   *  badge. For groups this is `paths[0]`'s parent. */
  resolvedBase: string;
}

/**
 * Compute the diff for a session under one of two scopes:
 *   - 'uncommitted' — `git diff HEAD` (default). Just the working-tree
 *     deltas — what's not committed yet.
 *   - 'branch' — everything since this worktree was forked. Uses the
 *     session's recorded `baseBranch` when known, falls back to
 *     auto-detection against main/master/dev/develop.
 *
 * Per-repo `resolvedBase` is included on each entry so the UI can label
 * per-repo if it wants to (groups may have different parents per repo).
 */
/** How often agents' screens are looked at for a question before their first turn (each only when it printed since). */
const STARTUP_QUESTION_EVERY_MS = 5000;
/** The questions agents are stopped at before their first turn (startup-question.ts). */
const startupQuestions = createStartupQuestions({
  screen: (id) => readPtyScreen(id),
  question: (id, screen) => agentOf(findSession(id)).input.startupQuestion?.(screen) ?? null,
});

/** Where a session's own review stands, for its row: the review routes' (mounted after the sessions list is first built). */
let localReviewRow: (sessionId: string) => SessionLocalReviewWire | null = () => null;
/** Where a session's plan stands, for its row: the plan routes' (mounted after the sessions list is first built). */
let planRow: (sessionId: string) => SessionPlanWire | null = () => null;
/** How long the plan's critic may read in the session's folder before it is given up. */
const PLAN_CRITIC_TIMEOUT_MS = 240_000;

function computeSessionDiff(s: WorktreeSession, base: DiffBase): SessionDiffResult {
  const resolved = s.paths.map((p) => resolveRepoDiff(p, base, s.baseBranches?.[p] ?? s.baseBranch));
  const repos = s.paths.map((p, i) => ({
    name: path.basename(p),
    root: p,
    resolvedBase: resolved[i].resolvedBase,
    files: computeDiff({ root: p, diffArg: resolved[i].diffArg }),
  }));
  return { repos, resolvedBase: resolved[0]?.resolvedBase ?? 'HEAD' };
}

export interface WebServerOptions {
  /** `POST /api/shutdown` calls this (the command's own shutdown). */
  onShutdownRequest?: () => void;
  /** When true, skip features that are only useful for the full
   *  dashboard view (Claude transcript activity watcher, etc.). Used
   *  when `wd` auto-starts dirigent web on demand: the user opened a diff,
   *  not the dashboard, so paying for activity tracking + Claude hooks
   *  is wasted setup. Defaults to false (full dashboard).
   *
   *  Lean mode keeps:
   *    - the SPA + diff/scope routes (the reason wd needs the server)
   *    - the state.db change poll (sessions + tasks, cheap)
   *    - the broadcast / SSE infra
   *  Lean mode skips:
   *    - chokidar watcher over `~/.claude/projects` (activity feed)
   *    - the 10s decay tick (sessions-changed re-broadcast)
   *  Claude-hooks installation is gated separately in `dirigent web`'s
   *  command handler — it's not in `startWebServer`. */
  lean?: boolean;
  /** The dev server (`dirigent web --dev`): a checkout's build next to the
   *  installed work, on the same data. Everything that shows live state
   *  runs (activity watcher, decay tick, PTY host heartbeat, a look-only PR
   *  watch); nothing that acts does — no idle sleep, archive upkeep,
   *  conversation sync, Jira watch, block sweep, stack sync or update
   *  lookups: the real dirigent web does those, and they must not run twice. */
  dev?: boolean;
}

export async function startWebServer(opts: WebServerOptions = {}): Promise<WebServerHandle> {
  const { lean = false, dev = false } = opts;
  // Background jobs that act: the real, full dirigent web's alone.
  const jobs = !lean && !dev;
  const webRoot = resolveWebRoot();
  if (!webRoot) {
    throw new Error('Could not find dist/web/. Run `npm run build:web` (or `npm run build`) first.');
  }

  const sseListeners = new Set<(e: SseEvent) => void>();
  // /api/sessions is rebuilt from disk for EVERY session in history (365
  // on a real machine: ~60–150 ms of fs work), and every hook, diff-stat
  // change and decay tick triggers a refetch from each open tab. Cache the
  // built list; any broadcast means something changed, so it drops the
  // cache, and a short TTL covers time-based changes (activity decay).
  // One per answer: the live sessions (the default), or with the archived too (?archived=1).
  let sessionsCache: { at: number; body: unknown } | null = null;
  let allSessionsCache: { at: number; body: unknown } | null = null;
  const SESSIONS_TTL_MS = 5_000;
  // `sessions-changed` makes every window refetch the whole list, and it
  // fires on every transcript write anywhere: at most one per
  // SESSIONS_EVENT_MS reaches the windows (the first at once, the last of
  // a burst at the end), so ten working Claudes don't mean a rebuild every
  // 250 ms per window. The cache is dropped right away either way.
  const SESSIONS_EVENT_MS = 750;
  const emit = (event: string, data: unknown) => {
    for (const cb of sseListeners) cb({ event, data });
  };
  const sessionsChanged = throttleTrailing(() => emit('sessions-changed', { ts: Date.now() }), SESSIONS_EVENT_MS);
  const broadcast = (event: string, data: unknown) => {
    sessionsCache = null;
    allSessionsCache = null;
    if (event === 'sessions-changed') sessionsChanged();
    else emit(event, data);
  };

  // What work does in the background, and what it decided (activity.ts):
  // the Activity panel. Its changes don't touch sessions, so they skip the
  // sessions cache, and come at most every 400 ms (a sweep notes a lot).
  let activityTimer: NodeJS.Timeout | null = null;
  const activity = createActivityLog({
    onChange: () => {
      activityTimer ??= setTimeout(() => {
        activityTimer = null;
        for (const cb of sseListeners) cb({ event: 'activity-changed', data: { ts: Date.now() } });
      }, 400);
    },
  });

  // Worktrees created or removed by other terminals, and `dirigent todo` edits,
  // show up live: every write bumps a change counter in state.db (db.ts
  // triggers), and polling two counters once a second is cheaper than the
  // file watches it replaces.
  const revs = () => ({ sessions: revision('sessions'), tasks: revision('tasks'), rail: revision('rail') });
  let seenRev = revs();
  const revPoll = setInterval(() => {
    const now = bestEffort('poll state.db revisions', revs, seenRev) ?? seenRev;
    if (now.sessions !== seenRev.sessions) broadcast('sessions-changed', { ts: Date.now() });
    if (now.tasks !== seenRev.tasks) broadcast('tasks-changed', { ts: Date.now() });
    // Pins and sections changed by another process (`dirigent pin`, `dirigent section`).
    if (now.rail !== seenRev.rail) broadcast('rail-changed', { ts: Date.now() });
    seenRev = now;
  }, 1000);
  revPoll.unref?.();

  // Watch every agent's activity folders (its conversations, its process
  // state: agents/ `activityRoots`) so the dashboard sees external terminals
  // coming alive. An agent writes constantly while it's thinking; the watcher
  // debounces to 250 ms so we don't spam the sidebar 100×/s mid-turn. The
  // same broadcast also covers our own PTYs writing there.
  let activityWatcher: { stop(): void } | null = null;
  if (!lean) {
    try {
      const roots = activityRoots().filter((r) => fs.existsSync(r));
      if (roots.length > 0) {
        activityWatcher = createFsWatcher({
          roots,
          debounceMs: 250,
          onChange: () => broadcast('sessions-changed', { ts: Date.now() }),
        });
      }
    } catch {
      /* watcher startup is best-effort */
    }
  }

  // Decay tick: even when nothing writes, sessions transition active → open
  // → stale purely by elapsed time. Re-broadcast every 10 s so the badges
  // catch up. Cheap — the client just refetches /api/sessions. Skipped
  // in lean mode (no dashboard consumer).
  const decayTick = lean ? null : setInterval(() => broadcast('sessions-changed', { ts: Date.now() }), 10_000);

  // Old `wd --static` pages and dead daemon logs pile up in ~/.work/diffs
  // (16 MB on one machine). Sweep them off the startup path.
  const sweepTimer = setTimeout(() => {
    bestEffort('sweep old diff artifacts', () => sweepOldDiffArtifacts(), null);
    // Images pasted into New worktree that no session took (a dialog closed, a start that failed).
    bestEffort('sweep pasted images', () => sweepPastedImages(), null);
  }, 5_000);
  sweepTimer.unref?.();

  const app = new Hono();

  // A blocked event loop holds back everything — the status a hook just
  // recorded included. Say when it happens, and what ran (loop-watch.ts).
  const loop = watchLoop({
    onStall: (st) => {
      report('warn', `[server] ${describeStall(st)}`);
      if (!lean) activity.start('server', 'Server responsiveness').done(describeStall(st));
    },
  });
  app.use(async (c, next) => {
    const t0 = performance.now();
    await next();
    if (!(c.res.headers.get('content-type') ?? '').includes('text/event-stream'))
      loop.request(`${c.req.method} ${c.req.path}`, performance.now() - t0);
  });

  // pid lets `dirigent web --stop` confirm it's killing THIS server, not a
  // process that reused a stale web.pid (core/web-discovery.ts).
  // `version`: the desktop app replaces a dirigent web that isn't its own version (desktop/src-tauri/src/main.rs).
  app.get('/api/context', (c) =>
    c.json({ mode: 'dashboard', pid: process.pid, lean, build: buildStamp(), version: VERSION, ...(dev ? { dev: true } : {}) }),
  );
  app.get('/api/activity', (c) => c.json(activity.snapshot() satisfies ActivityWire));

  // Graceful stop, for `dirigent web --stop`: on Windows killing the process is
  // TerminateProcess, which skips the shutdown path (Claude hooks stay in
  // ~/.claude/settings.json, checkpoint refs aren't swept). Mutating, so the
  // origin guard keeps web pages out; the CLI sends no Origin.
  app.post('/api/shutdown', (c) => {
    if (!opts.onShutdownRequest) return c.json({ error: 'shutdown not available' }, 501);
    setTimeout(() => opts.onShutdownRequest?.(), 50); // answer first
    return c.json({ ok: true, pid: process.pid });
  });

  // `+N −M` per row, computed in the background (never inline) and
  // broadcast once when values change — see diff-stat.ts.
  let diffStatBroadcast: NodeJS.Timeout | null = null;
  // Behind main, per session: slow refresh (main moves slowly), a broadcast when it changes.
  // Making a worktree runs git synchronously: in a child `dirigent tree --setup-only`,
  // so a slow fetch doesn't hold up every request (setup-child.ts).
  // One creation (or add of a repo to a session) at a time per project or repo: they fetch and add worktrees in the same repos.
  const worktreeQueue = keyedQueue();
  const makeWorktree: CreateWorktree = oneAtATime(
    (req, config, onOutput) => createInChild(getWorkBin())(req, config, onOutput),
    worktreeQueue,
  );
  const behindCache = new BehindCache({ onChange: () => broadcast('sessions-changed', { ts: Date.now() }) });
  // Every branch a session worked on, with what each holds: looked at in the background (branch-facts.ts).
  const sessionBranches = createSessionBranches({ onChange: () => broadcast('sessions-changed', { ts: Date.now() }) });
  const diffStats = new DiffStatCache({
    onChange: () => {
      if (diffStatBroadcast) return;
      diffStatBroadcast = setTimeout(() => {
        diffStatBroadcast = null;
        broadcast('sessions-changed', { ts: Date.now() });
      }, 500);
    },
  });
  const repoNames = (s: WorktreeSession) => (s.isGroup ? s.paths.map((p) => path.basename(p)) : [s.target]);
  const diffStatFor = (id: string, s: WorktreeSession, hasStatus: boolean) =>
    wantsDiffStat(s, hasStatus) ? diffStats.get(id, s.paths, repoNames(s)) : null;

  // Archived sessions' rows don't change: kept between builds (createArchivedRows).
  const archivedRow = createArchivedRows();
  // GET /api/sessions: the live sessions; ?archived=1 adds the archived ones (the
  // Sessions table's "Show archived", the switcher, a link to one). Most views
  // never show them, and they were most of the list.
  app.get('/api/sessions', (c) => {
    const withArchived = c.req.query('archived') === '1';
    const cached = withArchived ? allSessionsCache : sessionsCache;
    if (cached && Date.now() - cached.at <= SESSIONS_TTL_MS) return c.json(cached.body);
    {
      const history = loadHistory();
      // Old entries sharing a folder with the branch checked out there get
      // none of that folder's activity; every running Claude (your terminal
      // tabs included) goes to the entry that owns its folder.
      const shadow = shadowedSessions(history, branchCheckedOut);
      // A process table refreshed in the background: listing every process
      // synchronously (tasklist) on each build blocked the server.
      const table = recentProcessTable(5_000) ?? undefined;
      const running = agentsBySession(
        liveAgents(table),
        history.filter((s) => !shadow.has(sessionIdFor(s))),
      );
      const appPids = new Set(ptyPids());
      const claudesFor = (id: string) => summarizeAgents(running.get(id) ?? [], appPids);
      const drafts = draftCounts();
      const snoozes = allSnoozes();
      const noted = sessionsWithNotes();
      // Who started whom (session-children.ts): one read for the whole list; the rail nests a child under it.
      const parents = bestEffort('read who started which session', () => allParents(), new Map()) ?? new Map();
      const blocks = allBlocks();
      const branchRecords = allSessionBranches();
      const live = new Set(history.filter((x) => !x.archivedAt).map((x) => sessionIdFor(x)));
      // Stacked sessions (stack.ts): behind and Update measure against the parent.
      const stacks = sessionStacks(history, loadConfig());
      const sessions = history
        // One being restored is listed with the live ones at once (Restoring), before it's back.
        .filter((s) => withArchived || !s.archivedAt || isRestoring(sessionIdFor(s)))
        .map((s) =>
          withRestoring(
            archivedRow(s, { hasNote: noted.has(sessionIdFor(s)) }, () =>
              sessionWire(s, {
                diffStatFor,
                claudesFor,
                // Its own review: being prepared, or finished and waiting for you (the Inbox, its Review tab's mark).
                localReviewFor: (id) => localReviewRow(id),
                // Its plan: to review, changes asked or approved (the Inbox, its Plan tab's mark).
                planFor: (id) => planRow(id),
                liveKnown: !!table && table.size > 0,
                snoozeFor: (id) => snoozes.get(id) ?? null,
                behindFor: (id, s, lastActivity) =>
                  wantsDiffStat(s, false, Date.now(), lastActivity) ? behindCache.get(id, s.paths, stacks.parentOf.get(id)?.branch) : null,
                stackFor: (id) => {
                  const p = stacks.parentOf.get(id);
                  const m = stacks.mergedParentOf.get(id);
                  return {
                    parent: p ? { id: p.id, branch: p.branch, ...(p.title ? { title: p.title } : {}) } : null,
                    children: stacks.children.get(id) ?? 0,
                    merged: m ? { id: m.id, branch: m.branch } : null,
                  };
                },
                hostedLive: (id) => peekPty(id),
                outputStatusFor: (id) => outputStatus(id),
                startupQuestionFor: (id) => startupQuestions.for(id),
                shadowed: (id) => shadow.has(id),
                reviewThreadsFor: (id) => reviewThreadsOf(prWatch.state(id)),
                prStageFor: (id) => prStageWire(prWatch.state(id), (k) => stageSeen(id).has(k)),
                branchesFor: (id, s) => sessionBranches.wire(s, branchRecords.get(id), prWatch.state(id)),
                replyDraftsFor: (id) => drafts.get(id) ?? 0,
                hasNote: (id) => noted.has(id),
                startedByFor: (id) => parents.get(id)?.parentId ?? null,
                blockedByFor: (id) =>
                  (blocks.get(id)?.by ?? [])
                    .filter((b) => !blockerDone(b, (x) => !live.has(x)))
                    .map((b) => ({
                      key: blockKey(b),
                      kind: b.kind,
                      label: b.label,
                      ...(b.kind === 'session' ? { sessionId: b.id } : { url: b.url, ...(b.state ? { state: b.state } : {}) }),
                    })),
              }),
            ),
          ),
        );
      // Sessions changing the same files — from the same background cache
      // as the stats, so this costs no git of its own.
      const overlaps = findOverlaps(
        sessions
          .filter((w) => w.diffStat !== null && !w.archivedAt)
          .map((w) => ({ id: w.id, target: w.target, branch: w.branch, touched: diffStats.touched(w.id) })),
      );
      for (const w of sessions) {
        const o = overlaps.get(w.id);
        if (o) w.overlaps = o;
      }
      const built = { at: Date.now(), body: { sessions } };
      if (withArchived) allSessionsCache = built;
      else sessionsCache = built;
      return c.json(built.body);
    }
  });

  // A session's checkpoint history lives in its diff SCOPE (the machinery
  // `wd` uses: one step per Claude instruction, taken by the Stop hook). The
  // dashboard addresses sessions, so these routes make sure the session's
  // scope exists — the manifest on disk survives restarts, the in-memory
  // registration doesn't — and hide scopes from the SPA.
  let scopeApi: ReturnType<typeof mountScopeRoutes> | null = null;
  // A session's other recent branches, for its commit list (session-history.ts).
  const sessionScope = (session: WorktreeSession) =>
    bestEffort(
      `checkpoint scope for ${session.target}:${session.branch}`,
      () => scopeApi?.sessionScope(session.paths, `${session.target} · ${session.branch}`) ?? null,
      null,
    ) ?? null;

  // GETs change nothing (§1.5 — a page on another site can make the browser
  // open one). The turns are read from the manifest on disk by hash, so
  // they're there right after a dirigent web restart too; the scope that
  // records them is created by the status hook (a POST), not here.
  app.get('/api/sessions/:id/checkpoints', async (c) => {
    const session = findSession(c.req.param('id'));
    if (!session) return c.json({ error: 'unknown session' }, 404);
    return c.json(await sessionHistoryWire(session));
  });

  app.get('/api/sessions/:id/diff', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    // A range between two points (diff-points.ts): checkpoints, commits, HEAD, the working
    // tree — a turn, a commit, "since you looked", or any span of them.
    const fromRaw = c.req.query('from');
    const toRaw = c.req.query('to');
    if (fromRaw !== undefined && toRaw !== undefined) {
      const from = parsePoint(fromRaw);
      const to = parsePoint(toRaw);
      if (!from || !to) return c.json({ error: 'from and to must each be cp:<id>, c:<repo>:<sha>, p:<repo>:<sha>, head or working' }, 400);
      try {
        const range = computeSessionRange(session, from, to);
        if ('error' in range) return c.json(range, 400);
        // Our own git (the working tree's temp index) must not read as a change: see suppressScopeWatch.
        const scope = findScope(session.paths);
        if (scope) suppressScopeWatch(scope.hash, 800);
        return c.json({ sessionId: id, base: 'range', resolvedBase: fromRaw, from: fromRaw, to: toRaw, repos: range.repos });
      } catch (err) {
        return c.json({ error: (err as Error).message }, 500);
      }
    }
    const baseParam = c.req.query('base') ?? 'uncommitted';
    const base: DiffBase = baseParam === 'branch' ? 'branch' : 'uncommitted';
    try {
      const { repos, resolvedBase } = computeSessionDiff(session, base);
      return c.json({ sessionId: id, base, resolvedBase, repos });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  // Per-session comments (file-backed). Emits comments-changed via broadcast.
  // Scope pages list a session's comments too, so a change here reaches their streams (scopeApi is mounted later).
  mountSessionCommentRoutes(app, {
    broadcast,
    notifyScope: (data) => scopeApi?.emitCommentsChanged(data),
    // A note held long with its prompt not found on screen (a Claude Code screen Dirigent no longer reads?): said there.
    warnHeld: (id, text) => {
      const s = findSession(id);
      const run = activity.start('notes', 'A note waiting for its prompt');
      run.note(`${s ? `${s.target} ${s.branch}` : id}: ${text}`, { level: 'warn', sessionId: s ? id : undefined });
      run.fail(text);
    },
  });

  // Driving a session from outside its terminal: send, start, stop, its screen (`dirigent send` …).
  mountSessionControlRoutes(app, { broadcast });

  // Revert an uncommitted file/hunk and tell Claude (posts via the comment
  // route above, so it's delivered like any review note).
  mountRevertRoutes(app, { uncommitted: (s) => computeSessionDiff(s, 'uncommitted').repos });

  // Per-worktree dev server + preview on its $PORT.
  mountDevRoutes(app, { broadcast });

  // A session's setup script: its run, log, Run again and Stop.
  mountScriptRoutes(app, { broadcast });

  // PR watch: CI state for the header strip; auto-archive once merged and
  // tell a session's Claude when its CI fails. Polls gh, so full mode only.
  // A session's unresolved review threads colour it in every list, so a
  // change in that count is a sessions change too.
  // So is its PR's stage (pr-stage.ts): a change shows, and one that wants you
  // (ready to merge, a conflict, failing checks) is told, like a finished turn.
  const threadsShown = new Map<string, number>();
  const stageNewsFor = createStageTracker();
  const stageSeen = createSeenStores();
  const prWatch = mountCiRoutes(app, {
    lookOnly: dev,
    broadcast: (event, data) => {
      broadcast(event, data);
      const id = event === 'ci-changed' ? (data as { sessionId?: string }).sessionId : undefined;
      if (!id) return;
      const n = reviewThreadsOf(prWatch.state(id));
      const threadsMoved = n !== (threadsShown.get(id) ?? 0);
      threadsShown.set(id, n);
      const stage = prStageOf(stageRepos(stageInputOf(prWatch.state(id))));
      const news = stageNewsFor(id, stage);
      if (threadsMoved || news !== 'none') broadcast('sessions-changed', { ts: Date.now() });
      // The real dirigent web notifies; the dev server would say it twice.
      if (news === 'notify' && stage && !dev) {
        const s = findSession(id);
        const name = s ? `${s.target} · ${s.branch}` : id;
        const event = { sessionId: id, kind: 'pr', title: `${stage.text} — ${name}` } satisfies NotifyEvent;
        if (statusNotify) statusNotify.notify(event, name);
        else broadcast('notify', event);
      }
    },
    activity,
    // The PR merged: nothing waiting in it holds it up — the archive keeps it.
    archive: (id) =>
      archiveMergedSession(id, defaultArchiveDeps({ release: releaseSession, removeWorktree: removeWorktreeInChild(getWorkBin) }), () =>
        broadcast('sessions-changed', { ts: Date.now() }),
      ),
  });
  // The dev server looks less often: it shares GitHub's API limit with the real one.
  const stopPrWatch = lean ? null : prWatch.start(dev ? 10 * 60_000 : 180_000);

  // Idle Claudes nobody is looking at go to sleep (idle-sleep.ts): they stop
  // holding memory, and opening the session resumes the conversation.
  const SLEEP_EVERY_MS = 5 * 60_000;
  const sleepSchedule = !jobs ? null : activity.schedule('idle-sleep', 'Idle Claude check', SLEEP_EVERY_MS);
  // Working, or waiting on you: not put to sleep.
  const agentBusy = (id: string) => {
    const st = readStatus(id)?.state;
    return st === 'working' || st === 'needs_input';
  };
  // Not restarted until its turn ends: the status as the dashboard shows it (a missed Stop decays), or a terminal
  // still printing (all the assistant and a tool with no hooks have).
  // Claude Code's own word for the process in a session's terminal (null: none runs there, or it says nothing).
  const liveStateOf = (id: string) => {
    const pid = ptyPid(id);
    return pid === null ? null : (liveAgents().find((a) => a.pid === pid)?.state ?? null);
  };
  const restartBusy = (id: string, opts?: { turnEnded?: boolean }) => {
    const session = findSession(id);
    // Right after its Stop, the final message it just printed isn't work going on.
    // Claude Code's own word for its process: the assistant has no hook status, and a permission dialog prints nothing.
    const live = liveStateOf(id);
    return busyForRestart(session ? shownState(session) : null, opts?.turnEnded ? null : ptyLastOutputMs(id), Date.now(), live);
  };
  // Restarting agents (agent-restart.ts): after their tool updated, or when asked; never mid-turn. The waiting ones
  // are looked at again every QUEUE_RECHECK_MS while any wait (the Activity panel's schedule).
  // Not in the dev server, which restarts nothing (its route says so).
  const restartSchedule = dev ? null : activity.schedule('agents', 'Agents waiting to restart', QUEUE_RECHECK_MS);
  // The restarter and the account switcher, tied so a turn's end and the sweep reach both, and one agent is never
  // restarted twice for the same turn (account-switch-link.ts).
  const accountLink = createAccountSwitchLink();
  const restarter = createRestarter({
    foldedInto: accountLink.foldedInto,
    restart: restartPty,
    busy: restartBusy,
    running: peekPty,
    report: (notes) => {
      const run = activity.start('agents', 'Restarting agents');
      for (const { id, text, level } of notes) {
        const s = findSession(id);
        run.note(`${s ? `${s.target} ${s.branch}` : id}: ${text}`, { level, sessionId: s ? id : undefined });
      }
      run.done(restartNotesSummary(notes));
    },
    changed: () => {
      broadcast('agents-changed', { ts: Date.now() });
      broadcast('sessions-changed', { ts: Date.now() });
    },
    scheduled: (nextAt) => restartSchedule?.next(nextAt),
  });
  mountAgentRestartRoutes(app, {
    deps: { list: listHostPtys, installedAt: installedAtCache(), busy: restartBusy, restarter },
    // The dev server shares the real PTY host and acts on nothing: the real dirigent web restarts.
    lookOnly: dev ? 'the dev server restarts nothing: use the real dirigent web (the app, or `dirigent restart`)' : undefined,
  });
  // Moving a session to another Claude account (account-switch.ts): at once, working or not (`busy` only says whether a
  // turn was interrupted). Not in the dev server, which acts on nothing.
  const switchNote = accountSwitchNote(activity, (id) => {
    const s = findSession(id);
    return s ? `${s.target} ${s.branch}` : null;
  });
  // Claude Code's "This session belongs to another account" after a switch to another login: answered Copy … and continue
  // for the session a switch just moved, and only then (account-switch-owner.ts).
  const ownerAnswers = defaultOwnerAnswers();
  /** Sessions whose switch follow-up runs now: the screen watch leaves their question to it. */
  const following = new Set<string>();
  /** A switch's follow-up of `id`: its "whose conversation" question answered, and — `interrupted` — told to continue once
   *  the Claude started after `since` is up (`followSwitch`). */
  const followUp = (id: string, since: number, interrupted: boolean, failed = false) => {
    following.add(id);
    return followSwitch(
      id,
      {
        asks: ownerQuestionShows,
        answer: (sid) => ownerAnswers.answer(sid),
        // Up: the host's own Claude for it, started after the switch stopped the old one, says it is at its prompt
        // (Claude Code's state file, as a note's delivery asks; `restartedReady`).
        ready: (sid) => restartedReady(agentsBySession(liveAgents(), loadHistory()).get(sid) ?? [], ptyPids(), since),
        // As `dirigent send`: a published note, typed in now that it is idle.
        send: async (sid, text) => {
          const res = await app.request(`/api/sessions/${encodeURIComponent(sid)}/comments`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ side: 'general', status: 'published', body: text }),
          });
          if (!res.ok) throw new Error(`queueing it failed (${res.status})`);
          // Held (its prompt not free): said so, not "told it to continue".
          const outcome = outcomeFromWire(await res.json().catch(() => null));
          return outcome.delivery === 'held' ? { held: outcome.held } : {};
        },
        // A turn an API error stopped: only while it is still the last one (your own message since carried it on).
        ...(failed ? { stillDue: (sid: string) => typeof readStatus(sid)?.failedTurn === 'string' } : {}),
      },
      { interrupted },
    ).finally(() => following.delete(id));
  };
  const accountSwitcher = createAccountSwitcher(
    defaultAccountSwitchDeps({
      // What the agent and its status say, never its terminal printing (`interruptedBySwitch`): an idle Claude prints
      // when its terminal is opened or loses focus, and a turn counted as interrupted is told to continue.
      busy: (id) => {
        const session = findSession(id);
        return interruptedBySwitch(session ? shownState(session) : null, liveStateOf(id));
      },
      note: switchNote,
      // Each switch's start and end, and every note (the owner question's answer too), in the debug log.
      log: (line) => debugLog('INFO', line),
      changed: () => broadcast('sessions-changed', { ts: Date.now() }),
      cancelRestart: accountLink.cancelRestart,
      consent: (id, to) => grantOwnerAnswer(ownerAnswers, id, to),
      // After the restart: its "whose conversation" question answered, and the turn a switch interrupted (or an API error
      // had stopped) continued once its Claude is up (an idle session isn't told anything).
      carryOn: (id, since, { interrupted, failed }) => followUp(id, since, interrupted, !!failed),
    }),
  );
  /**
   * A session a switch moved while it wasn't running (`WorktreeSession.switchFollowUp`) runs in the host again — opened,
   * `dirigent start`, a message to it asleep, a wake, a restore: every start goes through the host, so its terminals are
   * where it shows. Its follow-up is the switch's, however late: the consent for Claude Code's "whose conversation"
   * question given again from now (the same checks, account-switch-owner.ts), the question answered, and `continue` when its
   * turn had stopped on an API error and still is the last one (`nextStartFollowUp`). Taken once, due or not.
   */
  const followNextStarts = async (): Promise<void> => {
    for (const t of ptyTerminals()) {
      const session = findSession(t.id);
      const mark = session?.switchFollowUp;
      if (!session || !mark || following.has(t.id)) continue;
      const id = t.id;
      const decided = nextStartFollowUp(
        mark,
        Date.parse(t.startedAt),
        agentOf(session).accounts?.current(session) ?? null,
        readStatus(id),
        shownState(session),
      );
      if (decided.act === 'wait') continue;
      if (!(await takeSwitchFollowUp(session.target, session.branch, mark.at).catch(() => false))) continue;
      const label = `${session.target} ${session.branch}`;
      if (decided.act === 'drop') {
        debugLog('INFO', `account switch: ${label}: started again; its switch's follow-up no longer applies (${decided.why}), dropped`);
        continue;
      }
      const { failed } = decided;
      grantOwnerAnswer(ownerAnswers, id, mark.to);
      if (failed)
        switchNote(
          id,
          `started on the ${mark.to} account; its turn had stopped on ${failedTurnWords(failed)}: Dirigent tells it to continue once it is ready`,
          'info',
        );
      else debugLog('INFO', `account switch: ${label}: started on the ${mark.to} account; the switch's follow-up runs`);
      // Its Claude started after the switch left this: one from before can't be up now (it wasn't running).
      void followUp(id, Date.parse(mark.at), !!failed, !!failed).then(
        (f) => followUpNotes(f, mark.to, failed ?? undefined).forEach(([text, level]) => switchNote(id, text, level)),
        (err: unknown) =>
          switchNote(
            id,
            `${failed ? "couldn't tell it to continue" : 'its follow-up failed'}: ${err instanceof Error ? err.message : String(err)}`,
            'warn',
          ),
      );
    }
  };
  accountLink.connect(restarter, accountSwitcher);
  mountAccountRoutes(app, {
    switcher: accountSwitcher,
    broadcast,
    lookOnly: dev ? 'the dev server changes no account: use the real dirigent web (the app, or `dirigent account`)' : undefined,
    log: (line) => debugLog('INFO', line),
    // The Accounts page's login terminals, in the PTY host (not the dev server's: it starts nothing there).
    logins: dev ? undefined : defaultAccountLogins({ activity, workBin: getWorkBin }),
  });
  const sleepIdle = async () => {
    sleepSchedule?.next(Date.now() + SLEEP_EVERY_MS);
    // A restart waiting on a turn whose end no hook reported (an interrupt): try again.
    await accountLink.retry();
    const minutes = loadConfig()?.sleepIdleAfterMinutes ?? DEFAULT_SLEEP_AFTER_MINUTES;
    if (sleepAfterMs(minutes) === 0)
      return activity.skip('idle-sleep', 'Looking for idle Claudes', 'turned off (sleepIdleAfterMinutes: 0)');
    const run = activity.start('idle-sleep', 'Looking for idle Claudes');
    const ptys = await listHostPtys().catch(() => []);
    // Quiet and unattended (sleepCandidates), and nothing still at work: idle means idle (stillAtWork).
    const quiet = new Set(sleepCandidates(ptys, Date.now(), sleepAfterMs(minutes), agentBusy));
    const plan = await sleepPlan(
      ptys.filter((p) => quiet.has(p.id)),
      sleepChecks(),
    );
    for (const { id, why } of plan.awake) {
      const s = findSession(id);
      run.note(`${s ? `${s.target} ${s.branch}` : id}: kept awake: ${why}`, { sessionId: s ? id : undefined });
    }
    const ids = plan.sleep;
    for (const id of ids) {
      report('detail', `[sleep] ${id}: idle ${minutes} min with nothing attached; stopping its Claude (opening the session resumes it)`);
      const s = findSession(id);
      // Recorded, so opening it starts it again rather than taking it for one open in another terminal.
      await disposePty(id).then(
        async () => {
          await markAgentStopped(id).catch(() => {});
          run.note(
            `${s ? `${s.target} ${s.branch}` : id}: put its Claude to sleep (printed nothing for ${sleepAfterMs(minutes) / 60_000} min, nothing attached; opening it resumes the conversation)`,
            { level: 'action', sessionId: id },
          );
        },
        (err: Error) => run.note(`${id}: couldn't stop its Claude: ${err.message}`, { level: 'warn', sessionId: id }),
      );
    }
    const slept = ids.length;
    run.done(`${ptys.length} Claude${ptys.length === 1 ? '' : 's'} running · ${slept ? `${slept} put to sleep` : 'none idle long enough'}`);
    if (ids.length) broadcast('sessions-changed', { ts: Date.now() });
  };
  sleepSchedule?.next(Date.now() + SLEEP_EVERY_MS);
  const sleepTimer = !jobs ? null : setInterval(() => void sleepIdle(), SLEEP_EVERY_MS);
  // Agents stopped at a question before their first turn ("do you trust this folder?"): read from their screens.
  let lookingForQuestions = false;
  const lookForStartupQuestions = async (): Promise<void> => {
    // One look at a time: a slow host must not have them pile up.
    if (lookingForQuestions) return;
    lookingForQuestions = true;
    const { changed, asked } = await startupQuestions
      .check(
        ptyTerminals().map((t) => ({
          ...t,
          turnAt: Date.parse(readStatus(t.id)?.updatedAt ?? '') || 0,
          // Just switched to another login: its "whose conversation" question may come with its first message too.
          ...(ownerAnswers.has(t.id) ? { watch: true } : {}),
        })),
      )
      .finally(() => (lookingForQuestions = false));
    if (changed) broadcast('sessions-changed', { ts: Date.now() });
    // A session a switch moved shows Claude Code's "whose conversation" question after its follow-up (its first message,
    // or its next start when it wasn't running): answered the same way, within the switch's window.
    for (const id of asked)
      if (ownerAnswers.has(id) && !following.has(id))
        void ownerAnswers.answer(id).then((r) => {
          if ('busy' in r) return;
          // Not that question (the trust one, say): nothing to say.
          if (!r.answered && r.why === OWNER_NOT_SHOWN) return;
          const to = findSession(id)?.account ?? 'default';
          const follow = r.answered ? { copied: true, continued: null } : { copied: false, continued: null, unanswered: r.why };
          for (const [text, level] of followUpNotes(follow, to)) switchNote(id, text, level);
          if (r.answered) broadcast('sessions-changed', { ts: Date.now() });
        });
    for (const id of asked) {
      const session = findSession(id);
      const what = startupQuestions.for(id)?.what;
      if (session && what)
        broadcast('notify', {
          sessionId: id,
          kind: 'needs_input',
          title: `${session.title || session.branch}: needs you`,
          body: what,
        } satisfies NotifyEvent);
    }
  };
  // What the PTY host made of the turns its restart cut off (it has no Activity of its own): said there, per session.
  const sayCarriedOn = (): void => {
    const out = bestEffort('take carry-on outcomes', takeCarriedOn, []) ?? [];
    if (!out.length) return;
    const run = activity.start('agents', 'Carrying on after a PTY host restart');
    for (const { id, how } of out) {
      const [text, level] = carriedOnNote(how);
      const s = findSession(id);
      run.note(`${s ? `${s.target} ${s.branch}` : id}: ${text}`, { level, sessionId: s ? id : undefined });
    }
    run.done(`${out.length} interrupted turn${out.length === 1 ? '' : 's'}`);
  };
  const startupTimer = !jobs
    ? null
    : setInterval(() => {
        void lookForStartupQuestions().catch(() => undefined);
        void followNextStarts().catch(() => undefined);
        sayCarriedOn();
      }, STARTUP_QUESTION_EVERY_MS);
  startupTimer?.unref?.();

  // The Time tab's days (core/time/time-keeper.ts): today after each turn and
  // every half hour, and the workdays of the last two weeks not built yet.
  const timeDeps = defaultTimeDeps();
  const timeSchedule = !jobs ? null : activity.schedule('time', 'Time: today and missing days', TIME_EVERY_MS);
  const timeKeeper = !jobs ? null : createTimeKeeper(timeDeps, { activity, changed: () => broadcast('time-changed', {}) });
  const keepTime = () => {
    timeSchedule?.next(Date.now() + TIME_EVERY_MS);
    void timeKeeper?.run();
  };
  const timeFirst = !jobs ? null : setTimeout(keepTime, 90_000);
  timeFirst?.unref?.();
  timeSchedule?.next(Date.now() + 90_000);
  const timeTimer = !jobs ? null : setInterval(keepTime, TIME_EVERY_MS);
  timeTimer?.unref?.();

  // PR reviews prepared in the background (#64, core/review/; when: review-keeper.ts). The dev server serves them
  // but prepares none (it acts on nothing; your clicks still do).
  const reviewQueue = realReviewQueue({ activity, changed: () => broadcast('reviews-changed', {}) });
  const reviewIo = realReviewRouteIo();
  const reviewSweeps = startReviewSweeps({
    queue: reviewQueue,
    activity,
    jobs,
    // A submit a stopped dirigent web left mid-way: in doubt, for you to say whether it went (never "Submitting…" for good).
    tidy: () => tidyLeftOverSubmits(reviewIo, activity, (r) => broadcast('reviews-changed', r)),
  });
  mountReviewRoutes(app, {
    ...reviewIo,
    runNow: (repo, n, also) => reviewQueue.runNow(repo, n, also),
    refreshDiscussion: (repo, n) => reviewQueue.refreshDiscussion(repo, n),
    // Which PRs changed (Which PRs…): looked at again now, not in up to 10 minutes. The dev server prepares none.
    ...(jobs ? { sweep: () => void reviewQueue.sweep() } : {}),
    broadcast,
    // Fix it myself: a session on the PR's branch, made as New worktree makes one, or the live one told by a note.
    fixMyself: realFixIo({ create: makeWorktree, note: noteThroughComments(app), activity }),
  });

  // Old archived conversations get compressed (archive-retention.ts): a few
  // minutes after start, then daily.
  const RETENTION_EVERY_MS = 24 * 3600_000;
  const retentionSchedule = !jobs ? null : activity.schedule('archive', 'Archive upkeep', RETENTION_EVERY_MS);
  const archiveUpkeep = () => {
    retentionSchedule?.next(Date.now() + RETENTION_EVERY_MS);
    const cfg = loadConfig()?.archive;
    const run = activity.start('archive', 'Compressing old archived conversations');
    try {
      const r = applyArchiveRetention({ compressAfterDays: cfg?.compressAfterDays, dropAfterDays: cfg?.dropTranscriptsAfterDays });
      const mb = Math.round(r.bytesSaved / 1e6);
      run.done(
        r.compressed.length || r.dropped.length
          ? `${r.compressed.length} compressed${r.dropped.length ? `, ${r.dropped.length} conversations deleted (config)` : ''} · ${mb} MB freed`
          : 'nothing old enough',
      );
    } catch (err) {
      run.fail((err as Error).message);
    }
  };
  const retentionFirst = !jobs ? null : setTimeout(archiveUpkeep, 3 * 60_000);
  retentionFirst?.unref?.();
  retentionSchedule?.next(Date.now() + 3 * 60_000);
  const retentionTimer = !jobs ? null : setInterval(archiveUpkeep, RETENTION_EVERY_MS);
  retentionTimer?.unref?.();
  sleepTimer?.unref?.();

  // work's own copy of every conversation (conversation-store.ts), so they
  // stay searchable after Claude Code deletes its transcripts: each session
  // after its turns (below, onStatusChanged), and all of them a minute after
  // start and every 30 minutes.
  const CONVERSATIONS_EVERY_MS = 30 * 60_000;
  const conversationsSchedule = !jobs ? null : activity.schedule('conversations', 'Keep conversations', CONVERSATIONS_EVERY_MS);
  let conversationsBusy = false;
  const keepConversations = async () => {
    conversationsSchedule?.next(Date.now() + CONVERSATIONS_EVERY_MS);
    if (conversationsBusy) return;
    conversationsBusy = true;
    const run = activity.start('conversations', 'Copying new conversation lines');
    try {
      // An archived session's Claude is stopped: its archive has the rest.
      const r = await syncConversations(loadHistory().filter((s) => !s.archivedAt));
      // Copies of conversations quiet for two days are gzipped (a resumed one is unpacked by its next sync).
      const packed = await compressQuietCopies();
      run.done(
        [
          r.files
            ? `${r.sessions} session${r.sessions === 1 ? '' : 's'} · ${r.files} transcript${r.files === 1 ? '' : 's'} · ${Math.round(r.bytes / 1e3)} KB copied`
            : 'all up to date',
          packed.files
            ? `${packed.files} quiet one${packed.files === 1 ? '' : 's'} compressed · ${Math.round(packed.bytesSaved / 1e6)} MB freed`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
      );
    } catch (err) {
      run.fail((err as Error).message);
    } finally {
      conversationsBusy = false;
    }
  };
  const conversationsFirst = !jobs ? null : setTimeout(() => void keepConversations(), 60_000);
  conversationsFirst?.unref?.();
  conversationsSchedule?.next(Date.now() + 60_000);
  const conversationsTimer = !jobs ? null : setInterval(() => void keepConversations(), CONVERSATIONS_EVERY_MS);
  conversationsTimer?.unref?.();
  // After a turn: that session only, a few seconds later (a turn's hooks
  // come in bursts), one copy per session at a time.
  const conversationSyncs = new Map<string, ReturnType<typeof setTimeout>>();
  const syncConversationSoon = (s: WorktreeSession) => {
    const id = sessionIdFor(s);
    if (!jobs || conversationSyncs.has(id)) return;
    const t = setTimeout(() => {
      void syncConversation(s)
        .catch((err: Error) => report('detail', `[conversations] ${s.target}:${s.branch}: ${err.message}`))
        .finally(() => conversationSyncs.delete(id));
    }, 5_000);
    t.unref?.();
    conversationSyncs.set(id, t);
  };

  // "What did each session do today?" — read from what's on disk (see
  // digest.ts); PR state from the watch's cache, no gh call here.
  const digest = createDigestSource({ diffStatFor: (id) => diffStats.peek(id), ciFor: (id) => prWatch.state(id) });
  app.get('/api/digest', async (c) => {
    const body: DigestResponse = await digest.collect(Date.parse(c.req.query('since') ?? ''));
    return c.json(body);
  });

  // Replies to PR review threads: Claude drafts, posted on your yes (pr-replies.ts).
  mountPrReplyRoutes(app, {
    broadcast,
    activity,
    openThreads: (id) => openThreadsOfCi(prWatch.state(id)),
    watch: prWatch,
  });

  // Clean up view: which worktrees can go (scan), and removing them.
  mountCleanupRoutes(app, { broadcast, activity });

  // The Ctrl+K assistant: what the dashboard shows, for its prompt hook.
  // Stats and overlaps from the same caches the session list uses.
  mountAssistantRoutes(app, {
    wireOptions: { diffStatFor: (id) => diffStats.peek(id) },
    overlapsFor: (id) =>
      (((sessionsCache ?? allSessionsCache)?.body as { sessions?: SessionWire[] } | undefined)?.sessions ?? []).find((w) => w.id === id)
        ?.overlaps,
  });

  // PRs / Jira / Tasks read endpoints + tasks CRUD. Emits tasks-changed.
  mountPanesRoutes(app, { broadcast, activity });

  // The Jira watch: newly assigned issues started in the right project
  // (jira-watch.ts), on/off in the Jira tab. Sweeps in full mode only.
  const jiraWatch = mountJiraWatchRoutes(app, { broadcast, activity, lean: !jobs, create: makeWorktree });

  // Stacked sessions (stack-sync.ts): after a turn ends, bring a parent's new
  // commits into the idle, clean sessions stacked on it — and into this one,
  // when it is itself stacked and its parent moved while it worked.
  const stackSyncing = new Set<string>();
  const stackDeps = {
    history: loadHistory,
    config: loadConfig,
    invalidate: (sid: string) => {
      behindCache.invalidate(sid);
      sessionBranches.invalidate(sid);
      diffStats.invalidate(sid);
    },
    startRun: () => activity.start('stacks', 'Updating stacked sessions'),
    busy: stackSyncing,
    shownState,
    tell: (s: WorktreeSession, body: string) => noteThroughComments(app)(sessionIdFor(s), body),
  };
  const syncStacksAfter = async (id: string) => {
    if (readStatus(id)?.state !== 'idle') return;
    const updated = await syncStacksAfterTurn(id, stackDeps);
    if (updated) broadcast('sessions-changed', { ts: Date.now() });
  };
  // A session archived (merged): the sessions stacked on it move onto main —
  // not only after their own next turn, which may never come.
  // "Blocked by" (session-blocks.ts): a session waiting on another's work, or
  // on a PR, is let go when that is done — told to you and to its Claude.
  const BLOCKS_EVERY_MS = 3 * 60_000;
  // Set once the status routes are mounted (below); they own presence.
  let statusNotify: { notify: (event: NotifyEvent, sessionName: string) => void } | null = null;
  // GitHub's limit spent (gh says so): no more PR questions until then.
  let ghRestUntil = 0;
  const blocksSchedule = !jobs ? null : activity.schedule('blocks', 'Waiting on other work', BLOCKS_EVERY_MS);
  let blocksBusy = false;
  const sweepBlocksNow = async () => {
    blocksSchedule?.next(Date.now() + BLOCKS_EVERY_MS);
    if (blocksBusy || allBlocks().size === 0) return;
    blocksBusy = true;
    const run = activity.start('blocks', 'Checking what sessions wait on');
    try {
      const history = loadHistory();
      const live = new Set(history.filter((x) => !x.archivedAt).map((x) => sessionIdFor(x)));
      const freed = await sweepBlocks({
        blocks: allBlocks,
        sessionGone: (id) => !live.has(id),
        prState: async (url) => {
          if (Date.now() < ghRestUntil) return null;
          const r = await blockedPrState(url, defaultRunner);
          if (r && 'rateLimited' in r) {
            ghRestUntil = Date.now() + 10 * 60_000; // as the PR watch rests
            run.note(`${r.host} API limit reached: resting 10 minutes`, { level: 'warn' });
            return null;
          }
          return r?.state ?? null;
        },
        unblocked: async (id, done) => {
          const s = history.find((x) => sessionIdFor(x) === id);
          const name = s ? `${s.target} · ${s.branch}` : id;
          run.note(`${name}: no longer waiting (${done.map((b) => b.label).join(', ')})`, { sessionId: id });
          const event = {
            sessionId: id,
            kind: 'unblocked',
            title: `Unblocked — ${name}`,
            body: `What it waited on is done: ${done.map((b) => b.label).join(', ')}`,
          } satisfies NotifyEvent;
          // Like every notification: by presence (a tab looking at it, the browser's, or the desktop's).
          if (statusNotify) statusNotify.notify(event, name);
          else broadcast('notify', event);
          if (s) await stackDeps.tell(s, unblockedPrompt(done)).catch((err) => logSwallowed(`telling ${name} it is unblocked`, err));
        },
      });
      run.done(freed.length ? `${freed.length} unblocked` : 'still waiting');
      if (freed.length) broadcast('sessions-changed', { ts: Date.now() });
    } catch (err) {
      run.fail((err as Error).message);
    } finally {
      blocksBusy = false;
    }
  };
  // What sessions left running for over a day (a dev server, a watcher): said in Activity, nothing stopped.
  const leftoversSchedule = !jobs ? null : activity.schedule('processes', 'Processes left running', LEFTOVERS_EVERY_MS);
  let leftoversBusy = false;
  const sweepLeftoversNow = async () => {
    leftoversSchedule?.next(Date.now() + LEFTOVERS_EVERY_MS);
    if (leftoversBusy) return;
    leftoversBusy = true;
    const run = activity.start('processes', 'Looking for processes left running');
    try {
      const found = await sweepLeftovers({
        sessions: () =>
          loadHistory()
            .filter((x) => !x.archivedAt)
            .map((x) => ({ id: sessionIdFor(x), name: `${x.target} · ${x.branch}`, paths: x.paths })),
        list: () => listProcessUsage(),
        agentPid: ptyPid,
        note: (text, o) => run.note(text, o),
      });
      if (found) run.done(leftoverSummary(found));
      else run.fail(leftoverSummary(found));
    } catch (err) {
      run.fail((err as Error).message);
    } finally {
      leftoversBusy = false;
    }
  };
  // The first look once things have settled after a start, then hourly.
  const leftoversFirst = !jobs ? null : setTimeout(() => void sweepLeftoversNow(), 10 * 60_000);
  leftoversFirst?.unref?.();
  const leftoversTimer = !jobs ? null : setInterval(() => void sweepLeftoversNow(), LEFTOVERS_EVERY_MS);
  leftoversTimer?.unref?.();
  const blocksTimer = !jobs ? null : setInterval(() => void sweepBlocksNow(), BLOCKS_EVERY_MS);
  blocksTimer?.unref?.();

  // Not a background job: it fires only in the process that archived, so the dev
  // server keeps it too (an archive done from its dashboard has no other listener).
  const offArchived = lean
    ? () => {}
    : onArchived((s) =>
        afterArchive(s, {
          retarget: (id) => retargetChildrenOf(id, stackDeps),
          changed: () => broadcast('sessions-changed', { ts: Date.now() }),
          ...(jobs ? { sweepBlocks: sweepBlocksNow } : {}),
        }),
      );
  // Archiving takes a while (stop Claude, copy the conversation, save the files, remove the worktree): every view shows it meanwhile.
  const offArchiving = onArchivingChange(() => broadcast('sessions-changed', { ts: Date.now() }));

  // Update from main (behind-main.ts): its numbers move, so look again.
  mountUpdateRoutes(app, {
    broadcast,
    changed: (id) => {
      behindCache.invalidate(id);
      sessionBranches.invalidate(id);
      diffStats.invalidate(id);
    },
  });

  // "Catch me up" on a session (catch-up.ts): its change size from the stats cache.
  const uncommittedFacts = (id: string) => {
    const d = diffStats.peek(id);
    return d ? { diff: { files: d.files, added: d.added, removed: d.deleted } } : {};
  };
  mountCatchUpRoutes(app, { facts: uncommittedFacts });
  // A session's history on one line (timeline.ts).
  mountTimelineRoutes(app, { ci: (id) => prWatch.state(id) });
  // Fork a session: a new branch from where it is, its Claude given a summary (fork.ts).
  mountForkRoutes(app, {
    broadcast,
    deps: defaultForkDeps({
      create: makeWorktree,
      summarize: async (s) =>
        (await catchUp(s, askCatchUp, catchUpFacts(sessionIdFor(s), uncommittedFacts(sessionIdFor(s)))))?.text ?? null,
      // Not computed yet: unknown (the prompt then says nothing about how many), never a made-up 0.
      uncommitted: (s) => diffStats.peek(sessionIdFor(s))?.files ?? null,
    }),
  });

  // An agent whose first prompt waited on its worktree's setup script starts when the script ends, here (repo-scripts.ts,
  // session-start.ts). Set before the sweep of interrupted runs below: a pending start leaves its row only in a process
  // that has a starter.
  const offSetupStarts = startAgentsAfterSetup(() => broadcast('sessions-changed', { ts: Date.now() }));
  // Every setup run's end — by itself, timed out, stopped or cancelled, whoever started it (New worktree, Add a repo,
  // Run again) — is told to every view: the chip, and a Terminal tab waiting on it.
  const offSetupEnded = onSetupEnded((id) => broadcast('setup-changed', { sessionId: id }));

  // Worktree mutations (create/remove/sync/rebase/open-editor). Each
  // emits sessions-changed so the sidebar refreshes.
  mountWorktreeRoutes(app, { broadcast, create: makeWorktree, releaseScope: (paths) => void scopeApi?.releaseSessionScope(paths, true) });

  // Ad-hoc scopes registered by `wd` invocations — gives the dashboard
  // an addressable URL per scope (/diff/<hash>, /review/<hash>) so we
  // can collapse the standalone wd-server/wd -c daemons into this
  // single process.
  scopeApi = mountScopeRoutes(app, { broadcast });

  // The terminal's gate, and where the Terminal tab connects: straight to the PTY host with a one-time ticket
  // (terminal-routes.ts), else through the relay — the upgrade is handled by the server's `upgrade` event below.
  mountTerminalRoutes(app, {
    elsewhere: defaultElsewhere,
    ensure: (id, grid, attachOnly) => ensurePty(id, { grid, attachOnly }),
    ticket: terminalTicketUrl,
    log: (line) => debugLog('INFO', line),
  });
  // What went wrong in the page (an error its boundary caught, an uncaught one, a terminal's WebGL context lost).
  mountPageErrorRoutes(app, { log: (line) => debugLog('ERROR', line) });

  // Attention inbox: hook nudges + mark-seen. A status change usually means
  // a turn touched files, so the row's +N −M refreshes too.
  statusNotify = mountStatusRoutes(app, {
    broadcast,
    // The dev server's tabs: the real dirigent web notifies, so it hears where you look.
    ...(dev
      ? {
          forwardPresence: (body) => {
            const real = readWebUrl();
            if (!real) return;
            void fetch(`${real}api/presence`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(devPresence(body)),
              signal: AbortSignal.timeout(2000),
            }).catch(() => {});
          },
        }
      : {}),
    onStatusChanged: (id) => {
      diffStats.invalidate(id);
      sessionBranches.invalidate(id); // a turn may have committed, pushed or made a branch
      accountLink.turnEnded(id); // a restart that waited for this turn to end
      timeKeeper?.soon(); // today's hours, after this turn
      if (jobs) void syncStacksAfter(id);
      // Make sure this session's turns are checkpointed ("last turn" diffs)
      // from its first hook on, not only once someone opens it.
      const session = findSession(id);
      if (session) {
        sessionScope(session);
        syncConversationSoon(session);
      }
    },
  });

  // Ship (push / PR / merge) + archive.
  // Before an archive removes a worktree: close our watcher on it.
  const releaseSession = async (id: string) => {
    await disposeSessionWatcher(id);
    const s = findSession(id);
    if (s) scopeApi?.releaseSessionScope(s.paths, false);
  };
  mountShipRoutes(app, {
    broadcast,
    onRepoChanged: (id) => diffStats.invalidate(id),
    release: releaseSession,
    create: makeWorktree,
    removeWorktree: removeWorktreeInChild(getWorkBin),
  });
  // Add a repo to a session folder (add-repo.ts): in a child, its scope released first, its Claude told.
  mountSessionRepoRoutes(app, {
    broadcast,
    run: addRepoInChild(getWorkBin),
    queue: worktreeQueue,
    // The scope only: the session stays, and its file watcher keeps serving whoever listens.
    release: scopeReleaser(scopeApi),
    invalidate: (id) => {
      diffStats.invalidate(id);
      behindCache.invalidate(id);
      sessionBranches.invalidate(id);
    },
    note: noteThroughComments(app),
  });

  // The Time tab (core/time): each day's hours per ticket, kept current as you go.
  mountTimeRoutes(app, { deps: timeDeps, broadcast, onGraphChanged: () => void timeKeeper?.run() });

  // The sessions list's manual order (drag to reorder).
  mountSessionOrderRoutes(app, { broadcast });
  // The rail's pins and sections.
  mountRailRoutes(app, { broadcast });
  // Your notes on a session.
  mountNoteRoutes(app, { broadcast });
  // A file a session shows beside its terminal (`dirigent show`): which one, in memory.
  mountSessionShowRoutes(app, { broadcast });
  // A session's own changes as a review (prepared on a click, kept in memory). Its AI step reads the diff alone,
  // in a lane of its own: its passes (one over everything, one per repo) run together, behind no PR's review.
  localReviewRow = mountSessionReviewRoutes(app, {
    prepare: (session, repo, also) =>
      prepareLocalReview(
        session,
        repo,
        {
          diff: (s) => computeSessionDiff(s, 'branch'),
          agent: (prompt) => runInternal(prompt, 240_000, { lane: 'localReviews' }),
          // Read-only in the session's own folder when the agent can: it then answers what the diff leaves open.
          inTree: (s, names) =>
            localTreeRun(s.paths, names, {
              readOnly: internalReadOnly,
              run: (prompt, cwd, deny) => runInternalReadOnly(prompt, cwd, LOCAL_TREE_TIMEOUT_MS, { lane: 'localReviews', deny }),
              exists: (dir) => fs.existsSync(dir),
            }),
          rules: () => rulesWith(loadConfig()?.reviews?.rules),
          // Its project's and each of its repos' own points, with the ones for every review.
          attention: (s) => reviewFocus(loadConfig(), [s.target, ...(s.repos ?? [])]),
        },
        also,
      ),
    signature: (s, repo) => localSignature(computeSessionDiff(s, 'branch'), repo ?? undefined),
    store: { read: readLocalReview, save: saveLocalReview, drop: dropLocalReview },
    tell: noteThroughComments(app),
    broadcast,
  }).row;
  // A session's plan before it builds (core/plan/): read and answered in its Plan tab. Its critic is the read-only run
  // the session's own review uses, in the session's folder, in the same lane.
  const plans = mountSessionPlanRoutes(app, {
    broadcast,
    tell: noteThroughCommentsDelivered(app),
    notify: (event, name) => (statusNotify ? statusNotify.notify(event, name) : broadcast('notify', event)),
    config: loadConfig,
    changes: (s) => changedFiles(computeSessionDiff(s, 'branch').repos),
    criticAvailable: () => !!internalReadOnly()?.localLines,
    critic: async (s, prompt) => {
      const tree = await localTreeRun(
        s.paths,
        s.paths.map((p) => path.basename(p)),
        {
          readOnly: internalReadOnly,
          run: (text, cwd, deny) => runInternalReadOnly(text, cwd, PLAN_CRITIC_TIMEOUT_MS, { lane: 'localReviews', deny }),
          exists: (dir) => fs.existsSync(dir),
        },
      );
      if ('why' in tree) return { unavailable: `It can't read the session's folder: ${tree.why}.` };
      const answer = await tree.ask(tree.lines.includes(SEVERAL_REPOS_LINE) ? `${SEVERAL_REPOS_LINE}\n\n${prompt}` : prompt);
      return answer === null ? { error: 'It gave no answer: it failed, or ran past 4 minutes.' } : { answer };
    },
  });
  planRow = plans.row;
  // A critic the last dirigent web was running when it stopped is said failed; a plan submitted while none ran is read
  // now, a few at a time (the dev server leaves the real one's be).
  if (!dev) {
    bestEffort('marking interrupted plan critics failed', () => failInterruptedCritics());
    void plans.startPendingCritics().catch(swallow('starting the plan critics a stopped dirigent web missed'));
  }
  mountSessionProcessRoutes(app, { list: () => listProcessUsage(), agentPid: ptyPid, kill: killTreeAsync });
  mountCodeRoutes(app);
  // Paths a session's terminal printed: which exist, and opening one (the editor, the file manager, a viewer).
  mountTerminalPathRoutes(app);
  // How far you have looked at a session's diff (its Diff tab's "Since you looked").
  mountDiffSeenRoutes(app);
  // A session's diff on a page of its own (the one wd opens), for a browser window beside the app.
  mountDiffPageRoutes(app, { ensureScope: sessionScope });
  // The Repos page: the repos in your folders, and the groups.
  mountRepoRoutes(app, { broadcast, activity, workBin: getWorkBin });
  // Work's settings and each repo's, over config.json.
  mountSettingsRoutes(app, { broadcast, source: withOwnStatusLine(configSettings, () => anyOwnStatusLine(knownAgents())) });
  mountSetupRoutes(app, { broadcast });
  // The guided tour: its offer, and the demo world it runs on (tour-routes.ts). The demo server is loaded only when a
  // tour starts — nothing of it runs (nor is it parsed) otherwise.
  const tour = mountTourRoutes(app, {
    startWorld: async (returnTo) => {
      const { startDemoServer } = await import('./demo/demo-server.js');
      return startDemoServer({ webRoot, tour: { returnTo } });
    },
  });

  // Updates and release notes (core/updates/): the release list a little
  // after start and every six hours, and the desktop app's updater as it
  // reports itself (its file, watched): each change is an updates-changed.
  const updates = createUpdates();
  mountAppUpdateRoutes(app, { updates, broadcast, dev });
  const UPDATES_EVERY_MS = 6 * 3600_000;
  const updatesSchedule = !jobs ? null : activity.schedule('updates', 'Release notes and updates', UPDATES_EVERY_MS);
  const lookNow = () => {
    updatesSchedule?.next(Date.now() + UPDATES_EVERY_MS);
    void lookForUpdates(updates, activity.start('updates', 'Looking for a newer Dirigent'), () =>
      broadcast('updates-changed', { ts: Date.now() }),
    );
  };
  const updatesFirst = !jobs ? null : setTimeout(lookNow, 30_000);
  updatesFirst?.unref?.();
  updatesSchedule?.next(Date.now() + 30_000);
  const updatesTimer = !jobs ? null : setInterval(lookNow, UPDATES_EVERY_MS);
  updatesTimer?.unref?.();
  // Agents kept up to date (AgentAdapter.selfUpdate; Claude Code: agents/claude/tool-update.ts, setting
  // claudeCode.autoUpdate, on by default): every hour each is updated the way it was installed when there is a newer
  // one; then the sessions move onto it between turns — also after an update from elsewhere (Claude's own updater).
  // Not the dev server's or lean's: the installed dirigent web's.
  const CLAUDE_UPDATE_EVERY_MS = 3600_000;
  const claudeSchedule = !jobs ? null : activity.schedule('updates', 'Keeping agents up to date', CLAUDE_UPDATE_EVERY_MS);
  const claudeInstalledAt = installedAtCache(0);
  let claudeLooking = false;
  const keepClaude = async () => {
    claudeSchedule?.next(Date.now() + CLAUDE_UPDATE_EVERY_MS);
    if (claudeLooking) return;
    claudeLooking = true;
    try {
      const config = loadConfig();
      const agents = knownAgents().filter((a) => a.selfUpdate?.enabled(config));
      if (!agents.length) return;
      let updated = false;
      for (const a of agents) {
        const run = activity.start('updates', `Keeping ${a.name} up to date`);
        const r = await a.selfUpdate!.run();
        if (r.failed) run.fail(r.text);
        else run.done(r.text);
        updated ||= r.updated;
      }
      // Onto the version installed now: idle ones whose terminal has been quiet a while (not one you may be typing in),
      // the rest when their turn ends (the restarter's queue). Quiet-but-recent ones wait for the next look.
      const ids = autoRestartIds(await listHostPtys().catch(() => []), claudeInstalledAt, restartBusy, ptyLastOutputMs);
      if (ids.length) await restarter.request(ids);
      if (updated) broadcast('agents-changed', { ts: Date.now() });
    } finally {
      claudeLooking = false;
    }
  };
  const claudeFirst = !jobs ? null : setTimeout(() => void keepClaude(), 60_000);
  claudeFirst?.unref?.();
  claudeSchedule?.next(Date.now() + 60_000);
  const claudeTimer = !jobs ? null : setInterval(() => void keepClaude(), CLAUDE_UPDATE_EVERY_MS);
  claudeTimer?.unref?.();
  // Work's skills and the plugins shipped with them (mtk by default) into every agent account (agents/skills-refresh.ts):
  // a child `dirigent install-skills` when work's version or the plugin list changed, else once a day. The install step
  // can't be trusted to have done it (Homebrew runs no install script of ours).
  const refreshSkills = async () => {
    const key = skillsKey(VERSION, loadConfig());
    if (!skillsDue(lastSkillsRefresh(), key, Date.now())) return;
    const run = activity.start('updates', "Installing Dirigent's skills and plugins");
    const r = await runWorkChild(getWorkBin(), ['install-skills'], { timeoutMs: 10 * 60_000 });
    const said = childText(r.stdout) || childText(r.stderr);
    const failed = r.code !== 0 || !!r.spawnError || r.timedOut || /could not|not installed/i.test(r.stdout);
    if (failed)
      run.fail(r.spawnError ? `couldn't start work: ${r.spawnError}` : r.timedOut ? 'it took too long' : said || `exited ${r.code}`);
    else {
      noteSkillsRefresh(key, Date.now());
      run.done(said || 'done');
    }
  };
  const skillsFirst = !jobs ? null : setTimeout(() => void refreshSkills(), 90_000);
  skillsFirst?.unref?.();
  const skillsTimer = !jobs ? null : setInterval(() => void refreshSkills(), 3 * 3600_000);
  skillsTimer?.unref?.();
  const desktopFile = desktopUpdatePath();
  const onDesktopUpdate = () => broadcast('updates-changed', { ts: Date.now() });
  if (jobs) fs.watchFile(desktopFile, { interval: 3000 }, onDesktopUpdate); // the installed app's: not the dev server's business
  // Agent usage (core/usage/): plan limits the status-line hook recorded, and token counts. Reads only, so every mode serves it.
  const usageWatcher = wireUsage(app, {
    broadcast,
    build: () => buildUsage(realUsageDeps()),
    refresh: () => refreshUsage(knownAgents()),
  });
  // How the PTY host is doing (host-health.ts), and its Restart (the banner's button). Not the dev server's restart: it
  // never starts a host (the installed Dirigent owns it).
  mountPtyHostRoutes(app, {
    dev: !!dev,
    health: () => hostHealth(hostBeat(), Date.now(), VERSION),
    restart: () => restartHost(getWorkBin(), { force: true }),
    broadcast,
  });
  const hostKey = (h: HostHealth) => `${h.state}:${h.outdated ?? ''}`;
  let lastHostState = hostKey(hostHealth(hostBeat(), Date.now(), VERSION));
  const hostTick = lean
    ? null
    : setInterval(() => {
        const h = hostHealth(hostBeat(), Date.now(), VERSION);
        if (hostKey(h) === lastHostState) return;
        lastHostState = hostKey(h);
        broadcast('host-health', h);
        if (h.state === 'unresponsive') report('warn', `[web] PTY host not answering: ${h.error ?? 'no reply'}`);
      }, 5_000);
  hostTick?.unref?.();
  // What a session waits on (and a look straight away: the blocker may be done already).
  // A block set or cleared is swept at once — by the real dirigent web (the dev server leaves it to that one's 3-minute sweep).
  mountBlockRoutes(app, { broadcast, changed: () => void (jobs && sweepBlocksNow()) });

  app.get('/events', (c) => {
    const wantedSession = c.req.query('session');
    return streamSSE(c, async (stream) => {
      const listener = (e: SseEvent) => {
        stream.writeSSE({ event: e.event, data: JSON.stringify(e.data) }).catch(() => {
          /* */
        });
      };
      sseListeners.add(listener);
      await stream.writeSSE({ event: 'connected', data: '' });

      let unsubscribe: (() => void) | null = null;
      if (wantedSession) {
        unsubscribe = subscribeSession(wantedSession, () => {
          stream
            .writeSSE({
              event: 'diff-changed',
              data: JSON.stringify({ sessionId: wantedSession }),
            })
            .catch(() => {
              /* */
            });
        });
      }
      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          sseListeners.delete(listener);
          if (unsubscribe) unsubscribe();
          resolve();
        });
      });
    });
  });

  // SPA fallback last.
  app.get('*', (c) => serveSpa(c, webRoot));

  const handle = await launch(app);
  const wsBridge = attachTerminalWs(handle.httpServer, handle.port);
  // Pick up PTYs that survived a previous `dirigent web` in the PTY host so
  // their badges show immediately. Never spawns a host.
  // Then the notes still waiting for those terminals (held over a draft, left for a turn) are watched again: the chain
  // the last dirigent web had going ended with it. Not the dev server: the real dirigent web does it, and must not twice.
  void initPtyPool().then(() => {
    if (!dev) watchWaitingNotes(ptyTerminals().map((t) => t.id));
  });
  // Setup runs an earlier work process left (it stopped while one ran, or before it started the agent that waited):
  // each still ours is stopped, the run marked failed, and the agent that waited on it started now with the note
  // (stopSetup → the starter set above). Not the dev server: the real dirigent web does it, and must not twice. Each run on
  // its own: one that can't be settled is reported and the rest still are.
  if (!dev) {
    let left: Array<{ id: string }> = [];
    try {
      left = interruptedSetups();
    } catch (err) {
      report('warn', `[web] could not read the setup runs an earlier Dirigent left: ${err instanceof Error ? err.message : String(err)}`);
    }
    for (const { id } of left) {
      try {
        stopSetup(id);
      } catch (err) {
        report(
          'warn',
          `[web] could not settle the setup run of ${id} an earlier Dirigent left: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  report('detail', `[web] dashboard at ${handle.url}`);

  return {
    url: handle.url,
    port: handle.port,
    stop: async () => {
      clearInterval(revPoll);
      offArchived();
      offArchiving();
      offSetupStarts();
      offSetupEnded();
      if (blocksTimer) clearInterval(blocksTimer);
      if (leftoversTimer) clearInterval(leftoversTimer);
      if (leftoversFirst) clearTimeout(leftoversFirst);
      if (hostTick) clearInterval(hostTick);
      loop.stop();
      jiraWatch.stop();
      if (decayTick) clearInterval(decayTick);
      stopPrWatch?.();
      if (sleepTimer) clearInterval(sleepTimer);
      if (startupTimer) clearInterval(startupTimer);
      if (conversationsTimer) clearInterval(conversationsTimer);
      if (conversationsFirst) clearTimeout(conversationsFirst);
      if (updatesFirst) clearTimeout(updatesFirst);
      reviewSweeps.stop();
      if (updatesTimer) clearInterval(updatesTimer);
      if (timeFirst) clearTimeout(timeFirst);
      if (timeTimer) clearInterval(timeTimer);
      timeKeeper?.stop();
      fs.unwatchFile(desktopFile, onDesktopUpdate);
      usageWatcher.stop();
      for (const t of conversationSyncs.values()) clearTimeout(t);
      clearTimeout(sweepTimer);
      activityWatcher?.stop();
      disposeAllWatchers();
      // Sweep checkpoint refs + manifests for every active scope BEFORE
      // wiping the registry — otherwise `refs/wd/<hash>/*` refs leak
      // across `dirigent web` restarts and accumulate without bound in
      // every repo the user has reviewed.
      // Not the sessions' own scopes: their turn history outlives restarts.
      for (const scope of scopesToSweep(
        listScopes(),
        loadHistory().map((s) => s.paths),
      )) {
        try {
          clearCheckpoints(scope.hash, scope.paths);
        } catch {
          // Best-effort — partial cleanup is fine, log only matters for
          // diagnosis and doesn't change the shutdown outcome.
        }
      }
      disposeAllScopes();
      await tour.stop();
      // PTYs live in the PTY host and outlive the dashboard — detach only.
      detachPtyPool();
      wsBridge.close();
      await handle.stop();
    },
  };
}
