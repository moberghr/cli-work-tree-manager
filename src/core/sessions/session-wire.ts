import { sessionIssue } from '../issues/issue-source.js';
import type { SessionLocalReviewWire, SessionPlanWire } from '../api-types.js';
import fs from 'node:fs';
import { agentOf, agentWire } from '../agents/index.js';
import { readStatus } from '../status/session-status.js';
import { snoozeActive, type Snooze } from '../rail/snooze.js';
import { idleFrom, withLiveClaude } from '../status/session-status.js';
import path from 'node:path';
import { readSessionMeta } from './session-meta.js';
import { sessionFolderGone } from './session-folder.js';
import { checkedOutBranch } from '../git/git-head.js';
import { sessionIdFor } from './web-state.js';
import { readContextUsage } from '../conversations/context-usage.js';
import { bestEffort } from '../platform/best-effort.js';
import type { WorktreeSession } from './history.js';
import type {
  DiffStat,
  SessionArchiveInfo,
  SessionAttention,
  SessionClaudes,
  SessionWire,
  BlockerWire,
  PrStageWire,
  SessionBranchWire,
  ElsewherePr,
} from '../api-types.js';
import { archiveDirFor, archivedByOf, keptList, readArchive } from '../archive/session-archive.js';
import { isArchiving, isRestoring } from '../archive/archiving.js';
import { sessionTitle } from '../conversations/session-title.js';
import { prStageOf, stageRepos, STAGE_WANTS_YOU, type StagePr } from '../pr/pr-stage.js';
import { stageInputOf } from '../pr/branch-work.js';
import { isLeftover } from '../worktree/leftover.js';
import { recordedRepos, sessionRepos } from './session-repos.js';
import { DEFAULT_ACCOUNT, getConfigPath, loadConfig, type WorkConfig } from '../platform/config.js';

/**
 * One session as every client sees it — the dashboard's /api/sessions rows
 * and `dirigent sessions --json` alike: identity, status, activity, comments,
 * context, archive state. Built in one place so the two can't drift.
 */
export interface SessionWireOptions {
  /** The session's `+N −M`, when the caller has one (the web cache). */
  diffStatFor?: (id: string, s: WorktreeSession, hasStatus: boolean) => DiffStat | null;
  /** Whether its Claude runs in the PTY host (the CLI asks the host; the
   *  web server's pool knows it already). */
  ptyLive?: (id: string) => boolean;
  /** Its running Claudes, wherever they were started (live-claudes.ts). */
  claudesFor?: (id: string) => SessionClaudes | null;
  /** It shares its folder with another session that owns it
   *  (shared-folders.ts): the folder's activity isn't this one's. */
  shadowed?: (id: string) => boolean;
  /** Unresolved review threads on its open PRs (the PR watch's last check). */
  reviewThreadsFor?: (id: string) => number;
  /** Reply drafts its Claude wrote for you to post (pr-replies.ts). */
  replyDraftsFor?: (id: string) => number;
  /** Where its own review stands (local-review.ts `row`); null: it has none. */
  localReviewFor?: (id: string) => SessionLocalReviewWire | null;
  /** Where its plan stands (plan-wire.ts `sessionPlanWire` over its stored record); null: it has none. */
  planFor?: (id: string) => SessionPlanWire | null;
  /** Where its PR stands (pr-stage.ts over the PR watch's last check), and whether you've seen it there. */
  prStageFor?: (id: string) => PrStageWire | null;
  /** You have notes on it (session-notes.ts). */
  hasNote?: (id: string) => boolean;
  /** The session that started it, when one did (session-children.ts). */
  startedByFor?: (id: string) => string | null;
  /** What it waits on that isn't done yet (session-blocks.ts). */
  blockedByFor?: (id: string) => BlockerWire[];
  /** The running Claudes were read against a real process list, so "none" means none. */
  liveKnown?: boolean;
  /** A Claude of ours runs for it (PTY host), whether or not Claude Code's file shows it yet. */
  hostedLive?: (id: string) => boolean;
  /** A question its agent is stopped at before its first turn (startup-question.ts): it needs you, whatever was recorded. */
  startupQuestionFor?: (id: string) => { what: string; since: string } | null;
  /** A status read from its terminal output, for a tool with no hooks (output-status.ts). */
  outputStatusFor?: (id: string) => SessionAttention | null;
  /** Its snooze, if any (snooze-store.ts); shown only while it holds. */
  snoozeFor?: (id: string) => Snooze | null;
  /** How far behind main — or the session it is stacked on — it is (behind-main.ts's cache). */
  /** `lastActivity`: its agent's last write (ms; 0 none), so a session entered long ago but worked in today counts as in use. */
  behindFor?: (
    id: string,
    s: WorktreeSession,
    lastActivity: number,
  ) => { base: string; commits: number; conflicts: boolean; stacked?: true } | null;
  /** Every branch it worked on, with what's known of each (branch-facts.ts `createSessionBranches`); null when
   *  it stayed on one. */
  branchesFor?: (id: string, s: WorktreeSession) => SessionBranchWire[] | null;
  /** Where it sits in a stack (stack-sessions.ts). */
  stackFor?: (id: string) => {
    parent: { id: string; branch: string; title?: string } | null;
    children: number;
    merged?: { id: string; branch: string } | null;
  };
}

