import type { SessionSubTab } from './dashboard-route.js';

/**
 * "Back to the last session" (Alt+O): the sessions this window showed, the newest first, each with the tab it was on —
 * so the key toggles between two sessions the way Alt+Tab does between two windows, or `cd -` between two folders. In
 * memory, and in sessionStorage so a reload keeps it (per window, as the browser's back button is). The list and the
 * choice are pure; the store is the module's.
 */

export interface RecentSession {
  id: string;
  sub: SessionSubTab;
}

/** Enough to step over a few sessions archived or removed since. */
const MAX = 8;
export const RECENT_SESSIONS_KEY = 'work-web:recent-sessions';

/** The list with `entry` on top: once each, a session's newest tab. */
export function pushRecent(list: readonly RecentSession[], entry: RecentSession): RecentSession[] {
  return [entry, ...list.filter((r) => r.id !== entry.id)].slice(0, MAX);
}

/** Where Alt+O goes: the newest session shown that isn't the open one and still is (`live`: not archived, not removed). */
export function backTarget(list: readonly RecentSession[], current: string | null, live: (id: string) => boolean): RecentSession | null {
  return list.find((r) => r.id !== current && live(r.id)) ?? null;
}

/** A stored list, shape-checked (another version may have written it). */
export function parseRecent(raw: string | null): RecentSession[] {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(v)) return [];
    return v
      .filter((r): r is RecentSession => !!r && typeof r === 'object' && typeof r.id === 'string' && typeof r.sub === 'string')
      .slice(0, MAX);
  } catch {
    return [];
  }
}

const store = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

let recent: RecentSession[] | null = null;
const loaded = (): RecentSession[] => (recent ??= parseRecent(store()?.getItem(RECENT_SESSIONS_KEY) ?? null));

/** The page shows a session (on a tab), or none. */
export function noteSessionShown(id: string | null, sub: SessionSubTab): void {
  if (!id) return;
  const before = loaded();
  if (before[0]?.id === id && before[0].sub === sub) return;
  recent = pushRecent(before, { id, sub });
  try {
    store()?.setItem(RECENT_SESSIONS_KEY, JSON.stringify(recent));
  } catch {
    /* per window, best effort: kept in memory */
  }
}

/** Where Alt+O goes now (`backTarget` over this window's list). */
export function lastSession(current: string | null, live: (id: string) => boolean): RecentSession | null {
  return backTarget(loaded(), current, live);
}

/** For tests: forget the list (and read the storage again). */
export function resetRecentSessions(): void {
  recent = null;
}
