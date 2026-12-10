import { useEffect, useMemo, useRef, useState } from 'react';
import { behindText } from './BehindChip.js';
import {
  EMPTY_RAIL_LAYOUT,
  MAX_SECTION_NAME,
  placeForGroup,
  RAIL_COLOR_LABEL,
  type PlacePatch,
  type RailGroup,
  type RailLayout,
  type SectionOp,
  sessionColor,
} from '../../../../core/rail/rail-layout.js';
import { newSectionId, railMenuItems, tagClass } from '../../state/rail-menu.js';
import { StatusIcon } from './StatusIcon.js';
import type { SessionSummary } from '../../api/client.js';
import { otherBranchText, owedBadgeClass, RailPrPills } from './SessionBits.js';
import { StatusLegend } from './StatusLegend.js';
import {
  DISPLAY_LABEL,
  displayStatus,
  owedBadge,
  railGroups,
  waitingOnOthers,
  railSessions,
  sessionMatches,
  type DisplayKind,
  type PrLookup,
} from '../../state/session-display.js';
import { relativeTime } from '../../utils/time.js';
import { moveSession } from '../../../../core/rail/session-order.js';
import { lastActiveAt } from '../../state/session-display.js';
import { modalOpen } from '../../state/modal-open.js';
import {
  accountLabel,
  DEFAULT_ACCOUNT,
  hasAccounts,
  hasMultipleAccounts,
  identityOf,
  pendingLabel,
  type KnownAccounts,
} from '../../state/accounts.js';
import { snoozeLabel } from '../../../../core/rail/snooze.js';
import { Badge, Input, Menu, type MenuItem } from '../../ui/index.js';

interface Props {
  sessions: SessionSummary[];
  /** Currently-drilled-into session, if any. Highlights the matching
   *  rail item. */
  activeSessionId: string | null;
  /** The agent's accounts, when known (a row's tooltip names its account by them). */
  accounts?: KnownAccounts;
  onSelect: (id: string) => void;
  onNewWorktree: () => void;
  /** Open PRs for a session (from the PRs pane data); optional — rows just
   *  skip the badge without it. */
  prsFor?: PrLookup;
  /** Your drag order (session ids, top first). */
  order?: string[];
  /** Set when rows can be dragged (or moved with Alt+↑/↓) into a new order. */
  onReorder?: (order: string[]) => void;
  /** Set when sessions can be renamed here: F2, or right-click → Rename. An
   *  empty title goes back to the automatic one. */
  onRename?: (id: string, title: string) => Promise<void>;
  /** A row's right-click menu after Rename: archive, open, copy, delete… (the app builds it). */
  menuFor?: (s: SessionSummary) => MenuItem[];
  /** Your pins and sections (rail-layout.ts). */
  layout?: RailLayout;
  /** Set when rows can be pinned or moved into sections (menu, or a drag into another group). */
  onPlace?: (id: string, patch: PlacePatch) => void;
  /** Set when sections can be added, renamed, reordered, removed (one change at a time, applied by the server). */
  onSections?: (op: SectionOp) => Promise<void>;
  /** The rows as shown, top to bottom (older ones unfolded, headings folded,
   *  a search), whenever that changes — so j/k walk what's on screen. */
  onShownChange?: (ids: string[]) => void;
}

/** What the "keep" mark on a row means (the rail and the Sessions table). */
export const KEEP_TITLE = 'Kept after its PR merges: it isn’t archived then. Right-click → Archive after its PR merges to undo.';

/** "in background: /mtk:code-review-and-quality Re-review…" — what's running while its prompt is free. Pure. */
export function backgroundLine(b: { what: string | null; command?: boolean }): string {
  return b.what ? `in background: ${b.what}` : b.command ? 'a background command is running' : 'a background agent is at work';
}

/**
 * What a rail row doesn't show on its face, for its tooltip: what runs in
 * the background while its prompt is free, until when it's snoozed, what it waits on, where its PRs stand (the pills show which
 * are open), notes waiting for Claude, your note, where its Claude runs.
 * Not its +/− lines: those are the Diff tab's. Pure (`now` for the snooze's wording). `accounts`, when known: with
 * several, the default account is named too, and each with its organisation.
 */