export function sessionWire(s: WorktreeSession, opts: SessionWireOptions = {}): SessionWire {
  const id = sessionIdFor(s);
  const meta = readSessionMeta(id, s);
  const shadowed = opts.shadowed?.(id) ?? false;
  const claudes = shadowed ? null : (opts.claudesFor?.(id) ?? null);
  const reviewThreads = s.archivedAt ? 0 : (opts.reviewThreadsFor?.(id) ?? 0);
  const replyDrafts = s.archivedAt ? 0 : (opts.replyDraftsFor?.(id) ?? 0);
  const prStage = s.archivedAt ? null : (opts.prStageFor?.(id) ?? null);
  const localReview = s.archivedAt ? null : (opts.localReviewFor?.(id) ?? null);
  const plan = s.archivedAt ? null : (opts.planFor?.(id) ?? null);
  const startup = s.archivedAt || shadowed ? null : (opts.startupQuestionFor?.(id) ?? null);
  const wire: SessionWire = {
    id,
    target: s.target,
    branch: s.branch,
    isGroup: s.isGroup,
    paths: s.paths,
    repos: wireRepos(s),
    ...(isBaseCheckout(s) ? { baseCheckout: true as const } : {}),
    folder: s.isGroup,
    baseBranch: s.baseBranch,
    issueKey: s.issueKey,
    // Its issue whatever it came from (a Jira key is one): what a row links to.
    ...(sessionIssue(s) ? { issue: sessionIssue(s)! } : {}),
    createdAt: s.createdAt,
    lastAccessedAt: s.lastAccessedAt,
    draftCount: meta.draftCount,
    commentCount: meta.commentCount,
    claudeCount: meta.claudeCount,
    ptyStatus: opts.ptyLive ? (opts.ptyLive(id) ? 'running' : 'idle') : meta.ptyStatus,
    lastActivity: shadowed ? null : meta.lastActivity,
    // A running Claude is open even when it writes nothing (idle at its prompt).
    activityState: shadowed
      ? 'stale'
      : claudes
        ? claudes.busy
          ? 'active'
          : meta.activityState === 'active'
            ? 'active'
            : 'open'
        : meta.activityState,
    ...(claudes ? { agents: claudes, claudes } : {}),
    agent: agentWire(agentOf(s)),
    // Only a session on an account other than the default says which.
    ...(s.account && s.account !== DEFAULT_ACCOUNT ? { account: s.account } : {}),
    ...(s.archivedAt ? archiveInfo(id) : {}),
    title: bestEffort(
      `title of ${s.target}:${s.branch}`,
      () => sessionTitle(s, s.archivedAt ? readArchive(id)?.summary.prompts[0]?.text : null),
      null,
    ),
    ...(s.title ? { titleIsYours: true } : {}),
    pendingForClaudeCount: meta.pendingForClaudeCount,
    // Stopped at its own question before any turn (no hook says so): it waits for you, whatever was recorded before.
    // Else Claude Code's own state file over what the hooks recorded, when newer.
    attention: startup
      ? { state: 'needs_input', seen: false, since: startup.since, updatedAt: startup.since, stale: false, summary: startup.what }
      : meta.attention && !shadowed && opts.claudesFor
        ? withLiveClaude(meta.attention, claudes, {
            known: opts.liveKnown === true,
            hosted: opts.hostedLive?.(id) ?? true,
            background: () => agentOf(s).conversation?.backgroundWorkSince?.(s, idleFrom(meta.attention!)) ?? null,
            commands: () =>
              bestEffort(
                `background commands of ${s.target}:${s.branch}`,
                () => agentOf(s).conversation?.backgroundCommandNames?.(s, 0) ?? [],
                [],
              ) ?? [],
          })
        : (meta.attention ?? (shadowed || s.archivedAt ? null : (opts.outputStatusFor?.(id) ?? null))),
    diffStat: opts.diffStatFor ? opts.diffStatFor(id, s, meta.attention !== null) : null,
    archivedAt: s.archivedAt ?? null,
    port: s.port ?? null,
    context: s.archivedAt ? null : bestEffort(`context usage for ${s.target}:${s.branch}`, () => readContextUsage(s), null),
    ...(reviewThreads > 0 ? { openReviewThreads: reviewThreads } : {}),
    ...(replyDrafts > 0 ? { replyDrafts } : {}),
    ...(prStage ? { prStage } : {}),
    ...(localReview ? { localReview } : {}),
    ...(plan ? { plan } : {}),
    ...otherBranches(s),
  };
  // Snoozed: only while it holds (a time not yet reached, or the status it
  // was snoozed in). "Its status" is what the hooks recorded — the same the
  // snooze was taken against — not the shown one, which a live Claude's state
  // file can override (that would end a snooze the moment it was set).
  const snooze = s.archivedAt ? null : (opts.snoozeFor?.(id) ?? null);
  if (snooze && snoozeActive(snooze, { attention: readStatus(id), openReviewThreads: wire.openReviewThreads, prStage: wire.prStage }))
    wire.snoozed = { until: snooze.until };
  const behind = s.archivedAt ? null : (opts.behindFor?.(id, s, wire.lastActivity ?? 0) ?? null);
  if (behind && behind.commits > 0) wire.behind = behind;
  const stack = s.archivedAt ? null : (opts.stackFor?.(id) ?? null);
  if (stack?.parent) wire.stackedOn = stack.parent;
  if (stack?.children) wire.stackedChildren = stack.children;
  if (stack?.merged) wire.stackParentMerged = stack.merged;
  const branches = s.archivedAt ? null : (opts.branchesFor?.(id, s) ?? null);
  if (branches?.length) wire.branches = branches;
  if (opts.hasNote?.(id)) wire.hasNote = true;
  const parent = opts.startedByFor?.(id);
  if (parent && parent !== id) wire.startedBy = parent;
  if (s.keepAfterMerge && !s.archivedAt) wire.keepAfterMerge = true;
  if (isArchiving(id)) wire.archiving = true;
  if (!s.archivedAt && isAsleep(readStatus(id)?.stoppedAt, wire.ptyStatus === 'running', wire.lastActivity ?? 0)) wire.asleep = true;
  if (!s.archivedAt && sessionFolderGone(s)) wire.folderGone = true;
  const blockers = s.archivedAt ? [] : (opts.blockedByFor?.(id) ?? []);
  if (blockers.length) wire.blockedBy = blockers;
  return wire;
}

