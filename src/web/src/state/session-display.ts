import type { SessionSummary } from '../api/client.js';
import type { PrInfo } from '../api/panes.js';

// The status vocabulary (Needs your input / Working / Idle / Stale, the age
// sections) lives in core, shared with `dirigent sessions`.
export * from '../../../core/sessions/session-view.js';
import { applyManualOrder } from '../../../core/rail/session-order.js';
import { groupRail, type RailGroup, type RailLayout } from '../../../core/rail/rail-layout.js';

/** The session's agent as you'd name it ("Claude Code"); a row from a server before agents had names: Claude. */
export function agentName(s: Pick<SessionSummary, 'agent'>): string {
  return s.agent?.name ?? 'Claude';
}

/** Whether work can do this with the session's agent (a row from before: what Claude could). */
export function agentCan(s: Pick<SessionSummary, 'agent'>, what: keyof NonNullable<SessionSummary['agent']>['can']): boolean {
  return s.agent ? (s.agent.can[what] ?? false) : true;
}

/**
 * Allow / Deny can answer its prompt from the dashboard (the Inbox's row, the rail's card): it asks for a permission
 * whose tool call the hook recorded, its terminal runs in the PTY host (`POST …/answer` types there), and its agent can
 * be answered that way. A question menu is never answered from here.
 */
export function canAnswerPrompt(s: Pick<SessionSummary, 'attention' | 'ptyStatus' | 'agent'>): boolean {
  return s.attention?.state === 'needs_input' && !!s.attention.request && s.ptyStatus === 'running' && agentCan(s, 'answer');
}

/** The badge's pill: blue for a finished turn to review (Done's colour), pink for what waits on you on GitHub. */
export function owedClass(owed: { kind: string }): string {
  return 'wd-rail-slot-owed' + (owed.kind === 'turn' ? ' wd-rail-slot-owed-turn' : '');
}

export function isArchived(s: SessionSummary): boolean {
  return !!s.archivedAt;
}

/**
 * The rail's order: STABLE — by project, then most recently entered. It
 * deliberately ignores status: a list that reshuffles while you look at it
 * is a top complaint about these tools; urgency ordering is the Inbox's
 * and Alt+I's job.
 */
export function stableSessionOrder(sessions: SessionSummary[]): SessionSummary[] {
  return [...sessions].sort(
    (a, b) => a.target.toLowerCase().localeCompare(b.target.toLowerCase()) || b.lastAccessedAt.localeCompare(a.lastAccessedAt),
  );
}

/** How long a session stays "current" in the rail after you last entered it. */
export const RAIL_RECENT_MS = 14 * 24 * 60 * 60_000;

/**
 * Split the rail into what matters now and the rest. People accumulate
 * hundreds of sessions (365 on one real machine); a stable order over ALL
 * of them with a cap showed whichever projects sort first alphabetically
 * and hid the active ones. "Current" = entered in the last 14 days, OR
 * reporting a status, OR with a live terminal — each group in the stable
 * order. Archived sessions are in neither.
 */
export function railSessions(
  sessions: SessionSummary[],
  now: number = Date.now(),
  /** Your drag order (session ids, top first); unplaced ones come first. */
  order: readonly string[] = [],
): { current: SessionSummary[]; older: SessionSummary[] } {
  const current: SessionSummary[] = [];
  const older: SessionSummary[] = [];
  for (const s of sessions) {
    // One being restored is back in the rail at once, as Restoring.
    if (isArchived(s) && !s.restoring) continue;
    const recent = now - (Date.parse(s.lastAccessedAt) || 0) < RAIL_RECENT_MS;
    const live = !!s.attention || s.ptyStatus === 'running' || s.activityState === 'active' || s.activityState === 'open';
    (recent || live ? current : older).push(s);
  }
  return { current: applyManualOrder(stableSessionOrder(current), order), older: applyManualOrder(stableSessionOrder(older), order) };
}

/** The rail's heading for the older sessions (`railGroups`). Not a section: nothing is placed into it or out of it. */
export const OLDER_GROUP = 'older';