export function railDetails(s: SessionSummary, now = new Date(), accounts?: KnownAccounts): string {
  const c = s.agents ?? s.claudes;
  // Only a session whose agent has accounts is on one of them.
  const known = hasAccounts(s) ? accounts : null;
  const bits = [
    s.attention?.background ? backgroundLine(s.attention.background) : '',
    s.snoozed ? `snoozed ${snoozeLabel(s.snoozed, now)}` : '',
    s.blockedBy?.length ? `waits on ${s.blockedBy.map((b) => b.label).join(', ')}` : '',
    s.prStage?.text ?? '',
    s.pendingForClaudeCount ? `${s.pendingForClaudeCount} waiting for Claude` : '',
    s.hasNote ? 'has notes' : '',
    s.keepAfterMerge ? 'kept after its PR merges' : '',
    accountLabel(s.account, hasMultipleAccounts(known), identityOf(known, s.account || DEFAULT_ACCOUNT)),
    pendingLabel(s.accountPending),
    c?.duplicate ? 'two Claudes on one conversation' : c?.inTerminal ? 'running in a terminal' : '',
  ].filter(Boolean);
  return bits.length ? `\n${bits.join(' · ')}` : '';
}

/**
 * The right-hand slot: what waits on you about it first (the pink badge:
 * "1 reply", "merge", "CI" — the icon says only what its Claude is doing),
 * else how long its Claude has been at what the icon shows, else "in review"
 * when its PR waits on others, else when it was last used.
 */
function statusSlot(s: SessionSummary, kind: DisplayKind): { text: string; cls: string; title?: string } {
  // A time ("4m") is set in monospace (.wd-mono): it lines up row under row.
  if (kind === 'archiving') return { text: 'archiving…', cls: 'wd-rail-slot-archiving' };
  if (kind === 'restoring') return { text: 'restoring…', cls: 'wd-rail-slot-archiving' };
  if (s.snoozed) return { text: 'snoozed', cls: 'wd-rail-slot-snoozed' };
  const owed = owedBadge(s);
  if (owed) return { text: owed.text, cls: owedBadgeClass(owed), title: owed.title };
  const since = s.attention?.since ?? s.lastAccessedAt;
  if (kind === 'needs_input') return { text: relativeTime(since), cls: 'wd-rail-slot-needs wd-mono' };
  if (kind === 'working') return { text: relativeTime(since), cls: 'wd-rail-slot-working wd-mono' };
  if (kind === 'background') return { text: relativeTime(since), cls: 'wd-rail-slot-background wd-mono' };
  if (waitingOnOthers(s)) return { text: 'in review', cls: 'wd-rail-slot-waiting', title: s.prStage?.text };
  return { text: relativeTime(lastActiveAt(s)), cls: 'wd-mono' };
}

/**
 * Left navigation rail — every non-archived session as a compact two-line
 * row (Emdash-style): branch + status slot, then `target · summary` with the
 * diff size and PR badge. Always visible across dashboard tabs so the user
 * can context-switch in one click without losing the lens they're on.
 *
 * Order is yours: drag a row (or Alt+↑/↓ on it) and it stays there, in
 * every window (state.db). Rows you never placed come first, in the stable
 * order (project, then most recently entered — stableSessionOrder). Urgency
 * ordering lives in the Inbox and on `n`.
 *
 * Grouped too, when you want: pinned sessions on top, then your sections
 * (right-click a row → Pin / Move to / New section…, or drag it under a
 * heading), then the rest. Headings fold (remembered in this browser).
 * A color (right-click → Color) marks a row without moving it: a bar down
 * its left edge. Alt+1…9 opens the first nine rows as shown.
 */