/**
 * Asleep: work stopped its Claude (idle sleep, `dirigent stop`: `stoppedAt`), it
 * isn't running now, and its conversation wasn't written since — one started
 * again (opened, sent a note, started in a terminal) is awake. Pure.
 */
export function isAsleep(stoppedAt: string | undefined, ptyRunning: boolean, lastActivityMs: number): boolean {
  const stopped = stoppedAt ? Date.parse(stoppedAt) : NaN;
  return Number.isFinite(stopped) && !ptyRunning && lastActivityMs <= stopped;
}

/** The row, marked Restoring while a Restore of it runs (a copy: archived rows are cached). */
export function withRestoring(w: SessionWire): SessionWire {
  return isRestoring(w.id) ? { ...w, restoring: true } : w;
}

/**
 * Its repos' aliases, one per path (`sessionRepos`). A recorded list needs no
 * config; a group's row from before reads the group's members from the
 * config, read once per change of the file (this runs per row of every list).
 */
export function wireRepos(
  s: Pick<WorktreeSession, 'target' | 'isGroup' | 'paths' | 'repos'>,
  config: () => Pick<WorkConfig, 'repos' | 'groups'> | null = repoConfig,
): string[] {
  const recorded = recordedRepos(s);
  if (recorded) return recorded.map((r) => r.alias);
  return sessionRepos(s, s.isGroup ? config() : null).map((r) => r.alias);
}

