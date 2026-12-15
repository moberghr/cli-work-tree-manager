import { inboxRank } from '../../../core/status/attention.js';
import type { SessionSummary } from '../api/client.js';
import { listTime } from './archive-view.js';
import { displayStatus, isArchived, lastActiveAt, statusBucket } from './session-display.js';

/**
 * How the Sessions table is ordered: by what waits on you (its Status column), by name (Session), by project, by
 * how much it changed (Changes) or by when it was last active (Active). Pure; SessionsTab keeps the choice.
 */
export type SessionSortKey = 'needs' | 'name' | 'project' | 'changes' | 'recent';

/** A sort and whether it runs the other way from its own (a header clicked twice). */
export interface SessionSort {
  key: SessionSortKey;
  reversed: boolean;
}

/** For someone with no stored choice: what waits on you first (reported: two sessions that needed input sat at rows 2 and 5). */
export const DEFAULT_SESSION_SORT: SessionSort = { key: 'needs', reversed: false };

export const SESSION_SORT_KEYS: readonly SessionSortKey[] = ['needs', 'recent', 'name', 'project', 'changes'];

/** The View ▾ Sort pick's words. */
export const SESSION_SORT_LABEL: Record<SessionSortKey, string> = {
  needs: 'needs you first',
  recent: 'recent',
  name: 'name',
  project: 'project',
  changes: 'changes',
};

/**
 * Each sort's own direction, as `aria-sort` says it: what waits on you first (its rank going up), names and projects
 * A to Z, the biggest change first, the most recent first.
 */
const NATURAL: Record<SessionSortKey, 'ascending' | 'descending'> = {
  needs: 'ascending',
  name: 'ascending',
  project: 'ascending',
  changes: 'descending',
  recent: 'descending',
};

/**
 * Where a session stands in "Needs you first":
 *   0–2 it wants you, in the Inbox's own sections and order (`inboxRank`: needs your input, a finished turn you
 *       haven't looked at, something else it owes you) — snoozed and blocked ones don't, as in the Inbox
 *   3   its agent works, or something it started does (the table's "working" filter: working, in background…)
 *   4   the rest
 *   5   archived (in All)
 */
export function needsYouRank(s: SessionSummary, now: number = Date.now()): number {
  if (isArchived(s)) return 5;
  const rank = inboxRank(s);
  if (rank <= 2) return rank;
  return statusBucket(displayStatus(s, now)) === 'working' ? 3 : 4;
}

/** The name the Session column shows: your title, else the branch. */
function shownName(s: SessionSummary): string {
  return (s.titleIsYours && s.title ? s.title : s.branch || s.target).toLowerCase();
}

/** How big its change is: the Changes column's lines added and deleted. */
export function changeSize(s: Pick<SessionSummary, 'diffStat'>): number {
  return (s.diffStat?.added ?? 0) + (s.diffStat?.deleted ?? 0);
}

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The table's order. The sort's own key first (turned round when reversed), then — within a group of equals, and
 * whichever way the key runs — the most recently active first, as the time column shows it (in the Archived view
 * when each was archived), then the id, so the order never depends on the input's.
 */
export function compareSessions(
  sort: SessionSort,
  opts: { archivedView?: boolean; now?: number } = {},
): (a: SessionSummary, b: SessionSummary) => number {
  const archivedView = opts.archivedView ?? false;
  const now = opts.now ?? Date.now();
  const time = (s: SessionSummary) => listTime(s, lastActiveAt(s), archivedView);
  const ranks = new Map<string, number>();
  const rank = (s: SessionSummary) => {
    let r = ranks.get(s.id);
    if (r === undefined) ranks.set(s.id, (r = needsYouRank(s, now)));
    return r;
  };
  const primary = (a: SessionSummary, b: SessionSummary): number => {
    switch (sort.key) {
      case 'needs':
        return rank(a) - rank(b);
      case 'name':
        return byText(shownName(a), shownName(b));
      case 'project':
        return byText(a.target, b.target);
      case 'changes':
        return changeSize(b) - changeSize(a);
      case 'recent':
        return time(b).localeCompare(time(a));
    }
  };
  return (a, b) => {
    const p = primary(a, b);
    if (p !== 0) return sort.reversed ? -p : p;
    return time(b).localeCompare(time(a)) || a.id.localeCompare(b.id);
  };
}

/** Sorted, a new list. */
export function sortSessions(list: readonly SessionSummary[], sort: SessionSort, opts: { archivedView?: boolean; now?: number } = {}) {
  return [...list].sort(compareSessions(sort, opts));
}

/** A header clicked: its sort, the way it runs by itself; the one already on, turned round. */
export function nextSort(current: SessionSort, key: SessionSortKey): SessionSort {
  return current.key === key ? { key, reversed: !current.reversed } : { key, reversed: false };
}

/** The `aria-sort` of a column sorted by `key`: none unless it is the sort, else the way it runs now. */
export function ariaSortOf(sort: SessionSort, key: SessionSortKey): 'ascending' | 'descending' | undefined {
  if (sort.key !== key) return undefined;
  const natural = NATURAL[key];
  if (!sort.reversed) return natural;
  return natural === 'ascending' ? 'descending' : 'ascending';
}

/** The sort as it is stored (`work-web:sessions-sort`): its key, `:reversed` when turned round. */
export function sortPref(sort: SessionSort): string {
  return sort.reversed ? `${sort.key}:reversed` : sort.key;
}

/** A stored sort read back; nothing stored, or anything else, is the default. */
export function parseSortPref(v: string | null | undefined): SessionSort {
  if (!v) return DEFAULT_SESSION_SORT;
  const [key, flag, ...rest] = v.split(':');
  if (rest.length || (flag !== undefined && flag !== 'reversed')) return DEFAULT_SESSION_SORT;
  return (SESSION_SORT_KEYS as readonly string[]).includes(key)
    ? { key: key as SessionSortKey, reversed: flag === 'reversed' }
    : DEFAULT_SESSION_SORT;
}
