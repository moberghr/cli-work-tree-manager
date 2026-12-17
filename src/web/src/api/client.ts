import type { Comment, CommentAuthor, CommentStatus, CommentSide } from '../../../core/comments/comment-types.js';
import type { LastReplyWire, SessionBranchSpan, SessionCommit, SessionHistoryWire, UpdateFromMainWire } from '../../../core/api-types.js';
import { pointParam, type DiffPoint } from '../../../core/diff/diff-points.js';
export type { DiffPoint } from '../../../core/diff/diff-points.js';
export type { SessionBranchSpan, SessionBranchWire, SessionCommit } from '../../../core/api-types.js';
import type { SnoozeChoice } from '../../../core/rail/snooze.js';
import { trackArchive } from './archive-pending.js';
import { archiveQuestion } from '../state/archive-view.js';
import { ask, type AskOptions } from '../state/ask.js';
import type {
  ActivityState,
  AnswerRequest,
  AssistantView,
  PermissionRequest,
  ChecksState,
  CleanupAction,
  CleanupCandidate,
  CleanupState,
  ContextUsage,
  DevServerState,
  DigestResponse,
  DigestSession,
  DiffStat,
  MergeMethod,
  NotifyEvent,
  PresenceReport,
  PromptsResponse,
  PtyStatus,
  RepoShipState,
  RevertRequest,
  RevertResponse,
  SavedPrompt,
  SessionAttention,
  SessionCi,
  ConversationHit,
  SessionArchiveInfo,
  SessionClaudes,
  SessionOverlap,
  ShipAction,
  ShipPr,
  ShipPreflight,
  ShipRequest,
  ShipResponse,
  ShipResult,
} from '../../../core/api-types.js';
import type { FileStatus, Hunk, HunkLine, LineKind, MarkdownContent, ParsedFile } from '../../../core/diff/diff-parse.js';

// Wire types have ONE definition, in core (shared with the server) — see
// core/api-types.ts and core/diff-parse.ts. Re-exported here so SPA code
// keeps importing from api/client.
export type {
  ActivityState,
  AnswerRequest,
  AssistantView,
  PermissionRequest,
  ChecksState,
  CleanupAction,
  CleanupCandidate,
  CleanupState,
  ContextUsage,
  DevServerState,
  DigestResponse,
  DigestSession,
  DiffStat,
  MergeMethod,
  NotifyEvent,
  PresenceReport,
  PromptsResponse,
  PtyStatus,
  RepoShipState,
  RevertRequest,
  RevertResponse,
  SavedPrompt,
  SessionAttention,
  SessionCi,
  ConversationHit,
  SessionArchiveInfo,
  SessionClaudes,
  SessionOverlap,
  ShipAction,
  ShipPr,
  ShipPreflight,
  ShipRequest,
  ShipResponse,
  ShipResult,
};
export type { FileStatus, Hunk, HunkLine, LineKind, MarkdownContent, ParsedFile };
export type { Comment, CommentAuthor, CommentStatus, CommentSide };

export type DiffBase = 'uncommitted' | 'branch';

export interface SessionSummary {
  id: string;
  /** Being archived right now (SessionWire.archiving; this window's own click marks it at once, archive-pending.ts). */
  archiving?: boolean;
  /** Being restored right now (SessionWire.restoring, or this window's own click): in the rail again meanwhile. */
  restoring?: boolean;
  /** Its Claude was stopped while idle and hasn't run since (SessionWire.asleep): opening the session starts it again. */
  asleep?: boolean;
  /** Its folder isn't on disk, so its Claude can't start (SessionWire.folderGone): "Folder gone", and its Terminal tab
   *  offers to forget it (FolderGone.tsx). */
  folderGone?: boolean;
  target: string;
  branch: string;
  isGroup: boolean;
  paths: string[];
  /** Its repos' aliases, one per path (absent from a server before this). */
  repos?: string[];
  /** A session folder: a repo can be added to it (absent from a server before this: read `isGroup`). */
  folder?: boolean;
  baseBranch?: string;
  issueKey?: string;
  createdAt: string;
  /** A repo's own checkout, not a worktree work made: first in its Project card (SessionWire.baseCheckout). */
  baseCheckout?: true;
  lastAccessedAt: string;
  /** Dashboard-only; absent when fetching from the wd -c review server. */
  draftCount?: number;
  commentCount?: number;
  claudeCount?: number;
  /** True when *our* `dirigent web` PTY pool spawned a Claude for this session. */
  ptyStatus?: PtyStatus;
  /** ms-since-epoch of Claude's most recent transcript write for this
   *  worktree — picks up any Claude on the box, not just our pool. */
  lastActivity?: number | null;
  /** Decayed: ≤30 s = 'active', ≤5 min = 'open', else 'stale'. */
  activityState?: ActivityState;
  /** Published user comments not yet surfaced to Claude. Drops to zero
   *  once the UserPromptSubmit hook fires inside a live Claude here. */
  pendingForClaudeCount?: number;
  /** Hook-driven agent status (attention inbox); null/absent until the
   *  session's Claude fires a hook under a full `dirigent web`. */
  attention?: SessionAttention | null;
  /** Working-tree change vs HEAD across the session's repos (tracked
   *  numstat + untracked files). Null until computed — the server fills it
   *  in the background and caches it briefly, so it may lag a few seconds. */
  diffStat?: DiffStat | null;
  /** Set when the session was archived: PTY stopped, worktree + branch +
   *  conversation kept, hidden from the rail/inbox by default. */
  archivedAt?: string | null;
  /** Other live sessions changing some of the same files (merge conflict
   *  ahead); absent when none. */
  overlaps?: SessionOverlap[];
  /** Claudes running for it right now, wherever they were started. */
  /** Its agent processes running right now (the same as `claudes`, the old name). */
  agents?: SessionClaudes;
  claudes?: SessionClaudes;
  /** The agent it runs, and what work can do with it. */
  agent?: import('../../../core/api-types.js').SessionAgentWire;
  /** The account (login) its agent runs on; absent = the default account. */
  account?: string;
  /** What its archive kept (archived sessions). */
  archive?: SessionArchiveInfo;
  /** Its name: yours, else its first prompt, else its Jira key. */
  title?: string | null;
  /** Snoozed out of the Inbox right now: until when, or null for "until it changes". */
  snoozed?: { until: string | null };
  /** Behind its main branch, as of the last fetch (absent when level). */
  behind?: { base: string; commits: number; conflicts: boolean; stacked?: true };
  /** The session that started this one (a coordinator's child): the rail nests it under it. */
  startedBy?: string;
  /** The live session it is stacked on (stack.ts). */
  stackedOn?: { id: string; branch: string; title?: string };
  /** How many live sessions are stacked on this one. */
  stackedChildren?: number;
  /** You have notes on it. */
  hasNote?: boolean;
  /** You asked to keep it once its PR merges (it isn't archived then). */
  keepAfterMerge?: true;
  /** What it waits on that isn't done yet: out of the Inbox meanwhile. */
  blockedBy?: import('../../../core/api-types.js').BlockerWire[];
  /** It was stacked on a session that merged and is archived: it should move onto main. */
  stackParentMerged?: { id: string; branch: string };
  /** Every branch it worked on, when more than one (session-branches.ts): the header's Branches line. */
  branches?: import('../../../core/api-types.js').SessionBranchWire[];
  /** Repos checked out on another branch than `branch` (null = detached). */
  onOtherBranch?: Array<{ repo: string; branch: string | null; noGit?: true }>;
  titleIsYours?: boolean;
  /** How full its Claude conversation is; null before the first reply. */
  context?: ContextUsage | null;
  /** Unresolved review threads on its open PRs, waiting on you. */
  openReviewThreads?: number;
  /** Replies its Claude drafted on those threads, for you to post. */
  replyDrafts?: number;
  /** Where its pull request stands (pr-stage.ts); `seen` once you looked at it there. */
  prStage?: import('../../../core/api-types.js').PrStageWire;
  /** Its own review (its Review tab): being prepared, ready or failed, and whether you have looked since. */
  localReview?: import('../../../core/api-types.js').SessionLocalReviewWire;
  /** Its plan (its Plan tab): to review, changes asked or approved, and whether you have looked since it came in. */
  plan?: import('../../../core/plan/plan-types.js').SessionPlanWire;
}