/**
 * A repo's own checkout (`dirigent tree api` with no branch), not a worktree work made: its path is the configured repo's
 * (as `baseCheckoutSession`). The Project view puts it first in its project's card. Config read once per change.
 */
export function isBaseCheckout(
  s: Pick<WorktreeSession, 'target' | 'isGroup' | 'paths'>,
  config: () => Pick<WorkConfig, 'repos'> | null = repoConfig,
): boolean {
  if (s.isGroup || !s.paths[0]) return false;
  const repo = config()?.repos[s.target];
  if (!repo) return false;
  const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(s.paths[0]) === norm(repo);
}

let configCache: { key: string; value: Pick<WorkConfig, 'repos' | 'groups'> | null } | null = null;

function repoConfig(): Pick<WorkConfig, 'repos' | 'groups'> | null {
  const file = getConfigPath();
  let key: string;
  try {
    const st = fs.statSync(file);
    key = `${file}|${st.size}|${st.mtimeMs}`;
  } catch {
    return null;
  }
  if (configCache?.key === key) return configCache.value;
  const cfg = bestEffort('config for session repos', () => loadConfig(), null);
  configCache = { key, value: cfg ? { repos: cfg.repos, groups: cfg.groups } : null };
  return configCache.value;
}

/**
 * Repos of the session checked out on another branch than the session's
 * (read from HEAD files, no git). Ship and the PR watch follow the real
 * branch already; this is so the dashboard says so.
 */
export function otherBranches(s: Pick<WorktreeSession, 'branch' | 'paths' | 'target' | 'isGroup' | 'archivedAt'>): {
  onOtherBranch?: Array<{ repo: string; branch: string | null; noGit?: true }>;
} {
  if (s.archivedAt || !s.branch) return {};
  const out: Array<{ repo: string; branch: string | null; noGit?: true }> = [];
  for (const p of s.paths) {
    if (!fs.existsSync(p)) continue;
    // A folder with no git left in it (a removal that stopped halfway) is on no branch at all.
    if (isLeftover(p)) {
      out.push({ repo: s.isGroup ? path.basename(p) : s.target, branch: null, noGit: true });
      continue;
    }
    const branch = checkedOutBranch(p);
    if (branch !== s.branch) out.push({ repo: s.isGroup ? path.basename(p) : s.target, branch });
  }
  return out.length ? { onOtherBranch: out } : {};
}

/** A session's unresolved review threads, from the PR watch's per-repo counts (open PRs only). */
export function reviewThreadsOf(ci: { repos: Array<{ pr: { state: string } | null; openThreads?: number }> } | null | undefined): number {
  return (ci?.repos ?? []).reduce((n, r) => n + (r.pr?.state === 'OPEN' ? (r.openThreads ?? 0) : 0), 0);
}

