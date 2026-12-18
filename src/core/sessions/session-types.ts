/**
 * The session record kept in ~/.work/history.json. Its own module (types
 * only, no imports) so low-level modules — port allocation, Claude activity
 * — can use it without importing history.ts, which imports them.
 */
export interface WorktreeSession {
  target: string;
  isGroup: boolean;
  branch: string;
  paths: string[];
  /** The repo alias each of `paths` is a checkout of: same order and length.
   *  The session owns this list (a group's may differ from the group's config
   *  now). Absent on rows from before it was recorded: read it through
   *  `sessionRepos` / `sessionAliases` (session-repos.ts), which derive those. */
  repos?: string[];
  /** How its folder's instructions file is made, recorded so a Restore (whose
   *  worktree, file and all, was removed) makes it the same way whatever config
   *  says now: `imports` = a work block importing each repo's own
   *  (session-instructions.ts); `summary+imports` = the group's copied summary
   *  with that block after it (a group session a repo was added to). Absent: the
   *  group's copied summary (`~/.work/<group>.claude.md`), as before. */
  instructions?: SessionInstructions;
  createdAt: string;
  lastAccessedAt: string;
  issueKey?: string;
  /** Which system `issueKey` is a key of (a connector's id: `jira`, `github`, `azure`); absent: Jira's (a session from before others existed). Read both with `sessionIssue` (core/issues/issue-source.ts). */
  issueSource?: string;
  /** Branch this worktree was forked from. Recorded when known at creation time.
   *  For groups with a single shared base this is that base; with per-repo bases
   *  it's the representative/default (see `baseBranches` for the per-repo map). */
  baseBranch?: string;
  /** Per-repo fork point, keyed by worktree path (same strings as `paths`).
   *  Set when `dirigent tree --base alias=branch` gives repos different bases.
   *  Diff routes prefer this over `baseBranch` for a given repo. */
  baseBranches?: Record<string, string>;
  /** Stable dev-server port allocated to this worktree, exposed as $PORT. */
  port?: number;
  /** Set when archived (session-archive.ts): its conversation and a summary
   *  are kept under ~/.work/archive, its worktree removed when nothing would
   *  be lost, its branch kept. Re-entering it with `dirigent tree` (or Restore)
   *  recreates the worktree and clears it. */
  archivedAt?: string;
  /** From before `--unsafe` was retired: its agent was last launched directly with the skip-permissions flag.
   *  Written no more; read only by legacy-unsafe.ts for one release, and cleared by a current direct launch
   *  when no agent of the session still runs (`clearLaunchedUnsafeWhenIdle`). REMOVE IN THE NEXT RELEASE. */
  launchedUnsafe?: boolean;
  /** The agent it runs (`claude`, `codex`, …: agents/), recorded when it was
   *  created — when work has an adapter for it — so changing the default
   *  (config `aiCommand`) doesn't change what an existing session runs.
   *  Absent: from before, or an unknown command; it follows `aiCommand`. */
  agent?: string;
  /** The Claude account it runs on (a name from config `claudeAccounts`); absent = the default account (`~/.claude`), as every row from before. */
  account?: string;
  /** A switch moved it to `to` while its agent wasn't running (`at`): its next start in the PTY host gets the switch's
   *  follow-up — Claude Code's "whose conversation" question answered, and `continue` when its turn had stopped on the API
   *  error `failed` (account-switch.ts `nextStartFollowUp`). Kept until that start, however late, and used once there;
   *  dropped by another switch (`setSessionAccount`). */
  switchFollowUp?: { to: string; at: string; failed?: string };
  /** The name you gave it (the dashboard's rename); otherwise it is named
   *  after its first prompt (session-title.ts). */
  title?: string;
  /** You asked to keep it once its PR merges (the rail menu, `dirigent keep`): the PR watch and Ship's merge don't archive it. */
  keepAfterMerge?: boolean;
}

/** How a session folder's instructions file is made (WorktreeSession.instructions). */
export type SessionInstructions = 'imports' | 'summary+imports';
