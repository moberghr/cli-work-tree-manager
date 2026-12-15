import { inboxRank, planWantsYou, prWantsYou, reviewWantsYou, type InboxSubject } from '../../../core/status/attention.js';
import type { SessionSubTab } from './dashboard-route.js';

/**
 * Moving through what wants you: where a session that wants you opens (the Inbox row and Alt+I agree), and which one
 * Alt+I / Alt+Shift+I go to. Pure.
 */

/** Where a session that wants you opens, and whether its diff starts on its last turn. */
export interface WaitingTab {
  sub: SessionSubTab;
  lastTurn: boolean;
}

/**
 * Where the thing that waits is: a question on its terminal; finished work on its Diff, on the last turn; a plan to
 * review on its Plan tab (it holds the agent: it comes first); its own review alone (nothing on its PRs) on its Review
 * tab; anything else on GitHub on its PR tab. What the Inbox's row opens, and Alt+I.
 */
export function waitingTab(s: InboxSubject): WaitingTab {
  const rank = inboxRank(s);
  if (rank === 1) return { sub: 'diff', lastTurn: true };
  if (rank !== 2) return { sub: 'term', lastTurn: false };
  if (planWantsYou(s)) return { sub: 'plan', lastTurn: false };
  const reviewOnly = reviewWantsYou(s) && !s.openReviewThreads && !s.replyDrafts && !prWantsYou(s);
  return { sub: reviewOnly ? 'review' : 'pr', lastTurn: false };
}

/**
 * The session Alt+I (`dir` 1) or Alt+Shift+I (-1) goes to: the one after (before) the open one in `queue` (the
 * sessions that want you, in Inbox order), wrapping. From one not in the queue: the next after where it stood in
 * `lastOrder` (the queue at the last press — opening finished work takes it out of the queue, and the walk goes on
 * from where it was), else the first (the last, going back). Null when nothing waits. A queue of one gives that one,
 * the open session too: the key then takes you to what waits in it.
 */
export function cycleWantsYou(
  queue: readonly string[],
  current: string | null,
  dir: 1 | -1,
  lastOrder: readonly string[] = [],
): string | null {
  const n = queue.length;
  if (n === 0) return null;
  const at = current === null ? -1 : queue.indexOf(current);
  if (at >= 0) return queue[(at + dir + n) % n];
  const was = current === null ? -1 : lastOrder.indexOf(current);
  if (was >= 0) {
    const waiting = new Set(queue);
    const m = lastOrder.length;
    for (let step = 1; step < m; step++) {
      const id = lastOrder[(((was + dir * step) % m) + m) % m];
      if (waiting.has(id)) return id;
    }
  }
  return dir === 1 ? queue[0] : queue[n - 1];
}
