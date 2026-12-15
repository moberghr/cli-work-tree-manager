import type { SessionSummary } from '../api/client.js';
import { lastActiveAt, sessionMatches } from './session-display.js';

/**
 * What the Ctrl+P switcher lists. Nothing typed: the sessions you used
 * last — the one you were on before this (`back`, Alt+O's) first, so
 * Ctrl+P Enter goes back too. Typed: every session the rail's search would
 * find (branch, repo, folder, name, summary, Jira key…), the ones whose
 * name or branch starts with it first, archived ones last. Pure.
 */

const RECENT = 12;
const MAX = 30;

/** Your name for it when you gave one, else its branch. */
export const switcherLabel = (s: Pick<SessionSummary, 'title' | 'titleIsYours' | 'branch' | 'target'>): string =>
  s.titleIsYours && s.title ? s.title : s.branch || s.target;

export function switcherResults(sessions: SessionSummary[], query: string, back: string | null = null): SessionSummary[] {
  const q = query.trim().toLowerCase();
  const recent = (a: SessionSummary, b: SessionSummary) => lastActiveAt(b).localeCompare(lastActiveAt(a));
  if (!q)
    return sessions
      .filter((s) => !s.archivedAt)
      .sort((a, b) => Number(b.id === back) - Number(a.id === back) || recent(a, b))
      .slice(0, RECENT);
  // Ranked by every word (several words: each must start a name or a part of one).
  const words = q.split(/\s+/);
  const rank = (s: SessionSummary) => {
    const names = [switcherLabel(s), s.branch, s.title ?? ''].map((n) => n.toLowerCase());
    if (names.some((n) => n === q)) return 0;
    const parts = names.flatMap((n) => [n, ...n.split(/[/\-_ ]/)]);
    if (words.every((w) => parts.some((p) => p.startsWith(w)))) return 1;
    return 2;
  };
  return sessions
    .filter((s) => sessionMatches(s, q))
    .sort((a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt) || rank(a) - rank(b) || recent(a, b))
    .slice(0, MAX);
}