// ---- Ship / archive ---------------------------------------------------

export function fetchShipPreflight(sessionId: string): Promise<ShipPreflight> {
  return getJson(`/api/sessions/${encodeURIComponent(sessionId)}/ship`);
}

/** push: publish the branch. create-pr: push if needed, then open a PR
 *  (draft optional). merge: merge exactly `repos`, each at the PR head the
 *  user was shown (refused if it moved; all validated before any merges);
 *  the session is archived only when every repo is done afterwards. */
export function ship(sessionId: string, body: ShipRequest): Promise<ShipResponse> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/ship`, body);
}

/**
 * Archive or restore. An Archive asks first (`archiveQuestion`, naming `opts.name`), unless the caller asked
 * already (`opts.asked`: the bulk bar, once for all). When something is still waiting in the session
 * (replies to post, notes for its Claude, a Claude mid-turn), the server
 * says what; `confirm` asks whether to archive anyway (the page's own
 * dialog by default, `ask`: the macOS desktop app's webview has no `window.confirm`). Declined: rejects, cancelled, with what was waiting.
 */
export async function setArchived(
  sessionId: string,
  archived: boolean,
  confirm: Confirm = ask,
  opts: { name?: string; asked?: boolean } = {},
): Promise<{ ok: true; warnings?: string[] }> {
  if (archived && !opts.asked && !(await confirm(archiveQuestion(opts.name), { ok: 'Archive' }))) {
    throw Object.assign(new Error('Not archived'), { cancelled: true });
  }
  // Every caller's button shows it running, wherever you come back to it.
  return trackArchive(sessionId, archived, sendArchived(sessionId, archived, confirm, opts.name));
}

/** An archive the user called off ("Archive it anyway?" → Cancel): their choice, not a failure to show. */
export const archiveCancelled = (err: unknown): boolean => (err as { cancelled?: unknown } | null)?.cancelled === true;

/** A yes/no question, answered now or later: its text, and how it reads besides (a title, what it lists, its OK). */
type Confirm = (question: string, opts?: AskOptions) => boolean | Promise<boolean>;

async function sendArchived(
  sessionId: string,
  archived: boolean,
  confirm: Confirm,
  name?: string,
): Promise<{ ok: true; warnings?: string[] }> {
  const url = `/api/sessions/${encodeURIComponent(sessionId)}/archive`;
  const send = (force: boolean, stopHolders = false) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived, ...(force ? { force: true } : {}), ...(stopHolders ? { stopHolders: true } : {}) }),
    });
  let res = await send(false);
  if (res.status === 409 && !archived) {
    // Restore: something still runs from its old folder (a dev server its Claude left running).
    const body = (await res.json().catch(() => ({}))) as { holders?: string[]; error?: string };
    const holders = body.holders ?? [];
    if (holders.length === 0) throw new Error(body.error ?? `409 for ${url}`);
    if (!(await confirm('Still running from its old folder:', { title: 'Stop it and restore?', items: holders, ok: 'Stop and restore' }))) {
      throw Object.assign(new Error(body.error ?? 'Not restored'), { cancelled: true });
    }
    res = await send(false, true);
  } else if (res.status === 409) {
    const body = (await res.json().catch(() => ({}))) as { blocked?: string[]; error?: string };
    const waiting = body.blocked ?? [];
    const title = `Archive ${name ? `“${name}”` : 'it'} anyway?`;
    if (!(await confirm('Still waiting in this session:', { title, items: waiting, ok: 'Archive anyway', danger: true }))) {
      throw Object.assign(new Error(`Not archived: ${waiting.join('; ')}`), { cancelled: true });
    }
    res = await send(true);
  }
  const json = (await res.json().catch(() => ({}))) as { ok?: true; error?: string; warnings?: unknown };
  if (!res.ok) throw new Error(json.error ?? `${res.status} for ${url}`);
  // A Restore's warnings (a repo not in your config any more, so not set up): told to the dashboard, whichever
  // button restored it (the header, a row, the bulk bar, a conversation hit, the rail's menu).
  const warnings = Array.isArray(json.warnings) ? json.warnings.filter((w): w is string => typeof w === 'string') : [];
  if (warnings.length) announceRestoreWarnings(sessionId, warnings, archived ? 'Archived' : 'Restored');
  return warnings.length ? { ok: true, warnings } : { ok: true };
}

/** The event a Restore's warnings go out as (`RESTORE_WARNINGS`, detail `{sessionId, warnings, what}`: what is 'Archived' or 'Restored'); DashboardApp shows them. */
export const RESTORE_WARNINGS = 'work:restore-warnings';

function announceRestoreWarnings(sessionId: string, warnings: string[], what: 'Archived' | 'Restored'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(RESTORE_WARNINGS, { detail: { sessionId, warnings, what } }));
}

/**
 * The event an action's warnings go out as when the view that asked goes away with the answer (Fix it myself opens
 * its session): detail `{what, warnings}`; DashboardApp toasts them, as a Restore's.
 */
export const ACTION_WARNINGS = 'work:action-warnings';

export function announceWarnings(what: string, warnings: string[]): void {
  if (typeof window === 'undefined' || !warnings.length) return;
  window.dispatchEvent(new CustomEvent(ACTION_WARNINGS, { detail: { what, warnings } }));
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    throw new Error(`${res.status} ${res.statusText} for ${path}`);
  }
  return res.json() as Promise<T>;
}

type PrReply = import('../../../core/api-types.js').PrReply;

/** Review threads handed to the session's Claude, and the replies it drafted. */
export function fetchReplies(sessionId: string): Promise<import('../../../core/api-types.js').RepliesWire> {
  return getJson<import('../../../core/api-types.js').RepliesWire>(`/api/sessions/${encodeURIComponent(sessionId)}/replies`).then((r) => ({
    replies: r.replies,
    waiting: r.waiting ?? [],
  }));
}

async function sendJson<T>(method: 'PUT' | 'DELETE' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `${res.status} for ${path}`);
  return json;
}

const replyPath = (sessionId: string, threadId: string) =>
  `/api/sessions/${encodeURIComponent(sessionId)}/replies/${encodeURIComponent(threadId)}`;

export function editReply(sessionId: string, threadId: string, body: string): Promise<{ reply: PrReply }> {
  return sendJson('PUT', replyPath(sessionId, threadId), { body });
}

export function discardReply(sessionId: string, threadId: string): Promise<{ ok: boolean }> {
  return sendJson('DELETE', replyPath(sessionId, threadId));
}

/** Post the reply from your GitHub account; `resolve` also resolves the thread. */
export function postReply(
  sessionId: string,
  threadId: string,
  body: string,
  resolve: boolean,
): Promise<{ ok: true; url: string; resolved: boolean }> {
  return sendJson('POST', `${replyPath(sessionId, threadId)}/post`, { body, resolve });
}

/** What work is doing in the background, and what it decided (the Activity panel). */
export function fetchActivity(): Promise<import('../../../core/api-types.js').ActivityWire> {
  return getJson('/api/activity');
}

/** Each agent's plan limits as last read, and the tokens used today and this week (GET /api/usage). */
export function fetchUsage(): Promise<import('../../../core/api-types.js').UsageWire> {
  return getJson('/api/usage');
}

/** The live sessions; with `withArchived`, the archived ones too (they're asked for only where shown). */
/** Its agent's newest message as it wrote it (GET …/last-reply), or null when there is none. */
export function fetchLastReply(sessionId: string): Promise<string | null> {
  return getJson<LastReplyWire>(`/api/sessions/${encodeURIComponent(sessionId)}/last-reply`).then((r) => r.text);
}

/** The agent's accounts (GET /api/accounts): each login new sessions can use, and which one is the default. */
export function fetchAccounts(): Promise<import('../../../core/api-types.js').AccountsWire> {
  return getJson('/api/accounts');
}

/**
 * Move a session's Claude to another account (POST /api/sessions/:id/account): switched at once (even
 * mid-turn: `interrupted`), or recorded for its next start. Throws the server's reason when refused.
 */
type AccountSetup = import('../../../core/api-types.js').AccountSetupWire;

/** What copying `from`'s setup to `to` would do (a read). Throws the server's reason when refused. */
export async function fetchAccountSetupPlan(to: string, from: string): Promise<AccountSetup> {
  const res = await fetch(`/api/accounts/${encodeURIComponent(to)}/setup?from=${encodeURIComponent(from)}`);
  const body = (await res.json().catch(() => ({}))) as AccountSetup & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `setup: ${res.status}`);
  return body;
}

/** Copy `from`'s setup to `to`; resolves with each thing and how it went. */
export async function copyAccountSetup(to: string, from: string): Promise<AccountSetup> {
  const res = await fetch(`/api/accounts/${encodeURIComponent(to)}/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from }),
  });
  const body = (await res.json().catch(() => ({}))) as AccountSetup & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `copy setup: ${res.status}`);
  return body;
}

