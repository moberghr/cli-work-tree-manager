import type { AccountIdentity } from './sessions/account-identity.js';
import type { AttentionLike } from './status/attention.js';
import type { SessionPlanWire } from './plan/plan-types.js';
import type { AgentUsage, UsageAccount } from './usage/usage.js';
import type { KeysConfig } from './settings/keymap.js';

/**
 * Wire types shared by the server (core) and the browser SPA — ONE
 * definition each, so the two can't drift (they did: fields added on one
 * side had to be remembered on the other). Types only, no runtime imports:
 * the SPA imports this file directly (architecture allowlist), so it must
 * never pull in Node.
 */

// ---- session list ---------------------------------------------------------

/** Derived from Claude's last transcript write: ≤30 s active, ≤5 min open. */
export type ActivityState = 'active' | 'open' | 'stale';

/** Whether dirigent web's pool knows of a live PTY for the session. */
export type PtyStatus = 'running' | 'idle';

/** `+N −M` for a session's working tree vs HEAD, across its repos. */
export interface DiffStat {
  added: number;
  deleted: number;
  /** Changed tracked files + untracked files. */
  files: number;
}

/** The tool call a permission prompt is about (from the transcript). */
export interface PermissionRequest {
  /** Tool name as Claude Code calls it (Bash, Edit, WebFetch, mcp__…). */
  tool: string;
  /** What it wants to do: the command, the file, the URL. One line. */
  detail: string;
}

/** One question of an agent's question menu (Claude Code's AskUserQuestion), as the session shows it. */
export interface SessionQuestion {
  question: string;
  /** Its short tab label. */
  header?: string;
  /** More than one option may be picked (work can't answer those: they're answered in the terminal). */
  multiSelect: boolean;
  options: Array<{ label: string; description?: string }>;
}

/** One question's answer: an option (1-based) or your own words (the menu's "Type something"). */
export type QuestionAnswer = { option: number } | { text: string };

/** POST /api/sessions/:id/answer — answer the permission prompt shown. */
export type AnswerRequest =
  | {
      answer: 'allow' | 'deny';
      /** The request the user was shown; refused if the prompt moved on. */
      request: PermissionRequest;
    }
  | {
      /** Its question menu: one answer per question, in order. */
      answers: QuestionAnswer[];
      /** The questions the user was shown; refused if the menu moved on. */
      questions: SessionQuestion[];
    };

/** A session's agent on the wire: who, and which of its adapter's capabilities exist (agents/types.ts). */
export interface SessionAgentWire {
  /** Its binary name (`claude`). */
  id: string;
  /** How to name it to you ("Claude Code"). */
  name: string;
  can: {
    /** Its conversation can be read (context %, digest, search, `dirigent read`…). */
    read: boolean;
    /** Its turns are heard through hooks (working / done / needs input). */
    hooks: boolean;
    /** Its running processes are seen outside work's own terminals. */
    live: boolean;
    /** Its permission prompts can be answered from the dashboard. */
    answer: boolean;
    /** It runs on one of several logins, and a session can be moved between them (absent: a server from before accounts). */
    accounts?: boolean;
  };
}

/** Hook-driven agent status as sent to the dashboard (attention inbox). */
export interface SessionAttention extends AttentionLike {
  /** One line: prompt while working, last message when done, the
   *  permission request when blocked. */
  summary?: string;
  updatedAt: string;
  /** A "working" that went quiet for 15 min, shown as idle. */
  stale: boolean;
  /** How far along, 0..100, when its agent says so in its terminal (OSC 7501 `progress`, an OSC 9;4 bar: output-status.ts). */
  progress?: number;
  /** needs_input on a permission prompt: what it wants to run. */
  request?: PermissionRequest;
  /** Working because a background agent its turn started is still at it: its turn ended, its prompt is free. `what`:
   *  the agent's own description ("/mtk:code-review-and-quality Re-review…"), when it gives one. With `command`: idle,
   *  with a background command it started (a build, tests, a dev server) still running — `what` names it.
   *  Absent: an older server. */
  background?: { what: string | null; command?: boolean };
}

/** Who archived a session: you (Archive, its key, the bulk bar), Ship's merge, the PR watch once its PR merged, or Clean up. */
export const ARCHIVED_BY = ['you', 'shipped', 'pr-merged', 'cleanup'] as const;
export type ArchivedBy = (typeof ARCHIVED_BY)[number];

/** An archived session: whether its folder went, and what it was about. */
export interface SessionArchiveInfo {
  /** Who archived it (none: archived before work recorded it). */
  by?: ArchivedBy;
  worktreeRemoved: boolean;
  keptBecause: string | null;
  promptCount: number;
  /** Its prompts (first and latest), for recall and search. */
  prompts: string[];
  lastSummary: string | null;
  /** What was done and why, written after archiving (null until then). */
  written?: string | null;
  /** Build output cleared from its kept worktree. */
  buildFolders?: { folders: number; bytes: number };
  /** Uncommitted files saved when its worktree was removed, waiting for Restore to put them back. */
  savedUncommitted?: number;
  /** What was waiting in it when archived, kept with it ("2 reply drafts, 1 note for its Claude"). */
  kept?: string;
}

/** A session's running Claudes: in your terminal, or run by the app. */
export interface SessionClaudes {
  inTerminal: number;
  inApp: number;
  /** One of them is in the middle of a turn. */
  busy: boolean;
  /** Two or more on one conversation (they would both write to it). */
  duplicate: boolean;
  /** What Claude Code itself says (~/.claude/sessions/<pid>.json): mid-turn, at its prompt, waiting on you, or
   *  (`shell`) at its prompt with a background command it started still running. */
  state?: 'busy' | 'idle' | 'waiting' | 'shell';
  /** When that last changed (ms). */
  stateAt?: number;
  /** While waiting: what for. */
  waitingFor?: string;
  /** At its prompt with background commands running for 30 min or more (`LONG_BACKGROUND_MS`): flagged, with a way to stop them. */
  backgroundLong?: true;
}

/** `POST /api/sessions/:id/background/stop`: the background commands stopped (`what`: the command, in a line). */
export interface BackgroundStopWire {
  stopped: { pid: number; what: string }[];
}

// ---- merged local branches (Clean up) ---------------------------------------

export interface BranchCandidate {
  /** Repo alias. */
  repo: string;
  repoPath: string;
  branch: string;
  tip: string;
  /** merged: git says so; squash-merged: a merged PR's head is its tip. */
  reason: 'merged' | 'squash-merged';
  prNumber?: number;
  /** An archived session uses it: its Restore needs the branch. */
  archivedSession?: string;
}

/** GET /api/cleanup/branches */
export interface BranchesState {
  scanning: boolean;
  scannedAt: string | null;
  candidates: BranchCandidate[];
}

// ---- build folders (Clean up: space without archiving) ---------------------

export interface BuildFolder {
  path: string;
  bytes: number;
}

export interface BuildFolderCandidate {
  sessionId: string;
  target: string;
  branch: string;
  /** A repo's own checkout (not a worktree `dirigent` made). */
  baseCheckout?: boolean;
  lastActive: string;
  folders: BuildFolder[];
  bytes: number;
}

/** GET /api/cleanup/build-folders */
export interface BuildFoldersState {
  scanning: boolean;
  checked: number;
  total: number;
  scannedAt: string | null;
  candidates: BuildFolderCandidate[];
}

export interface BuildFoldersApplyResult {
  sessionId: string;
  ok: boolean;
  removed: number;
  message: string;
}

// ---- Repos and groups (repo-admin.ts; the Repos page) ----------------------

/** A repo the Repos page lists: enrolled (by alias), found in a scanned folder and not yet, or ignored. */
export interface RepoRow {
  path: string;
  folder: string;
  /** `owner/name` of its origin, when it has one. */
  origin: string | null;
  /** missing: enrolled, but the folder is gone. */
  status: 'enrolled' | 'new' | 'ignored' | 'missing';
  /** Its alias, when enrolled. */
  alias: string | null;
  /** For a new one: the alias it would get. */
  suggestedAlias?: string;
  /** For a new one: why it can't be enrolled as suggested (pick another alias, or it can't be at all). */
  problem?: string | null;
  /** Other aliases on the same folder (an old duplicate). */
  sharedWith?: string[];
  /** Groups it is in. */
  groups: string[];
  /** Live sessions on it. */
  sessions: number;
}

export interface GroupRow {
  name: string;
  members: string[];
  /** Members that are no longer enrolled. */
  missing: string[];
  /** Live sessions on the group. */
  sessions: number;
  /** What's wrong with it as it is (fewer than two repos, …); null when fine. */
  problem: string | null;
}

/** GET /api/repos */
export interface ReposWire {
  /** The folders scanned (config `scanRoots`, else the worktrees root's). */
  roots: string[];
  repos: RepoRow[];
  groups: GroupRow[];
}

// ---- Updates and release notes (core/updates/) --------------------------------

export type { ReleaseNote, InstallKind, DesktopUpdate, AvailableUpdate } from './updates/updates.js';

/** GET /api/updates */
export interface UpdateWire {
  /** This work's version ("dev" for an unbuilt run). */
  running: string;
  install: import('./updates/updates.js').InstallKind;
  /** The newest published release, when the list was read. */
  latest: string | null;
  checkedAt: string | null;
  /** Why the release list couldn't be read, the last time. */
  checkError: string | null;
  /** The desktop app's updater, while the app runs. */
  desktop: import('./updates/updates.js').DesktopUpdate | null;
  /** An update to offer, and how it's had. */
  available: import('./updates/updates.js').AvailableUpdate | null;
  /** The version whose notes to open by themselves (once after an upgrade), or null. */
  whatsNew: string | null;
}

// ---- The guided tour (core/setup/tour.ts, guided-tour.md) ------------------

/** What was said to the tour: Not now, started it, went through or left it. */
export type TourAnswer = 'later' | 'taken' | 'done';

/** GET /api/tour, POST /api/tour {answer}: offer it (nothing said yet), else what was said and when. */
export interface TourWire {
  offer: boolean;
  answer?: TourAnswer;
  at?: string;
}

/** POST /api/tour/start: the demo world's page to show, the tour starting on it. */
export interface TourStartWire {
  url: string;
}

// ---- First run (first-run.ts, the Welcome page) -----------------------------

/** A tool work leans on, and whether it answers here. */
export interface ToolCheck {
  /** The tool's command: git, claude, each git host's CLI (gh, az), acli. */
  id: string;
  label: string;
  /** work can't do without it (git, Claude Code); the others add features. */
  needed: boolean;
  ok: boolean;
  /** Its version when it answers; what to do when it doesn't. */
  detail: string;
}

