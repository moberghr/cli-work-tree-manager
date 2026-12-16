import { groupRail, sessionColor, type RailColor, type RailLayout, type RailViewId } from './rail-layout.js';
import { applyManualOrder, moveSession } from './session-order.js';

/**
 * The rail's Mine view as `dirigent rail` prints it (rail-layout.ts groups, session-order.ts orders): the live sessions in
 * the dashboard's stable order (by project, then last entered), then your drag order over it, then grouped — Pinned,
 * each section in your order (empty ones too), the rest. Pure.
 *
 * Not here, because only a browser has them: which headings are folded (localStorage), and the Older heading, which
 * also weighs what dirigent web alone knows live (an open terminal, an agent at work). Every live session is listed in its
 * group, with when it was last entered.
 */

export interface RailListedSession {
  id: string;
  target: string;
  branch: string;
  pinned: boolean;
  /** Its section's id, when it is in one that exists. */
  section: string | null;
  /** The colour it shows: its own, else its project's. */
  color: RailColor | null;
  /** Its own colour, when it has one. */
  ownColor: RailColor | null;
  lastAccessedAt: string;
}

export interface RailListing {
  view: RailViewId;
  sections: Array<{ id: string; name: string; count: number }>;
  groups: Array<{ key: string; title: string | null; sessionIds: string[] }>;
  sessions: RailListedSession[];
}

interface ListedInput {
  id: string;
  target: string;
  branch: string;
  lastAccessedAt: string;
  createdAt?: string;
}

/** The dashboard's stable order (SPA `stableSessionOrder`): by project, then the most recently entered first. */
export function stableOrder<T extends { target: string; lastAccessedAt: string }>(list: readonly T[]): T[] {
  return [...list].sort(
    (a, b) => a.target.toLowerCase().localeCompare(b.target.toLowerCase()) || b.lastAccessedAt.localeCompare(a.lastAccessedAt),
  );
}

/** The live sessions top to bottom, as the list's drag order sees them. */
export function railOrder<T extends ListedInput>(live: readonly T[], order: readonly string[]): T[] {
  return applyManualOrder(stableOrder(live), order);
}

export function railListing(live: readonly ListedInput[], layout: RailLayout, order: readonly string[]): RailListing {
  const ordered = railOrder(live, order);
  const known = new Set(layout.sections.map((s) => s.id));
  const groups = groupRail(ordered, layout);
  return {
    view: layout.view ?? 'mine',
    sections: layout.sections.map((s) => ({
      id: s.id,
      name: s.name,
      count: ordered.filter((x) => !layout.places[x.id]?.pinned && layout.places[x.id]?.section === s.id).length,
    })),
    groups: groups.map((g) => ({ key: g.key, title: g.title, sessionIds: g.sessions.map((s) => s.id) })),
    sessions: groups.flatMap((g) =>
      g.sessions.map((s) => {
        const p = layout.places[s.id];
        return {
          id: s.id,
          target: s.target,
          branch: s.branch,
          pinned: !!p?.pinned,
          section: p?.section && known.has(p.section) ? p.section : null,
          color: sessionColor(layout, s) ?? null,
          ownColor: p?.color ?? null,
          lastAccessedAt: s.lastAccessedAt,
        };
      }),
    ),
  };
}

export type OrderMove = { before: string } | { after: string } | { to: 'top' | 'bottom' };

/**
 * The stored order after moving `id` (as the dashboard's drag does: `moveSession` over the list as shown), or why
 * not. `shown`: the live session ids top to bottom (`railOrder`). Pure.
 */
export function orderAfterMove(
  shown: readonly string[],
  id: string,
  move: OrderMove,
  previous: readonly string[],
): { ok: true; order: string[] } | { ok: false; error: string } {
  if (!shown.includes(id)) return { ok: false, error: 'that session is not on the rail (archived?)' };
  let beforeId: string | null;
  if ('to' in move) beforeId = move.to === 'top' ? (shown[0] ?? null) : null;
  else {
    const other = 'before' in move ? move.before : move.after;
    const i = shown.indexOf(other);
    if (i === -1) return { ok: false, error: 'the session to move it next to is not on the rail (archived?)' };
    if (other === id) return { ok: false, error: 'a session can not move next to itself' };
    if ('before' in move) beforeId = other;
    else {
      const next = shown.slice(i + 1).find((x) => x !== id);
      beforeId = next ?? null;
    }
  }
  return { ok: true, order: moveSession(shown, id, beforeId, previous) };
}