/** Move every session on another account to `name` (POST /api/accounts/:name/sessions). Throws the server's reason when refused. */
type SessionShown = import('../../../core/api-types.js').SessionShownWire;
type PaneTab = NonNullable<SessionShown['pane']>['tab'];

/** The file a session shows beside its terminal (GET …/show), or none. */
export async function fetchSessionShown(sessionId: string): Promise<SessionShown> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`);
  if (!res.ok) return { shown: null };
  return (await res.json()) as SessionShown;
}

/** Show a file of the session beside its terminal (POST …/show). Throws the server's reason when refused. */
export async function showSessionFile(sessionId: string, repo: string, path: string): Promise<SessionShown> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ repo, path }),
  });
  const body = (await res.json().catch(() => ({}))) as SessionShown & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `show: ${res.status}`);
  return body;
}

/** Show a file by where it is on disk (POST …/show {file}): a session's file, or one in its agent's scratch folder — a
 *  path clicked in the terminal. Throws the server's reason when refused. */
export async function showSessionPath(sessionId: string, file: string): Promise<SessionShown> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file }),
  });
  const body = (await res.json().catch(() => ({}))) as SessionShown & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `show: ${res.status}`);
  return body;
}

/** A shown scratch file's text (GET …/show/text), as the Code tab's read answers. */
export async function fetchShownText(sessionId: string): Promise<{ text: string | null; reason?: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show/text`);
  const body = (await res.json().catch(() => ({}))) as { text?: string | null; reason?: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `read: ${res.status}`);
  return { text: body.text ?? null, ...(body.reason ? { reason: body.reason } : {}) };
}

/** Stop showing it (DELETE …/show). */
/** Open the pane beside the session's terminal on one of its views (POST …/show {view}). Throws the server's reason when refused. */
export async function openSessionPane(
  sessionId: string,
  view: PaneTab,
  place?: { repo: string; path: string; line?: number },
): Promise<SessionShown> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ view, ...(place ?? {}) }),
  });
  const body = (await res.json().catch(() => ({}))) as SessionShown & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `open: ${res.status}`);
  return body;
}

export async function closeSessionShown(sessionId: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/show`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`close: ${res.status}`);
}

/** You looked at a session's review: it leaves the Inbox (POST …/review/seen). Never throws: a mark that fails shows again. */
export async function markSessionReviewSeen(sessionId: string): Promise<void> {
  await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/review/seen`, { method: 'POST' }).catch(() => undefined);
}

/** Dismiss a note of a session's review (`undo`: bring it back); resolves with the review as it is kept now. */
export async function dismissSessionReviewNote(sessionId: string, noteId: string, undo = false): Promise<SessionReview> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/review/dismiss`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: noteId, ...(undo ? { undo: true } : {}) }),
  });
  const body = (await res.json().catch(() => ({}))) as SessionReview & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `dismiss: ${res.status}`);
  return body;
}

/** Whether a session's kept review is of its changes as they are now (GET …/review/current); true when it can't be told. */
export async function fetchSessionReviewCurrent(sessionId: string): Promise<boolean> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/review/current`);
  if (!res.ok) return true;
  const body = (await res.json().catch(() => ({}))) as { current?: boolean };
  return body.current !== false;
}

export async function moveAllSessionsToAccount(name: string): Promise<import('../../../core/api-types.js').AccountSwitchAllWire> {
  const res = await fetch(`/api/accounts/${encodeURIComponent(name)}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `move all: ${res.status}`);
  return body as import('../../../core/api-types.js').AccountSwitchAllWire;
}

export async function switchSessionAccount(sessionId: string, to: string): Promise<import('../../../core/api-types.js').AccountSwitchWire> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/account`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to }),
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let why = '';
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (typeof parsed.error === 'string') why = parsed.error;
    } catch {
      /* not JSON */
    }
    throw new Error(why || text || `${res.status} ${res.statusText}`);
  }
  return JSON.parse(text) as import('../../../core/api-types.js').AccountSwitchWire;
}

// ---- the Accounts page (account-routes.ts) ----

/** A refused account change: the reason, and for a removal the sessions on it (`archived` ones can be forced past). */
export class AccountChangeError extends Error {
  constructor(
    message: string,
    readonly sessions: string[] = [],
    readonly kind?: 'live' | 'archived',
  ) {
    super(message);
  }
}