/** The `pr_watch_seen` key that says you saw a session at a PR stage. */
export const stageSeenKey = (stageKey: string) => `stage:${stageKey}`;

/**
 * A session's PR stage from the PR watch's last check, with `seen` read only
 * for a stage that would bring it back to the Inbox (one lookup, not one per row).
 */
export function prStageWire(
  ci:
    | {
        repos: Array<{ name: string; pr: StagePr | null; branch?: string; otherPrs?: Array<{ branch: string; pr: StagePr }> }>;
        elsewhere?: ElsewherePr[];
      }
    | null
    | undefined,
  seen: (key: string) => boolean,
): PrStageWire | null {
  // Every open PR across the branches it worked on (stageRepos), and its listed PRs in repos it doesn't have.
  const stage = prStageOf(stageRepos(stageInputOf(ci)));
  if (!stage) return null;
  return STAGE_WANTS_YOU.has(stage.kind) && seen(stageSeenKey(stage.key)) ? { ...stage, seen: true } : stage;
}

/** Saved uncommitted files a Restore hasn't put back yet. */
function savedFiles(saved: Record<string, { files: number; restoredAt?: string; restoreError?: string }> | undefined): {
  savedUncommitted?: number;
} {
  const n = Object.values(saved ?? {})
    .filter((u) => !u.restoredAt && !u.restoreError)
    .reduce((sum, u) => sum + u.files, 0);
  return n ? { savedUncommitted: n } : {};
}

function archiveInfo(id: string): { archive?: SessionArchiveInfo } {
  const rec = readArchive(id);
  if (!rec) return {};
  const by = archivedByOf(rec);
  const kept = keptList(rec.kept);
  return {
    archive: {
      ...(by ? { by } : {}),
      worktreeRemoved: rec.worktreeRemoved,
      keptBecause: rec.keptBecause,
      promptCount: rec.summary.promptCount,
      prompts: rec.summary.prompts.map((p) => p.text),
      lastSummary: rec.summary.lastSummary,
      ...(rec.summary.written ? { written: rec.summary.written } : {}),
      ...(rec.buildFolders ? { buildFolders: rec.buildFolders } : {}),
      ...savedFiles(rec.uncommitted),
      ...(kept ? { kept } : {}),
    },
  };
}

/** Newest sign of life (ms): the hook update, Claude's last write, the
 *  `dirigent tree` entry — the same rule as the dashboard's "Last active". */
export function lastActiveMs(w: Pick<SessionWire, 'lastAccessedAt' | 'lastActivity' | 'attention'>): number {
  return Math.max(Date.parse(w.lastAccessedAt) || 0, w.lastActivity ?? 0, w.attention ? Date.parse(w.attention.updatedAt) || 0 : 0);
}

/**
 * Archived sessions' rows, kept between builds of the list: an archived
 * session doesn't change — its Claude is stopped, its worktree mostly gone —
 * and building its row reads its archive (2/3 of /api/sessions' time with
 * fifty of them). A row is built again when its archive file was written
 * (the summary lands after archiving, a Restore records what came back), it
 * was renamed or entered, or your note on it came or went.
 */
export function createArchivedRows(
  archiveFile: (id: string) => string = (id) => path.join(archiveDirFor(id), 'archive.json'),
): (s: WorktreeSession, extra: { hasNote: boolean }, build: () => SessionWire) => SessionWire {
  const rows = new Map<string, { key: string; row: SessionWire }>();
  return (s, extra, build) => {
    if (!s.archivedAt) return build();
    const id = sessionIdFor(s);
    let mtime = 0;
    try {
      mtime = fs.statSync(archiveFile(id)).mtimeMs;
    } catch {
      /* none yet */
    }
    const key = `${s.archivedAt}|${mtime}|${s.title ?? ''}|${s.lastAccessedAt}|${extra.hasNote}`;
    const hit = rows.get(id);
    if (hit?.key === key) return hit.row;
    const row = build();
    rows.set(id, { key, row });
    return row;
  };
}
