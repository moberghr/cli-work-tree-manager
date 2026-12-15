import { git } from '../git/git.js';
import { detectParentBranch } from '../diff/diff-scope.js';
import type { WorktreeSession } from '../sessions/history.js';

/**
 * The session header's Sync and Rebase (POST /api/sessions/:id/sync, …/rebase) and `dirigent update --pull` (the pull only):
 * each of the session's folders, one git step each, reported per folder. Nothing is refused here: a pull is
 * fast-forward only (it never merges), and a rebase that stops on a conflict is left as git leaves it, its error said.
 */

export interface PullResult {
  path: string;
  fetched: boolean;
  pulled: boolean;
  pullError?: string;
}

export interface RebaseResult {
  path: string;
  ok: boolean;
  parent?: string;
  error?: string;
}

/** `git fetch --all --prune`, then `git pull --ff-only`, in each of its folders. */
export function fetchAndPull(session: Pick<WorktreeSession, 'paths'>): PullResult[] {
  return session.paths.map((p) => {
    const fetch = git(['fetch', '--all', '--prune', '--quiet'], p);
    const pull = git(['pull', '--ff-only', '--quiet'], p);
    return {
      path: p,
      fetched: fetch.exitCode === 0,
      pulled: pull.exitCode === 0,
      pullError: pull.exitCode === 0 ? undefined : pull.stderr.trim(),
    };
  });
}

/** `git rebase <parent>` in each of its folders: the recorded base branch, else the one git history points to. */
export function rebaseOnParent(session: Pick<WorktreeSession, 'paths' | 'baseBranch'>): RebaseResult[] {
  return session.paths.map((p) => {
    const parent = session.baseBranch ?? detectParentBranch(p);
    if (!parent) return { path: p, ok: false, error: 'no parent branch detected' };
    const r = git(['rebase', parent], p);
    return { path: p, ok: r.exitCode === 0, parent, error: r.exitCode === 0 ? undefined : r.stderr.trim() };
  });
}