async function accountCall<T>(method: 'POST' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const b = (await res.json().catch(() => ({}))) as import('../../../core/api-types.js').AccountRefusalWire & T;
  if (!res.ok) throw new AccountChangeError(b.error || `${res.status} ${res.statusText}`, b.sessions ?? [], b.kind);
  return b;
}

/** GET /api/connections: what Dirigent is connected to (Settings → Connections). `fresh`: ask each again now. */
export async function fetchConnections(fresh = false): Promise<import('../../../core/connections/connection-types.js').ConnectionsWire> {
  const res = await fetch(`/api/connections${fresh ? '?fresh=1' : ''}`);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return (await res.json()) as import('../../../core/connections/connection-types.js').ConnectionsWire;
}
async function connectionLogin(method: 'POST' | 'DELETE', id: string): Promise<{ id?: string }> {
  const res = await fetch(`/api/connections/${encodeURIComponent(id)}/login`, { method, headers: { 'Content-Type': 'application/json' } });
  const b = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok) throw new Error(b.error || `${res.status} ${res.statusText}`);
  return b;
}
/** Start a connection's login terminal in the PTY host (Jira's Sign in); its id, for the terminal. */
export const startConnectionLogin = (id: string) => connectionLogin('POST', id).then((r) => r.id ?? '');
/** Stop it; the connection is asked again. */
export const stopConnectionLogin = (id: string) => connectionLogin('DELETE', id).then(() => undefined);

const accountPath = (name: string) => `/api/accounts/${encodeURIComponent(name)}`;

/** Record a new account (POST /api/accounts); its folder defaults to ~/.claude-<name>. */
export const addAccount = (name: string, folder?: string) =>
  accountCall<import('../../../core/api-types.js').AccountAddWire>('POST', '/api/accounts', { name, ...(folder ? { folder } : {}) });
/** New sessions use this account. */
export const makeDefaultAccount = (name: string) => accountCall<{ ok: true }>('POST', `${accountPath(name)}/default`);
/** Forget an account (its folder stays); `force` past archived sessions on it. */
export const removeAccount = (name: string, force = false) =>
  accountCall<{ ok: true }>('DELETE', `${accountPath(name)}${force ? '?force=1' : ''}`);
/** Start the account's login terminal in the PTY host; its id, for the terminal. */
export const startAccountLogin = (name: string) =>
  accountCall<import('../../../core/api-types.js').AccountLoginWire>('POST', `${accountPath(name)}/login`).then((r) => r.id);
/** Stop it (work's skills then go into a new account's folder). */
export const stopAccountLogin = (name: string) => accountCall<{ ok: true }>('DELETE', `${accountPath(name)}/login`).then(() => undefined);

export function fetchSessions(withArchived = false): Promise<SessionSummary[]> {
  return getJson<{ sessions: SessionSummary[] }>(`/api/sessions${withArchived ? '?archived=1' : ''}`).then((r) => r.sessions);
}

export interface ReviewContext {
  mode: 'review';
  scopeLabel: string;
  repos: { name: string }[];
  /** Current branch of the primary repo (`git rev-parse --abbrev-ref HEAD`).
   *  Drives the "<headBranch> vs <base>" comparison title. Undefined in
   *  detached-HEAD state or when not resolvable. */
  headBranch?: string;
  /** When true, the comment UI is hidden — the SPA still renders the
   *  diff with live updates, but the user can't post / draft / submit. */
  readOnly?: boolean;
  /** True when the SPA is hydrated from inlined boot data (no server).
   *  Used to suppress SSE attempts and live-only UI affordances. */
  staticMode?: boolean;
  /** Initial diff scope to display. Honors `wd --branch`. The user can
   *  toggle to the other scope in-browser. */
  initialBase?: DiffBase;
}

interface StaticBoot {
  context: ReviewContext;
  /** New shape: both scopes pre-computed when both are available. */
  diffs?: {
    uncommitted: ScopeDiff;
    branch?: ScopeDiff;
  };
  /** Legacy single-scope payload. Always written for backward compat. */
  diff: ScopeDiff;
}

interface ScopeDiff {
  repos: RepoData[];
  /** Echoed by `/api/diff` and inlined by renderStatic: `HEAD` for
   *  uncommitted, the actual branch name (e.g. `origin/main`) for
   *  branch mode. */
  resolvedBase?: string;
}

/** Returns the boot payload when the page was opened as a static file
 *  rather than served by `wd -c` / `dirigent web`. */
function getBoot(): StaticBoot | null {
  const w = window as unknown as { __WD_BOOT__?: StaticBoot };
  return w.__WD_BOOT__ ?? null;
}

export function isStaticMode(): boolean {
  return getBoot() !== null;
}
export interface DashboardContext {
  mode: 'dashboard';
  /** The dev server (`dirigent web --dev`): this checkout's build beside the real dirigent web. */
  dev?: boolean;
  /** The demo world (`dirigent web --demo`, or one dirigent web started for the tour): nothing in it is real. */
  demo?: boolean;
  /** A demo world started for the guided tour: the dashboard to go back to when it ends (guided-tour.md). */
  tour?: { returnTo: string };
}
export type AppContext = ReviewContext | DashboardContext;

export function fetchContext(): Promise<AppContext> {
  const boot = getBoot();
  if (boot) return Promise.resolve(boot.context);
  return getJson<AppContext>('/api/context');
}

export interface ScopeDiffResult {
  repos: RepoData[];
  resolvedBase?: string;
  /** Current branch of the primary repo. Surfaced here (not just in
   *  ReviewContext) because work-web scope views synthesize their context
   *  from the URL hash and read the branch off the diff instead. */
  headBranch?: string;
}

/**
 * Fetch the diff for the current scope and base. Static mode reads from
 * the inlined boot (covers both bases when present); server mode hits
 * `/api/diff?base=…`.
 *
 * Returns the boot's legacy `diff` when the boot doesn't carry the new
 * `diffs.<base>` shape — keeps old static HTML from earlier `wd` builds
 * working until the user regenerates.
 */
export function fetchScopeDiff(base: DiffBase = 'uncommitted'): Promise<ScopeDiffResult> {
  const boot = getBoot();
  if (boot) {
    if (boot.diffs?.[base]) return Promise.resolve(boot.diffs[base]!);
    return Promise.resolve(boot.diff);
  }
  const q = base === 'branch' ? '?base=branch' : '';
  return getJson<ScopeDiffResult>(`/api/diff${q}`);
}

/** Reports which scopes have data inlined. Used to decide whether to
 *  show the "Since branch" toggle in static mode — if the renderer
 *  couldn't find a parent, the toggle won't help. */
export function staticHasBranchScope(): boolean {
  return !!getBoot()?.diffs?.branch;
}

/** Endpoint of a checkpoint range. `'working'` is the live working tree
 *  (only valid on the `to` side); numbers are checkpoint ids. */
export type CheckpointRangeEnd = number | 'working';

