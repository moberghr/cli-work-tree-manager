/**
 * Client-side wrappers for the PRs / Jira / Tasks / Projects / Worktree
 * mutation endpoints. Mirrors the server's surface in `panes-routes.ts`
 * and `worktree-routes.ts`.
 */

export interface ProjectSummary {
  name: string;
  kind: 'single' | 'group';
  path?: string;
  members?: string[];
  /** A repo: the branch its own folder is on now (null: detached); absent from an older server. */
  ownBranch?: string | null;
}

export interface PrInfo {
  number: number;
  title: string;
  branch: string;
  url: string;
  isDraft: boolean;
  checksStatus: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'NONE';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | 'NONE';
  myReview: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'NONE';
  isMine: boolean;
  /** It conflicts with its base (absent from a server before this). */
  conflicting?: boolean;
  /** Your review was asked for, by name. */
  reviewRequested?: boolean;
  repoAlias: string;
  /** Its author's login (absent from a server before this). */
  author?: string;
  /** It comes from a fork: its branch isn't on origin, so no one can work on it here. */
  fork?: boolean;
  /** The host it's on (`github`, `azure`); absent: GitHub (and from a server before hosts). */
  host?: string;
}

export interface JiraIssue {
  /** Where it is from (a connector's id); absent: Jira, from the page's old route. */
  source?: string;
  key: string;
  summary: string;
  status: string;
  /** Jira's status category (new / indeterminate / done): the board's column order. */
  statusCategory?: 'new' | 'indeterminate' | 'done';
  issuetype: string;
  priority: string;
  url: string;
  /** The project your issue rules start it in (Settings → Issues), when they say. */
  startsIn?: string;
}

