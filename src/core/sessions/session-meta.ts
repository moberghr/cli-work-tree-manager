import { peekPty } from '../pty/pty-pool.js';
import { sessionStatusView } from '../status/turn-activity.js';
import type { ActivityState } from '../api-types.js';
import { readSessionActivity } from './session-activity.js';
import { linkedComments, sessionLinkedStoreIds } from '../comments/linked-stores.js';
import { readPendingForWorktree } from '../comments/pending-delivery.js';
import type { WorktreeSession } from './history.js';
import { readStatus, type EffectiveStatus } from '../status/session-status.js';

export type { PtyStatus } from '../api-types.js';
import type { PtyStatus } from '../api-types.js';

export interface SessionMeta {
  draftCount: number;
  /** Open comment threads (top-level, not resolved): the Diff tab's badge. */
  commentCount: number;
  /** Comments authored by claude — used by the client to compute unread. */
  claudeCount: number;
  /** Set when *our* PTY pool has a live Claude for this session. Doesn't
   *  catch external terminals — `activityState` does. */
  ptyStatus: PtyStatus;
  /** ms since epoch of Claude's last write across this worktree, or null. */
  lastActivity: number | null;
  /** Derived from `lastActivity`: 'active' (≤30 s), 'open' (≤5 min), 'stale'. */
  activityState: ActivityState;
  /** Published user comments not yet surfaced to Claude via the
   *  UserPromptSubmit hook. Drops to zero after Claude takes its next turn. */
  pendingForClaudeCount: number;
  /** Hook-driven agent status for the attention inbox; null until the
   *  session's Claude has fired a hook under a full `dirigent web`. */
  attention: EffectiveStatus | null;
}

/**
 * Cheap per-session metadata. Goes through the file-store cache so badge
 * counts reflect in-flight writes that haven't yet hit disk — reading the
 * raw JSON behind the cache's back produced stale counts under load.
 *
 * `session` is required because we need the worktree paths to look up
 * Claude's transcript directory (the sessionId hash alone isn't enough).
 */
export function readSessionMeta(sessionId: string, session: WorktreeSession): SessionMeta {
  // As the Diff tab lists them: with those made on the browser diff page (linked-stores.ts).
  const comments = linkedComments(sessionLinkedStoreIds({ id: sessionId, paths: session.paths }));
  let drafts = 0;
  let claude = 0;
  let open = 0;
  for (const c of comments) {
    if (c.status === 'draft') drafts++;
    if (c.author === 'claude') claude++;
    // The Diff tab's badge: threads still open. One Claude worked through is resolved (resolveAddressed).
    if (!c.parentId && !c.resolved) open++;
  }
  const activity = readSessionActivity(session);
  // What the hooks will hand over: the session's and its scopes' (readPendingForWorktree), as the badges count.
  const pending = readPendingForWorktree(session, sessionId).length;
  const status = readStatus(sessionId);
  return {
    draftCount: drafts,
    commentCount: open,
    claudeCount: claude,
    ptyStatus: peekPty(sessionId) ? 'running' : 'idle',
    lastActivity: activity.lastActivity,
    activityState: activity.state,
    pendingForClaudeCount: pending,
    attention: status ? sessionStatusView(status, session, activity.lastActivity ?? 0) : null,
  };
}