/**
 * Fetch a diff for a registered scope from the shared `dirigent web` server.
 * Used by URLs like `/diff/<hash>` and `/review/<hash>` where the SPA is
 * served by `dirigent web` and a `wd` invocation has registered the scope.
 *
 * When `range` is provided, the server resolves each endpoint to the
 * commit captured at that checkpoint and returns a diff between them
 * (instead of the default HEAD-vs-working). The `base` parameter is
 * ignored in range mode.
 */
export function fetchScopeDiffByHash(
  hash: string,
  base: DiffBase = 'uncommitted',
  range?: { from: number; to: CheckpointRangeEnd },
): Promise<ScopeDiffResult> {
  const params = new URLSearchParams();
  if (range) {
    params.set('from', String(range.from));
    params.set('to', String(range.to));
  } else if (base === 'branch') {
    params.set('base', 'branch');
  }
  const q = params.toString();
  return getJson<ScopeDiffResult>(`/api/scopes/${encodeURIComponent(hash)}/diff${q ? `?${q}` : ''}`);
}

export interface FileLinesResult {
  /** Requested slice (may be shorter than asked when the file ends first). */
  lines: string[];
  /** Echoed 1-based first line of `lines`. */
  start: number;
  /** Total line count of the file at this ref. */
  totalLines: number;
  /** True when there is nothing further below to expand. */
  eof: boolean;
}

/** Fetch a range of file lines to reveal unchanged context around a hunk.
 *  `hash` selects the scope-mounted endpoint (`dirigent web`); pass undefined
 *  for the standalone diff-server route. `ref` is omitted for the common
 *  working-tree case. */
export function fetchFileLines(
  hash: string | undefined,
  repo: string,
  filePath: string,
  start: number,
  end: number,
  ref?: string,
): Promise<FileLinesResult> {
  const params = new URLSearchParams({
    repo,
    path: filePath,
    start: String(start),
    end: String(end),
  });
  if (ref) params.set('ref', ref);
  const base = hash ? `/api/scopes/${encodeURIComponent(hash)}/file-lines` : '/api/file-lines';
  return getJson<FileLinesResult>(`${base}?${params.toString()}`);
}

export interface CheckpointEntry {
  id: number;
  ts: string;
  label?: string;
  /** Per-repo commit sha (null when the repo had no HEAD at capture
   *  time — diffs treat that side as the empty tree). */
  repos: Record<string, string | null>;
  /** Per repo, the branch checked out when it was taken (absent on turns from before): a change from the turn
   *  before is a branch switch. */
  branches?: Record<string, string | null>;
}

export function fetchCheckpoints(hash: string): Promise<CheckpointEntry[]> {
  return getJson<{ entries: CheckpointEntry[] }>(`/api/scopes/${encodeURIComponent(hash)}/checkpoints`).then((r) => r.entries);
}

/** Lazily generate (or return the cached) one-line Claude summary of what
 *  changed at a checkpoint. The server caches it in the manifest `label`. */
export function fetchCheckpointSummary(hash: string, id: number): Promise<{ label: string }> {
  return postJson<{ label: string }>(`/api/scopes/${encodeURIComponent(hash)}/checkpoints/${id}/summary`, {});
}

export interface CommentInput {
  repo?: string;
  file?: string;
  line?: number;
  side?: CommentSide;
  body: string;
  status?: CommentStatus;
  lineContent?: string;
  parentId?: string;
  author?: CommentAuthor;
}

async function postJson<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`);
  return res.json() as Promise<T>;
}

/** The Terminal tab's measurements, for work's debug log (terminal-perf.ts). Best effort: a failure loses only them. */
export function sendTerminalPerf(report: import('../../../core/api-types.js').TerminalPerfWire): void {
  void fetch('/api/terminal-perf', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(report),
    keepalive: true,
  }).catch(() => undefined);
}

export function fetchComments(): Promise<Comment[]> {
  return getJson<{ comments: Comment[] }>('/api/comments').then((r) => r.comments);
}

export function postComment(input: CommentInput): Promise<{ comments: Comment[] }> {
  return postJson<{ comments: Comment[] }>('/api/comments', input);
}

export async function deleteComment(id: string): Promise<{ comments: Comment[] }> {
  const res = await fetch(`/api/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<{ comments: Comment[] }>;
}

export function submitReview(summary: string): Promise<{ comments: Comment[]; count: number }> {
  return postJson<{ comments: Comment[]; count: number }>('/api/submit-review', { summary });
}

export function discardReview(): Promise<{ comments: Comment[]; discarded: number }> {
  return postJson<{ comments: Comment[]; discarded: number }>('/api/discard-review', {});
}

export function postDone(): Promise<{ ok: boolean; count: number }> {
  return postJson<{ ok: boolean; count: number }>('/api/done', {});
}

export interface RepoData {
  name: string;
  root: string;
  files: ParsedFile[];
  /** Per-repo parent branch the diff was computed against. Present on
   *  scope and session diffs from `dirigent web`; absent on static boot. For
   *  group worktrees, sub-repos may have different parents — UI labels
   *  can show this value rather than the top-level `resolvedBase`
   *  (which is just the primary repo's value, for the sidebar header). */
  resolvedBase?: string;
}

export interface SessionDiff {
  sessionId: string;
  /** Which scope was requested. */
  base?: DiffBase;
  /** The actual ref the diff is against — `HEAD` for uncommitted,
   *  or the resolved parent branch (e.g. `dev`, `origin/main`) for
   *  branch mode. UI uses this for labelling. */
  resolvedBase?: string;
  repos: RepoData[];
}

/** How far you have looked at a session's diff (diff-seen.ts): the newest turn on screen then. */
export function fetchDiffSeen(sessionId: string): Promise<import('../../../core/api-types.js').DiffSeen | null> {
  return getJson<{ seen: import('../../../core/api-types.js').DiffSeen | null }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/diff-seen`,
  ).then((r) => r.seen);
}

/** You looked as far as this turn (only moves forward). Returns the mark as stored after. */
export async function markDiffSeen(
  sessionId: string,
  checkpointId: number,
  ts?: string,
  /** The mark's turn number as this page's list has it now: its time, or null (gone): a re-baseline, told to the server. */
  marked?: { checkpointId: number; ts: string | null },
): Promise<import('../../../core/api-types.js').DiffSeen | null> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/diff-seen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkpointId, ...(ts ? { ts } : {}), ...(marked ? { marked } : {}) }),
  });
  if (!res.ok) throw new Error(`diff-seen: ${res.status}`);
  // The mark as stored after, with your looks (null from a server that doesn't say).
  const body = (await res.json().catch(() => null)) as { seen?: import('../../../core/api-types.js').DiffSeen } | null;
  return body?.seen ?? null;
}

/** Where the session's diff has a page of its own (the one `wd` opens); sets that page up first (a POST). */
export async function sessionDiffPage(sessionId: string): Promise<string> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/diff-page`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !body.url) throw new Error(body.error ?? `diff-page: ${res.status}`);
  return body.url;
}

/** A session's diff: a scope (uncommitted, since branch), or a range between two points (diff-points.ts). */
export function fetchSessionDiff(
  sessionId: string,
  base: DiffBase = 'uncommitted',
  range?: { from: DiffPoint; to: DiffPoint },
): Promise<SessionDiff> {
  const q = range
    ? `?from=${encodeURIComponent(pointParam(range.from))}&to=${encodeURIComponent(pointParam(range.to))}`
    : base === 'branch'
      ? '?base=branch'
      : '';
  return getJson<SessionDiff>(`/api/sessions/${encodeURIComponent(sessionId)}/diff${q}`);
}

