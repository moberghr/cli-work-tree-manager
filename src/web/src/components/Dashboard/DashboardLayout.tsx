import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PlacePatch, RailLayout, RailViewId, SectionOp } from '../../../../core/rail/rail-layout.js';
import { renameSession, type SessionSummary } from '../../api/client.js';
import type { DashboardRoute } from '../../state/dashboard-route.js';
import type { PrLookup } from '../../state/session-display.js';
import type { Creation } from '../../state/creations.js';
import { TopNav } from './TopNav.js';
import { SessionRail } from './SessionRail.js';
import type { KnownAccounts } from '../../state/accounts.js';
import { RAIL_SPEC, ResizeDivider, useResizableSize } from '../Layout/ResizeDivider.js';
import type { MenuItem } from '../../ui/index.js';

interface Props {
  /** Served by the dev server: a DEV badge on the top bar. */
  dev?: boolean;
  route: DashboardRoute;
  /** The session rail folded away (the Reviews tab's toggle): the main slot takes the width. */
  railFolded?: boolean;
  /** Focus mode on a session page (state/focus-mode.ts): no top bar, no rail; the main slot takes the window. */
  focus?: boolean;
  sessions: SessionSummary[];
  /** Worktrees being made in the background (the rail shows each with a bar). */
  creating?: Creation[];
  /** The agent's accounts, when known (the rail's tooltips name a session's account by them). */
  accounts?: KnownAccounts;
  onSelectTab: (tab: DashboardRoute['tab']) => void;
  onSelectSession: (id: string) => void;
  onHome: () => void;
  /** Open New worktree; with a project when the rail's Project heading asked. */
  onNewWorktree: (project?: string) => void;
  /** The temporary sessions New worktree opened (ids), and how one is thrown away from the rail. */
  drafts?: string[];
  onDiscardDraft?: (id: string) => void;
  /** Badge on the Inbox tab. */
  inboxCount?: number;
  reviewsCount?: number;
  /** Open PRs per session, for the rail badges. */
  prsFor?: PrLookup;
  /** Opens / closes the Ctrl+K assistant (the top-nav button). */
  onAssistant?: () => void;
  assistantOpen?: boolean;
  /** The top bar's plan-limit and token meter. */
  usage?: React.ReactNode;
  /** The top bar's background-activity indicator. */
  activity?: React.ReactNode;
  /** The top bar's Help button: version, updates, what's new, shortcuts (HelpMenu). */
  help?: React.ReactNode;
  /** The top bar's Tasks button and panel. */
  tasks?: React.ReactNode;
  /** The rail's drag order (session ids, top first) and what a drag sets. */
  sessionOrder?: string[];
  onReorderSessions?: (order: string[]) => void;
  /** A rail row's right-click menu after Rename. */
  sessionMenu?: (s: SessionSummary) => MenuItem[];
  railLayout?: RailLayout;
  onPlaceSession?: (id: string, patch: PlacePatch) => void;
  onRailSections?: (op: SectionOp) => Promise<void>;
  onRailView?: (view: RailViewId) => void;
  onRailShownChange?: (ids: string[]) => void;
  children: ReactNode;
}

/**
 * Three-region dashboard chrome:
 *   ┌──────────────────────────────────────────────────────┐
 *   │ TopNav (brand · Inbox Sessions … · Tasks Ask ●)      │
 *   ├──────┬───────────────────────────────────────────────┤
 *   │ Rail │           main slot (children)                │
 *   │      │                                               │
 *   └──────┴───────────────────────────────────────────────┘
 *
 * Top nav + rail stay visible across every dashboard view; only the
 * main slot swaps. The rail is resizable (drag the divider; the width
 * persists in localStorage). ReviewApp (the bare `wd` deep-link view) does NOT
 * mount this — it's a different shell entirely.
 */
export function DashboardLayout({
  dev = false,
  route,
  railFolded = false,
  focus = false,
  sessions,
  creating,
  accounts,
  onSelectTab,
  onSelectSession,
  onHome,
  onNewWorktree,
  drafts,
  onDiscardDraft,
  inboxCount,
  reviewsCount,
  prsFor,
  onAssistant,
  assistantOpen,
  usage,
  activity,
  help,
  tasks,
  sessionOrder,
  onReorderSessions,
  sessionMenu,
  railLayout,
  onPlaceSession,
  onRailSections,
  onRailView,
  onRailShownChange,
  children,
}: Props) {
  // Narrow layouts (≤ 720 px, see dashboard.css) show the rail as an
  // off-canvas drawer; on wide ones this flag is inert.
  const [railOpen, setRailOpen] = useState(false);
  // Any navigation — the Inbox, Alt+I, a link, back/forward — closes it, not
  // just a click inside the drawer; so does focus mode, which hides the rail.
  useEffect(() => {
    setRailOpen(false);
  }, [route.tab, route.sessionId, route.sessionSubTab, focus]);
  useEffect(() => {
    if (!railOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRailOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [railOpen]);
  const { size: railWidth, setSize: setRailWidth } = useResizableSize(RAIL_SPEC);
  // Owns `--rail-width`; ResizeDivider writes it here during a drag.
  const bodyRef = useRef<HTMLDivElement>(null);
  return (
    // Focus mode hides the top bar and the rail by a class (dashboard.css), so both keep their state behind it.
    <div className={'wd-dash-layout' + (focus ? ' wd-dash-focus' : '')}>
      <TopNav
        dev={dev}
        active={route.tab}
        onSelect={onSelectTab}
        onHome={onHome}
        inboxCount={inboxCount}
        reviewsCount={reviewsCount}
        onToggleRail={() => setRailOpen((o) => !o)}
        railOpen={railOpen}
        onAssistant={onAssistant}
        assistantOpen={assistantOpen}
        usage={usage}
        activity={activity}
        help={help}
        tasks={tasks}
      />
      <div
        ref={bodyRef}
        className={'wd-dash-body' + (railOpen ? ' wd-dash-rail-open' : '') + (railFolded ? ' wd-dash-rail-folded' : '')}
        style={{ [RAIL_SPEC.cssVar as string]: `${railWidth}px` }}
      >
        {railOpen && <div className="wd-dash-rail-backdrop" onClick={() => setRailOpen(false)} aria-hidden />}
        <SessionRail
          sessions={sessions}
          creating={creating}
          activeSessionId={route.sessionId}
          accounts={accounts}
          onSelect={(id) => {
            setRailOpen(false);
            onSelectSession(id);
          }}
          onNewWorktree={(project) => {
            setRailOpen(false);
            onNewWorktree(project);
          }}
          drafts={drafts}
          onDiscardDraft={onDiscardDraft}
          prsFor={prsFor}
          onRename={renameSession}
          menuFor={sessionMenu}
          layout={railLayout}
          onPlace={onPlaceSession}
          onSections={onRailSections}
          onViewChange={onRailView}
          onShownChange={onRailShownChange}
          order={sessionOrder}
          onReorder={onReorderSessions}
        />
        <ResizeDivider layoutRef={bodyRef} size={railWidth} onCommit={setRailWidth} spec={RAIL_SPEC} />
        <main className="wd-dash-main">{children}</main>
      </div>
    </div>
  );
}