/**
 * What the rail shows, in groups (Pinned, your sections, the rest), then the
 * older sessions under one more heading, `Older`, last (folded until you
 * open it: SessionRail). The pinned ones and the selected one stay where
 * they were, in their own groups, older or not; `Older` holds the rest of
 * them and is left out when there are none.
 */
export function railGroups(
  sessions: SessionSummary[],
  opts: { now?: number; order?: readonly string[]; layout: RailLayout; activeId?: string | null },
): { groups: RailGroup<SessionSummary>[] } {
  const { current, older } = railSessions(sessions, opts.now ?? Date.now(), opts.order ?? []);
  const keep = (s: SessionSummary) => s.id === opts.activeId || !!opts.layout.places[s.id]?.pinned;
  const rest = older.filter((s) => !keep(s));
  const groups = groupRail([...current, ...older.filter(keep)], opts.layout);
  if (rest.length === 0) return { groups };
  // Nothing current and nothing of yours placed: Older alone, not under an empty "Other" and its hint.
  const above = groups.length === 1 && groups[0].key === 'rest' && groups[0].sessions.length === 0 ? [] : groups;
  return { groups: [...above, { key: OLDER_GROUP, title: 'Older', sessions: rest }] };
}

/**
 * Does a session match the search box? Every word must appear somewhere in
 * its branch, repo, folder, status summary or Jira key (any order, any case)
 * — the folder too, since a repo's alias and folder name can differ
 * (`acme-backend` lives in `acme-backend-ai`).
 */
export function sessionMatches(s: SessionSummary, query: string): boolean {
  const words = query.toLowerCase().replace(/\\/g, '/').split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [
    s.branch,
    s.target,
    ...s.paths,
    s.title ?? '',
    s.attention?.summary ?? '',
    s.issueKey ?? '',
    s.archive?.lastSummary ?? '',
    ...(s.archive?.prompts ?? []),
  ]
    .join('\n')
    .toLowerCase()
    .replace(/\\/g, '/');
  return words.every((w) => hay.includes(w));
}

/**
 * Open PRs for a session: on its branch, in one of its repos — the session's
 * own list (`repos`, a repo added to it included) when the row has one; else,
 * from a server before that, its repo or, for a group, one of the group's
 * repos (`membersOf`: the configured groups, /api/projects). A group whose
 * members aren't known yet takes any same-branch PR, as before the list
 * arrives. The branch is the session's or one a repo of it has checked out
 * now (`onOtherBranch`: Claude or you switched), as the PR watch follows the
 * real branch.
 */
export function prsForSession(s: SessionSummary, prs: PrInfo[], membersOf?: (group: string) => string[] | undefined): PrInfo[] {
  // A repo's own checked-out branch counts for that repo only (a group's repo folder is named as its alias).
  // Or one of the other branches it worked on (session-branches.ts): a new PR after an earlier one merged.
  const onBranch = (p: PrInfo) =>
    p.branch === s.branch ||
    (s.onOtherBranch ?? []).some((o) => o.repo === p.repoAlias && o.branch === p.branch) ||
    (s.branches ?? []).some((b) => b.name === p.branch && (b.repo === p.repoAlias || !s.isGroup));
  if (s.repos?.length) {
    const own = s.repos;
    return prs.filter((p) => onBranch(p) && own.includes(p.repoAlias));
  }
  const members = s.isGroup ? membersOf?.(s.target) : undefined;
  return prs.filter((p) => onBranch(p) && (p.repoAlias === s.target || (s.isGroup && (!members || members.includes(p.repoAlias)))));
}

export type PrLookup = (s: SessionSummary) => PrInfo[];

export const CHECKS_GLYPH: Record<PrInfo['checksStatus'], string> = {
  SUCCESS: '✓',
  FAILURE: '✗',
  PENDING: '●',
  NONE: '',
};

/** `+12 −3`, or null when there's nothing to show. */
export function formatDiffStat(s: SessionSummary): string | null {
  const d = s.diffStat;
  if (!d || (d.added === 0 && d.deleted === 0 && d.files === 0)) return null;
  return `+${d.added} −${d.deleted}`;
}