/** A session's history: its turns (checkpoints, one per Claude instruction, taken when
 *  its turn ends; the first is the baseline) and its commits since the branch's base. */
export function fetchSessionHistory(
  sessionId: string,
): Promise<{ scopeHash: string; entries: CheckpointEntry[]; commits: SessionCommit[]; spans: SessionBranchSpan[] }> {
  return getJson<SessionHistoryWire>(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`).then((r) => ({
    scopeHash: r.scopeHash,
    entries: r.entries,
    commits: r.commits ?? [],
    spans: r.branchSpans ?? [],
  }));
}

/** What the dashboard shows, for the Ctrl+K assistant's context. */
export function reportAssistantView(view: AssistantView): Promise<{ ok: true }> {
  return postJson('/api/assistant/context', view);
}

/** Out of the Inbox for 2 hours, until tomorrow 9:00, or until its status changes (snooze.ts). */
export function snoozeSession(
  s: Pick<SessionSummary, 'id' | 'openReviewThreads' | 'prStage'>,
  choice: SnoozeChoice,
): Promise<{ ok: true }> {
  const what = typeof choice === 'string' ? { for: choice } : { until: choice.until };
  const stage = s.prStage ? { prStage: { kind: s.prStage.kind, key: s.prStage.key } } : {};
  return postJson(`/api/sessions/${encodeURIComponent(s.id)}/snooze`, { ...what, openReviewThreads: s.openReviewThreads ?? 0, ...stage });
}

export async function unsnoozeSession(sessionId: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/snooze`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`${res.status} unsnoozing`);
}

/** A prompt for a session's Claude, sent like a review comment: pushed into a
 *  terminal the dashboard owns, or delivered on its next turn — never typed
 *  over a prompt. (Prompts ▾, the bulk bar.) */
export async function sendPromptToSession(sessionId: string, body: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ side: 'general', status: 'published', body }),
  });
  if (!res.ok) throw new Error(`send failed (${res.status})`);
}

export type UpdateFromMainResult = UpdateFromMainWire['results'][number];

/** Fetch, then rebase (never pushed) or merge main in (pushed); conflicts aborted. One result per repo. */
/** A stacked session whose parent merged: onto main (only its own commits on top). */
export async function retargetSession(sessionId: string): Promise<UpdateFromMainResult[]> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/retarget`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as Partial<UpdateFromMainWire> & { error?: string };
  if (!res.ok || !body.results) throw new Error(body.error ?? `moving onto main failed (${res.status})`);
  return body.results;
}

export async function updateFromMain(sessionId: string): Promise<UpdateFromMainResult[]> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/update-from-main`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as Partial<UpdateFromMainWire> & { error?: string };
  if (!res.ok || !body.results) throw new Error(body.error ?? `update failed (${res.status})`);
  return body.results;
}

/** "Catch me up": a few sentences on where a session stands (written once per conversation growth). */
export async function catchUpSession(sessionId: string): Promise<{ text: string; at: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/catch-up`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { catchUp?: { text: string; at: string } | null; error?: string };
  if (!res.ok || !body.catchUp) throw new Error(body.error ?? `catching up failed (${res.status})`);
  return body.catchUp;
}

/** The user opened a session that wanted attention — clear its unseen flag (and its PR stage's, when that brought it back). */
export function markSessionSeen(sessionId: string, prStage?: { kind: string; key: string } | null): Promise<{ ok: true }> {
  return postJson(
    `/api/sessions/${encodeURIComponent(sessionId)}/seen`,
    prStage ? { prStage: { kind: prStage.kind, key: prStage.key } } : {},
  );
}

/** Allow / Deny the permission prompt a session is blocked on. Throws with
 *  the server's reason when it refused to type (already answered, a
 *  different prompt on screen, not running in the PTY host). */
export async function answerPermission(sessionId: string, req: AnswerRequest): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/answer`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `answer failed (${res.status})`);
  }
}

/** Name a session; an empty title goes back to the automatic name. */
export async function renameSession(sessionId: string, title: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/title`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!res.ok) throw new Error(`renaming failed (${res.status})`);
}

type SessionReview = import('../../../core/api-types.js').SessionReviewWire;
async function reviewCall<T>(sessionId: string, tail: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/review${tail}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `failed (${res.status})`);
  return out;
}
/** The review kept for a session's own changes (its Review tab), or that none is. */
export const fetchSessionReview = (sessionId: string): Promise<SessionReview> => reviewCall(sessionId, '');
/**
 * Prepare it now (a repo of a session folder, else all with changes): answers "running" at once. `also`: what this
 * one review should pay attention to, beside the points set for every review.
 */
export const prepareSessionReview = (sessionId: string, repo?: string, also?: string): Promise<SessionReview> =>
  reviewCall(sessionId, '', { ...(repo ? { repo } : {}), ...(also?.trim() ? { also: also.trim() } : {}) });
/** The diff the kept review was made of. */
export const fetchSessionReviewDiff = (sessionId: string): Promise<{ files: import('../../../core/diff/diff-parse.js').ParsedFile[] }> =>
  reviewCall(sessionId, '/diff');
/** Hand these notes of it to the session's agent; answers how many went. */
export const sendSessionReviewNotes = (sessionId: string, ids: string[]): Promise<number> =>
  reviewCall<{ sent: number }>(sessionId, '/send', { ids }).then((r) => r.sent);

/** Hand a session review's recommendation to its agent, with what you decided (empty: it is asked to lay the question out). */
export const sendSessionReviewRecommendation = (sessionId: string, decision: string): Promise<{ decided: boolean }> =>
  reviewCall<{ decided: boolean }>(sessionId, '/recommendation', decision.trim() ? { decision: decision.trim() } : {});

// ---- A session's plan (its Plan tab; session-plan-routes.ts) -------------------------------------------------------

type PlanWire = import('../../../core/plan/plan-types.js').PlanWire;
type PlanMode = import('../../../core/plan/plan-types.js').PlanMode;
type PlanCritic = import('../../../core/plan/plan-types.js').PlanRecord['critic'];

/** GET …/plan/revision/:n — an earlier revision, to read. */
export interface PlanRevisionWire {
  rev: number;
  at: string;
  plan: import('../../../core/plan/plan-types.js').Plan;
  lint: Array<import('../../../core/plan/plan-types.js').LintFinding & { label: string }>;
  elements: import('../../../core/plan/plan-types.js').PlanElementWire[];
}

/** A plan route: GET without a body, POST with one; a refusal (409 and the like) rejects with the server's words. */
async function planCall<T>(sessionId: string, tail: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/plan${tail}`, {
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `failed (${res.status})`);
  return out;
}
/** The session's plan mode and its plan as the tab shows it (none submitted: `current` null). */
export const fetchSessionPlan = (sessionId: string): Promise<PlanWire> => planCall(sessionId, '');
/** An earlier revision of it, to read. */
export const fetchPlanRevision = (sessionId: string, n: number): Promise<PlanRevisionWire> => planCall(sessionId, `/revision/${n}`);
/** The plan against what the session changed; `{none: true}` with no plan. */
export const fetchPlanResult = (sessionId: string): Promise<import('../../../core/plan/plan-types.js').PlanResult | { none: true }> =>
  planCall(sessionId, '/result');
