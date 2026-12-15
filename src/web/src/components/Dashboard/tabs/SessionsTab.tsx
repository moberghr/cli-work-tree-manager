import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EMPTY_RAIL_LAYOUT,
  groupRail,
  isRailColor,
  RAIL_COLOR_LABEL,
  RAIL_COLORS,
  type RailColor,
  type RailGroup,
  type RailLayout,
  sessionColor,
} from '../../../../../core/rail/rail-layout.js';
import { ColorMark } from '../ColorMark.js';
import { BulkBar, type BulkActions } from './BulkBar.js';
import { bulkSummary, runBulk } from '../../../state/bulk.js';
import { StatusIcon } from '../StatusIcon.js';
import { useArchivePending } from '../../../api/archive-pending.js';
import {
  placeSession,
  searchConversations,
  sendPromptToSession,
  archiveCancelled,
  setArchived,
  snoozeSession,
  type ConversationHit,
  type SessionSummary,
} from '../../../api/client.js';
import { removeWorktree } from '../../../api/panes.js';
import type { SessionSubTab } from '../../../state/dashboard-route.js';
import {
  DISPLAY_LABEL,
  displayStatus,
  isArchived,
  owedBadge,
  sessionBucket,
  waitingOnOthers,
  CONTEXT_WARN,
  type StatusBucket,
} from '../../../state/session-display.js';
import { relativeTime } from '../../../utils/time.js';
import { AGE_LABEL, ageBucket, lastActiveAt, sessionMatches, statusHint, type AgeBucket } from '../../../state/session-display.js';
import { groupRepoNames, groupSessionsByTarget } from '../../../utils/session-groups.js';
import { DiffStatChip, overlapTitle, owedBadgeClass } from '../SessionBits.js';
import { ARCHIVED_BY_SHORT, archivedAge, archivedLine, lastActiveLine, listTime } from '../../../state/archive-view.js';
import {
  ariaSortOf,
  compareSessions,
  nextSort,
  parseSortPref,
  SESSION_SORT_KEYS,
  SESSION_SORT_LABEL,
  sortPref,
  type SessionSort,
  type SessionSortKey,
} from '../../../state/session-sort.js';
import { KEEP_TITLE } from '../SessionRail.js';
import { Badge, badgeClass, Input, Select, Menu, type MenuItem, Button, PageHeader, Segmented } from '../../../ui/index.js';

interface Props {
  sessions: SessionSummary[];
  onOpenSession: (id: string, sub?: SessionSubTab) => void;
  onNewWorktree: () => void;
  onDeleteSession: (session: SessionSummary) => void;
  /** A row's ⋯ (and right-click) menu: the rail's. Without it, Archive / Restore and Delete. */
  menuFor?: (s: SessionSummary) => MenuItem[];
  /** Open the Clean up view. */
  onCleanUp?: () => void;
  /** The bulk bar's calls (tests swap them). */
  bulk?: BulkActions;
  /** The rail's pins and sections: shown on the rows, a filter and a grouping, and the bulk bar's Pin / Move to. */
  layout?: RailLayout;
  /** "Now / Today" beside the title: Sessions' two views. */
  viewToggle?: React.ReactNode;
  /** Archived sessions are fetched only while shown: told when "Show archived" is on (and off when the table goes). */
  onShowArchived?: (on: boolean) => void;
  /** The archived rows have come (false while they're asked for): "Loading…", never "none" first. Absent: they're in `sessions`. */
  archivedLoaded?: boolean;
}

/** The bulk bar's calls: the same as the one-session buttons. Archive and delete never force: one with work waiting is refused, and listed. */
export const defaultBulk: BulkActions = {
  archive: (s) => setArchived(s.id, true, () => false, { asked: true }), // the bar asked once for all
  restore: (s) => setArchived(s.id, false, () => false),
  snooze: (s, choice) => snoozeSession(s, choice),
  send: (s, text) => sendPromptToSession(s.id, text),
  remove: (s) => removeWorktree(s.id, {}),
  place: (s, patch) => placeSession(s.id, patch),
};

type Filter = 'all' | StatusBucket;
type Grouping = 'age' | 'project' | 'section' | 'none';
/** The rail filter: everything, the pinned, one section (its id), or in none. */
type RailFilter = 'any' | 'pinned' | 'none' | `section:${string}`;
/** The color filter: everything, one color, or no color. */
export type ColorFilter = 'any' | 'none' | RailColor;

/** Whether a session passes the color filter. Pure. */
export function inColor(color: RailColor | undefined, filter: ColorFilter): boolean {
  return filter === 'any' || (filter === 'none' ? !color : color === filter);
}

const GROUPING_KEY = 'work-web:sessions-grouping';
const ARCHIVED_KEY = 'work-web:sessions-show-archived';
const SORT_KEY = 'work-web:sessions-sort';