/** GET /api/setup */
export interface SetupWire {
  /** config.json exists, with a worktrees folder. */
  configured: boolean;
  worktreesRoot: string | null;
  /** The folder scanned for repos (config scanRoots[0], else the one holding the worktrees). */
  reposFolder: string | null;
  repos: number;
  /** Live sessions. */
  sessions: number;
  /** Folders to offer when none are set. */
  suggested: { reposFolder: string | null; worktreesRoot: string };
  tools: ToolCheck[];
}

// ---- Diff: since you last looked (diff-seen.ts) -----------------------------

/** GET/POST /api/sessions/:id/diff-seen: the newest turn (checkpoint id) on screen the last time you looked at its diff. */
export interface DiffSeen {
  checkpointId: number;
  at: string;
  /** That turn's own time (its checkpoint's `ts`): a re-baselined scope counts turns from 1 again, and the time
   *  tells a reused number from the turn you saw. Absent on a mark from before. */
  ts?: string;
  /** Your looks, oldest first (diff-looks.ts): what "Since you looked" showed each time, to see again. */
  looks?: DiffLook[];
}

/** One look at a session's diff: the turns (checkpoint ids) it went from and to, and when (started, last grew). */
export interface DiffLook {
  from: number;
  to: number;
  /** The two turns' own times (see DiffSeen.ts): a look whose numbers now name other turns isn't shown. */
  fromTs?: string;
  toTs?: string;
  startedAt: string;
  at: string;
}

/** A commit of one of the session's repos since its branch left its base: the Diff tab's picker lists them with the turns. */
export interface SessionCommit {
  /** The repo's tab name (its folder). */
  repo: string;
  sha: string;
  subject: string;
  /** Committer date, ISO: commits and turns are listed in time order. */
  at: string;
  /** Another branch the session worked on (session-branches.ts): its commits since its base, listed under it.
   *  Absent: the checked-out branch's. */
  branch?: string;
}

/** GET /api/sessions/:id/checkpoints: its turns, and (additive) its commits since the branch's base. */
export interface SessionHistoryWire {
  scopeHash: string;
  /** `branches`: each repo's checked-out branch when the turn was taken (by repo root; absent on turns from before) —
   *  a turn whose branch differs from the one before it crossed a switch. */
  entries: Array<{
    id: number;
    ts: string;
    label?: string;
    repos: Record<string, string | null>;
    branches?: Record<string, string | null>;
  }>;
  commits?: SessionCommit[];
  /** (additive) Each other branch's whole work: its base and its tip, to diff between (`c:<repo>:<base>` to `c:<repo>:<tip>`). */
  branchSpans?: SessionBranchSpan[];
}

/** Another branch the session worked on, as one span: from the last base it took in (or where it was made) to its tip. */
export interface SessionBranchSpan {
  /** The repo's tab name (its folder). */
  repo: string;
  branch: string;
  base: string;
  tip: string;
}

/**
 * One branch a session's repo has been on (session-branches.ts), with what the background look found
 * (branch-facts.ts) and its PR (the PR watch's last check). The session header's Branches line, the Diff
 * picker's groups, `dirigent sessions --json`.
 */
export interface SessionBranchWire {
  /** The repo as the session names it (a group's folder, a single repo's target). */
  repo: string;
  name: string;
  /** Checked out in that repo now. */
  current: boolean;
  firstSeen: string;
  lastSeen: string;
  /** What it was made from (`origin/dev`), when the reflog said. */
  from?: string;
  /** The facts: absent until the background look has been. */
  exists?: boolean;
  /** `origin/<name>` exists. */
  pushed?: boolean;
  /** Commits on it its base (origin/HEAD) doesn't have; null: unknown. */
  commits?: number | null;
  /** Commits on it origin doesn't have (all of them when it was never pushed); null: unknown. */
  unpushed?: number | null;
  /** Its work is in main (its commits, or its PR merged). */
  merged?: boolean;
  /** Its newest PR, as the PR watch last saw it. */
  pr?: { number: number; url: string; state: 'OPEN' | 'MERGED' | 'CLOSED'; kind: import('./pr/pr-stage.js').PrStageKind };
}

// ---- New worktree: is the branch new? (branch-check.ts) -------------------

/** GET /api/branch-check?target=&branch= */
export interface BranchCheck {
  branch: string;
  /** git takes it as a branch name. */
  valid: boolean;
  /** A branch of that name in one of the project's repos (local or origin): Create checks it out. */
  exists: boolean;
  /** The session already on it: Create reuses it (an archived one is restored). */
  session: { id: string; archived: boolean } | null;
  /** The first free name from it (`branch`, `branch-2`, …); null when none is, or it isn't valid. */
  free: string | null;
  /** It is the branch the repo's own folder is on: Create opens that folder (no new worktree). */
  ownCheckout?: true;
}

// ---- assistant (Ctrl+K) ---------------------------------------------------

/** POST /api/assistant/context — what the dashboard shows right now, so the
 *  assistant knows what "this" means. */
export interface AssistantView {
  /** The top tab or view: inbox, today, sessions, cleanup, prs, jira, tasks, session. */
  tab: string;
  /** Sub-view (a session's diff / term / comments). */
  sub?: string;
  /** The session on screen, if any. */
  sessionId?: string | null;
  /** Anything else worth saying (e.g. "12 cleanup candidates listed"). */
  note?: string;
  /** The Time tab's day on screen (`YYYY-MM-DD`). */
  day?: string;
  /** The Time tab's Month view on screen (`YYYY-MM`): described in place of a day. */
  month?: string;
  /** The Reviews tab's PR on screen: its prepared review is described (#64). */
  review?: { repo: string; number: number };
}

// ---- cleanup --------------------------------------------------------------

/** What cleanup found: `merged` — safe to delete; `dirigent`/`dirty` — has
 *  something of its own (offered for archiving once a week quiet); `gone` —
 *  folder missing; `keep` — not a candidate. */
export type CleanupVerdict = 'merged' | 'work' | 'dirty' | 'gone' | 'keep';
export type CleanupAction = 'delete' | 'archive' | 'forget';

export interface CleanupRepo {
  name: string;
  path: string;
  exists: boolean;
  /** git could read it. */
  readable: boolean;
  /** Uncommitted + untracked files. */
  dirty: number | null;
  /** Commits not in `base`. */
  ahead: number | null;
  /** 'contained' — nothing of its own; 'squash' — squash-merged; null — has work. */
  merged: 'contained' | 'squash' | null;
  /** The ref compared with (origin/HEAD, origin/main…). */
  base: string | null;
  /** The configured repo itself, not a worktree: never removed. */
  baseCheckout: boolean;
}

export interface CleanupCandidate {
  sessionId: string;
  target: string;
  branch: string;
  isGroup: boolean;
  lastActive: string;
  archivedAt: string | null;
  verdict: CleanupVerdict;
  /** What the view pre-selects; null — shown for information only. */
  suggested: CleanupAction | null;
  reason: string;
  repos: CleanupRepo[];
}