/** Where the plan's export is (Markdown with its answers, or the plan's JSON). */
export const planExportUrl = (sessionId: string, format: 'md' | 'json'): string =>
  `/api/sessions/${encodeURIComponent(sessionId)}/plan/export?format=${format}`;
/** The plan's export as text (Copy as Markdown). */
export async function fetchPlanExport(sessionId: string, format: 'md' | 'json' = 'md'): Promise<string> {
  const res = await fetch(planExportUrl(sessionId, format));
  const text = await res.text();
  if (!res.ok) {
    let error: string | undefined;
    try {
      error = (JSON.parse(text) as { error?: string }).error;
    } catch {
      /* not JSON: say the status */
    }
    throw new Error(error ?? `failed (${res.status})`);
  }
  return text;
}
/** Comment on an element of the current revision, or reply in a thread (`parentId`). */
export const postPlanComment = (
  sessionId: string,
  input: { anchor?: string; body: string; parentId?: string },
): Promise<{ ok: true; thread: import('../../../core/plan/plan-types.js').Thread }> => planCall(sessionId, '/comment', input);
/** Resolve a thread, or open it again. */
export const postPlanResolve = (sessionId: string, id: string, resolved: boolean): Promise<{ ok: true }> =>
  planCall(sessionId, '/resolve', { id, resolved });
/** Answer a decision (its id, the option's id), with a note. */
export const postPlanAnswer = (sessionId: string, decision: string, option: string, note?: string): Promise<{ ok: true }> =>
  planCall(sessionId, '/answer', { decision, option, ...(note?.trim() ? { note: note.trim() } : {}) });
/** You looked at the plan: it leaves the Inbox's "new". Never throws: a mark that fails is asked again next time. */
export const postPlanSeen = (sessionId: string): Promise<void> =>
  planCall(sessionId, '/seen', {}).then(
    () => undefined,
    () => undefined,
  );
/** Send the plan back with your unsent comments; answers the revision and how many went. */
export const postPlanRequestChanges = (
  sessionId: string,
  rev: number,
): Promise<{ ok: true; rev: number; sent: number; delivered?: boolean; held?: string }> => planCall(sessionId, '/request-changes', { rev });
/** Approve revision `rev`, the one the page shows (refused once the agent handed in another): the agent may edit. */
export const postPlanApprove = (sessionId: string, rev: number): Promise<{ ok: true; rev: number; delivered?: boolean; held?: string }> =>
  planCall(sessionId, '/approve', { rev });
/** The session's own plan mode; null: the repo's or the global setting. */
export const postPlanMode = (sessionId: string, mode: PlanMode | null): Promise<{ ok: true; mode: PlanWire['mode'] }> =>
  planCall(sessionId, '/mode', { mode });
/** Have a second agent read the current revision again. */
export const postPlanCritic = (sessionId: string): Promise<{ ok: true; critic: PlanCritic }> => planCall(sessionId, '/critic', {});

/** What a session's agent and the things it started hold in memory now (a listing takes a second). */
export async function fetchSessionProcesses(sessionId: string): Promise<import('../../../core/api-types.js').SessionProcessesWire> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/processes`);
  const body = (await res.json().catch(() => ({}))) as import('../../../core/api-types.js').SessionProcessesWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `failed (${res.status})`);
  return body;
}

/** Stop one of them (and what it started); the server checks it is still the process that was listed. */
export async function stopSessionProcess(
  sessionId: string,
  pid: number,
  startedAt: number | null,
): Promise<import('../../../core/api-types.js').SessionProcessesWire> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/processes/stop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pid, startedAt }),
  });
  const body = (await res.json().catch(() => ({}))) as import('../../../core/api-types.js').SessionProcessesWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `failed (${res.status})`);
  return body;
}

/** Keep a session once its PR merges, or (false) archive it then as usual. */
export async function setKeepAfterMerge(sessionId: string, keep: boolean): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/keep`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keep }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `failed (${res.status})`);
  }
}

// ---- search in kept conversations (live and archived) -----------------------

export async function searchConversations(q: string): Promise<ConversationHit[]> {
  const r = await getJson<{ hits?: ConversationHit[] }>(`/api/conversations/search?q=${encodeURIComponent(q)}`);
  return r.hits ?? [];
}

// ---- the sessions list's manual order ---------------------------------------

export async function fetchSessionOrder(): Promise<string[]> {
  const r = await getJson<{ order?: unknown }>('/api/session-order');
  return Array.isArray(r.order) ? r.order.filter((x): x is string => typeof x === 'string') : [];
}

export async function saveSessionOrder(order: string[]): Promise<void> {
  const res = await fetch('/api/session-order', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order }),
  });
  if (!res.ok) throw new Error(`saving the order failed (${res.status})`);
}

// ---- the PTY host's heartbeat ----------------------------------------------

export function fetchHostHealth(): Promise<import('../../../core/pty/host-health.js').HostHealth> {
  return getJson('/api/pty-host/health');
}