export function SessionRail({
  sessions,
  activeSessionId,
  accounts,
  onSelect,
  onNewWorktree,
  prsFor,
  order,
  onReorder,
  onRename,
  menuFor,
  layout = EMPTY_RAIL_LAYOUT,
  onPlace,
  onSections,
  onShownChange,
}: Props) {
  const [showOlder, setShowOlder] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; before: boolean } | { group: string } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [sectionMenu, setSectionMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  // Naming a section: a new one (for the session it was asked from), or renaming one.
  const [naming, setNaming] = useState<{ kind: 'new'; sessionId: string | null } | { kind: 'rename'; sectionId: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
  const searching = query.trim() !== '';
  const total = useMemo(() => railSessions(sessions, Date.now(), []), [sessions]);
  const anySessions = total.current.length + total.older.length > 0;
  // Every current session, plus older ones only on request — and the
  // selected one and the pinned ones always stay visible. A search looks
  // through the older sessions too, in one list.
  const { groups, hidden } = useMemo(() => {
    if (searching) {
      const { current, older } = railSessions(sessions, Date.now(), order ?? []);
      return {
        groups: [
          { key: 'search', title: null, sessions: [...current, ...older].filter((s) => sessionMatches(s, query)) },
        ] as RailGroup<SessionSummary>[],
        hidden: 0,
      };
    }
    return railGroups(sessions, { order, layout, activeId: activeSessionId, showOlder });
  }, [sessions, order, layout, activeSessionId, showOlder, searching, query]);
  // A folded group still shows the selected row.
  const rowsOf = (g: RailGroup<SessionSummary>) => (collapsed.has(g.key) ? g.sessions.filter((s) => s.id === activeSessionId) : g.sessions);
  const visible = groups.flatMap(rowsOf);
  const groupOf = new Map(groups.flatMap((g) => g.sessions.map((s) => [s.id, g] as const)));
  // Moving a row among search results would scramble the full order.
  const canReorder = !!onReorder && !searching;
  const canPlace = !!onPlace && !searching;

  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      writeCollapsed(next);
      return next;
    });

  // `/` jumps to the search box — not while typing somewhere (a terminal's
  // input included, so `/` in Claude still reaches Claude).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (modalOpen() || document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Alt+1…9 opens the rail's first nine rows as shown (pinned first) — from
  // anywhere, a terminal included (capture phase, before xterm takes it), but
  // not while typing in a field or with a dialog up.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const n = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (!n) return;
      const el = document.activeElement as HTMLElement | null;
      const inTerminal = !!el?.classList.contains('xterm-helper-textarea');
      if (el && !inTerminal && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (modalOpen() || document.querySelector('[role="menu"]')) return;
      const target = visibleRef.current[Number(n) - 1];
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      onSelect(target.id);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onSelect]);

  // F2 renames the open session — not while typing somewhere (a terminal's
  // input included) or with a dialog up.
  useEffect(() => {
    if (!onRename || !activeSessionId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F2' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      if (modalOpen() || document.querySelector('[role="menu"]')) return;
      e.preventDefault();
      setRenamingId(activeSessionId);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onRename, activeSessionId]);

  const shownIds = visible.map((s) => s.id);
  const shownKey = shownIds.join(',');
  useEffect(() => {
    onShownChange?.(shownKey ? shownKey.split(',') : []);
  }, [shownKey, onShownChange]);
  const move = (id: string, beforeId: string | null) => {
    if (canReorder) onReorder?.(moveSession(shownIds, id, beforeId, order ?? []));
  };
  // Dropped into another group: it moves there (pinned, a section, or out of one).
  const moveToGroup = (id: string, g: RailGroup<SessionSummary> | undefined) => {
    if (!canPlace || !g || groupOf.get(id)?.key === g.key) return;
    onPlace?.(id, placeForGroup(g));
  };
  const endDrag = () => {
    setDragId(null);
    setDrop(null);
  };
  // A release does what the rail shows: the bar (or the highlighted heading) last drawn. The list takes the drop, not
  // the row under the pointer — between rows, or in the list's padding, there is none, and the browser showed 🚫 and
  // did nothing while the bar still promised a move.
  const applyDrop = () => {
    if (dragId && drop) {
      if ('group' in drop)
        moveToGroup(
          dragId,
          groups.find((g) => g.key === drop.group),
        );
      else if (drop.id !== dragId) {
        moveToGroup(dragId, groupOf.get(drop.id));
        const i = shownIds.indexOf(drop.id);
        move(dragId, drop.before ? drop.id : (shownIds[i + 1] ?? null));
      }
    }
    endDrag();
  };

  const saveSectionName = async (name: string) => {
    const n = naming;
    if (!n || !onSections || !name) return;
    if (n.kind === 'rename') return onSections({ op: 'rename', id: n.sectionId, name });
    const id = newSectionId();
    await onSections({ op: 'add', id, name });
    if (n.sessionId) onPlace?.(n.sessionId, { pinned: false, section: id });
  };
  const moveSection = (id: string, by: -1 | 1) => void onSections?.({ op: 'move', id, by }).catch(() => {});

  const renderRow = (s: SessionSummary, index: number) => {
    const kind = displayStatus(s);
    const isActive = s.id === activeSessionId;
    // Your name for it, when you gave one; else its branch.
    const named = s.titleIsYours && !!s.title;
    const label = named ? s.title! : s.branch || s.target;
    const other = otherBranchText(s);
    const behind = behindText(s);
    const slot = statusSlot(s, kind);
    const prs = prsFor?.(s) ?? [];
    const summary = s.attention?.summary;
    // Your color for it: a bar down the row's edge (its own spot, so never read as a status), one block with its neighbours of that color.
    const color = sessionColor(layout, s);
    const colored = color ? ` wd-dash-rail-colored ${tagClass(color)}` : '';
    if (onRename && renamingId === s.id) {
      return (
        <li key={s.id} className={colored.trim() || undefined}>
          <RenameRow
            session={s}
            dot={<StatusIcon kind={kind} />}
            onDone={() => setRenamingId(null)}
            onSave={(title) => onRename(s.id, title)}
          />
        </li>
      );
    }
    const over = drop && 'id' in drop && drop.id === s.id && dragId !== s.id ? drop : null;
    return (
      <li
        key={s.id}
        draggable={canReorder || canPlace}
        className={
          (dragId === s.id ? 'wd-dash-rail-dragging' : '') +
          (over ? (over.before ? ' wd-dash-rail-drop-before' : ' wd-dash-rail-drop-after') : '') +
          colored
        }
        onDragStart={(e) => {
          setDragId(s.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', s.id);
        }}
        onDragOver={(e) => {
          if (!dragId) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const before = e.clientY < r.top + r.height / 2;
          if (!over || over.before !== before) setDrop({ id: s.id, before });
        }}
        onDragEnd={endDrag}
      >
        <button
          type="button"
          className={
            'wd-dash-rail-item' +
            (isActive ? ' wd-dash-rail-item-active' : '') +
            ((kind === 'needs_input' || !!owedBadge(s)) && !s.snoozed ? ' wd-dash-rail-item-unseen' : '')
          }
          onClick={() => onSelect(s.id)}
          onContextMenu={(e) => {
            if (!onRename && !menuFor && !onPlace) return;
            e.preventDefault();
            setMenu({ id: s.id, x: e.clientX, y: e.clientY });
          }}
          onKeyDown={(e) => {
            if (onRename && e.key === 'F2') {
              e.preventDefault();
              setRenamingId(s.id);
              return;
            }
            if (!canReorder || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
            e.preventDefault();
            const i = shownIds.indexOf(s.id);
            if (e.key === 'ArrowUp' && i > 0) move(s.id, shownIds[i - 1]);
            if (e.key === 'ArrowDown' && i < shownIds.length - 1) move(s.id, shownIds[i + 2] ?? null);
          }}
          title={
            `${s.target} · ${s.branch}${other ? ` (${other})` : ''}${s.stackedOn ? ` · stacked on ${s.stackedOn.branch}` : ''}${behind ? ` · ${behind}` : ''}${s.title ? `\n${s.title}` : ''}\n${DISPLAY_LABEL[kind]}` +
            (summary ? ` — ${summary}` : '') +
            railDetails(s, undefined, accounts) +
            (color ? `\nColor: ${RAIL_COLOR_LABEL[color]}` : '') +
            (index < 9 ? `\nAlt+${index + 1}` : '')
          }
        >
          <StatusIcon kind={kind} labelled muted={!!s.snoozed} />
          <span className="wd-dash-rail-lines">
            <span className="wd-dash-rail-line">
              <span className={'wd-dash-rail-name' + (named ? '' : ' wd-mono')}>{label}</span>
              {color && <span className="wd-visually-hidden">Color: {RAIL_COLOR_LABEL[color]}</span>}
              <span
                className={slot.cls.includes('wd-badge') ? slot.cls + ' wd-dash-rail-slot-pill' : 'wd-dash-rail-slot ' + slot.cls}
                title={slot.title}
              >
                {slot.text}
              </span>
            </span>
            {/* Every row the same two lines: the name and its time (or count), then
                its project (and branch, when you named it) and its PRs on the right.
                Where it stands is the session's header, and the row's tooltip. */}
            <span className="wd-dash-rail-line wd-dash-rail-sub">
              <span className="wd-dash-rail-summary">
                {s.target}
                {named ? ` · ${s.branch}` : ''}
              </span>
              {/* Kept once its PR merges (its menu's Keep after its PR merges): said on the row, beside the PRs it is about. */}
              {s.keepAfterMerge && (
                <Badge dashed className="wd-rail-keep" title={KEEP_TITLE}>
                  keep
                </Badge>
              )}
              <RailPrPills session={s} prs={prs} />
            </span>
          </span>
        </button>
      </li>
    );
  };

  let index = 0;
  return (
    <aside className="wd-dash-rail" role="navigation" aria-label="Sessions">
      <header className="wd-dash-rail-header">
        {anySessions && (
          <Input
            ref={searchRef}
            className="wd-dash-rail-search"
            type="search"
            placeholder="Search sessions   /"
            title="Filter this list (/). Ctrl+P jumps to any session from anywhere, a terminal included; Alt+1…9 opens the first nine rows."
            aria-label="Search sessions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('');
                e.currentTarget.blur();
              } else if (e.key === 'Enter' && visible[0]) {
                onSelect(visible[0].id);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                listRef.current?.querySelector<HTMLButtonElement>('.wd-dash-rail-item')?.focus();
              }
            }}
          />
        )}
        <StatusLegend />
        <button type="button" className="wd-dash-rail-new" onClick={onNewWorktree} title="New worktree" aria-label="New worktree">
          +
        </button>
      </header>
      {searching && visible.length === 0 && <p className="wd-dash-rail-empty">No session matches “{query.trim()}”.</p>}
      {!anySessions ? (
        <p className="wd-dash-rail-empty">No worktrees yet. Click + to create one.</p>
      ) : (
        <ul
          className="wd-dash-rail-list"
          ref={listRef}
          onDragOver={(e) => {
            // Anywhere in the list while a row is dragged (a row or a heading set where first): keep the drop allowed.
            if (dragId && drop) e.preventDefault();
          }}
          onDragLeave={(e) => {
            // Out of the list: no bar, and a release there moves nothing. Told by where the pointer is, not
            // relatedTarget, which WebKit (the macOS app) leaves null going from one row to the next.
            if (!dragId) return;
            const r = e.currentTarget.getBoundingClientRect();
            if (e.clientX <= r.left || e.clientX >= r.right || e.clientY <= r.top || e.clientY >= r.bottom) setDrop(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            applyDrop();
          }}
        >
          {naming?.kind === 'new' && (
            <li>
              <SectionNameInput initial="" placeholder="New section name" onSave={saveSectionName} onDone={() => setNaming(null)} />
            </li>
          )}
          {groups.map((g) => {
            const folded = collapsed.has(g.key);
            const rows = rowsOf(g);
            const dropHere = drop && 'group' in drop && drop.group === g.key;
            return [
              g.title !== null &&
                (naming?.kind === 'rename' && naming.sectionId === g.sectionId ? (
                  <li key={`h:${g.key}`}>
                    <SectionNameInput
                      initial={g.title}
                      placeholder="Section name"
                      onSave={saveSectionName}
                      onDone={() => setNaming(null)}
                    />
                  </li>
                ) : (
                  <li
                    key={`h:${g.key}`}
                    className={'wd-dash-rail-group' + (dropHere ? ' wd-dash-rail-group-drop' : '')}
                    onDragOver={(e) => {
                      if (!dragId || !canPlace) return;
                      e.preventDefault();
                      if (!dropHere) setDrop({ group: g.key });
                    }}
                  >
                    <button
                      type="button"
                      className="wd-dash-rail-group-toggle"
                      aria-expanded={!folded}
                      onClick={() => toggle(g.key)}
                      onContextMenu={(e) => {
                        if (!g.sectionId || !onSections) return;
                        e.preventDefault();
                        setSectionMenu({ id: g.sectionId, x: e.clientX, y: e.clientY });
                      }}
                      title={g.sectionId ? 'Fold or unfold; right-click to rename, move or remove it' : 'Fold or unfold'}
                    >
                      <span className="wd-dash-rail-group-caret" aria-hidden="true">
                        {folded ? '▸' : '▾'}
                      </span>
                      <span className="wd-dash-rail-group-name">{g.title}</span>
                      <span className="wd-dash-rail-group-count">{g.sessions.length}</span>
                    </button>
                  </li>
                )),
              ...rows.map((s) => renderRow(s, index++)),
              !folded && g.sessions.length === 0 && (
                <li key={`e:${g.key}`} className="wd-dash-rail-group-empty">
                  {g.sectionId
                    ? `Drag a session here, or right-click one → Move to “${g.title}”.`
                    : 'Drag a session here to unpin it or take it out of its section.'}
                </li>
              ),
            ];
          })}
          {hidden > 0 && (
            <li className="wd-dash-rail-overflow">
              <button
                type="button"
                className="wd-dash-rail-older"
                onClick={() => setShowOlder(true)}
                title="Sessions not entered in the last 14 days and not running"
              >
                +{hidden} older
              </button>
            </li>
          )}
          {showOlder && !searching && total.older.length > 0 && (
            <li className="wd-dash-rail-overflow">
              <button type="button" className="wd-dash-rail-older" onClick={() => setShowOlder(false)}>
                Hide older
              </button>
            </li>
          )}
        </ul>
      )}
      {menu && (
        <Menu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={(() => {
            const s = sessions.find((x) => x.id === menu.id);
            if (!s) return [];
            const rename = onRename ? [{ label: 'Rename', hint: 'F2', run: () => setRenamingId(menu.id) }] : [];
            const place = onPlace
              ? railMenuItems(s, layout, {
                  place: (x, patch) => onPlace(x.id, patch),
                  newSection: (x) => setNaming({ kind: 'new', sessionId: x.id }),
                })
              : [];
            const rest = menuFor ? menuFor(s).map((item, i) => (i === 0 ? { ...item, separated: true } : item)) : [];
            return [...rename, ...place, ...rest];
          })()}
        />
      )}
      {sectionMenu && (
        <Menu
          x={sectionMenu.x}
          y={sectionMenu.y}
          onClose={() => setSectionMenu(null)}
          items={[
            { label: 'Rename section', run: () => setNaming({ kind: 'rename', sectionId: sectionMenu.id }) },
            { label: 'Move up', run: () => moveSection(sectionMenu.id, -1) },
            { label: 'Move down', run: () => moveSection(sectionMenu.id, 1) },
            { label: 'New section…', run: () => setNaming({ kind: 'new', sessionId: null }), separated: true },
            {
              label: 'Remove section',
              hint: 'its sessions stay',
              danger: true,
              separated: true,
              run: () => void onSections?.({ op: 'remove', id: sectionMenu.id }).catch(() => {}),
            },
          ]}
        />
      )}
    </aside>
  );
}