/** The remembered sort; none stored is what waits on you first. */
export function readSort(): SessionSort {
  try {
    return parseSortPref(localStorage.getItem(SORT_KEY));
  } catch {
    return parseSortPref(null);
  }
}

/** Which sessions the table lists: the live ones, the archived ones (to restore one), or both. */
export type ArchiveScope = 'live' | 'archived' | 'all';
const SCOPE_LABEL: Record<ArchiveScope, string> = { live: 'Live', archived: 'Archived', all: 'All' };

/** The remembered scope; a "Show archived" tick from before reads as All. */
export function readScope(): ArchiveScope {
  try {
    const v = localStorage.getItem(ARCHIVED_KEY);
    return v === 'archived' || v === 'all' ? v : v === '1' ? 'all' : 'live';
  } catch {
    return 'live';
  }
}

function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* */
  }
}

const FILTER_LABEL: Record<Filter, string> = {
  all: 'all',
  needs: 'needs you',
  working: 'working',
  idle: 'idle',
  stale: 'stale',
};

/**
 * Every session as a dense, scannable table — status, what it's doing,
 * how much it changed, its PR — so you rarely need to open one to know
 * where it stands. Optionally grouped into one section per project; the
 * grouping and "show archived" choices persist in localStorage.
 */
export function SessionsTab({
  layout,
  sessions,
  onOpenSession,
  onNewWorktree,
  onDeleteSession,
  menuFor,
  onCleanUp,
  bulk = defaultBulk,
  viewToggle,
  onShowArchived,
  archivedLoaded = true,
}: Props) {
  // Ticked rows, for the bulk bar (kept across filters; acted on as they are now).
  // The checkboxes show only while selecting (View ▾ → Select several).
  const [selecting, setSelectingState] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const setSelecting = (on: boolean) => {
    setSelectingState(on);
    if (!on) setPicked(new Set());
  };
  const [rowMenu, setRowMenu] = useState<{ s: SessionSummary; x: number; y: number } | null>(null);
  // Why a row's Archive / Restore was refused (the dashboard's own menu says it in a toast; this is the tab alone):
  // cleared by the next try, dismissable; a cancelled "Archive anyway?" isn't one.
  const [actionError, setActionError] = useState<string | null>(null);
  const runArchive = (x: SessionSummary, archived: boolean) => {
    setActionError(null);
    void setArchived(x.id, archived, undefined, { name: x.title ?? x.branch }).catch(
      (err: Error) => !archiveCancelled(err) && setActionError(err.message),
    );
  };
  const menuItems = (x: SessionSummary): MenuItem[] =>
    menuFor
      ? menuFor(x)
      : [
          isArchived(x) ? { label: 'Restore', run: () => runArchive(x, false) } : { label: 'Archive', run: () => runArchive(x, true) },
          { label: 'Delete…', run: () => onDeleteSession(x), danger: true, separated: true },
        ];
  const [bulkBusy, setBulkBusy] = useState<string | null>(null);
  const [bulkOutcome, setBulkOutcome] = useState<string | null>(null);
  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  // Ticked AND shown: a filter that hides a ticked row takes it out of what
  // the bar acts on (it would act on sessions you can't see); the bar says so.
  const tickedAll = sessions.filter((s) => picked.has(s.id));
  const runBulkAction = (verb: string, act: (s: SessionSummary) => Promise<unknown>, which: SessionSummary[]) => {
    const byId = new Map(which.map((s) => [s.id, s]));
    setBulkOutcome(null);
    setBulkBusy(`${verb} 0/${which.length}…`);
    void runBulk([...byId.keys()], (id) => act(byId.get(id)!), {
      onProgress: (done, total) => setBulkBusy(`${verb} ${done}/${total}…`),
    }).then((results) => {
      setBulkBusy(null);
      setBulkOutcome(bulkSummary(verb, results, (id) => byId.get(id)?.branch ?? id));
      // What worked is done with; what was refused stays ticked, to try again or look at.
      setPicked(new Set(results.filter((r) => !r.ok).map((r) => r.id)));
    });
  };
  // Remembered: a header's click and View ▾'s Sort are one choice.
  const [sort, setSortState] = useState<SessionSort>(readSort);
  const setSort = (next: SessionSort) => {
    setSortState(next);
    writePref(SORT_KEY, sortPref(next));
  };
  const sortBy = (key: SessionSortKey) => setSort(nextSort(sort, key));
  const [filter, setFilter] = useState<Filter>('all');
  const [railFilter, setRailFilter] = useState<RailFilter>('any');
  const [colorFilter, setColorFilter] = useState<ColorFilter>('any');
  const rail = layout ?? EMPTY_RAIL_LAYOUT;
  const colorOf = useCallback((s: SessionSummary) => sessionColor(rail, s), [rail]);
  // The colors in use, for the filter (offered once there is one).
  const anyColor = Object.values(rail.places).some((p) => !!p.color);
  // Its group in the rail, by the rail's own rule (pinned wins; a removed section is none).
  const railGroupOf = useMemo(() => {
    const m = new Map<string, RailGroup<SessionSummary>>();
    // As the rail: archived sessions are in none of its groups.
    for (const g of groupRail(
      sessions.filter((s) => !isArchived(s)),
      rail,
    ))
      for (const s of g.sessions) m.set(s.id, g);
    return m;
  }, [sessions, rail]);
  const inRail = useCallback(
    (s: SessionSummary): boolean => {
      if (railFilter === 'any') return true;
      const g = railGroupOf.get(s.id);
      if (railFilter === 'pinned') return g?.key === 'pinned';
      if (railFilter === 'none') return !g || g.key === 'rest';
      return g?.key === railFilter;
    },
    [railFilter, railGroupOf],
  );
  const [query, setQuery] = useState('');
  const [grouping, setGroupingState] = useState<Grouping>(() => {
    try {
      const v = localStorage.getItem(GROUPING_KEY);
      return v === 'project' || v === 'none' || v === 'section' ? v : 'age';
    } catch {
      return 'age';
    }
  });
  // "Older" starts folded: with hundreds of worktrees it is most of the list.
  const [showOlder, setShowOlder] = useState(false);
  const [scope, setScopeState] = useState<ArchiveScope>(readScope);
  const showArchived = scope !== 'live';
  const setGrouping = (g: Grouping) => {
    setGroupingState(g);
    writePref(GROUPING_KEY, g);
  };
  const setScope = (v: ArchiveScope) => {
    setScopeState(v);
    writePref(ARCHIVED_KEY, v);
  };

  useEffect(() => {
    onShowArchived?.(showArchived);
    return () => onShowArchived?.(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the callback is the app's, stable in effect; only the toggle matters
  }, [showArchived]);
  const live = useMemo(() => sessions.filter((s) => !isArchived(s)), [sessions]);
  const archivedOnly = useMemo(() => sessions.filter((s) => isArchived(s)), [sessions]);
  const archivedCount = archivedOnly.length;

  const counts = useMemo(() => {
    const c: Record<AgeBucket, number> = { now: 0, week: 0, older: 0 };
    for (const s of live) c[ageBucket(s)]++;
    return c;
  }, [live]);

  const filtered = useMemo(() => {
    const pool = scope === 'archived' ? archivedOnly : scope === 'all' ? sessions : live;
    const matched = pool.filter(
      (s) => (filter === 'all' || sessionBucket(s) === filter) && inRail(s) && inColor(colorOf(s), colorFilter) && sessionMatches(s, query),
    );
    // Recency is the column's own time, so it reads in order (the Archived view shows when each was archived).
    return [...matched].sort(compareSessions(sort, { archivedView: scope === 'archived' }));
  }, [sessions, live, archivedOnly, scope, sort, filter, query, inRail, colorOf, colorFilter]);

  const selected = filtered.filter((s) => picked.has(s.id));
  const hiddenTicked = tickedAll.length - selected.length;
  // A ticked session that is gone (deleted elsewhere) leaves the selection.
  useEffect(() => {
    const ids = new Set(sessions.map((s) => s.id));
    setPicked((prev) => ([...prev].every((id) => ids.has(id)) ? prev : new Set([...prev].filter((id) => ids.has(id)))));
  }, [sessions]);

  const groups = useMemo(
    // By project, the projects come in the order the sort meets them (A to Z when sorted by project), by name A to Z.
    () => (grouping === 'project' ? groupSessionsByTarget(filtered, sort.key === 'name') : null),
    [filtered, grouping, sort],
  );
  // Grouped as the rail is: Pinned, your sections, Other.
  const railGroups = useMemo(() => {
    if (grouping !== 'section') return null;
    const groups = groupRail(
      filtered.filter((s) => !isArchived(s)),
      rail,
    ).filter((g) => g.sessions.length > 0);
    const archived = filtered.filter((s) => isArchived(s));
    return archived.length ? [...groups, { key: 'archived', title: 'Archived', sessions: archived }] : groups;
  }, [filtered, grouping, rail]);
  const ages = useMemo(() => {
    if (grouping !== 'age') return null;
    const by: Record<AgeBucket, SessionSummary[]> = { now: [], week: [], older: [] };
    // The Archived view by when each was archived, as its time column shows.
    for (const s of filtered) by[scope === 'archived' && s.archivedAt ? archivedAge(s.archivedAt) : ageBucket(s)].push(s);
    return (Object.keys(by) as AgeBucket[]).map((k) => ({ key: k, sessions: by[k] })).filter((g) => g.sessions.length > 0);
  }, [filtered, grouping, scope]);

  const railTagFor = (s: SessionSummary): string | null => {
    const g = railGroupOf.get(s.id);
    return g?.key === 'pinned' ? '📌' : g?.sectionId ? g.title : null;
  };

  const renderTable = (list: SessionSummary[]) => (
    <table className={'wd-session-table' + (selecting ? ' wd-session-table-selecting' : '')}>
      <thead>
        <tr>
          {selecting && (
            <th className="wd-st-col-pick">
              <input
                type="checkbox"
                aria-label="Select all shown"
                checked={list.length > 0 && list.every((s) => picked.has(s.id))}
                onChange={(e) => {
                  const on = e.target.checked;
                  setPicked((prev) => {
                    const next = new Set(prev);
                    for (const s of list) {
                      if (on) next.add(s.id);
                      else next.delete(s.id);
                    }
                    return next;
                  });
                }}
              />
            </th>
          )}
          <SortHeader className="wd-st-col-status" sortKey="needs" sort={sort} onSort={sortBy} title="What waits on you first">
            Status
          </SortHeader>
          <SortHeader sortKey="name" sort={sort} onSort={sortBy}>
            Session
          </SortHeader>
          <SortHeader className="wd-st-col-project" sortKey="project" sort={sort} onSort={sortBy}>
            Project
          </SortHeader>
          <th className="wd-st-col-summary">Summary</th>
          <SortHeader className="wd-st-col-changes" sortKey="changes" sort={sort} onSort={sortBy} title="The biggest change first">
            Changes
          </SortHeader>
          <SortHeader
            className="wd-st-col-when"
            sortKey="recent"
            sort={sort}
            onSort={sortBy}
            title={scope === 'archived' ? 'Archived most recently first' : 'Active most recently first'}
          >
            {scope === 'archived' ? 'Archived' : 'Active'}
          </SortHeader>
          <th className="wd-st-col-more">
            <span className="wd-visually-hidden">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {list.map((s) => (
          <SessionRow
            key={s.id}
            session={s}
            archivedView={scope === 'archived'}
            onOpen={() => onOpenSession(s.id, 'term')}
            onMenu={(x, y) => setRowMenu({ s, x, y })}
            selecting={selecting}
            picked={picked.has(s.id)}
            onPick={(on) => toggle(s.id, on)}
            railTag={railTagFor(s)}
            color={colorOf(s)}
            onRestore={() => runArchive(s, false)}
          />
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="wd-dash-tab-pane wd-tab-sessions">
      {actionError && (
        <p className="wd-tab-error" role="alert">
          {actionError}{' '}
          <button type="button" className="wd-link-button" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </p>
      )}
      <PageHeader
        title={<>Sessions {viewToggle}</>}
        meta={
          scope === 'archived'
            ? `${archivedCount} archived`
            : [
                counts.now ? `${counts.now} now` : '',
                counts.week ? `${counts.week} this week` : '',
                counts.older ? `${counts.older} older` : '',
              ]
                .filter(Boolean)
                .join(' · ')
        }
      >
        {/* Live / Archived / All: one click to the archived ones (to restore one), remembered. */}
        <Segmented
          label="Which sessions"
          value={scope}
          onChange={setScope}
          options={(['live', 'archived', 'all'] as const).map((v) => ({
            value: v,
            label: SCOPE_LABEL[v] + (v === 'archived' && showArchived && archivedCount > 0 ? ` ${archivedCount}` : ''),
            title:
              v === 'live'
                ? 'The sessions you work on'
                : v === 'archived'
                  ? 'Archived sessions, to look back or restore one'
                  : 'Live and archived together',
          }))}
        />
        <Input
          className="wd-tab-search"
          type="search"
          placeholder="Search branch, repo, words…"
          aria-label="Search sessions"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
        />
        <ViewMenu>
          <label>
            Show
            <Select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} aria-label="Status filter">
              {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                <option key={f} value={f}>
                  {FILTER_LABEL[f]}
                </option>
              ))}
            </Select>
          </label>
          {(rail.sections.length > 0 || Object.values(rail.places).some((p) => p.pinned || p.section)) && (
            <label>
              Rail
              <Select value={railFilter} onChange={(e) => setRailFilter(e.target.value as RailFilter)} aria-label="Rail filter">
                <option value="any">any</option>
                <option value="pinned">pinned</option>
                {rail.sections.map((sec) => (
                  <option key={sec.id} value={`section:${sec.id}`}>
                    {sec.name}
                  </option>
                ))}
                <option value="none">in no section</option>
              </Select>
            </label>
          )}
          {(anyColor || colorFilter !== 'any') && (
            <label>
              Color
              <Select
                value={colorFilter}
                onChange={(e) => setColorFilter(isRailColor(e.target.value) || e.target.value === 'none' ? e.target.value : 'any')}
                aria-label="Color filter"
              >
                <option value="any">any</option>
                {RAIL_COLORS.map((c) => (
                  <option key={c} value={c}>
                    {RAIL_COLOR_LABEL[c].toLowerCase()}
                  </option>
                ))}
                <option value="none">no color</option>
              </Select>
            </label>
          )}
          <label>
            Group
            <Select value={grouping} onChange={(e) => setGrouping(e.target.value as Grouping)} aria-label="Group by">
              <option value="age">age</option>
              <option value="project">project</option>
              <option value="section">rail section</option>
              <option value="none">none</option>
            </Select>
          </label>
          <label>
            Sort
            <Select
              value={sort.key}
              onChange={(e) => {
                const key = SESSION_SORT_KEYS.find((k) => k === e.target.value);
                if (key) setSort({ key, reversed: false });
              }}
              aria-label="Sort by"
            >
              {SESSION_SORT_KEYS.map((k) => (
                <option key={k} value={k}>
                  {SESSION_SORT_LABEL[k]}
                </option>
              ))}
            </Select>
          </label>
          <label className="wd-tab-check">
            <input type="checkbox" checked={selecting} onChange={(e) => setSelecting(e.target.checked)} /> Select several
          </label>
        </ViewMenu>
        {onCleanUp && (
          <button type="button" className="wd-link-button" onClick={onCleanUp} title="Find worktrees that are safe to remove">
            Clean up
          </button>
        )}
        <Button variant="primary" onClick={onNewWorktree}>
          New
        </Button>
      </PageHeader>
      {(selected.length > 0 || bulkBusy) && (
        <BulkBar
          selected={selected}
          hidden={hiddenTicked}
          actions={bulk}
          onRun={runBulkAction}
          onClear={() => setPicked(new Set())}
          busy={bulkBusy}
          sections={rail.sections}
          places={rail.places}
        />
      )}
      {bulkOutcome && (
        <p className="wd-bulk-outcome" role="status">
          {bulkOutcome}{' '}
          <button type="button" className="wd-link-button" onClick={() => setBulkOutcome(null)}>
            OK
          </button>
        </p>
      )}
      {/* One scroller for the tables and the conversation hits: side by side in the pane, the hits squeezed the tables to nothing. */}
      <div className="wd-session-scroll">
        {filtered.length === 0 ? (
          <div className="wd-tab-empty">
            {scope !== 'live' && !archivedLoaded && archivedCount === 0
              ? 'Loading archived sessions…'
              : scope === 'archived' && archivedCount === 0
                ? 'No archived sessions.'
                : sessions.length === 0
                  ? 'No worktrees yet. Run `dirigent tree <target> <branch>` in any terminal, or click "New worktree" above.'
                  : 'No sessions match the current filter.'}
          </div>
        ) : railGroups ? (
          <div className="wd-session-groups">
            {railGroups.map((g) => (
              <section key={g.key} className="wd-session-group">
                <h2 className="wd-session-group-header">
                  <span className="wd-session-group-name">{g.title ?? 'Not in a section'}</span>
                  <span className="wd-tab-header-muted">({g.sessions.length})</span>
                </h2>
                {renderTable(g.sessions)}
              </section>
            ))}
          </div>
        ) : ages ? (
          <div className="wd-session-groups">
            {ages.map((g, _i, all) => {
              // A search shows its matches, the older ones too.
              // Archived ones are mostly older: listing them is what that view is for.
              const folded = (x: { key: AgeBucket }) => x.key === 'older' && !showOlder && query.trim() === '' && scope !== 'archived';
              if (folded(g)) {
                return (
                  <button key={g.key} type="button" className="wd-link-button wd-session-older" onClick={() => setShowOlder(true)}>
                    Show {g.sessions.length} older
                  </button>
                );
              }
              return (
                <section key={g.key} className={`wd-session-group wd-session-age wd-session-age-${g.key}`}>
                  {/* A heading only to tell two shown tables apart. */}
                  {all.filter((x) => !folded(x)).length > 1 && (
                    <h2 className="wd-session-group-header">
                      <span className="wd-session-group-name">{AGE_LABEL[g.key]}</span>
                      <span className="wd-tab-header-muted">({g.sessions.length})</span>
                      {g.key === 'older' && query.trim() === '' && scope !== 'archived' && (
                        <button type="button" className="wd-link-button wd-session-age-toggle" onClick={() => setShowOlder(false)}>
                          Hide
                        </button>
                      )}
                    </h2>
                  )}
                  {renderTable(g.sessions)}
                </section>
              );
            })}
          </div>
        ) : groups ? (
          <div className="wd-session-groups">
            {groups.map((g) => (
              <section key={g.key} className="wd-session-group">
                <h2 className="wd-session-group-header">
                  <span className="wd-session-group-name">{g.key}</span>
                  {g.isGroup && (
                    <Badge className="wd-session-group-kind" title="Multi-repo group">
                      group
                    </Badge>
                  )}
                  {g.repos.length > 0 && (
                    <ul className="wd-session-group-repos" aria-label="Repos in this group">
                      {g.repos.map((r) => (
                        <li key={r} className={badgeClass('tag', 'neutral', 'wd-session-group-repo')}>
                          {r}
                        </li>
                      ))}
                    </ul>
                  )}
                  <span className="wd-tab-header-muted">({g.sessions.length})</span>
                </h2>
                {renderTable(g.sessions)}
              </section>
            ))}
          </div>
        ) : (
          <div className="wd-session-table-wrap">{renderTable(filtered)}</div>
        )}
        <ConversationHits query={query} scope={scope} onOpen={(id) => onOpenSession(id, 'diff')} />
      </div>
      {rowMenu && <Menu x={rowMenu.x} y={rowMenu.y} items={menuItems(rowMenu.s)} onClose={() => setRowMenu(null)} />}
    </div>
  );
}

/**
 * The conversation hits a view lists: Archived's archived ones; Live and All
 * every one — an archived conversation found from Live is how you get back
 * to it (Restore).
 */
export function hitsInScope<H extends { archived: boolean }>(hits: H[], scope: ArchiveScope): H[] {
  return scope === 'archived' ? hits.filter((h) => h.archived) : hits;
}

/**
 * While searching: sessions whose conversation mentions it — "what did we do
 * about the encryption keys?" — live ones and archived ones (Restore), with
 * the matching lines. work keeps the conversations (conversation-store.ts),
 * so this reaches back past Claude Code's own 30 days.
 */
function ConversationHits({ query, scope, onOpen }: { query: string; scope: ArchiveScope; onOpen: (id: string) => void }) {
  const [found, setHits] = useState<ConversationHit[]>([]);
  // Archived lists only archived ones (hitsInScope).
  const hits = useMemo(() => hitsInScope(found, scope), [found, scope]);
  const [restoring, setRestoring] = useState<string | null>(null);
  // Why a Restore was refused (its folder held by an editor, the branch gone…), under its hit — for this search only.
  const [refused, setRefused] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    setRefused(null);
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void searchConversations(q).then(
        (h) => live && setHits(h),
        () => live && setHits([]),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);
  if (hits.length === 0) return null;
  return (
    <section className="wd-session-group wd-archive-hits">
      <h2 className="wd-session-group-title">In conversations ({hits.length})</h2>
      <ul className="wd-archive-hit-list">
        {hits.map((h) => (
          <li key={h.sessionId} className="wd-archive-hit">
            <div className="wd-archive-hit-head">
              <button type="button" className="wd-link-button" onClick={() => onOpen(h.sessionId)}>
                {h.target} · {h.branch}
              </button>
              <span className="wd-tab-header-muted">
                {h.archived && h.archivedAt
                  ? ` archived ${relativeTime(h.archivedAt)}${h.worktreeRemoved ? ' · folder removed' : ''}`
                  : h.lastAt
                    ? ` ${relativeTime(h.lastAt)}`
                    : ''}
              </span>
              {h.archived && (
                <button
                  type="button"
                  className="wd-row-action"
                  disabled={restoring !== null}
                  title={h.worktreeRemoved ? 'Recreate its worktree from the branch and continue the conversation' : 'Bring it back'}
                  onClick={() => {
                    setRestoring(h.sessionId);
                    setRefused(null);
                    void setArchived(h.sessionId, false)
                      .catch((err: Error) => !archiveCancelled(err) && setRefused({ id: h.sessionId, text: err.message }))
                      .finally(() => setRestoring(null));
                  }}
                >
                  {restoring === h.sessionId ? 'Restoring…' : 'Restore'}
                </button>
              )}
            </div>
            {refused?.id === h.sessionId && (
              <p className="wd-archive-hit-error" role="alert">
                {refused.text}
              </p>
            )}
            {h.snippets.map((sn, i) => (
              <p key={i} className="wd-archive-hit-snippet">
                <span className="wd-tab-header-muted">{sn.role === 'you' ? 'You' : sn.role === 'summary' ? 'Summary' : 'Claude'}:</span>{' '}
                {sn.text}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * A column header that sorts the table: a button inside the `th` (reachable with Tab), a small arrow for the way the
 * sort runs, and `aria-sort` on the `th` while it is the sort. Clicked again, the sort turns round.
 */
function SortHeader({
  sortKey,
  sort,
  onSort,
  className,
  title,
  children,
}: {
  sortKey: SessionSortKey;
  sort: SessionSort;
  onSort: (key: SessionSortKey) => void;
  className?: string;
  /** What the sort puts first, for its tooltip. */
  title?: string;
  children: React.ReactNode;
}) {
  const dir = ariaSortOf(sort, sortKey);
  return (
    <th className={className} aria-sort={dir}>
      <Button
        variant="link"
        tone="inherit"
        className="wd-st-sort"
        onClick={() => onSort(sortKey)}
        title={(title ?? `Sort by ${SESSION_SORT_LABEL[sortKey]}`) + (dir ? ' · click again to reverse' : '')}
      >
        {children}
        {dir && (
          <span className="wd-st-sort-arrow" aria-hidden="true">
            {dir === 'ascending' ? '▴' : '▾'}
          </span>
        )}
      </Button>
    </th>
  );
}

/**
 * "View ▾": how the table is cut — status filter, rail filter, color filter,
 * grouping, sort, archived, and selecting several for the bulk bar — in one place
 * instead of a row of controls.
 */
function ViewMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);
  return (
    <div className="wd-view-menu" ref={ref}>
      <Button aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)}>
        View ▾
      </Button>
      {open && (
        <div className="wd-view-menu-panel" role="group" aria-label="View">
          {children}
        </div>
      )}
    </div>
  );
}

/** "84% full": the conversation is past the warning line (70%); nothing below it. */
export function contextFullText(s: SessionSummary): string | null {
  const c = s.context;
  if (!c || c.window <= 0) return null;
  const ratio = Math.min(1, c.used / c.window);
  return ratio >= CONTEXT_WARN ? `${Math.round(ratio * 100)}% full` : null;
}

interface RowProps {
  /** 📌, or its rail section's name. */
  railTag?: string | null;
  /** Your color for it: a square before its name. */
  color?: RailColor;
  session: SessionSummary;
  onOpen: () => void;
  /** Its ⋯ menu, at (x, y). */
  onMenu: (x: number, y: number) => void;
  selecting: boolean;
  picked: boolean;
  onPick: (on: boolean) => void;
  /** An archived one's Restore, on the row: bringing one back is what the archived list is mostly for. */
  onRestore?: () => void;
  /** The Archived view: its time column is when each was archived. */
  archivedView?: boolean;
}

/** One session: status, name, project, summary, changes, when. Click opens it; ⋯ (or right-click) for the rest. */
function SessionRow({ session: s, onOpen, onMenu, selecting, picked, onPick, railTag, color, onRestore, archivedView = false }: RowProps) {
  const kind = displayStatus(s);
  const owed = owedBadge(s);
  const archived = isArchived(s);
  const repos = groupRepoNames(s);
  const archiving = useArchivePending(s.id); // also one started elsewhere (the session header)
  const full = contextFullText(s);
  const named = s.titleIsYours && !!s.title;

  return (
    <tr
      className={
        'wd-session-row' +
        (archived ? ' wd-session-row-archived' : '') +
        (kind === 'needs_input' || (owed && !archived) ? ' wd-session-row-unseen' : '')
      }
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      tabIndex={0}
      onKeyDown={(e) => {
        // Ignore keys bubbling up from the row's buttons.
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {selecting && (
        <td className="wd-st-col-pick" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={picked}
            onChange={(e) => onPick(e.target.checked)}
            aria-label={`Select ${s.target} ${s.branch}`}
          />
        </td>
      )}
      <td className="wd-st-col-status">
        <span className="wd-st-status" title={statusHint(kind)}>
          <StatusIcon kind={kind} muted={!!s.snoozed} />
          <span className="wd-st-label">{DISPLAY_LABEL[kind]}</span>
        </span>
        {/* What waits on you, beside what its Claude is doing (the rail's badge). */}
        {owed && !archived ? (
          <span className={owedBadgeClass(owed, ' wd-st-owed')} title={owed.title}>
            {owed.text}
          </span>
        ) : !archived && waitingOnOthers(s) ? (
          <span className="wd-rail-slot-waiting wd-st-owed" title={s.prStage?.text}>
            in review
          </span>
        ) : null}
      </td>
      {/* Its project, for a narrow table: the Project column gives way and the project goes under the name (sessions.css). */}
      <td className="wd-st-session" data-project={s.isGroup ? `${s.target} · group` : s.target}>
        <ColorMark color={color} />
        <span className={'wd-st-branch' + (named ? '' : ' wd-mono')} title={named ? `${s.title} (${s.branch})` : s.branch}>
          {named ? s.title : s.branch || '(base)'}
        </span>
        {railTag === '📌' && (
          <span className="wd-st-rail wd-st-rail-pin" title="Pinned in the rail">
            {railTag}
          </span>
        )}
        {railTag && railTag !== '📌' && (
          <Badge className="wd-st-rail" title={`In the rail's “${railTag}” section`}>
            {railTag}
          </Badge>
        )}
        {s.keepAfterMerge && !archived && (
          <Badge dashed className="wd-st-rail wd-st-keep" title={KEEP_TITLE}>
            keep
          </Badge>
        )}
        {full && (
          <Badge
            tone="warn"
            className="wd-st-full"
            title={`The conversation is ${full}: start fresh for the next task (dirigent tree … --fresh, or /clear)`}
          >
            {full}
          </Badge>
        )}
        {archived && (
          <Badge
            dashed
            className="wd-archived-pill"
            title={
              [
                archivedLine(s),
                s.archive
                  ? s.archive.worktreeRemoved
                    ? `Worktree removed; its branch and the conversation are kept${s.archive.savedUncommitted ? `, and ${s.archive.savedUncommitted} uncommitted file${s.archive.savedUncommitted === 1 ? '' : 's'}` : ''}. Restore recreates it${s.archive.savedUncommitted ? ' and puts them back' : ''}.${s.archive.kept ? ` Also kept: ${s.archive.kept}.` : ''}`
                    : `Worktree kept: ${s.archive.keptBecause ?? 'it has work in it'}${s.archive.kept ? `. Also kept: ${s.archive.kept}.` : ''}`
                  : '',
              ]
                .filter(Boolean)
                .join(' ') || 'Archived'
            }
          >
            archived
            {s.archive?.by ? ` · ${ARCHIVED_BY_SHORT[s.archive.by]}` : ''}
            {s.archive?.worktreeRemoved
              ? ` · folder removed${s.archive.savedUncommitted ? ` · ${s.archive.savedUncommitted} changes saved` : ''}`
              : ''}
          </Badge>
        )}
      </td>
      <td className="wd-st-col-project">
        <span className="wd-st-target">{s.target}</span>{' '}
        {s.isGroup && (
          <Badge
            className="wd-session-group-kind wd-session-group-kind-hint"
            title={repos.length ? `Multi-repo group: ${repos.join(', ')}` : 'Multi-repo group'}
          >
            group
          </Badge>
        )}
      </td>
      <td className="wd-st-col-summary">
        {(() => {
          // An archived session: what it was about (its archive's summary / first prompt).
          const text =
            s.attention?.summary ?? (archived ? (s.archive?.written ?? s.archive?.lastSummary ?? s.archive?.prompts[0]) : undefined) ?? '';
          return (
            <span className="wd-st-summary" title={text}>
              {text}
            </span>
          );
        })()}
      </td>
      <td className="wd-st-col-changes">
        <DiffStatChip session={s} />
        {s.overlaps?.length ? (
          <span className="wd-st-overlap" title={overlapTitle(s)} aria-label="Changes the same files as another session">
            ⚠
          </span>
        ) : null}
      </td>
      <td
        className="wd-st-col-when"
        // An archived one: when it was archived and when it was last active, whichever the column shows.
        title={archived ? [archivedLine(s), lastActiveLine(lastActiveAt(s))].filter(Boolean).join(' ') || undefined : undefined}
      >
        {archiving !== undefined ? (archiving ? 'archiving…' : 'restoring…') : relativeTime(listTime(s, lastActiveAt(s), archivedView))}
      </td>
      <td className="wd-st-col-more" onClick={(e) => e.stopPropagation()}>
        {archived && onRestore && archiving === undefined && (
          <button type="button" className="wd-st-restore" onClick={onRestore} title="Bring it back: its worktree, branch and conversation">
            Restore
          </button>
        )}
        <button
          type="button"
          className="wd-st-more"
          aria-label={`Actions for ${s.target} ${s.branch}`}
          title="Archive, snooze, open in a terminal, delete…"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            onMenu(r.left, r.bottom + 4);
          }}
        >
          ⋯
        </button>
      </td>
    </tr>
  );
}

export function TrashIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M6.5 1.75a.25.25 0 0 1 .25-.25h2.5a.25.25 0 0 1 .25.25V3h-3V1.75ZM11 3V1.75A1.75 1.75 0 0 0 9.25 0h-2.5A1.75 1.75 0 0 0 5 1.75V3H2.75a.75.75 0 0 0 0 1.5h.58l.66 9.23A1.75 1.75 0 0 0 5.73 15.5h4.54a1.75 1.75 0 0 0 1.74-1.77l.66-9.23h.58a.75.75 0 0 0 0-1.5H11Zm-6.17 1.5h6.34l-.65 9.12a.25.25 0 0 1-.25.23H5.73a.25.25 0 0 1-.25-.23L4.83 4.5Z"
      />
    </svg>
  );
}