/** Restart the PTY host (stuck, or older than this work): its sessions resume with --continue. The server's reason on a refusal. */
export async function restartPtyHost(): Promise<import('../../../core/api-types.js').PtyHostRestartWire> {
  const res = await fetch('/api/pty-host/restart', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as import('../../../core/api-types.js').PtyHostRestartWire;
}

// ---- a session's timeline ---------------------------------------------------

export async function fetchTimeline(sessionId: string): Promise<import('../../../core/conversations/timeline.js').TimelineEvent[]> {
  return (
    await getJson<{ events: import('../../../core/conversations/timeline.js').TimelineEvent[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/timeline`,
    )
  ).events;
}

// ---- the Code tab: a session's files, read only -------------------------------

type CodeFilesWire = import('../../../core/api-types.js').CodeFilesWire;
type CodeFileWire = import('../../../core/api-types.js').CodeFileWire;

/** One listing per session for the page, shared by the Code tab and Ctrl+T for a while (a group's can be megabytes). */
const codeFilesCache = new Map<string, { at: number; files: Promise<CodeFilesWire> }>();
const CODE_FILES_TTL_MS = 30_000;
/** Listings kept for the page: the sessions opened last (the dashboard stays open all day). */
const CODE_FILES_KEPT = 6;

/** The session's files; `fresh` when they changed (the worktree's update): asked again, and kept for the rest. */
export function fetchCodeFiles(sessionId: string, opts: { fresh?: boolean } = {}): Promise<CodeFilesWire> {
  const hit = codeFilesCache.get(sessionId);
  if (hit && !opts.fresh && Date.now() - hit.at < CODE_FILES_TTL_MS) return hit.files;
  const files = getJson<CodeFilesWire>(`/api/sessions/${encodeURIComponent(sessionId)}/files`);
  codeFilesCache.delete(sessionId);
  codeFilesCache.set(sessionId, { at: Date.now(), files });
  while (codeFilesCache.size > CODE_FILES_KEPT) codeFilesCache.delete(codeFilesCache.keys().next().value as string);
  files.catch(() => codeFilesCache.get(sessionId)?.files === files && codeFilesCache.delete(sessionId));
  return files;
}

/** Types and members by name, and lines with it in them (Ctrl+T). A newer search aborts this one (`signal`). */
export function fetchCodeSearch(
  sessionId: string,
  q: string,
  signal?: AbortSignal,
): Promise<import('../../../core/api-types.js').CodeSearchWire> {
  return fetch(`/api/sessions/${encodeURIComponent(sessionId)}/code-search?${new URLSearchParams({ q }).toString()}`, {
    headers: { Accept: 'application/json' },
    signal,
  }).then((res) => {
    if (!res.ok) throw new Error(`${res.status} searching`);
    return res.json() as Promise<import('../../../core/api-types.js').CodeSearchWire>;
  });
}

/** One file as it is now; a refusal says why (gone, not listed). */
export async function fetchCodeFile(sessionId: string, repo: string, path: string): Promise<CodeFileWire> {
  const q = new URLSearchParams({ repo, path });
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/file?${q.toString()}`, {
    headers: { Accept: 'application/json' },
  });
  const json = (await res.json().catch(() => ({}))) as CodeFileWire & { error?: string };
  if (!res.ok) throw new Error(json.error === 'not listed' ? 'Not there any more (moved or deleted).' : (json.error ?? `${res.status}`));
  return json;
}

// ---- blocked by ----------------------------------------------------------

/** Wait on another session (its id) or a pull request (its URL). */
export async function addBlocker(sessionId: string, ref: { kind: 'session'; id: string } | { kind: 'pr'; url: string }): Promise<void> {
  await sendJson('POST', `/api/sessions/${encodeURIComponent(sessionId)}/blocks`, ref);
}

/** Stop waiting on one thing (its key), or on everything. */
export async function removeBlocker(sessionId: string, key?: string): Promise<void> {
  await sendJson('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}/blocks${key ? `?key=${encodeURIComponent(key)}` : ''}`);
}

// ---- your notes on a session ----------------------------------------------

export async function fetchNote(sessionId: string): Promise<{ text: string; updatedAt: string } | null> {
  return (await getJson<{ note: { text: string; updatedAt: string } | null }>(`/api/sessions/${encodeURIComponent(sessionId)}/note`)).note;
}

export async function saveNote(sessionId: string, text: string): Promise<void> {
  await sendJson('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/note`, { text });
}

// ---- time per session ----------------------------------------------------

export type WorkTime = import('../../../core/api-types.js').WorkTimeWire;

/** How long the session's Claude worked (approximate; reads its transcripts). */
export function fetchWorkTime(sessionId: string): Promise<WorkTime> {
  return getJson<WorkTime>(`/api/sessions/${encodeURIComponent(sessionId)}/time`);
}

/** Can it write Jira worklogs, to which issue, what was logged per day. */
export function fetchWorklog(sessionId: string): Promise<import('../../../core/api-types.js').WorklogWire> {
  return getJson(`/api/sessions/${encodeURIComponent(sessionId)}/worklog`);
}

/** Log a day's work (default: the latest) to its Jira issue: what isn't logged yet. */
export function logWorklog(sessionId: string, day?: string): Promise<{ ok: true; logged: number; total: number; text: string }> {
  return sendJson('POST', `/api/sessions/${encodeURIComponent(sessionId)}/worklog`, day ? { day } : {});
}

// ---- fork a session ------------------------------------------------------

/** A new branch from where the session is; its Claude starts with a summary of this conversation. Slow (the summary). */
export function forkSession(
  sessionId: string,
  req: { branch: string; prompt?: string; name?: string },
): Promise<import('../../../core/api-types.js').ForkWire> {
  return sendJson('POST', `/api/sessions/${encodeURIComponent(sessionId)}/fork`, req);
}

// ---- the rail's pins and sections ----------------------------------------

type RailLayout = import('../../../core/rail/rail-layout.js').RailLayout;

export function fetchRailLayout(): Promise<RailLayout> {
  return getJson<RailLayout>('/api/rail');
}

/** One change to your sections, applied to the list as it is on the server. */
export function changeRailSections(op: import('../../../core/rail/rail-layout.js').SectionOp): Promise<RailLayout> {
  return sendJson('POST', '/api/rail/sections', op);
}

/** Remember the rail's view picked last (a window opens in it). */
export function saveRailView(view: import('../../../core/rail/rail-layout.js').RailViewId): Promise<RailLayout> {
  return sendJson('PUT', '/api/rail/view', { view });
}

/** Pin / unpin, or move into (`section: id`) or out of (`null`) a section. */
export function placeSession(sessionId: string, patch: import('../../../core/rail/rail-layout.js').PlacePatch): Promise<RailLayout> {
  return sendJson('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/rail`, patch);
}

/** Undo an uncommitted file or hunk and tell Claude. Throws with the
 *  server's reason (e.g. "the file changed since — reload the diff"). */
export async function revertChange(sessionId: string, req: RevertRequest): Promise<RevertResponse> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/revert`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as RevertResponse;
}

/** The worktree's port + dev server. */
export function fetchDevState(sessionId: string): Promise<DevServerState> {
  return getJson<DevServerState>(`/api/sessions/${encodeURIComponent(sessionId)}/dev`);
}
/** Start / stop the configured dev command. Throws with the server's reason. */
export async function devAction(sessionId: string, action: 'start' | 'stop'): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/dev/${action}`, { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  }
}

/** What GitHub says about the session's PRs (from dirigent web's PR watch). */
export function fetchSessionCi(sessionId: string): Promise<SessionCi> {
  return getJson<SessionCi>(`/api/sessions/${encodeURIComponent(sessionId)}/ci`);
}
/** Ask the session's Claude to fix the failing checks of one PR (its link): the one whose button was clicked. */
export async function askClaudeToFixCi(sessionId: string, prUrl: string): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/ci/fix`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: prUrl }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  }
}

/** Stop a session's background commands (its agent at its prompt): what was stopped. */
export async function stopBackgroundCommands(sessionId: string): Promise<import('../../../core/api-types.js').BackgroundStopWire> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/background/stop`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as import('../../../core/api-types.js').BackgroundStopWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `failed (${res.status})`);
  return body;
}

/** Set Tempo up from the app: the token is tried on Tempo, then kept by dirigent web (never sent back). */
export async function connectTempo(token: string, accountId?: string): Promise<{ accountId: string }> {
  const res = await fetch('/api/time/tempo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(accountId ? { token, accountId } : { token }),
  });
  const body = (await res.json().catch(() => ({}))) as { accountId?: string; error?: string; needsAccountId?: boolean };
  if (!res.ok) throw Object.assign(new Error(body.error ?? `failed (${res.status})`), { needsAccountId: body.needsAccountId === true });
  return { accountId: body.accountId ?? '' };
}

/** Forget the Tempo token kept from the app. */
export async function disconnectTempo(): Promise<void> {
  const res = await fetch('/api/time/tempo', { method: 'DELETE' });
  if (!res.ok) throw new Error(`failed (${res.status})`);
}