/** GET /api/cleanup — the scan / apply job, polled by the Clean up view. */
export interface CleanupState {
  phase: 'idle' | 'fetching' | 'scanning' | 'applying';
  done: number;
  total: number;
  candidates: CleanupCandidate[];
  results: Array<{ sessionId: string; action: CleanupAction; ok: boolean; message: string }>;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

/** POST /api/cleanup/apply */
export interface CleanupApplyRequest {
  items: Array<{ sessionId: string; action: CleanupAction }>;
}

/** Terminal WebSocket control frame: the session's Claude is running in
 *  a plain terminal (not the PTY host), so nothing was spawned — a second
 *  Claude would share its conversation. Reconnect with `?force=1` to
 *  spawn anyway. */
/**
 * `POST /api/terminals/:id/ticket`: where the Terminal tab connects. `url`: straight to the PTY host, with a one-time
 * ticket (terminal-tickets.ts); `fallback`: through dirigent web's relay (`/ws/sessions/:id/terminal`) as before — a host
 * from before tickets, the demo; `elsewhere`: its Claude runs in another terminal, nothing was started; `error`: it
 * couldn't be started (archived, the host won't start), said over the pane.
 */
/** `POST /api/terminal-perf`: what a Terminal tab measured since it last sent (core/pty/terminal-perf.ts). */
export interface TerminalPerfWire {
  sessionId: string;
  route: 'direct' | 'relay' | null;
  renderer: 'webgl' | 'retrying' | 'dom';
  /** Each keystroke: ms to its echo, and to the first frame drawn after it (null: none before the next key). */
  keys: { arrived: number; shown: number | null }[];
  /** Each time the window froze: when (epoch ms), how long, the part that blocked input, what ran. */
  stalls: { at: number; ms: number; blocking: number | null; what: string }[];
}

/** What went wrong in the page, as `POST /api/page-errors` takes it (core/platform/page-errors.ts). */
export type PageErrorKind = 'render' | 'error' | 'rejection' | 'webgl-lost' | 'webgl-restored';
export interface PageErrorWire {
  kind: PageErrorKind;
  message: string;
  /** The error's stack; for a render error, React's component stack after it. */
  stack?: string;
  /** The page's route (`location.hash`). */
  route: string;
  /** The SPA's build version. */
  version: string;
  /** The terminal it is about (WebGL lost / restored). */
  sessionId?: string;
}

/** `final` on an error: a start that can't succeed until something outside work changes (core/pty/start-refused.ts). */
export type TerminalTicketWire = { url: string } | { fallback: true } | { elsewhere: TerminalElsewhere } | { error: string; final?: true };

export interface TerminalElsewhere {
  type: 'elsewhere';
  /** Claude's last transcript write (ms since epoch), or null. */
  lastActivity: number | null;
  state: 'working' | 'needs_input' | 'idle' | null;
  /** A Claude process is known to run on this conversation (Claude's own
   *  process files), not inferred from activity: the tab then offers no way
   *  to start a second one. */
  confirmed?: boolean;
}

/** GET /api/digest — what each session did since a point in time. */
export interface DigestResponse {
  since: string;
  generatedAt: string;
  sessions: DigestSession[];
}

export interface DigestSession {
  sessionId: string;
  target: string;
  branch: string;
  isGroup: boolean;
  /** Where it stands now. */
  state: 'working' | 'needs_input' | 'idle' | null;
  summary?: string;
  /** What you asked it in the window, oldest first (capped). */
  prompts: Array<{ ts: string; text: string }>;
  /** More prompts than listed. */
  morePrompts: number;
  /** Finished turns (checkpoints) in the window, and the names already given to them. */
  turns: number;
  turnLabels: string[];
  /** A transcript was too large to read back to the window's start, so
   *  earlier prompts are missing. */
  partial?: boolean;
  diffStat: DiffStat | null;
  prs: Array<{ repo: string; number: number; url: string; state: 'OPEN' | 'MERGED' | 'CLOSED'; mergedAt?: string }>;
  archivedAt: string | null;
  /** Newest activity in the window (ISO). */
  lastActivity: string;
  /** How long its Claude worked in the window (work-time.ts; approximate). */
  workedMs?: number;
}

/** A one-click instruction for a session (config `prompts`, or defaults). */
export interface SavedPrompt {
  label: string;
  prompt: string;
  /** Only for these repo aliases / group names; all when absent. */
  repos?: string[];
}

/** GET /api/prompts */
export interface PromptsResponse {
  prompts: SavedPrompt[];
  /** False when these are the built-in defaults (no `prompts` in config). */
  configured: boolean;
}

/** How full the session's Claude conversation is (tokens). */
export interface ContextUsage {
  /** Tokens the conversation holds now (last request's prompt + reply). */
  used: number;
  /** The model's context window. */
  window: number;
  model?: string;
}

/** Another live session that changes some of the same files (same repo,
 *  same path): the two will conflict when both merge. */
export interface SessionOverlap {
  sessionId: string;
  target: string;
  branch: string;
  /** How many files both change. */
  count: number;
  /** The first of them (capped), repo alias + root-relative path. */
  files: Array<{ repo: string; path: string }>;
}

/** One row of GET /api/sessions — what every dashboard server (the real
 *  dirigent web and the demo) sends. */
export interface SessionWire {
  id: string;
  /** A repo's own checkout, not a worktree work made (session-wire.ts `isBaseCheckout`): first in its Project card. */
  baseCheckout?: true;
  /** Being archived right now (archiving.ts: the button, Ship, the PR watch, cleanup): shown as Archiving until it's gone. */
  archiving?: true;
  /** Its Claude was stopped by work while idle (idle sleep, `dirigent stop`) and hasn't run since: Asleep —
   *  opening the session starts it again, conversation and all (session-wire.ts `isAsleep`). */
  asleep?: true;
  /** Its folder isn't on disk (removed outside work, a drive not mounted), so its agent can't start: shown as
   *  "Folder gone", and its Terminal tab offers to forget it (session-folder.ts). Never on an archived one. */
  folderGone?: true;
  /** Being restored right now (archiving.ts): listed with the live sessions meanwhile, still `archivedAt` until it's done. */
  restoring?: true;
  /** Snoozed out of the Inbox right now (snooze.ts): until when, or null for "until it changes". */
  snoozed?: { until: string | null };
  /** Behind its main branch (behind-main.ts, as of the last fetch) — or, when stacked, behind the
   *  session it is stacked on (`stacked`, its local branch): absent when level or unknown. */
  behind?: { base: string; commits: number; conflicts: boolean; stacked?: true };
  /** The session that started this one (`dirigent child spawn` / adopt, session-children.ts): the rail nests it under it. */
  startedBy?: string;
  /** The live session it is stacked on (stack.ts): made from that session's branch. */
  stackedOn?: { id: string; branch: string; title?: string };
  /** How many live sessions are stacked on this one. */
  stackedChildren?: number;
  /** You have notes on it (session-notes.ts; GET /api/sessions/:id/note). */
  hasNote?: boolean;
  /** You asked to keep it once its PR merges: neither the PR watch nor Ship's merge archives it. Absent: archived then, as usual. */
  keepAfterMerge?: true;
  /** What it waits on that isn't done yet (session-blocks.ts): out of the Inbox meanwhile. */
  blockedBy?: BlockerWire[];
  /** It was stacked on a session that merged and is archived: it should move onto main (POST …/retarget). */
  stackParentMerged?: { id: string; branch: string };
  target: string;
  /** The branch it was started on: with target, the session's identity (and its folder's name). */
  branch: string;
  /** Every branch it worked on (session-branches.ts), the checked-out ones first: present only when some repo
   *  has been on more than one (merged ones deleted a while ago left out). Absent from a server before this. */
  branches?: SessionBranchWire[];
  /** Repos whose checkout is on another branch now (Claude switched, or you did); null = detached HEAD. */
  /** `noGit`: its folder has no git left in it (a removal that stopped halfway): `dirigent tree` makes it again. */
  onOtherBranch?: Array<{ repo: string; branch: string | null; noGit?: true }>;
  isGroup: boolean;
  paths: string[];
  /** Its repos' aliases, one per path in the same order (session-repos.ts `sessionRepos`: the recorded list,
   *  else a group's config members by folder name, a single repo's target). Absent from a server before this. */
  repos?: string[];
  /** A session folder (a group's, or one made with `sessionFolders`): its agent runs in the folder and a repo
   *  can be added to it (POST …/repos). Absent from a server before this. */
  folder?: boolean;
  baseBranch?: string;
  issueKey?: string;
  /** The issue it was started from, whatever connector it is from (a Jira key is one: `{ source: 'jira', key }`). Absent: none, or an older server. */
  issue?: import('./issues/issue-source.js').IssueRef;
  createdAt: string;
  lastAccessedAt: string;
  draftCount: number;
  /** Open comment threads (top-level, not resolved): the Diff tab's badge. */
  commentCount: number;
  claudeCount: number;
  ptyStatus: PtyStatus;
  lastActivity: number | null;
  activityState: ActivityState;
  pendingForClaudeCount: number;
  attention: SessionAttention | null;
  diffStat: DiffStat | null;
  archivedAt: string | null;
  /** This worktree's dev-server port ($PORT), when it has one. */
  port: number | null;
  /** Its agent processes running right now (agents/: `live`, grouped by core/live-claudes.ts);
   *  absent when none. */
  agents?: SessionClaudes;
  /** @deprecated The same as `agents` (its old name; kept for `dirigent sessions --json` readers for one version). */
  claudes?: SessionClaudes;
  /** The agent it runs, and what work can do with it (a feature it can't is hidden, not shown broken). */
  agent?: SessionAgentWire;
  /** The account (login) its agent runs on, by its config name; absent = the default account. */
  account?: string;
  /** What its archive kept (archived sessions; session-archive.ts). */
  archive?: SessionArchiveInfo;
  /** Its name: the one you gave it, else its first prompt, else its Jira key. */
  title?: string | null;
  /** The title is one you gave it (not the automatic one). */
  titleIsYours?: boolean;
  /** Other sessions changing the same files; absent when there are none. */
  overlaps?: SessionOverlap[];
  /** Context used by its Claude conversation; null before the first reply. */
  context?: ContextUsage | null;
  /** Unresolved review threads on its open PRs whose last word isn't
   *  yours (the PR watch's count, pr-review.ts); absent when none or not
   *  checked yet. Makes it "Review comments" (session-view.ts). */
  openReviewThreads?: number;
  /** Replies its Claude drafted for you to post on those threads (pr-replies.ts). */
  replyDrafts?: number;
  /** Its own review (its Review tab, local-review.ts): being prepared, ready or failed; `seen` once you looked. Absent: none. */
  localReview?: SessionLocalReviewWire;
  /** Its plan (its Plan tab, plan-wire.ts `sessionPlanWire`): to review, changes asked or approved; `seen` once you
   *  looked. Absent: none, or archived. */
  plan?: SessionPlanWire;
  /** Where its pull request stands (pr-stage.ts, the PR watch's last check); `seen` once you
   *  opened the session at this stage. Absent with no PR or before the first check. */
  prStage?: PrStageWire;
}

/** A session's PR stage, as the dashboard gets it. */
export type PrStageWire = import('./pr/pr-stage.js').PrStage & { seen?: boolean };

// ---- time (the Time tab: a day's hours per ticket) -------------------------

export interface TimeEntryWire {
  key: string;
  hours: number;
}

/** A session that worked that day: its Claude's minutes, and the ticket it is for (null: none known). */
export interface TimeSessionEvidence {
  sessionId: string;
  label: string;
  key: string | null;
  minutes: number;
  /** Its ticket is the AI step's guess (classify.ts), not its branch or Jira key. */
  guessed?: true;
}

export interface TimeCommitEvidence {
  repo: string;
  sha: string;
  subject: string;
  keys: string[];
  guessed?: true;
}

/** A meeting from Outlook that day (Graph): it goes to its ticket when the AI step places it, else to the gap ticket. */
export interface TimeMeetingEvidence {
  /** Outlook's id for it (what the AI step's answer is kept by; absent in days gathered before). */
  id?: string;
  subject: string;
  /** Local `HH:MM`. */
  start: string;
  end: string;
  minutes: number;
  key?: string | null;
  guessed?: true;
}

/** A Teams chat you wrote in that day: how many of your messages, a few of them shortened (what the AI step reads). */
export interface TimeChatEvidence {
  /** Issue keys anyone in the chat named that day (only the keys are read from others' messages). */
  mentions?: string[];
  /** Teams' id for the chat: untitled ones share a name ("a one-on-one chat"). */
  id?: string;
  chat: string;
  messages: number;
  sample: string[];
  key?: string | null;
  guessed?: true;
}

/** An issue you did something to that day in Jira (moved it). */
export interface TimeJiraEvidence {
  key: string;
  summary: string;
  what: string;
}

export interface TimeEvidence {
  sessions: TimeSessionEvidence[];
  commits: TimeCommitEvidence[];
  jira: TimeJiraEvidence[];
  meetings?: TimeMeetingEvidence[];
  chats?: TimeChatEvidence[];
  /** What the AI step last placed (a hash of the unplaced items): it isn't asked again until they change. */
  classifiedFor?: string;
}

/** empty: nothing built yet; draft: the suggestion; edited: your rows; off: a day off; not-workday: a weekend or holiday;
 *  posted: in Tempo as it stands; changed: posted, then changed (post again). */
export type TimeDayStatus = 'empty' | 'draft' | 'edited' | 'off' | 'not-workday' | 'posted' | 'changed';

export interface TimeSettingsWire {
  dayHours: number;
  multiplier: number;
  capHours: number;
  stepHours: number;
  minHours: number;
  gapTicket: string | null;
  timeOffTicket: string | null;
  /** Hours as measured (Claude minutes 1:1), not scaled. */
  effort: boolean;
}

/** POST /api/sessions/:id/diff-page: where the session's diff has a page of its own (the one `wd` opens). */
export interface DiffPageWire {
  url: string;
}

/** GET /api/time/:day */
export interface TimeDayWire {
  day: string;
  status: TimeDayStatus;
  workday: boolean;
  dayOff: boolean;
  /** What work suggests from the evidence. */
  suggested: TimeEntryWire[];
  /** What will be posted: your rows when you edited, else the suggestion. */
  entries: TimeEntryWire[];
  edited: boolean;
  /** Hours of the day no ticket has (no gap ticket set). */
  unallocated: number;
  total: number;
  evidence: TimeEvidence;
  /** Issue titles, by key. */
  titles: Record<string, string>;
  builtAt: string | null;
  settings: TimeSettingsWire;
  /** When work last posted the day to Tempo, and what. */
  posted: { at: string; entries: TimeEntryWire[] } | null;
  /** A vacation day (config `time.vacation`): a day off whatever was ticked. */
  vacation: boolean;
  /** How each row got its hours, by key: the suggestion's arithmetic and what it came from, or "your hours". */
  why: Record<string, string>;
  /** Rows whose ticket Jira had as done when the day was gathered. */
  resolved: string[];
  /** Rows whose ticket is a placeholder (`time.hints`): create it in Jira before posting. */
  placeholders: string[];
  /** Whether it can post (a Tempo token and your account id), or why not. Set by the server. */
  posting?: { ready: boolean; why: string | null; fromApp?: true };
}

/** GET /api/time/graph: Outlook and Teams for the Time tab (Microsoft Graph). */
export interface TimeGraphWire {
  /** Can it sign in at all (an app registration), or why not. */
  ready: boolean;
  why: string | null;
  /** Signed in as. */
  account: string | null;
  /** Signed in, but it stopped working (expired or revoked, another app registration): connect again. */
  problem: string | null;
  /** A sign-in under way: the code to enter at the address. */
  login: { userCode: string; verificationUri: string; expiresAt: string } | null;
  /** How the last sign-in went wrong. */
  error: string | null;
}

/** GET /api/time/tempo: can dirigent web post to Tempo, as whom; never the token. */
export interface TimeTempoWire {
  ready: boolean;
  /** Why not, when not. */
  why: string | null;
  /** The Jira account it posts as. */
  accountId: string | null;
  /** The token is the one set up from the app (else an environment variable's). */
  fromApp: boolean;
}

/** POST /api/time/:day/post */
export interface TimePostWire {
  posted: number;
  removed: number;
  kept: number;
  /** Rows a worklog you made by hand in Tempo already covered (not posted again). */
  coveredByHand: number;
  /** Your own worklogs that day that no row matches: left alone. */
  otherByHand: number;
  failed: Array<{ key: string; error: string }>;
  day: TimeDayWire;
}

export interface TimeDaySummary {
  day: string;
  status: TimeDayStatus;
  workday: boolean;
  total: number;
  tickets: number;
}

/** GET /api/time?from=&to= */
export interface TimeDaysWire {
  days: TimeDaySummary[];
  settings: TimeSettingsWire;
}

/** A day of the Month view: what will be posted for it. */
export interface TimeMonthDay {
  day: string;
  status: TimeDayStatus;
  workday: boolean;
  dayOff: boolean;
  /** Today: still going, never posted with the month. */
  today: boolean;
  /** Your rows, not the suggestion. */
  edited: boolean;
  /** How each row got its hours (TimeDayWire.why). */
  why: Record<string, string>;
  entries: TimeEntryWire[];
  total: number;
  /** Its rows whose ticket is a placeholder (`time.hints`): it can't be posted until they're made in Jira. */
  placeholders: string[];
}

/** Why a day of the month isn't posted with it. */
export type TimeMonthLeftOut = 'today' | 'placeholder' | 'posted' | 'empty' | 'not-gathered' | 'not-workday';

/** A ticket's hours across days. */
export interface TimeMonthTicket {
  key: string;
  title: string;
  hours: number;
  /** On how many days. */
  days: number;
  placeholder: boolean;
}

/** GET /api/time/month/:month (YYYY-MM): the month up to today as a grid, and what "Post the month" would do. */
export interface TimeMonthWire {
  month: string;
  /** Oldest first: every workday, and a weekend or holiday when something happened on it. */
  days: TimeMonthDay[];
  /** The month's tickets with their totals: most hours first, time off and the gap ticket last. */
  tickets: TimeMonthTicket[];
  /** Posting the month: the days that go, oldest first, and the rest with why. */
  plan: {
    days: string[];
    leftOut: Array<{ day: string; why: TimeMonthLeftOut }>;
    /** What goes, per ticket. */
    tickets: TimeMonthTicket[];
    total: number;
    /** Days that go with less or more than the day's hours. */
    short: Array<{ day: string; total: number }>;
  };
  /** Past days never gathered, or gathered before they ended (Gather these days). */
  missing: number;
  settings: TimeSettingsWire;
  /** Set by the server: a gather of the month under way, and how the last one failed. */
  gathering?: boolean;
  gatherError?: string | null;
  /** Set by the server: whether it can post (a Tempo token and your account id), or why not. */
  posting?: { ready: boolean; why: string | null; fromApp?: true };
}

// ---- start on a PR ---------------------------------------------------------

/** The PR a session is started on, as the lookup found it (core/pr/pr-start.ts). */
export interface PrToStart {
  /** The repo alias it belongs to (a group's repo: the session is that repo's alone). */
  alias: string;
  number: number;
  title: string;
  url: string;
  /** Its head branch: on origin, so the session's pushes reach the PR. */
  branch: string;
  /** Where it merges into. */
  base: string;
  author: string;
  /** The host it's on; absent for GitHub (and from a server before hosts). */
  host?: string;
}

/** GET /api/pr-start?ref=&target=: the PR, or (400) why not — a fork, closed, not one of your repos. */
export type PrStartWire = { pr: PrToStart } | { error: string };

// ---- ship -----------------------------------------------------------------

export type ChecksState = 'pass' | 'fail' | 'pending' | 'none';

export interface ShipPr {
  number: number;
  url: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  /** GitHub mergeStateStatus: CLEAN | DIRTY | BLOCKED | BEHIND | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN */
  mergeStateStatus: string;
  checks: ChecksState;
  headSha: string;
  /** When it was merged (ISO), for a MERGED PR. */
  mergedAt?: string;
  /** When anything on it last changed (a push, a comment, a review): the
   *  PR watch re-reads review threads only when this moved. */
  updatedAt?: string;
  /** Checks that failed (name + link), when `checks` is 'fail'. */
  failing?: FailingCheck[];
  /** Checks that failed but aren't required: the host merges it all the same, so they don't make `checks` fail —
   *  shown quietly, never red, never asked of Claude. */
  optionalFailing?: FailingCheck[];
  /** The host said which checks are required (GitHub's branch protection or rulesets, Azure DevOps' blocking
   *  policies), and `checks` counts only those: a repo's list in config (`prWatch.requiredChecks`) isn't applied. */
  checksRequiredByHost?: boolean;
  /** `checks` is 'fail' and another check was still running then: once the failures turn out not to count (a repo's
   *  list in config), the PR's checks are running, not passing. */
  checksRunning?: true;
  /** APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED, or '' when the repo requires no review (gh's reviewDecision). */
  reviewDecision?: string;
  /** Its author's login: a session on someone else's PR (work on it, review it) isn't handed its threads or CI notes. */
  author?: string;
  /** The branch it merges into (gh's baseRefName): what a conflict is resolved against. */
  baseBranch?: string;
  /** Its own branch (gh's headRefName), when the host said: a session's PR on a branch it isn't on now is named by it. */
  headBranch?: string;
}

export interface FailingCheck {
  name: string;
  url?: string;
}

export interface RepoShipState {
  /** Repo alias (group sub-repo folder, or the target for a single repo). */
  name: string;
  /** The host its PRs are on (`github`, `azure`; absent from a server before hosts: GitHub). */
  host?: string;
  path: string;
  branch: string;
  /** Local HEAD commit. */
  localSha: string;
  /** Its PR is merged at a later commit that contains HEAD — commits added on GitHub (a bot's
   *  "Update branch") the worktree never pulled — so everything checked out is in the merge. */
  behindMergedHead?: boolean;
  /** Uncommitted (incl. untracked) files — shipping needs a clean tree. */
  dirtyFiles: number;
  /** git couldn't read the working tree (a timeout under load): its facts are unknown, so it's never done. */
  gitError?: string;
  /** The branch exists on origin (`origin/<branch>`), whatever the local
   *  tracking config says — `dirigent tree` often leaves it tracking the base. */
  hasUpstream: boolean;
  /** Local tracking is set to `origin/<branch>` (a plain `git push` works). */
  tracksRemote: boolean;
  /** vs `origin/<branch>`; null when the branch isn't on origin. */
  ahead: number | null;
  behind: number | null;
  pr: ShipPr | null;
  /** Nothing left to do here: PR merged with nothing since, or the repo
   *  was never touched. Never blocks the other repos of a group. */
  done: boolean;
  doneReason?: 'merged' | 'untouched';
  /** Why "merge" isn't available right now ([] = go). Empty when done. */
  mergeBlockers: string[];
  /** gh missing / not authenticated / no GitHub remote. */
  ghError?: string;
  /** Commits the remote's default branch doesn't have (null = unknown). */
  commitsVsBase?: number | null;
  /** The other branches this repo worked on (session-branches.ts), as they stand: a session isn't done
   *  while one has work that isn't pushed or a PR still open (`workElsewhere`). Absent: none recorded. */
  otherBranches?: OtherBranchState[];
  /** PRs on the session's list (session-prs.ts) in this repo that neither the checked-out branch nor `otherBranches`
   *  found — a branch made and left within one turn, or one past the branches looked at — each looked up by its link. */
  listedPrs?: Array<{ branch: string; pr: ShipPr }>;
}

/** A PR on the session's list in a repo the session doesn't have (Claude opened one on the docs repo too). */
export interface ElsewherePr {
  /** The host's name for the repo (`owner/name`). */
  repo: string;
  /** Its host (absent: GitHub). */
  host?: string;
  /** Its branch, when the host said. */
  branch?: string;
  pr: ShipPr;
}

/** Another branch a repo of the session worked on: the facts (branch-facts.ts) and its PR. */
export interface OtherBranchState {
  name: string;
  exists: boolean;
  /** Its tip, when it exists: a merged PR at it leaves nothing unpushed, its origin branch deleted or not. */
  sha?: string | null;
  pushed: boolean;
  commits: number | null;
  unpushed: number | null;
  merged: boolean;
  pr: ShipPr | null;
  /** The host couldn't say (its PR unknown: never read as none). */
  ghError?: string;
}

export interface ShipPreflight {
  repos: RepoShipState[];
  /** The session's listed PRs in repos it doesn't have (session-prs.ts). */
  elsewhere?: ElsewherePr[];
  /** Listed PRs still open as far as work knows that the host couldn't be asked about this time (`<repo>#<n>: why`):
   *  never read as gone — the session isn't archived meanwhile. */
  unknownPrs?: string[];
}

export type ShipAction = 'push' | 'create-pr' | 'merge';
export type MergeMethod = 'squash' | 'merge' | 'rebase';

/** A repo the user chose to merge, with the PR head they were shown. */
export interface MergeSelection {
  name: string;
  headSha: string;
}

export interface ShipResult {
  repo: string;
  ok: boolean;
  message: string;
  url?: string;
  /** For merge: whether this repo's PR was merged by this call. */
  merged?: boolean;
}

/** POST /api/sessions/:id/ship body. */
export type ShipRequest =
  { action: 'push' | 'create-pr'; draft?: boolean } | { action: 'merge'; method?: MergeMethod; repos: MergeSelection[] };

export interface ShipResponse {
  results: ShipResult[];
  archived?: boolean;
  allDone?: boolean;
  /** What the archive that followed a merge warned about (an archive script that failed or timed out). */
  warnings?: string[];
}

/** POST /api/sessions/:id/revert — undo an uncommitted file, or the lines
 *  of one hunk (new-side range), back to HEAD. */
export interface RevertRequest {
  repo: string;
  path: string;
  lines?: { start: number; end: number };
  /** Leave Claude a note about it (default true). */
  tell?: boolean;
}
export interface RevertResponse {
  ok: true;
  description: string;
}

/** POST /api/presence — one dashboard tab says what it is showing. Sent on
 *  every change and as a heartbeat; `gone` when the tab closes. */
export interface PresenceReport {
  /** Random per tab. */
  clientId: string;
  /** The session the tab shows, or null (Inbox, Sessions table, …). */
  sessionId: string | null;
  visible: boolean;
  focused: boolean;
  /** The tab may show browser notifications (permission granted). */
  canNotify: boolean;
  gone?: boolean;
}

/** SSE `notify` — a session wants the user and nobody is looking at it. */
export interface NotifyEvent {
  sessionId: string;
  kind: 'idle' | 'needs_input' | 'unblocked' | 'pr' | 'review' | 'plan';
  title: string;
  body?: string;
}

/** `review-notify` (SSE): a PR review you asked for (Prepare it now / again) is done, or failed. Click: that review. */
export interface ReviewNotifyEvent {
  repo: string;
  number: number;
  title: string;
  body: string;
}

/** GET /api/sessions/:id/dev — the worktree's port and dev server. */
export interface DevServerState {
  port: number | null;
  /** Something is serving on the port (whoever started it). */
  listening: boolean;
  url: string | null;
  /** The configured dev command for this session, if any. */
  command: string | null;
  repo: string | null;
  /** Started from the dashboard and still alive. */
  running: { pid: number; startedAt: string } | null;
}

/** GET /api/sessions/:id/setup — the session's setup script run (core/worktree/repo-scripts.ts). */
export interface SetupStateWire {
  /** Some repo of the session has a setup script. */
  configured: boolean;
  /** The run as recorded (a `running` one whose process went away reads `failed`, interrupted), or null. */
  run: {
    state: 'running' | 'done' | 'failed';
    pid?: number;
    startedAt: string;
    endedAt?: string;
    interrupted?: boolean;
    stopped?: boolean;
    repos: Array<{ alias: string; command: string; exitCode: number | null; timedOut?: boolean; seconds?: number }>;
    /** An agent start waits on this run (its text is not sent). */
    waiting: boolean;
  } | null;
}

/** GET /api/sessions/:id/ci — what GitHub says about the session's PRs. */
export interface SessionCi {
  checkedAt: string;
  /**
   * Who gh is signed in as, when the watch knew it: tells your PRs from others' (the PR tab's "by @…"). One
   * repo's (a github.com one's first): each repo's own is `repos[].viewer`; kept for older readers.
   */
  viewer?: string;
  repos: Array<{
    name: string;
    /** The host its PR is on (absent: GitHub). */
    host?: string;
    /** Who you are on its host and server (a GitHub Enterprise login isn't github.com's). Absent: unknown, or an older server. */
    viewer?: string;
    pr: ShipPr | null;
    /** The branch `pr` is for: the one checked out (absent from a check before this). */
    branch?: string;
    /** PRs of the other branches this repo worked on (session-branches.ts), newest first: the stage
     *  prefers the newest open one across them (pr-stage.ts `stageRepos`). */
    otherPrs?: Array<{ branch: string; pr: ShipPr }>;
    done: boolean;
    /** Unresolved review threads waiting on the author (open PRs). */
    openThreads?: number;
    /** Those threads (the PR watch's last read). */
    threads?: OpenReviewThread[];
  }>;
  /** The session's PRs in repos it doesn't have (session-prs.ts): shown beside its own, newest first. */
  elsewhere?: ElsewherePr[];
}

/** An unresolved review thread waiting on you (the PR watch's last read). */
export interface OpenReviewThread {
  threadId: string;
  repo: string;
  prNumber: number;
  url: string;
  where: string | null;
  reviewer: string;
  excerpt: string;
  /** Its text is from someone with write access or a trusted review bot (the PR watch's rule); only
   *  such threads go to Claude in one "Ask Claude about all". Missing (an older server): not known. */
  trusted?: boolean;
  /** The reviewer's whole comment, Markdown (`excerpt` is its start, for notes). Absent from an older server. */
  body?: string;
  /** The code it's on. Absent for a comment on no line, or from an older server. */
  code?: ThreadCode;
}

/** The code a review thread is on: the end of the diff hunk GitHub keeps with it, and how many of its last lines the comment covers. */
export interface ThreadCode {
  /** Unified-diff lines from its `@@ … @@` header to the commented line (GitHub's `diffHunk`). */
  hunk: string;
  /** How many of the hunk's last lines are commented on (1 for a single line). */
  lines: number;
  /** The code has changed since: the comment is on an older version. */
  outdated?: boolean;
}

/** GET /api/sessions/:id/replies: the threads handed to its Claude and its drafts, and the open threads that have no draft. */
export interface RepliesWire {
  replies: PrReply[];
  /** Unresolved threads with no reply drafted: nothing to post yet (ask its Claude, or answer on GitHub). */
  waiting: OpenReviewThread[];
}

// ---- the rail's pins and sections (rail-layout.ts) -------------------------------

/** GET /api/rail (and every rail write's answer). */
export type { RailLayout, RailSection, RailPlace, RailColor, PlacePatch, SectionOp } from './rail/rail-layout.js';

// ---- the PTY host's heartbeat (host-health.ts) ----------------------------------------

export type { HostHealth, HostState } from './pty/host-health.js';

// ---- a session's timeline (timeline.ts) ---------------------------------------------

export type { TimelineEvent, TimelineKind } from './conversations/timeline.js';

/** GET /api/sessions/:id/timeline: newest first. */
export interface TimelineWire {
  events: import('./conversations/timeline.js').TimelineEvent[];
}

// ---- blocked by (session-blocks.ts) -------------------------------------------------

/** One thing a session waits on. */
export interface BlockerWire {
  key: string;
  kind: 'session' | 'pr';
  label: string;
  sessionId?: string;
  url?: string;
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
}

// ---- your notes on a session (session-notes.ts) ------------------------------------

/** GET / PUT /api/sessions/:id/note */
export interface NoteWire {
  note: { text: string; updatedAt: string } | null;
}

// ---- the Code tab: a session's files, read only (code-browse.ts) ------------------

/** One repo of a session: its files as git lists them (tracked, and new ones not ignored). */
export interface CodeRepoWire {
  /** Its folder's name (a group's repos are folders of the group's). */
  name: string;
  /** Paths relative to the repo, `/`-separated, sorted. */
  files: string[];
  /** Changed on this branch: committed since it left its base, or not committed. */
  changed: string[];
  /** More files than are listed (MAX_CODE_FILES). */
  truncated: boolean;
}

/** GET /api/sessions/:id/files */
export interface CodeFilesWire {
  /** A group: its repos are folders, beside the group folder's own files (`rootFiles`, its CLAUDE.md…). */
  group: boolean;
  rootFiles: string[];
  repos: CodeRepoWire[];
}

/** A line with what was searched for in it (code-search.ts). */
export interface CodeTextHit {
  repo: string;
  path: string;
  line: number;
  text: string;
}

export type CodeSymbolKind = 'class' | 'interface' | 'record' | 'struct' | 'enum' | 'type' | 'function' | 'method' | 'property' | 'const';

/** A declaration: a type or member, where it is. */
export interface CodeSymbol {
  name: string;
  kind: CodeSymbolKind;
  repo: string;
  path: string;
  line: number;
  /** Its line, trimmed. */
  text: string;
}

/** GET /api/sessions/:id/code-search?q= — by name and inside the files. */
export interface CodeSearchWire {
  query: string;
  symbols: CodeSymbol[];
  text: CodeTextHit[];
  /** More lines matched than came back. */
  truncated: boolean;
}

/** GET /api/sessions/:id/file?repo=&path= — one file as it is in the worktree now. */
export interface CodeFileWire {
  repo: string;
  path: string;
  size: number;
  /** null with `reason`: not shown as text. */
  text: string | null;
  reason?: 'binary' | 'too-large';
}

// ---- paths in a session's terminal (terminal-paths.ts) -----------------------------

/** What a path from the terminal is on disk: `ambiguous` is a bare file name several listed files have. */
export type TerminalPathKind = 'file' | 'dir' | 'ambiguous' | 'missing';
/** How a plain click opens it: the system's default app (viewer types only), the editor, the file manager, the code search. */
export type TerminalPathOpens = 'app' | 'editor' | 'reveal' | 'search';

/** One path from a terminal's text, as the server found it. `path` is the real path on disk (null when missing or ambiguous). */
export interface TerminalPathWire {
  /** The text as the terminal showed it, `:line` included. */
  raw: string;
  path: string | null;
  kind: TerminalPathKind;
  opens: TerminalPathOpens | null;
  /** A file's line from `:line` / `:line:col`. */
  line?: number;
}

/** POST /api/sessions/:id/terminal-paths/resolve — one result per path asked, in the same order. */
export interface TerminalPathsWire {
  results: TerminalPathWire[];
}

// ---- agent usage (core/usage/) -----------------------------------------------------

/** Tokens, with what was read from the prompt cache apart: `input` is the rest of the prompt. */
export interface TokenTotals {
  input: number;
  cached: number;
  output: number;
}

/** One agent in GET /api/usage: its readings, one `UsageAccount` per account, aged to the answer's time. */
export type UsageAgentWire = AgentUsage;

/** GET /api/usage: each agent's plan limits as last read, and the tokens work saw in the sessions' transcripts. */
export interface UsageWire {
  agents: UsageAgentWire[];
  tokens: {
    today: TokenTotals;
    /** The last 7 local days, today included. */
    week: TokenTotals;
    byModel: Array<{ model: string; today: TokenTotals; week: TokenTotals }>;
    topSessions: Array<{ id: string; label: string; week: TokenTotals }>;
  };
  at: string;
}

// ---- time per session (work-time.ts) ---------------------------------------------

/** GET /api/sessions/:id/time: how long its Claude worked (approximate: see work-time.ts). */
export interface WorkTimeWire {
  workedMs: number;
  /** Prompts you gave it, in all its transcripts. */
  prompts: number;
  /** The last two weeks, per local day, newest first; days without work left out. */
  byDay: Array<{ day: string; ms: number }>;
  firstAt: string | null;
  lastAt: string | null;
}

/** GET /api/sessions/:id/worklog: can it write Jira worklogs, to which issue, and what was logged per day (seconds). */
export interface WorklogWire {
  configured: boolean;
  issueKey: string | null;
  logged: Record<string, number>;
}

// ---- fork (fork.ts) ---------------------------------------------------------------

/** POST /api/sessions/:id/fork: the new session. */
export interface ForkWire {
  sessionId: string;
  paths: string[];
  /** Its Claude was given a summary of the original's conversation. */
  summarized: boolean;
  /** The worktree exists, but its Claude didn't start (the Terminal tab can). */
  startError?: string;
}

// ---- add a repo to a session folder (add-repo.ts) ----------------------------------

/** POST /api/sessions/:id/repos: the repo was checked out into the session folder. */
export interface AddRepoWire {
  ok: true;
  /** The new checkout: `<session folder>/<repo folder>`. */
  path: string;
  branch: string;
  /** Its branch was made for it (false: the repo's existing branch of that name). */
  created: boolean;
  /** The branch a new one was made from. */
  from?: string;
  /** The session folder's instructions file imports the repo's own now (absent from an older server). */
  imported?: boolean;
  /** What didn't go as it should once the repo was in (the turns, the instructions file, telling its Claude): it stands. */
  warnings?: string[];
}

// ---- behind main (behind-main.ts) -------------------------------------------------

/** POST /api/sessions/:id/update-from-main: per repo. */
export interface UpdateFromMainWire {
  results: Array<
    | { ok: true; repo: string; how: 'rebase' | 'merge' | 'nothing'; base: string; commits: number }
    | {
        ok: false;
        repo: string;
        reason: string;
        conflicts?: boolean;
        base?: string;
        /** Not for a button: hand it to the session's Claude. */ handOff?: boolean;
      }
  >;
}

// ---- catch me up (catch-up.ts) -------------------------------------------------------

/** GET / POST /api/sessions/:id/catch-up */
export interface CatchUpWire {
  catchUp: { text: string; at: string } | null;
}

// ---- the Jira watch (jira-watch.ts) -----------------------------------------------

/** What the Jira watch did with an issue assigned to you. */
export interface JiraDecision {
  key: string;
  summary: string;
  url: string;
  at: string;
  /** baseline: there when it was turned on · started: worktree + Claude · suggested: not sure, start it yourself · skipped: has a session · failed · dismissed: you said no. */
  action: 'baseline' | 'started' | 'suggested' | 'skipped' | 'failed' | 'dismissed';
  target?: string;
  branch?: string;
  sessionId?: string;
  reason: string;
}

/** GET /api/jira/watch */
export interface JiraWatchState {
  settings: { enabled: boolean; since: string | null };
  /** Newest first; baseline entries left out. */
  decisions: JiraDecision[];
  /** The projects an issue can be started in (for "Start in …"). */
  targets: string[];
  lastRunAt: string | null;
  nextRunAt: string | null;
}

/** What work does in the background (core/activity.ts), for the Activity panel. */
export type ActivityKind =
  | 'pr-watch'
  | 'reviews'
  | 'pr-list'
  | 'jira'
  | 'idle-sleep'
  | 'cleanup'
  | 'build-folders'
  | 'branches'
  | 'archive'
  | 'conversations'
  | 'server'
  | 'jira-watch'
  | 'stacks'
  | 'blocks'
  | 'groups'
  | 'updates'
  | 'time'
  | 'agents'
  | 'accounts'
  | 'processes'
  /** A note for a session's agent that waits (its prompt not free, or not found on screen). */
  | 'notes';

/** One thing a run decided or noticed ("archived …", "kept … because …"). */
export interface ActivityNote {
  at: string;
  text: string;
  /** action: it did something; warn: something stopped it; info: why it didn't. */
  level: 'info' | 'action' | 'warn';
  /** The session it is about (click to open). */
  sessionId?: string;
}

export interface ActivityRun {
  id: number;
  kind: ActivityKind;
  label: string;
  startedAt: string;
  endedAt: string | null;
  status: 'running' | 'done' | 'failed' | 'skipped';
  progress: { done: number; total: number } | null;
  /** One line on how it ended (or why it was skipped / failed). */
  summary: string | null;
  notes: ActivityNote[];
  /** The same skip, repeated this many more times (collapsed). */
  repeats?: number;
}

/** A job that runs on its own, and when it runs next. */
export interface ActivitySchedule {
  kind: ActivityKind;
  label: string;
  everyMs: number;
  nextAt: string | null;
  pausedUntil: string | null;
  pausedWhy: string | null;
}

/** GET /api/activity */
export interface ActivityWire {
  running: ActivityRun[];
  /** Finished runs, newest first. */
  recent: ActivityRun[];
  schedules: ActivitySchedule[];
  /** When each job last finished well (absent from a server before this): a failing job that worked once needs you. */
  lastOk?: Partial<Record<ActivityKind, string>>;
}

/**
 * A review thread handed to a session's Claude, and the reply it drafted
 * for you (pr-replies.ts). GET /api/sessions/:id/replies.
 */
export interface PrReply {
  /** GitHub's thread id (PRRT_…). */
  threadId: string;
  repo: string;
  prNumber: number;
  /** The reviewer comment it answers. */
  url: string;
  where: string | null;
  reviewer: string;
  excerpt: string;
  /** The reviewer's whole comment, Markdown. Absent from a row from before. */
  body?: string;
  /** The code the thread is on. */
  code?: ThreadCode;
  /** sent: Claude has it; draft: Claude wrote a reply; posted: on GitHub (your click, or `dirigent pr post` on your yes). */
  status: 'sent' | 'draft' | 'posted';
  draft: string | null;
  sentAt: string;
  draftedAt?: string;
  postedAt?: string;
  postedUrl?: string;
  resolved?: boolean;
}

/** GET /api/conversations/search: a session whose kept conversation mentions the query (conversation-store.ts). */
export interface ConversationHit {
  sessionId: string;
  target: string;
  branch: string;
  /** Archived now (Restore brings it back). */
  archived: boolean;
  archivedAt: string | null;
  worktreeRemoved: boolean;
  /** When its conversation was last written (the newest transcript). */
  lastAt: string | null;
  snippets: Array<{ role: 'you' | 'claude' | 'summary'; text: string; at: string | null }>;
}

// ---- driving a session from outside (session-control.ts) ----------------------------

/**
 * How a message reaches a session: typed in now (idle in the PTY host), on its next turn (busy, or a terminal outside work),
 * held (idle, but its prompt isn't free: `HeldWhy`; typed in once it is, or handed over with the message you send), or by
 * starting its Claude.
 */
export type SendHow = 'typed' | 'next-turn' | 'held' | 'outside' | 'started';

/**
 * Why a note to an idle agent waits instead of being typed in (core/pty/prompt-gate.ts): you are typing in its terminal;
 * unsent text is in its prompt; its prompt isn't on screen (a dialog, a menu); its PTY host is from before this check
 * and can't rule out your typing (`dirigent pty-host --restart`).
 */
export type HeldWhy = 'typing' | 'draft' | 'unreadable' | 'old-host';

/** POST /api/sessions/:id/send. */
export interface SendWire {
  how: SendHow;
  /** With `how: 'held'`: why. */
  held?: HeldWhy;
  sentAt: string;
}

/** POST /api/sessions/:id/agent/start | stop. */
export interface AgentControlWire {
  how: 'started' | 'running' | 'stopped' | 'not-running';
}

/** One account of the agent new sessions run (accounts.ts): a login with its own folder. */
export interface AccountWire {
  name: string;
  /** Its config folder. */
  dir: string;
  /** The one new sessions use. */
  isDefault: boolean;
  /** Logged in; null: unknown (the keychain on macOS). */
  loggedIn: boolean | null;
  /** Who it is logged in as (email, organisation), when the agent's files say; absent: not known, or an older server. */
  identity?: AccountIdentity;
  /** The live sessions on it ("target · branch"); absent from an older server. */
  liveSessions?: string[];
  /** The archived sessions on it (their Restore would need it); absent from an older server. */
  archivedSessions?: string[];
  /** Its last usage reading as recorded (windows not aged: the page ages them); null: none yet. Absent from an older server. */
  usage?: UsageAccount | null;
}

/** GET /api/accounts. */
export interface AccountsWire {
  accounts: AccountWire[];
  /** The name new sessions use. */
  default: string;
  /** Accounts can be added, removed and logged in to from the dashboard (the agent's accounts are managed by Dirigent, and
   *  this server acts: not the dev server). Absent from an older server: the page then only lists them. */
  canManage?: boolean;
  /** Why they can't (the dev server's, or the agent's), when `canManage` is false. */
  manageNote?: string;
}

/** POST /api/accounts {name, folder?}: the account recorded, its folder made. */
export interface AccountAddWire {
  ok: true;
  name: string;
  dir: string;
}

/** POST /api/accounts/:name/login: its login terminal runs in the PTY host under `id` (`/ws/sessions/<id>/terminal`). */
export interface AccountLoginWire {
  ok: true;
  id: string;
}

/** A refused account change (400 / 409): the reason, and for a removal the sessions on it — `kind: 'archived'` can be
 *  forced (`?force=1`), `live` never. */
export interface AccountRefusalWire {
  error: string;
  sessions?: string[];
  kind?: 'live' | 'archived';
}

/** POST /api/sessions/:id/account {to}: `switched` (its Claude restarted on it, at once — even mid-turn), `recorded` (not running: its next start). */
export interface AccountSwitchWire {
  ok: true;
  outcome: 'switched' | 'recorded';
  /** How many conversation entries went across to the new account's folders. */
  moved?: number;
  /** Its Claude was working or waiting on you: that turn was stopped (a switch doesn't wait), so tell it to continue. */
  interrupted?: boolean;
  /** The turn it interrupted is continued: Dirigent tells it to continue once it is up — or, `recorded` with `stoppedOn`,
   *  at its next start. */
  continued?: boolean;
  /** Its turn had stopped on an API error, in words ("the usage limit"): that turn is the one continued. */
  stoppedOn?: string;
}

/**
 * GET /api/accounts/:name/setup?from=x: what copying `from`'s setup to it would do (a read) — and
 * POST the same {from}: it done, each thing with how it went (`AgentAccountAdmin.setupPlan` / `copySetup`).
 */
export interface AccountSetupWire {
  from: string;
  to: string;
  /** What happened, or would, in a line. */
  summary: string;
  items: Array<import('./agents/types.js').AccountSetupItem & { ok?: boolean; error?: string }>;
}

/** POST /api/accounts/:name/sessions {from?}: every session moved to that account, each with how it went (account-switch-all.ts). */
export interface AccountSwitchAllWire {
  ok: true;
  /** What happened, in a line. */
  summary: string;
  sessions: import('./sessions/account-switch-all.js').SwitchAllRow[];
}

/** GET /api/agents: the agents in the PTY host still running a version from before their tool was updated (agent-restart.ts). */
export interface AgentsWire {
  /** When the newest of their tools was installed (ISO): what a "Later" is for. Null when none is on PATH. */
  installedAt: string | null;
  outdated: Array<{
    id: string;
    tool: string;
    startedAt: string;
    /** Working or waiting on you: restarts after its turn. */ busy: boolean;
  }>;
  /** Asked to restart, waiting for their turn to end. */
  queued: string[];
}

/** POST /api/agents/restart {ids} | {outdated: true} | {all: true}: restarted now, after their turn, or not (why). */
export interface RestartWire {
  now: string[];
  later: string[];
  failed: Array<{ id: string; error: string }>;
}

/** GET /api/sessions/:id/screen: its terminal as plain text (null: no terminal in the PTY host). */
export interface ScreenWire {
  text: string | null;
}

/** GET /api/sessions/:id/last-reply: its agent's newest message as written (last-reply.ts); null when there is none. */
export interface LastReplyWire {
  text: string | null;
}

/** POST /api/pty-host/restart: the host was stopped (or none ran) and a new one started; it restores the sessions. */
export interface PtyHostRestartWire {
  outcome: 'stopped' | 'not-running' | 'stale-file';
  pid: number;
}

// ---- Reviews (#64: PR reviews prepared in the background, core/review/) ----

/** Where a PR's prepared review stands. */
export type ReviewStatus = 'queued' | 'running' | 'ready' | 'waiting' | 'failed';

/** A file of the PR: its kind of change and why (change-kinds.ts). */
export interface ReviewFileWire {
  path: string;
  oldPath?: string;
  status: string;
  added: number;
  deleted: number;
  kind: import('./review/change-kinds.js').ChangeKind;
  why: string;
  by: 'rule' | 'git';
  /**
   * The lines of the new side a review comment can go on (the diff's added and context lines), as [first, last]
   * ranges. Absent on a review prepared before they were recorded: then nothing is checked.
   */
  lines?: Array<[number, number]>;
  /**
   * What changed in it and why it matters, in a few sentences (the AI step's, for a schema, API, logic or wiring file).
   * Absent: none given, a review without the AI step, or one from before.
   */
  summary?: string;
}

/** A draft that couldn't stay on the review (its line isn't in the diff any more, or never was), kept so its text isn't lost. */
export interface ReviewDroppedWire {
  path: string;
  line: number;
  body: string;
  by: 'ai' | 'you';
  why: string;
}

/** A submit whose outcome isn't known (the host's call timed out): what may have gone out. Nothing is sent again until you say. */
export interface ReviewInDoubtWire {
  at: string;
  event: ReviewEvent;
  /** The drafts that may have gone out, with the text sent. */
  drafts: Array<{ id: string; body: string }>;
  /** The summary that may have gone out; null when it wasn't part of it. */
  summary: string | null;
  error: string;
  /**
   * The steps after the doubtful one weren't tried (Azure DevOps: the comments after it, the summary, the vote): if it
   * went out, the review went out only in part. Absent: the doubtful call was the whole rest of it.
   */
  partial?: boolean;
}

/**
 * A submit under way (the durable claim in the `pr_reviews` row): a second submit — another window, the dev server on
 * the same state.db — is refused while it stands. One left by a dirigent web that stopped is taken as in doubt.
 */
export interface ReviewSubmittingWire {
  at: string;
  /** The process submitting it. */
  pid: number;
  event: ReviewEvent;
  /** The drafts it sends, with the text sent. */
  drafts: Array<{ id: string; body: string }>;
  /** The summary it sends; null when none. */
  summary: string | null;
  /**
   * Left over by a dirigent web that stopped while submitting (said on read, never stored): it may have gone out — shown
   * as in doubt, and saying whether it went settles it (`POST …/in-doubt`).
   */
  stale?: true;
}

/** Fix it myself under way (the durable claim in the `pr_reviews` row): its drafts are spoken for until it ends. */
export interface ReviewFixingWire {
  at: string;
  /** The drafts it takes off. */
  drafts: string[];
}

/** A draft review comment — the AI step's note (`by: 'ai'`) or yours — on a line of the PR's new side; it goes out only in a review you submit. */
export interface ReviewDraftWire {
  id: string;
  path: string;
  line: number;
  body: string;
  state: 'draft' | 'posted';
  url?: string;
  /** Who wrote it: the AI step, or you (added on the diff). Absent: the AI step (from before). */
  by?: 'ai' | 'you';
  /** How much it matters, the AI step's word: a likely bug, worth checking, or minor. Absent: not said (yours, or from before). */
  level?: import('./review/review-plan.js').NoteLevel;
}

/** One comment of a PR's existing discussion on its host: someone else's words (or yours), read only. */
export interface PrDiscussionCommentWire {
  author: string;
  /** How the host relates them to the repo (GitHub's authorAssociation: OWNER, MEMBER, CONTRIBUTOR…); absent: it doesn't say. */
  association?: string;
  /** Markdown, as written (cut at `MAX_DISCUSSION_BODY`). */
  body: string;
  /** When (ISO); '' when the host doesn't say. */
  at: string;
  /** Its link on the host. */
  url?: string;
}

/** A review thread already on the PR (the host's), on a line of a file — read only here. */
export interface PrDiscussionThreadWire {
  /** The host's id. */
  id: string;
  path: string | null;
  /** The line it's on now (null: outdated, its line gone, or a thread on the whole file). */
  line: number | null;
  /** The line it was written on (an outdated one's place, said beside it). */
  originalLine?: number | null;
  /** The side of the diff: the new code (right) or the old (left). */
  side: 'right' | 'left';
  /** The code moved on under it since: its line may be gone. */
  outdated: boolean;
  resolved: boolean;
  /** Its first comment's link on the host. */
  url?: string;
  comments: PrDiscussionCommentWire[];
}

/** A review someone submitted on the PR: their verdict. */
export interface PrDiscussionReviewWire extends PrDiscussionCommentWire {
  state: 'approved' | 'changes-requested' | 'commented' | 'dismissed';
}

/**
 * The PR's discussion as its host has it (#64): the review threads on its lines, the submitted reviews, the
 * conversation comments. Read when the review is prepared, refreshed when the PR moves (`updatedAt`) or on open;
 * shown read only, given to the AI step as data. Dirigent never answers or resolves anything here.
 */
export interface PrDiscussionWire {
  /** When it was read (ISO). */
  at: string;
  /** The PR's `updatedAt` on the host when it was read (absent: the host's list doesn't say — Azure DevOps). */
  updatedAt?: string;
  threads: PrDiscussionThreadWire[];
  reviews: PrDiscussionReviewWire[];
  comments: PrDiscussionCommentWire[];
  /** The host's lists stopped at their limits: there is more on the host. */
  more?: true;
}

/** How a submitted review is cast. */
export type ReviewEvent = 'comment' | 'approve' | 'request-changes';

/** POST /api/reviews/:repo/:number/submit — the drafts to send (each with its body as you left it), the verdict, a summary. */
export interface ReviewSubmitInput {
  event: ReviewEvent;
  body: string;
  drafts: Array<{ id: string; body: string }>;
}

/** GET /api/reviews/:repo/:number — a PR's review, as prepared for its head. */
export interface PrReviewWire {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  branch: string;
  base: string;
  headSha: string;
  /**
   * The head the host's PR list named when this was written: what a sweep compares (a fetch can land on a newer
   * push, and an Azure DevOps merge ref is another commit). Absent: `headSha`.
   */
  listedHead?: string;
  /** The host it's on (absent: GitHub). */
  host?: string;
  status: ReviewStatus;
  /**
   * Why it waits: today's cap (picked up when the day allows), its size (only your click), or `listed` — a kind of PR
   * config shows without reviewing it by itself (your own, a draft, one not asking you: `reviews.own` …; your click).
   */
  held?: 'cap' | 'size' | 'listed';
  /** Why it waits, failed, or was prepared without the AI step. */
  why: string | null;
  /** When the status last changed (ISO). */
  at: string;
  size: { files: number; added: number; deleted: number };
  files: ReviewFileWire[];
  /** Files left out of the review altogether (`ignoredInReview`: designer files) — never diffed or read, only named. */
  ignored?: Array<{ path: string; why: string; added: number; deleted: number }>;
  tests: {
    list: import('./review/test-breakdown.js').FoundTest[];
    counts: Record<import('./review/test-breakdown.js').TestChange, number>;
    /** Production files (logic, schema, API) no test of the PR touches. */
    gaps: string[];
    /** A test file → the production files it covers. */
    covers: Record<string, string[]>;
    unitOnlyForSchema: boolean;
  };
  /** What the PR does in two or three sentences (the AI step's; absent: none ran, or a review from before). */
  summary?: string;
  /** What the AI step advises doing with the change as it is, and why (absent: none ran, or a review from before). Advice: you decide. */
  recommendation?: import('./review/review-plan.js').Recommendation;
  /** What the AI step was asked to pay attention to (your settings: `reviews.focus`, and the repo's); absent: nothing, or no AI step. */
  attention?: string[];
  /** The flows the change adds, changes or removes, each as its steps (the AI step's; absent: none named, or a review from before). */
  flows?: import('./review/review-plan.js').Flow[];
  stories: import('./review/review-plan.js').Story[];
  /** Logic files no story names (never hidden). */
  unstoried: string[];
  drafts: ReviewDraftWire[];
  /** A test's name → what it actually asserts (the AI step's word). */
  asserts: Record<string, string>;
  /** The AI step: ran, none (no agent, or too big), or failed (stories by folder then). */
  aiStep: 'done' | 'none' | 'failed';
  /** The commit its diff starts from (the merge-base with its base branch), for the diff view. */
  mergeBase?: string;
  /** When it was prepared (counts against the day's cap). */
  preparedAt?: string;
  /**
   * Your submitted review: when, how, and its link. `partial`: it stopped part way (some comments went out, the rest
   * are still drafts); `summary`: the summary that went out, not sent again.
   */
  submitted?: { at: string; event: ReviewEvent; url?: string; partial?: boolean; summary?: string };
  /** Drafts that couldn't stay (off the diff's lines, or on a file the new push no longer changes): their text, and why. */
  dropped?: ReviewDroppedWire[];
  /** A submit that may or may not have gone out: you say which (POST …/in-doubt) before anything is sent again. */
  inDoubt?: ReviewInDoubtWire;
  /** A submit under way: nothing else is sent until it ends. */
  submitting?: ReviewSubmittingWire;
  /**
   * The highest number a draft id (`d<n>`, `u<n>`) of this review has had: ids are never handed out twice, so an id a
   * submit in doubt names is never a newer draft's. Absent: the highest id it holds.
   */
  lastDraft?: number;
  /** The PR comes from a fork: its branch isn't on origin, so Fix it myself can't open a session on it. */
  fork?: true;
  /** Your own PR (config `reviews.own`): its host may not let you approve it or ask for changes, only comment. */
  mine?: true;
  /** Drafts you took off the review to fix yourself (Fix it myself), each batch with the session it went to. */
  fixingMyself?: ReviewFixWire[];
  /** Fix it myself making its session: a submit, and a second Fix it myself, wait (stale after `FIX_CLAIM_STALE_MS`). */
  fixing?: ReviewFixingWire;
  /** What's already discussed on the PR (its host's threads, reviews and comments); absent: not read yet, or from before. */
  discussion?: PrDiscussionWire;
}

/** Draft comments you took off a review to fix yourself, in a session on the PR's branch. */
export interface ReviewFixWire {
  /** When (ISO). */
  at: string;
  /** The session they went to (made for them, or one already on the branch). */
  sessionId: string;
  /** The PR's branch the session is on. */
  branch: string;
  comments: Array<{ path: string; line: number; body: string; by?: 'ai' | 'you' }>;
}

/** POST /api/reviews/:repo/:number/fix-myself — the drafts (ids) to fix yourself instead of posting them. */
export interface ReviewFixInput {
  drafts: string[];
}

/** What Fix it myself did: the session the comments went to (`created`: made for them), and the review now. */
export interface ReviewFixResultWire {
  sessionId: string;
  created: boolean;
  review: PrReviewWire;
  /** Something that went wrong after the session had the instruction (a draft that couldn't be taken off, a start that fell back to a note). */
  warnings?: string[];
}

/** One row of the Reviews list. */
export interface ReviewSummaryWire {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string;
  host?: string;
  status: ReviewStatus;
  why: string | null;
  at: string;
  size: { files: number; added: number; deleted: number };
  stories: number;
  /** Flags across its stories (no tests, a public contract changed, …). */
  flags: number;
  /** Production changes no test touches. */
  gaps: number;
  /** You submitted a review of it as it is prepared now (absent: not yet). */
  submitted?: true;
}

/** GET /api/issues — your issues from every connector (core/issues/issue-source.ts), and whether each could be asked. */
export type IssueWire = import('./issues/issue-source.js').Issue;
export type IssuesWire = import('./issues/issue-source.js').IssuesList;

/** GET /api/reviews */
export interface ReviewsWire {
  reviews: ReviewSummaryWire[];
  /** Reviews prepared today, against the day's cap (null: none). */
  today: number;
  maxPerDay: number | null;
}

/** A project's setting for automatic reviews: every open PR, only those asking you, or none. */
export type ReviewMode = 'all' | 'asked' | 'off';

/** GET /api/reviews/settings — each repo and group, its automatic-review mode, and the limits. PUT {project, mode} sets one. */
export interface ReviewSettingsWire {
  projects: Array<{ name: string; kind: 'repo' | 'group'; mode: ReviewMode; from: 'repo' | 'group' | 'default'; group?: string }>;
  /** null: no daily cap. */
  maxPerDay: number | null;
  maxLines: number;
  /** Your own PRs, drafts, and those not asking you: hidden, listed, or reviewed by themselves (`reviews.own` …). */
  shown: { own: 'hide' | 'list' | 'review'; drafts: 'hide' | 'list' | 'review'; notAsked: 'hide' | 'list' | 'review' };
}

// ---- settings (core/settings) ---------------------------------------------

/** GET /api/settings: each setting of the Settings page written in config.json, by its path (settings-schema.ts
 *  `SETTINGS`; the rest are their defaults). Nothing else of config.json is in it. */
export interface SettingsWire {
  values: Record<string, unknown>;
  /** The user has a status line of their own (an agent's settings): the dashboard doesn't ask about work's (`StatusLineAsk`). */
  ownStatusLine?: boolean;
  /** config.json's `terminal.colors`, written by hand: the terminal's own colours over its theme — only the ones that fit. */
  terminalColors?: Record<string, string>;
  /** config.json's `keys`, as checked (keymap.ts `checkKeys`): the leader, key labels, the bindings that differ from
   *  the defaults. Absent: nothing written. */
  keys?: KeysConfig;
  /** What of the written `keys` was dropped, and why (Settings → Keyboard shows it). */
  keysDropped?: string[];
  /** Where config.json is, for what isn't on the page. */
  configPath: string;
}

/** GET /api/repos/:alias/settings: a repo's settings and what is known of it. */
export interface RepoSettingsWire {
  alias: string;
  path: string;
  origin: string | null;
  /** Its host's name ("GitHub", "Azure DevOps"); null when it can't be told. */
  host: string | null;
  requiredChecks: string[] | null;
  devCommand: string | null;
  /** Run in each worktree newly made for it, after copyFiles (`setupScripts[alias]`); null: none. */
  setupScript: string | null;
  /** Run in a worktree of it before it is removed (`archiveScripts[alias]`); null: none. */
  archiveScript: string | null;
  reviews: 'all' | 'asked' | 'off' | null;
  /** What reviews of this repo pay attention to, besides what every review does (`reviews.focusFor[alias]`); null: nothing more. */
  reviewFocus: string[] | null;
  /** Whether its sessions must plan before they edit (`plan.modes[alias]`); null: the global setting (`plan.mode`). */
  planMode: import('./plan/plan-types.js').PlanMode | null;
  /** Extra data-model path patterns besides the built-in ones (`plan.paths[alias]`); null: none. */
  planPaths: string[] | null;
  /** Its sessions' colour unless one has its own (`colors[alias]`); null: none. */
  color: import('./rail/rail-layout.js').RailColor | null;
}

/** One process of a session: its agent, something the agent started, or something running from its folder. */
export interface SessionProcessWire {
  pid: number;
  /** Its name and command, the session's folder shortened to "…". */
  what: string;
  /** The memory it holds for itself; null when the system didn't say. */
  memBytes: number | null;
  /** When it started (ms); null when the system didn't say. Sent back with a stop, to tell it from a reused pid. */
  startedAt: number | null;
  /** The session's agent itself (stopped from the session, never here). */
  agent?: true;
  /** Not the agent, and running for over a day: likely a forgotten dev server or watcher. */
  leftover?: true;
}

/** GET /api/sessions/:id/processes — what a session holds in memory right now, most first. */
export interface SessionProcessesWire {
  /** When it was looked at (ms). */
  at: number;
  totalBytes: number;
  leftovers: number;
  processes: SessionProcessWire[];
}

/**
 * GET /api/sessions/:id/review — a session's own changes read as a review, before there is a pull request
 * (local-review.ts). `review` is a `PrReviewWire` with no number, link or host: nothing of it goes anywhere.
 */
/** A session's own review as its row says it (`SessionWire.localReview`): where it stands, in a line. */
export interface SessionLocalReviewWire {
  status: 'running' | 'ready' | 'failed';
  /** You have looked at it since it finished (its Review tab, or Mark seen); always true while it is being prepared. */
  seen: boolean;
  /** "Review ready: Fix first · 3 stories · 7 notes", "Review couldn't be prepared: …", "Preparing its review…". */
  line: string;
}

/** A session's plan (core/plan/plan-types.ts, type-only): its row's line, and what GET /api/sessions/:id/plan gives. */
export type {
  SessionPlanWire,
  PlanWire,
  PlanThreadWire,
  PlanMessageWire,
  PlanElementWire,
  PlanSize,
  PlanResult,
  PlanResultFile,
} from './plan/plan-types.js';

/** GET /api/sessions/:id/show: the file a session shows beside its terminal (core/sessions/shown-file.ts), or none. */
export interface SessionShownWire {
  /** `abs`: where it is on disk (the pane's Open in app / Show in Finder); absent from an older server. */
  shown: (import('./sessions/shown-file.js').ShownFile & { kind: import('./sessions/shown-file.js').ShownKind; abs?: string }) | null;
  /** The pane beside the terminal: which view is on (null: closed). Absent from an older server: open on the file when one is shown. */
  pane?: import('./sessions/shown-file.js').PaneView | null;
}

/** GET /api/sessions/:id/review/current: whether the kept review is of the changes as they are now. */
export interface SessionReviewCurrentWire {
  /** False: the changes have moved since it was prepared. */
  current: boolean;
}

export interface SessionReviewWire {
  /** none: never prepared (or dirigent web restarted since: they are kept in memory). */
  status: 'none' | 'running' | 'ready' | 'failed';
  /** The one repo it is of; null: all the session's repos with changes, in one review (paths start with the repo's name). */
  repo: string | null;
  /** The session's repos that had changes when it was prepared. */
  repos: string[];
  /** When the status last changed (ISO). */
  at?: string;
  /** The last one prepared — still there while another is being prepared. */
  review?: PrReviewWire;
  /** How the AI step read the changes of `review`: "read in its folder", or from the diff alone and why. */
  how?: string;
  /** What you asked `review` alone to also pay attention to (the box beside Prepare starts with it). */
  also?: string;
  /** Of `review`: the notes handed to the session's agent, and the ones you dismissed (kept across restarts). */
  sent?: string[];
  dismissed?: string[];
  error?: string;
}

/** What a worktree being set up is doing now (GET /api/worktrees/progress; `core/worktree/setup-progress.ts` reads it from the setup's reports). */
export interface SetupProgress {
  /** The headline: "Fetching 14 repos from their remotes", "Creating worktree for api". */
  text: string;
  /** A group: the repos whose worktree is made, and how many there are. */
  done?: number;
  total?: number;
  /** The repo being made now (set once its turn has come). */
  current?: string;
  /** Everything the setup has said so far, oldest first (the last 80): the dialog shows it as it grows. */
  log: SetupLogLine[];
}

/** One line of what a setup did: `step` a repo starting, `done` something finished, `warn` a problem, `info` the rest. */
export interface SetupLogLine {
  kind: 'step' | 'done' | 'warn' | 'info';
  text: string;
}