const COLLAPSED_KEY = 'work-web:rail-collapsed';

/** Which groups you folded: this browser's, not every window's (a view preference). */
function readCollapsed(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeCollapsed(keys: Set<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...keys]));
  } catch {
    /* storage blocked: it just won't be remembered */
  }
}

/** A section's name being typed: Enter saves, Esc or leaving it cancels. */
function SectionNameInput({
  initial,
  placeholder,
  onSave,
  onDone,
}: {
  initial: string;
  placeholder: string;
  onSave: (name: string) => Promise<void> | void;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    const name = draft.trim();
    if (!name) return onDone();
    setSaving(true);
    Promise.resolve(onSave(name)).then(onDone, (err: Error) => {
      setSaving(false);
      setError(err.message);
    });
  };
  return (
    <div className="wd-dash-rail-group wd-dash-rail-group-naming">
      <Input
        compact
        className="wd-dash-rail-rename"
        autoFocus
        value={draft}
        disabled={saving}
        maxLength={MAX_SECTION_NAME}
        placeholder={placeholder}
        aria-label={placeholder}
        title={error ?? 'Enter to save, Esc to cancel'}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => !saving && onDone()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            save();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onDone();
          }
        }}
      />
      {error && <span className="wd-dash-rail-group-error">⚠ {error}</span>}
    </div>
  );
}