export interface TaskItem {
  id: number;
  text: string;
  done: boolean;
  createdAt: string;
  doneAt?: string;
  link?: string;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${path}`);
  return res.json() as Promise<T>;
}

async function postJson<T>(path: string, body: unknown, method = 'POST'): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(txt || `${res.status} ${res.statusText} for ${path}`);
  }
  return res.json() as Promise<T>;
}

/** Is a branch new for a project (branch-check.ts)? The New worktree dialog asks before it creates. */
export function fetchBranchCheck(target: string, branch: string): Promise<import('../../../core/api-types.js').BranchCheck> {
  return getJson(`/api/branch-check?target=${encodeURIComponent(target)}&branch=${encodeURIComponent(branch)}`);
}

/**
 * A PR to start a session on (GET /api/pr-start): its repo, branch, title and
 * author — or why not (a fork, closed, not one of your repos), as the server said.
 */
export async function lookupPr(ref: string, target?: string): Promise<PrToStart> {
  const q = `ref=${encodeURIComponent(ref)}${target ? `&target=${encodeURIComponent(target)}` : ''}`;
  const res = await fetch(`/api/pr-start?${q}`, { headers: { Accept: 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as Partial<PrStartWire>;
  if (res.ok && 'pr' in body && body.pr) return body.pr;
  throw new Error('error' in body && body.error ? body.error : `${res.status} ${res.statusText}`);
}

type TimeDaysWire = import('../../../core/api-types.js').TimeDaysWire;
type TimeDayWire = import('../../../core/api-types.js').TimeDayWire;
type TimeEntryWire = import('../../../core/api-types.js').TimeEntryWire;

/** The Time tab's days: from `from` to `to` (both given), else this month or `catchUpDays` back. */
export function fetchTimeDays(range?: { from: string; to: string }): Promise<TimeDaysWire> {
  return getJson<TimeDaysWire>(range ? `/api/time?from=${range.from}&to=${range.to}` : '/api/time');
}

type TimeMonthWire = import('../../../core/api-types.js').TimeMonthWire;

/** A month (YYYY-MM) up to today: tickets × days, and what posting it would do. */
export function fetchTimeMonth(month: string): Promise<TimeMonthWire> {
  return getJson<TimeMonthWire>(`/api/time/month/${encodeURIComponent(month)}`);
}

/** Gather the month's days the keeper didn't reach (in the background: `time-changed` as each is done). */
export async function gatherTimeMonth(month: string): Promise<TimeMonthWire> {
  const res = await fetch(`/api/time/month/${encodeURIComponent(month)}/gather`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as TimeMonthWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

export function fetchTimeDay(day: string): Promise<TimeDayWire> {
  return getJson<TimeDayWire>(`/api/time/${encodeURIComponent(day)}`);
}

/** Your rows for a day (null: back to the suggestion), or a day off; the server's reason on a refusal. */
export async function saveTimeDay(day: string, change: { entries?: TimeEntryWire[] | null; dayOff?: boolean }): Promise<TimeDayWire> {
  const res = await fetch(`/api/time/${encodeURIComponent(day)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  const body = (await res.json().catch(() => ({}))) as TimeDayWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

type TimePostWire = import('../../../core/api-types.js').TimePostWire;

/** Post a day to Tempo as the tab shows it (your yes: the button); the server's reason on a refusal. */
export async function postTimeDay(day: string): Promise<TimePostWire> {
  const res = await fetch(`/api/time/${encodeURIComponent(day)}/post`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as TimePostWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

type TimeGraphWire = import('../../../core/api-types.js').TimeGraphWire;

export function fetchTimeGraph(): Promise<TimeGraphWire> {
  return getJson<TimeGraphWire>('/api/time/graph');
}

async function postGraph(what: 'connect' | 'disconnect'): Promise<TimeGraphWire> {
  const res = await fetch(`/api/time/graph/${what}`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as TimeGraphWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

/** Start the Microsoft sign-in: the answer carries the code to enter. */
export const connectTimeGraph = () => postGraph('connect');
export const disconnectTimeGraph = () => postGraph('disconnect');

/** Gather a day's evidence again. */
export async function rebuildTimeDay(day: string): Promise<TimeDayWire> {
  const res = await fetch(`/api/time/${encodeURIComponent(day)}/rebuild`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as TimeDayWire & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

export function fetchProjects(): Promise<{
  singles: ProjectSummary[];
  groups: ProjectSummary[];
}> {
  return getJson('/api/projects');
}

export function fetchPrs(): Promise<{
  prs: PrInfo[];
  /** Repo aliases whose open PRs couldn't all be listed. */
  incomplete?: string[];
  error?: string;
  available?: boolean;
}> {
  return getJson('/api/prs');
}

/**
 * Your issues from every connector (GET /api/issues), as the tab takes them: the list, whether any connector
 * could be asked, and a note naming the ones that couldn't.
 */
export async function fetchIssueList(): Promise<{
  issues: JiraIssue[];
  available?: boolean;
  error?: string;
  /** The connectors asked, by name (the tab says where its list is from). */
  from?: string[];
  /** The connectors that couldn't be asked, each with which way it is down and what puts it right (ConnectionNotice). */
  down?: DownSource[];
}> {
  const r = await getJson<import('../../../core/api-types.js').IssuesWire>('/api/issues');
  const down = r.sources.filter((s) => !s.available);
  return {
    issues: r.issues,
    available: r.sources.length === 0 || down.length < r.sources.length,
    from: r.sources.filter((s) => s.available).map((s) => s.name),
    ...(down.length
      ? {
          // Each with its reason ("Jira: signed out"); a server from before says only that it couldn't.
          error: down.map((s) => `${s.name}: ${s.detail ?? s.error ?? 'not available or not signed in'}`).join(', '),
          down: down.map((s) => ({
            id: s.id,
            name: s.name,
            state: s.state ?? 'failed',
            ...((s.detail ?? s.error) ? { detail: s.detail ?? s.error } : {}),
            ...(s.fix ? { fix: s.fix } : {}),
          })),
        }
      : {}),
  };
}

/** A connector that couldn't be asked, as ConnectionNotice takes it. */
export type DownSource = Pick<
  import('../../../core/connections/connection-types.js').ConnectionWire,
  'id' | 'name' | 'state' | 'detail' | 'fix'
>;

/** The page's old route: Jira's issues alone (kept for callers from before Issues). */
export function fetchJira(): Promise<{
  issues: JiraIssue[];
  available?: boolean;
  error?: string;
}> {
  return getJson('/api/jira');
}

// ---- the Jira watch ------------------------------------------------------------

export type { JiraDecision, JiraWatchState } from '../../../core/api-types.js';
import type { AgentsWire, JiraWatchState, RestartWire, SetupStateWire } from '../../../core/api-types.js';
import { announceWarnings } from './client.js';

/** The server's error text, from a JSON `{error}` body when there is one. */
function reason(err: unknown): Error {
  const msg = (err as Error).message;
  try {
    const parsed = JSON.parse(msg) as { error?: unknown };
    if (typeof parsed.error === 'string') return new Error(parsed.error);
  } catch {
    /* not JSON */
  }
  return err as Error;
}

export function fetchJiraWatch(): Promise<JiraWatchState> {
  return getJson('/api/issues/watch');
}

export function setJiraWatch(enabled: boolean): Promise<{ settings: JiraWatchState['settings'] }> {
  return postJson<{ settings: JiraWatchState['settings'] }>('/api/issues/watch', { enabled }, 'PUT').catch((e) =>
    Promise.reject(reason(e)),
  );
}

export function startJiraIssue(key: string, target: string): Promise<{ ok: true; sessionId: string }> {
  return postJson<{ ok: true; sessionId: string }>(`/api/issues/watch/${encodeURIComponent(key)}/start`, { target }).catch((e) =>
    Promise.reject(reason(e)),
  );
}

export function dismissJiraIssue(key: string): Promise<{ ok: true }> {
  return postJson<{ ok: true }>(`/api/issues/watch/${encodeURIComponent(key)}/dismiss`, {}).catch((e) => Promise.reject(reason(e)));
}

export function fetchTasks(): Promise<{ tasks: TaskItem[] }> {
  return getJson('/api/tasks');
}

export function createTask(text: string, link?: string): Promise<{ task: TaskItem; tasks: TaskItem[] }> {
  return postJson('/api/tasks', { text, link });
}

export function updateTask(id: number, patch: { text?: string; done?: boolean }): Promise<{ task: TaskItem; tasks: TaskItem[] }> {
  return postJson(`/api/tasks/${id}`, patch, 'PATCH');
}

export function deleteTask(id: number): Promise<{ tasks: TaskItem[] }> {
  return postJson(`/api/tasks/${id}`, {}, 'DELETE');
}

export interface CreateWorktreeRequest {
  target: string;
  branch: string;
  base?: string;
  issueKey?: string;
  /** Start Claude with this as its first message. */
  prompt?: string;
  /** Images pasted with the prompt (`uploadPastedImage` ids), in order: pasted into Claude before the prompt is typed. */
  images?: string[];
  /** A name for the session, shown instead of the branch. */
  name?: string;
  /** The Claude account it runs on (absent: the default one). */
  account?: string;
  /** It may start and drive sessions of its own without asking (`dirigent child`): your tick is the grant. */
  coordinate?: boolean;
}

export interface CreateWorktreeResponse {
  sessionId: string;
  launchDir: string;
  paths: string[];
  /** With a prompt: Claude started with it, or (already running) it was
   *  queued for its next turn, or (a setup script is running) it starts when that ends. */
  started?: 'started' | 'queued' | 'after-setup';
  /** A setup script of the new worktree is running: the agent starts when it ends. */
  setup?: 'running';
  /** With a prompt: why Claude could not be started. */
  startError?: string;
  /** What setting it up warned about (a repo not in your config any more, a pull that failed…). */
  warnings?: string[];
}

/** Keep an image pasted into New worktree's prompt until its session starts; its id. */
export async function uploadPastedImage(image: Blob): Promise<string> {
  const res = await fetch('/api/pasted-images', {
    method: 'POST',
    headers: { 'Content-Type': image.type || 'application/octet-stream' },
    body: image,
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
  if (!res.ok || !body.id) throw new Error(body.error || `${res.status} ${res.statusText}`);
  return body.id;
}

/** Forget a pasted image (removed from the prompt, or the dialog closed). Best effort: the sweep takes what this misses. */
export function discardPastedImage(id: string): void {
  void fetch(`/api/pasted-images/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
}

export function createWorktree(req: CreateWorktreeRequest): Promise<CreateWorktreeResponse> {
  return postJson('/api/worktrees', req);
}

/** The session's setup run: whether a repo has a script, and the run as recorded (GET /api/sessions/:id/setup). */
export function fetchSetupState(sessionId: string): Promise<SetupStateWire> {
  return getJson<SetupStateWire>(`/api/sessions/${encodeURIComponent(sessionId)}/setup`);
}

/** Run the session's setup scripts again, or stop the run (the agent that waits on it starts). Throws with the server's reason. */
export async function setupAction(sessionId: string, action: 'run' | 'stop'): Promise<void> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/setup/${action}`, { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  }
}

export interface RemoveWorktreeOptions {
  /** Discard uncommitted changes / unpushed commits. */
  force?: boolean;
  /** Only forget the session; leave the worktree on disk. */
  sessionOnly?: boolean;
}

/**
 * Delete a session (and its worktree). Already gone — deleted a moment ago
 * from another window, or by the bulk bar while its row's own Delete was
 * asked — counts as deleted: that's what was wanted.
 */
export async function removeWorktree(
  sessionId: string,
  opts: RemoveWorktreeOptions = {},
): Promise<{ ok: true; worktreeRemoved: boolean; alreadyGone?: true; warnings?: string[] }> {
  try {
    const done = await postJson<{ ok: true; worktreeRemoved: boolean; warnings?: string[] }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/worktree`,
      opts,
      'DELETE',
    );
    // The archive scripts' warnings (a script that failed, timed out or threw) outlive the dialog: the dashboard's toast shows them.
    if (done.warnings?.length) announceWarnings('Delete session', done.warnings);
    return done;
  } catch (err) {
    // A refusal carries them too (a script that ran before git refused): the error text is the response body.
    if (err instanceof Error) {
      try {
        const body = JSON.parse(err.message) as { warnings?: unknown };
        if (Array.isArray(body.warnings))
          announceWarnings(
            'Delete session',
            body.warnings.filter((w): w is string => typeof w === 'string'),
          );
      } catch {
        /* not JSON */
      }
    }
    if (err instanceof Error && /"error"\s*:\s*"unknown session"/.test(err.message))
      return { ok: true, worktreeRemoved: false, alreadyGone: true };
    throw err;
  }
}

export interface SyncResult {
  path: string;
  fetched: boolean;
  pulled: boolean;
  pullError?: string;
}

export function syncWorktree(sessionId: string): Promise<{ results: SyncResult[] }> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/sync`, {});
}

export interface RebaseResult {
  path: string;
  ok: boolean;
  parent?: string;
  error?: string;
}

export function rebaseWorktree(sessionId: string): Promise<{ results: RebaseResult[] }> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/rebase`, {});
}

export function openInTerminal(sessionId: string): Promise<{ ok: true }> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/open-terminal`, {});
}

/** The session's worktree in the editor; with `file`, that one of the Code tab's files, at `line` where the editor takes one. */
export function openInEditor(
  sessionId: string,
  file?: { repo: string; path: string; line?: number },
): Promise<{ ok: true; opened: string }> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/open-editor`, file ?? {});
}

/** Which of the paths a session's terminal shows exist, and how a click opens each: one result per path, in the order asked. */
export function resolveTerminalPaths(sessionId: string, paths: string[]): Promise<import('../../../core/api-types.js').TerminalPathsWire> {
  return postJson(`/api/sessions/${encodeURIComponent(sessionId)}/terminal-paths/resolve`, { paths });
}

/** How to open a path from the terminal: `default` is the server's choice by its kind (terminal-paths.ts). */
export type TerminalPathHow = 'default' | 'editor' | 'reveal';

/** Open a path the terminal shows (as printed, `:line` included): the server resolves it again. Rejects with its reason. */
export function openTerminalPath(sessionId: string, path: string, how: TerminalPathHow): Promise<{ ok: true; opened: string }> {
  return postJson<{ ok: true; opened: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/terminal-paths/open`, { path, how }).catch(
    (e) => Promise.reject(reason(e)),
  );
}

/**
 * Add a repo to a session folder (add-repo.ts): checked out into the folder on the session's
 * branch (the branch it has, else made from `base`). Throws with the server's reason when refused.
 */
export function addRepoToSession(
  sessionId: string,
  alias: string,
  base?: string,
): Promise<import('../../../core/api-types.js').AddRepoWire> {
  return postJson<import('../../../core/api-types.js').AddRepoWire>(`/api/sessions/${encodeURIComponent(sessionId)}/repos`, {
    alias,
    ...(base?.trim() ? { base: base.trim() } : {}),
  }).catch((e) => Promise.reject(reason(e)));
}

// ---- Repos and groups (the Repos page; repo-admin.ts) ----------------------

/** A refusal from the Repos routes; `sessions` names the live sessions a 409 could be forced past. */
export class RepoChangeError extends Error {
  constructor(
    message: string,
    readonly sessions: string[] = [],
  ) {
    super(message);
  }
}

async function repoCall(method: string, url: string, body?: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.ok) return;
  const b = (await res.json().catch(() => ({}))) as { error?: string; sessions?: string[] };
  throw new RepoChangeError(b.error ?? `${res.status} ${res.statusText}`, b.sessions ?? []);
}

export function fetchRepos(): Promise<import('../../../core/api-types.js').ReposWire> {
  return getJson('/api/repos');
}
export const enrollRepo = (alias: string, path: string) => repoCall('POST', '/api/repos', { alias, path });
export const removeRepo = (alias: string, force = false) =>
  repoCall('DELETE', `/api/repos/${encodeURIComponent(alias)}${force ? '?force=1' : ''}`);
export const ignoreRepo = (path: string, ignored: boolean) => repoCall('POST', '/api/repos/ignore', { path, ignored });
export const setScanRoot = (path: string, on: boolean) => repoCall('POST', '/api/repos/roots', { path, on });
export const saveGroup = (name: string, members: string[], creating: boolean) =>
  repoCall('POST', '/api/groups', { name, members, creating });
export const deleteGroup = (name: string, force = false) =>
  repoCall('DELETE', `/api/groups/${encodeURIComponent(name)}${force ? '?force=1' : ''}`);

// ---- first run (the Welcome page) ----

export function fetchSetup(fresh = false): Promise<import('../../../core/api-types.js').SetupWire> {
  return getJson(`/api/setup${fresh ? '?fresh=1' : ''}`);
}

/** Set where repos are and where worktrees go (config.json made when there is none). */
export async function saveSetupFolders(worktreesRoot: string, reposFolder: string): Promise<void> {
  const res = await fetch('/api/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ worktreesRoot, reposFolder }),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `${res.status} saving folders`);
}

// ---- the guided tour (guided-tour.md) ----

/** Offer the tour? (nothing said to it yet, on any browser), else what was said. */
export function fetchTour(): Promise<import('../../../core/api-types.js').TourWire> {
  return getJson('/api/tour');
}

/** Remember what was said: Not now, started it, went through or left it. */
export function answerTour(
  answer: import('../../../core/api-types.js').TourAnswer,
): Promise<import('../../../core/api-types.js').TourWire> {
  return postJson('/api/tour', { answer });
}

/** Start a demo world for the tour: its page's address, the tour starting there. */
export async function startTour(): Promise<string> {
  const res = await fetch('/api/tour/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !body.url) throw new Error(body.error ?? `${res.status} starting the tour`);
  return body.url;
}

/** Stop the tour's demo world (back on the dashboard). */
export function stopTour(): Promise<unknown> {
  return postJson('/api/tour/stop', {});
}

// ---- updates and release notes ----

type UpdateWire = import('../../../core/api-types.js').UpdateWire;
type ReleaseNote = import('../../../core/api-types.js').ReleaseNote;
type PrStartWire = import('../../../core/api-types.js').PrStartWire;
type PrToStart = import('../../../core/api-types.js').PrToStart;

export function fetchUpdates(): Promise<UpdateWire> {
  return getJson('/api/updates');
}

async function postUpdates<T>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const b = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(b.error ?? `${res.status} ${res.statusText}`);
  return b;
}

/** Check for updates now: the release list, and the desktop app's updater. */
export const checkForUpdates = () => postUpdates<UpdateWire>('/api/updates/check');
/** Restart the desktop app into the update it downloaded. */
export const restartToUpdate = () => postUpdates<{ ok: true }>('/api/updates/restart');
export const markNotesSeen = (version: string) => postUpdates<{ ok: true }>('/api/updates/seen', { version });
/** The agents still running a version from before their tool updated (GET /api/agents). */
export function fetchAgents(): Promise<AgentsWire> {
  return getJson('/api/agents');
}
/** Restart agents: the outdated ones, all of them, or these (POST /api/agents/restart). */
export const restartAgents = (which: { outdated: true } | { all: true } | { ids: string[] }) =>
  postUpdates<RestartWire>('/api/agents/restart', which);
export function fetchReleaseNotes(): Promise<{ releases: ReleaseNote[]; checkError: string | null }> {
  return getJson('/api/updates/notes');
}

// ---- Reviews (#64: PR reviews prepared in the background) ----

type PrReviewWire = import('../../../core/api-types.js').PrReviewWire;
type ReviewsWire = import('../../../core/api-types.js').ReviewsWire;
type ReviewSettingsWire = import('../../../core/api-types.js').ReviewSettingsWire;
type ParsedFile = import('../../../core/diff/diff-parse.js').ParsedFile;

const reviewPath = (repo: string, n: number) => `/api/reviews/${encodeURIComponent(repo)}/${n}`;

export function fetchReviews(): Promise<ReviewsWire> {
  return getJson('/api/reviews');
}
export function fetchReview(repo: string, n: number): Promise<PrReviewWire> {
  return getJson(reviewPath(repo, n));
}
export function fetchReviewDiff(repo: string, n: number): Promise<{ files: ParsedFile[] }> {
  return getJson(`${reviewPath(repo, n)}/diff`);
}
/** The review was opened: its PR's discussion read again from the host (when due; the review as it stands otherwise). */
export function refreshReviewDiscussion(repo: string, n: number): Promise<PrReviewWire> {
  return postJson(`${reviewPath(repo, n)}/discussion`, {});
}
/** Prepare it now (your click: whatever its size or the day's count). `also`: what this one review should pay attention to. */
export function prepareReview(repo: string, n: number, also?: string): Promise<PrReviewWire> {
  return postJson(reviewPath(repo, n), also?.trim() ? { also: also.trim() } : {});
}
/** A draft of your own on a line of the PR's new side. */
export function addReviewDraft(repo: string, n: number, d: { path: string; line: number; body: string }): Promise<PrReviewWire> {
  return postJson(`${reviewPath(repo, n)}/drafts`, d);
}
/** A submit the server refused or that failed part way: its reason, and the review as it now stands (what went out). */
export class ReviewSubmitError extends Error {
  constructor(
    message: string,
    readonly review: PrReviewWire | null,
  ) {
    super(message);
  }
}

/** Submit the review — the drafts you kept, a verdict, a summary — in your name, on your click. */
export async function submitReview(
  repo: string,
  n: number,
  input: import('../../../core/api-types.js').ReviewSubmitInput,
): Promise<PrReviewWire> {
  const res = await fetch(`${reviewPath(repo, n)}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => null)) as (PrReviewWire & { error?: string; review?: PrReviewWire }) | null;
  if (res.ok && body) return body;
  throw new ReviewSubmitError(body?.error ?? `${res.status} ${res.statusText}`, body?.review ?? null);
}
/**
 * Fix it myself: these drafts leave the review for a session on the PR's branch (made for them, or the live one on it,
 * told by a note). The server's reason when it refuses.
 */
export async function fixReviewMyself(
  repo: string,
  n: number,
  drafts: string[],
): Promise<import('../../../core/api-types.js').ReviewFixResultWire> {
  const res = await fetch(`${reviewPath(repo, n)}/fix-myself`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drafts }),
  });
  const body = (await res.json().catch(() => null)) as
    (import('../../../core/api-types.js').ReviewFixResultWire & { error?: string }) | null;
  if (res.ok && body) {
    // Its warnings outlive the tab that asked (it unmounts as the session opens): the dashboard's toast shows them.
    if (body.warnings?.length) announceWarnings('Fix it myself', body.warnings);
    return body;
  }
  throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
}
/** After a submit that may have gone out: you looked at the PR — it went, or it didn't. */
export function settleReviewInDoubt(repo: string, n: number, went: boolean): Promise<PrReviewWire> {
  return postJson(`${reviewPath(repo, n)}/in-doubt`, { went });
}
/** Forget the drafts set aside (off the diff, or dropped by a new push). */
export function clearReviewDropped(repo: string, n: number): Promise<PrReviewWire> {
  return postJson(`${reviewPath(repo, n)}/dropped`, {}, 'DELETE');
}
export function discardReviewDraft(repo: string, n: number, id: string): Promise<PrReviewWire> {
  return postJson(`${reviewPath(repo, n)}/drafts/${encodeURIComponent(id)}`, {}, 'DELETE');
}
export function fetchReviewSettings(): Promise<ReviewSettingsWire> {
  return getJson('/api/reviews/settings');
}
export function saveReviewMode(project: string, mode: 'all' | 'asked' | 'off'): Promise<ReviewSettingsWire> {
  return postJson('/api/reviews/settings', { project, mode }, 'PUT');
}
export function saveReviewShown(
  shown: keyof ReviewSettingsWire['shown'],
  as: ReviewSettingsWire['shown'][keyof ReviewSettingsWire['shown']],
): Promise<ReviewSettingsWire> {
  return postJson('/api/reviews/settings', { shown, as }, 'PUT');
}

// ---- settings (core/settings) ----

type SettingsWire = import('../../../core/api-types.js').SettingsWire;
type RepoSettingsWire = import('../../../core/api-types.js').RepoSettingsWire;

async function putJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `${res.status} ${res.statusText}`);
  return out;
}

/** The settings written in config.json (the rest are their defaults). */
export function fetchSettings(): Promise<SettingsWire> {
  return getJson<SettingsWire>('/api/settings');
}

/** Change one setting (null: back to its default); the server's reason on a refusal. */
export function saveSetting(path: string, value: unknown): Promise<SettingsWire> {
  return putJson<SettingsWire>('/api/settings', { path, value });
}

/** Replace config.json's `keys` (null: the defaults); the server's reason on a refusal. */
export function saveKeys(keys: unknown): Promise<SettingsWire> {
  return putJson<SettingsWire>('/api/settings/keys', { keys });
}

/** A repo's settings and what is known of it. */
export function fetchRepoSettings(alias: string): Promise<RepoSettingsWire> {
  return getJson<RepoSettingsWire>(`/api/repos/${encodeURIComponent(alias)}/settings`);
}

/** Change one of a repo's settings (null: taken out); the server's reason on a refusal. */
export function saveRepoSetting(alias: string, key: string, value: unknown): Promise<RepoSettingsWire> {
  return putJson<RepoSettingsWire>(`/api/repos/${encodeURIComponent(alias)}/settings`, { key, value });
}