/** A rail row being renamed: Enter saves, Esc or leaving it cancels. */
function RenameRow({
  session,
  dot,
  onSave,
  onDone,
}: {
  session: SessionSummary;
  dot: React.ReactNode;
  onSave: (title: string) => Promise<void>;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(session.titleIsYours ? (session.title ?? '') : '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = () => {
    setSaving(true);
    setError(null);
    onSave(draft.trim()).then(onDone, (err: Error) => {
      setSaving(false);
      setError(err.message);
    });
  };
  return (
    <div className="wd-dash-rail-item wd-dash-rail-item-renaming">
      {dot}
      <span className="wd-dash-rail-lines">
        <Input
          compact
          className="wd-dash-rail-rename"
          autoFocus
          value={draft}
          disabled={saving}
          placeholder={session.title ?? 'Name this session'}
          aria-label={`Name for ${session.branch || session.target}`}
          title={error ?? 'Enter to save, Esc to cancel; empty goes back to the automatic name'}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => !saving && onDone()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              save();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onDone();
            }
          }}
        />
        <span className="wd-dash-rail-line wd-dash-rail-sub">
          <span className="wd-dash-rail-summary">{error ? `⚠ ${error}` : `${session.target} · ${session.branch}`}</span>
        </span>
      </span>
    </div>
  );
}
