import type { ReviewNotifyEvent } from '../../../core/api-types.js';
import { setKeepAfterMerge } from '../api/client.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { QuickSwitcher, useQuickSwitcher } from '../components/Dashboard/QuickSwitcher.js';
import { ShortcutsHelp } from '../components/Dashboard/ShortcutsHelp.js';
import { LeaderStrip } from '../components/Dashboard/LeaderStrip.js';
import { UpdateStrip } from '../components/Dashboard/UpdateStrip.js';
import { StatusLineAsk } from '../components/Dashboard/StatusLineAsk.js';
import { WhatsNew } from '../components/Dashboard/WhatsNew.js';
import { useUpdates } from '../hooks/use-updates.js';
import { useAccounts } from '../hooks/use-accounts.js';
import { useOutdatedAgents } from '../hooks/use-outdated-agents.js';
import { useTaskbar } from '../hooks/use-taskbar.js';
import { showFaviconBadge } from '../state/favicon-badge.js';
import { AgentsRestartCard } from '../components/Dashboard/AgentsRestartCard.js';
import { outdatedNames, outdatedText } from '../state/agent-restart-view.js';
import { desktopWire, useDesktop } from '../hooks/use-desktop.js';
import { versionMismatch } from '../../../core/updates/updates.js';
import { useMarkArchiving } from '../api/archive-pending.js';
import {
  runSessionKey,
  SESSION_ACTION_EVENT,
  SESSION_ACTIONS,
  type SessionActionDetail,
  type SessionKeyHandlers,
} from '../state/shortcuts.js';
import { useKeyboardDispatcher, useKeyCommand, useKeyCommands } from '../state/keyboard.js';
import { Toast, useToast } from '../components/Dashboard/Toast.js';
import { sessionMenuItems } from '../state/session-menu.js';
import type { SnoozeFor } from '../../../core/rail/snooze.js';
import {
  ACTION_WARNINGS,
  changeRailSections,
  fetchHostHealth,
  fetchRailLayout,
  placeSession,
  RESTORE_WARNINGS,
  saveRailView,
} from '../api/client.js';
import type { HostHealth } from '../../../core/pty/host-health.js';
import { HostHealthBanner } from '../components/Dashboard/HostHealthBanner.js';
import { EMPTY_RAIL_LAYOUT, type PlacePatch, type RailLayout, type RailViewId, type SectionOp } from '../../../core/rail/rail-layout.js';
import {
  fetchSessionOrder,
  fetchSessions,
  markSessionSeen,
  reportAssistantView,
  saveSessionOrder,
  type NotifyEvent,
  type SessionSummary,
  archiveCancelled,
  setArchived,
  snoozeSession,
  unsnoozeSession,
} from '../api/client.js';
import { notifyWanted, showNotify, showReviewNotify, usePresence } from '../hooks/use-presence.js';
import { cueForNotify } from '../state/cue-sound.js';
import { coalesce } from '../utils/coalesce.js';
import { compareInbox, needsAttention, prWantsYou, waitsOnYou, wantsYou } from '../../../core/status/attention.js';
import { InboxTab } from '../components/Dashboard/tabs/InboxTab.js';
import { TodayTab } from '../components/Dashboard/tabs/TodayTab.js';
import { CleanupTab } from '../components/Dashboard/tabs/CleanupTab.js';
import { ReposTab } from '../components/Dashboard/tabs/ReposTab.js';
import { JiraTab } from '../components/Dashboard/tabs/JiraTab.js';
import { TimeTab } from '../components/Dashboard/tabs/TimeTab.js';
import { ReviewsTab } from '../components/Dashboard/tabs/ReviewsTab.js';
import { WelcomeTab } from '../components/Dashboard/tabs/WelcomeTab.js';
import { fetchSetup } from '../api/panes.js';
import { needsSetup } from '../state/setup.js';
import { fetchProjects, fetchPrs, fetchReviews, openInEditor, openInTerminal, type PrInfo } from '../api/panes.js';
import { reviewsWaiting } from '../state/review-view.js';
import { isArchived, OLDER_GROUP, prsForSession, type PrLookup } from '../state/session-display.js';
import { groupsForView, readRailView } from '../state/rail-views.js';
import { useSse } from '../api/events.js';
import { DashboardLayout } from '../components/Dashboard/DashboardLayout.js';
import { ActivityIndicator } from '../components/Dashboard/ActivityIndicator.js';
import { UsageMeter } from '../components/Dashboard/UsageMeter.js';
import { HelpMenu } from '../components/Dashboard/HelpMenu.js';
import { Tour } from '../components/Tour/Tour.js';
import { TourBanner, TourOffer } from '../components/Tour/TourOffer.js';
import { useGuidedTour } from '../hooks/use-tour.js';
import { SessionsTab } from '../components/Dashboard/tabs/SessionsTab.js';
import { StartTab } from '../components/Dashboard/tabs/StartTab.js';
import { taskSlug } from '../components/Dashboard/tabs/TasksTab.js';
import { TasksPanel } from '../components/Dashboard/TasksPanel.js';
import { NowTodayToggle } from '../components/Dashboard/NowTodayToggle.js';
import { SessionDetail } from '../components/Dashboard/SessionDetail.js';
import { jiraPrompt, prPick } from '../state/start-prompts.js';
import { workOnPrPrompt } from '../../../core/pr/pr-ref.js';
import { ReviewQueueBar } from '../components/Dashboard/ReviewQueueBar.js';
import { AssistantPanel } from '../components/Dashboard/AssistantPanel.js';
import { TerminalDeck } from '../components/Terminal/TerminalDeck.js';
import { preloadTerminal } from '../components/Terminal/LazyPtyView.js';
import { nextInQueue, prevInQueue, queuePosition, startQueue, type ReviewQueue } from '../state/review-queue.js';
import { cycleWantsYou, waitingTab } from '../state/wants-you.js';
import { lastSession, noteSessionShown } from '../state/recent-sessions.js';
import { toggleFocusMode, useFocusMode } from '../state/focus-mode.js';
import { NewWorktreeModal } from '../components/Sidebar/NewWorktreeModal.js';
import { draftId, isDraftId, type SessionDraft } from '../state/session-drafts.js';
import { creationTitle, useCreations } from '../state/creations.js';
import { DeleteSessionModal } from '../components/Dashboard/DeleteSessionModal.js';
import { ForkSessionModal } from '../components/Dashboard/ForkSessionModal.js';
import { AddRepoDialog } from '../components/Dashboard/AddRepoDialog.js';
import { AccountDialog } from '../components/Dashboard/AccountDialog.js';
import { accountAction, switchText } from '../state/accounts.js';
import { AccountsTab } from '../components/Dashboard/tabs/AccountsTab.js';
import { SettingsTab } from '../components/Dashboard/tabs/SettingsTab.js';
import { addedRepoText, canAddRepo, withWarnings } from '../state/add-repo.js';
import { SnoozeUntilDialog } from '../components/Dashboard/SnoozeUntilDialog.js';
import { BlockedByDialog } from '../components/Dashboard/BlockedBy.js';
import {
  DEFAULT_ROUTE,
  initialHash,
  parseHash,
  saveLastRoute,
  toHash,
  type DashboardRoute,
  type DashboardTab,
  type ReviewRoute,
  type SessionSubTab,
} from '../state/dashboard-route.js';
import { readRailFolded, writeRailFolded } from '../state/review-prefs.js';
import { dashboardDialogOpen } from '../state/modal-open.js';
import { useAppearanceUpdates } from '../state/appearance.js';
import { Menu, type MenuItem } from '../ui/index.js';

const TAB_LABEL: Record<DashboardTab, string> = {
  inbox: 'Inbox',
  today: 'Today',
  cleanup: 'Clean up',
  sessions: 'Sessions',
  start: 'Start',
  issues: 'Issues',
  reviews: 'Reviews',
  time: 'Time',
  repos: 'Repos',
  accounts: 'Claude accounts',
  settings: 'Settings',
  welcome: 'Welcome',
};

/**
 * Dashboard root. Reads/writes the URL hash for routing, fetches the
 * cross-cutting sessions list once (refreshed via SSE), and renders the
 * appropriate tab or session-detail view inside `DashboardLayout`.
 *
 * This is the `dirigent web` direct-load view. `wd`'s `/diff/<hash>` opens
 * `ReviewApp` instead (the bare reviewer) — different shell entirely.
 */
const PR_REFRESH_MS = 120_000;
const PR_MIN_GAP_MS = 60_000;

/** `window.localStorage` itself can throw on access (blocked site data). */
function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * `dev`: served by the dev server (`dirigent web --dev`) — the top bar says so. `demo`: a demo world; `tour`: one dirigent web
 * started for the guided tour, and the dashboard to go back to (guided-tour.md).
 */
export function DashboardApp({
  dev = false,
  demo = false,
  tour: tourCtx,
}: { dev?: boolean; demo?: boolean; tour?: { returnTo: string } } = {}) {
  // A bare URL (`dirigent web` reopened the browser, or a PC restart) resumes
  // on the last route this browser was on; an explicit hash always wins.
  const [route, setRoute] = useState<DashboardRoute>(() => {
    const hash = initialHash(window.location.hash, safeLocalStorage());
    if (hash !== window.location.hash) window.history.replaceState(null, '', hash);
    return parseHash(hash);
  });
  useEffect(() => saveLastRoute(route, safeLocalStorage()), [route]);
  // The app's theme and the terminals' style (Settings → Theme), kept in config.json on this page: read now, in before a
  // terminal's first replay (so it is fitted once), and again when a setting is saved.
  useAppearanceUpdates();
  const [sessionRows, setSessions] = useState<SessionSummary[]>([]);
  // Archiving shows from the click (archive-pending.ts), before the server's own flag comes.
  const sessions = useMarkArchiving(sessionRows);
  // The agent's accounts, read once here and handed down: the header chip and the rail tooltip name a session's account by them.
  const accounts = useAccounts().data;
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Archived sessions come only while something on screen shows them (wantsArchived):
  // Sessions' "Show archived", the switcher, a session page for one. The list
  // says whether it holds them (`archivedLoaded`), so a link to an archived
  // session waits for them instead of saying it doesn't exist.
  const [archivedFor, setArchivedFor] = useState<ReadonlySet<string>>(new Set());
  const wantArchived = useCallback(
    (reason: string, on: boolean) =>
      setArchivedFor((cur) => {
        if (cur.has(reason) === on) return cur;
        const next = new Set(cur);
        if (on) next.add(reason);
        else next.delete(reason);
        return next;
      }),
    [],
  );
  const withArchived = archivedFor.size > 0;
  const withArchivedRef = useRef(withArchived);
  withArchivedRef.current = withArchived;
  const [archivedLoaded, setArchivedLoaded] = useState(false);
  // The list has come once: before it, an empty list says nothing (the taskbar waits for it).
  const [sessionsLoaded, setSessionsLoaded] = useState(false);
  const loadSessions = useCallback(() => {
    const asked = withArchivedRef.current;
    return fetchSessions(asked).then((data) => {
      setSessions(data);
      setArchivedLoaded(asked);
      setSessionsLoaded(true);
    });
  }, []);

  // Modal state — opened from any tab's "create worktree from this thing"
  // action. The initial values pre-fill the form for PR/Jira/Task picks.
  // New worktree is a temporary session, not a dialog: a draft in the rail and in the main pane, kept (form and all)
  // while you look at other sessions, gone when Create has made the real one or when it is discarded.
  const [drafts, setDrafts] = useState<SessionDraft[]>([]);
  const draftCount = useRef(0);
  type NewInitial = SessionDraft['initial'] | null;

  // Where the session view wants its terminal drawn (the deck follows it).
  const [termSlot, setTermSlot] = useState<HTMLDivElement | null>(null);

  // The Ctrl+K assistant. Mounted from the first open, then only hidden.
  const [assistantOpen, setAssistantOpen] = useState(false);
  // The top bar's Tasks panel (g t).
  const [tasksOpen, setTasksOpen] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);
  // The Time tab's day on screen: the assistant is told about it.
  const [timeDay, setTimeDay] = useState<string | null>(null);
  const [timeMonth, setTimeMonth] = useState<string | null>(null);
  // The Reviews tab's PR on screen: told to the Ctrl+K assistant with the view.
  const [reviewShown, setReviewShown] = useState<{ repo: string; number: number } | null>(null);
  /** The review on screen, for a notification handler set up once (it reads the latest). */
  const reviewShownRef = useRef(reviewShown);
  reviewShownRef.current = reviewShown;
  // The session rail folded on the Reviews tab (per browser): a review wants the room.
  const [reviewsRailFolded, setReviewsRailFolded] = useState(readRailFolded);
  const toggleReviewsRail = useCallback(
    () =>
      setReviewsRailFolded((f) => {
        writeRailFolded(!f);
        return !f;
      }),
    [],
  );
  const toggleAssistant = useCallback(() => {
    setAssistantMounted(true);
    setAssistantOpen((o) => !o);
  }, []);
  // The page's one key dispatcher (state/keyboard.ts); every key below and in the components registers with it.
  useKeyboardDispatcher();
  // Ask: from anywhere, a field or a dialog included (as Ctrl+K always was).
  useKeyCommand('ask', () => toggleAssistant(), { inFields: true, overModal: true });

  // Ctrl+P: the quick switcher (QuickSwitcher.tsx), from anywhere.
  const { open: switcherOpen, initial: switcherInitial, openCount: switcherCount, close: closeSwitcher } = useQuickSwitcher();

  // Session pending delete confirmation (card trash button / detail header).
  const [deleting, setDeleting] = useState<SessionSummary | null>(null);
  // Session being forked (the Fork dialog).
  const [forking, setForking] = useState<SessionSummary | null>(null);
  // Session folder a repo is being added to (Add a repo…).
  const [addingRepo, setAddingRepo] = useState<SessionSummary | null>(null);
  const [switchingAccount, setSwitchingAccount] = useState<SessionSummary | null>(null);
  // The Accounts page opens with its Add form (Claude account…'s "Add another account…", New worktree's link).
  const [addingAccount, setAddingAccount] = useState(false);
  // Session being snoozed until a time of your choosing.
  const [snoozingUntil, setSnoozingUntil] = useState<SessionSummary | null>(null);
  // Session being marked as waiting on other work.
  const [blocking, setBlocking] = useState<SessionSummary | null>(null);
  const { toast, show: showToast, hide: hideToast } = useToast();
  const tour = useGuidedTour({ demo, tour: tourCtx });
  const beginTour = useCallback(
    () => void tour.begin().catch((e: Error) => showToast({ text: e.message, kind: 'error' })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tour.begin is what changes; showToast is stable
    [tour.begin],
  );

  // What a Restore warned about (a repo not in your config any more…), from whichever button restored it.
  useEffect(() => {
    const onWarnings = (e: Event) => {
      const detail = (e as CustomEvent<{ warnings?: string[]; what?: string }>).detail;
      const warnings = detail?.warnings ?? [];
      if (warnings.length) showToast(withWarnings(detail?.what ?? 'Restored', warnings));
    };
    // Another action's, told after its view went away (Fix it myself opens its session).
    const onAction = (e: Event) => {
      const d = (e as CustomEvent<{ what?: string; warnings?: string[] }>).detail;
      if (d?.warnings?.length) showToast(withWarnings(d.what ?? 'Done', d.warnings));
    };
    window.addEventListener(RESTORE_WARNINGS, onWarnings);
    window.addEventListener(ACTION_WARNINGS, onAction);
    return () => {
      window.removeEventListener(RESTORE_WARNINGS, onWarnings);
      window.removeEventListener(ACTION_WARNINGS, onAction);
    };
  }, [showToast]);
  // `?`: every shortcut. And the menu a key opened (z: snooze), where the header is.
  const [helpOpen, setHelpOpen] = useState(false);
  // Updates and release notes: the strip, the Activity panel's line, What's new —
  // which opens by itself once after an upgrade (on its version), and then counts as seen.
  const upd = useUpdates();
  // Sessions whose Claude still runs a version from before Claude Code updated: restart them (agent-restart.ts).
  const outdatedAgents = useOutdatedAgents();
  // Inside the desktop app, its version and update come from the app itself (use-desktop.ts).
  const desk = useDesktop();
  const updates = desk ? desktopWire(upd.updates, desk.update) : upd.updates;
  const checkUpdates = desk ? () => desk.ask('check') : upd.check;
  const restartToUpdate = desk ? async () => desk.ask('restart') : upd.restart;
  const [whatsNew, setWhatsNew] = useState<{ focus: string | null } | null>(null);
  const shownWhatsNew = useRef<string | null>(null);
  useEffect(() => {
    const v = upd.updates?.whatsNew;
    if (!v || shownWhatsNew.current === v) return;
    shownWhatsNew.current = v;
    setWhatsNew({ focus: v });
  }, [upd.updates?.whatsNew]);
  const closeWhatsNew = () => {
    if (upd.updates?.whatsNew) upd.seen(upd.updates.whatsNew);
    setWhatsNew(null);
  };
  const [keyMenu, setKeyMenu] = useState<{ items: MenuItem[]; x: number; y: number } | null>(null);
  // Claude account… on a session (a menu, the header, ⇧C): the dialog, or why not (state/accounts.ts).
  const openAccount = useCallback(
    (x: SessionSummary) => {
      const a = accountAction(x);
      if (a.kind === 'open') setSwitchingAccount(x);
      else showToast({ text: a.text, kind: 'error' });
    },
    [showToast],
  );
  // What a rail row's menu does — the same for the keys on the open session.
  const menuActions = useMemo(
    () => ({
      setArchived: (x: SessionSummary, archived: boolean) =>
        void setArchived(x.id, archived, undefined, { name: x.title ?? x.branch }).then(
          // A Restore with warnings is toasted by the RESTORE_WARNINGS listener (for every Restore button).
          (r) => !r.warnings?.length && showToast({ text: `${archived ? 'Archived' : 'Restored'} ${x.title ?? x.branch}` }),
          (err: Error) => !archiveCancelled(err) && showToast({ text: err.message, kind: 'error' }),
        ),
      setKeep: (x: SessionSummary, keep: boolean) =>
        void setKeepAfterMerge(x.id, keep).then(
          () =>
            showToast({
              text: keep ? `${x.title ?? x.branch} stays after its PR merges` : `${x.title ?? x.branch} is archived once its PR merges`,
            }),
          (err: Error) => showToast({ text: err.message, kind: 'error' }),
        ),
      openTerminal: (x: SessionSummary) =>
        void openInTerminal(x.id).catch((err: Error) => showToast({ text: `Couldn't open a terminal: ${err.message}`, kind: 'error' })),
      openEditor: (x: SessionSummary) =>
        void openInEditor(x.id).catch((err: Error) => showToast({ text: `Couldn't open the editor: ${err.message}`, kind: 'error' })),
      copyBranch: (x: SessionSummary) =>
        void navigator.clipboard.writeText(x.branch).then(
          () => showToast({ text: `Copied ${x.branch}` }),
          () => showToast({ text: "Couldn't copy to the clipboard", kind: 'error' }),
        ),
      remove: (x: SessionSummary) => setDeleting(x),
      fork: (x: SessionSummary) => setForking(x),
      addRepo: (x: SessionSummary) =>
        canAddRepo(x)
          ? setAddingRepo(x)
          : showToast({ text: 'A repo can be added only to a session folder (a group’s, or one made with sessionFolders)', kind: 'error' }),
      account: (x: SessionSummary) => openAccount(x),
      snooze: (x: SessionSummary, choice: SnoozeFor) =>
        void snoozeSession(x, choice).then(
          () => showToast({ text: `Snoozed ${x.title ?? x.branch}` }),
          (err: Error) => showToast({ text: err.message, kind: 'error' }),
        ),
      unsnooze: (x: SessionSummary) => void unsnoozeSession(x.id).catch((err: Error) => showToast({ text: err.message, kind: 'error' })),
      snoozeUntil: (x: SessionSummary) => setSnoozingUntil(x),
      blockBy: (x: SessionSummary) => setBlocking(x),
    }),
    [showToast, openAccount],
  );
  // A rail row's right-click menu (after Rename): the header's and table's buttons, on the row.
  const sessionMenu = useCallback((s: SessionSummary) => sessionMenuItems(s, menuActions), [menuActions]);

  // Sync route ↔ URL hash. Listen to back/forward; push when we navigate.
  useEffect(() => {
    const onHashChange = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((next: DashboardRoute) => {
    const targetHash = toHash(next);
    if (window.location.hash === targetHash) return;
    window.location.hash = targetHash;
    // hashchange listener will pick this up and call setRoute; setting
    // state here too keeps the UI immediate.
    setRoute(next);
  }, []);

  // Fetch + auto-refresh sessions. SSE bumps `refreshKey` on activity; the
  // refetch is coalesced (see utils/coalesce.ts) so a burst of events — one
  // every 250 ms while any Claude writes — costs one fetch, not one each.
  const refetch = useMemo(
    () =>
      coalesce(
        () =>
          loadSessions().then(
            () => setError(null), // a later success clears an earlier failure
            (err: Error) => setError(err.message),
          ),
        400,
      ),
    [loadSessions],
  );
  useEffect(() => () => refetch.cancel(), [refetch]);
  const firstLoad = useRef(true);
  useEffect(() => {
    if (firstLoad.current) {
      // The first load is immediate.
      firstLoad.current = false;
      loadSessions().catch((err: Error) => setError(err.message));
      // The terminal's code (xterm) is loaded apart: fetch it once the list is up.
      setTimeout(preloadTerminal, 0);
      return;
    }
    refetch.trigger();
  }, [refreshKey, refetch, loadSessions]);

  // Notification discipline: tell the server what this tab shows, and turn
  // its `notify` events into click-to-jump browser notifications.
  usePresence(isDraftId(route.sessionId) ? null : route.sessionId);
  const notifyTarget = useRef({ sessionId: route.sessionId, open: (_id: string, _sub: SessionSubTab) => {} });
  // The Reviews tab's number: reviews ready that you haven't submitted. Read at load, on a reconnect and when one changes.
  const [reviewsCount, setReviewsCount] = useState(0);
  const loadReviewsCount = useCallback(() => {
    void fetchReviews().then(
      (w) => setReviewsCount(reviewsWaiting(w.reviews)),
      () => {},
    );
  }, []);
  useEffect(loadReviewsCount, [loadReviewsCount]);
  useSse('/events', {
    // (Re)connected: whatever changed while the stream was down (dirigent web
    // restarting, the laptop asleep) was never sent — fetch it now.
    // Changes may have been missed while not connected — on a reconnect, and
    // between the first load and this first connect: fetch again (coalesced).
    onOpen: () => {
      setRefreshKey((n) => n + 1);
      loadReviewsCount();
    },
    events: {
      'reviews-changed': loadReviewsCount,
      'session-order-changed': () => void fetchSessionOrder().then(setSessionOrder, () => {}),
      'rail-changed': () => void fetchRailLayout().then(setRailLayout, () => {}),
      'host-health': (data) => setHostHealth(data as HostHealth),
      'sessions-changed': () => setRefreshKey((n) => n + 1),
      'comments-changed': () => setRefreshKey((n) => n + 1),
      'review-notify': (data) =>
        showReviewNotify(data as ReviewNotifyEvent, reviewShownRef.current, (repo, number) =>
          navigate({ tab: 'reviews', sessionId: null, sessionSubTab: 'term', review: { repo, number, mode: 'overview', at: 0 } }),
        ),
      notify: (data) => {
        const ev = data as NotifyEvent;
        showNotify(ev, notifyTarget.current.sessionId, (id, kind) =>
          // Its terminal, as every way into a session (a finished turn too: where you pick it up); its Review tab
          // when it is its review that finished, its Plan tab when it is a plan that came in for your review.
          notifyTarget.current.open(id, kind === 'review' ? 'review' : kind === 'plan' ? 'plan' : 'term'),
        );
        // The cue's sound, when it is on: on the same news, whether or not this browser may show notifications.
        if (notifyWanted(ev, notifyTarget.current.sessionId)) cueForNotify(ev);
      },
    },
  });

  // Open PRs for the rail/table/header badges. Background only — nothing
  // waits on it: every 120 s, plus on session changes at most once a minute
  // (a ship / new branch should show its PR without a reload).
  const [prs, setPrs] = useState<PrInfo[]>([]);
  // Start shows the same list: whether one came yet, and why not (gh missing, an error).
  const [prsLoaded, setPrsLoaded] = useState(false);
  const [prsNote, setPrsNote] = useState<string | null>(null);
  const [prsFetchedAt, setPrsFetchedAt] = useState(0);
  const takePrs = useCallback((r: Awaited<ReturnType<typeof fetchPrs>>) => {
    setPrs(r.prs ?? []);
    setPrsLoaded(true);
    setPrsNote(
      r.available === false
        ? 'Couldn’t list pull requests: is your git host’s CLI installed and signed in? (Welcome checks it.)'
        : (r.error ?? null),
    );
  }, []);
  const prsFailed = useCallback((err: Error) => {
    setPrsLoaded(true);
    setPrsNote(err.message);
  }, []);
  // The configured groups' repos, so a group session claims only its own repos' PRs.
  const [groupMembers, setGroupMembers] = useState<Map<string, string[]>>(() => new Map());
  useEffect(() => {
    void fetchProjects().then(
      (p) => setGroupMembers(new Map(p.groups.map((g) => [g.name, g.members ?? []]))),
      () => {},
    );
  }, []);
  const membersOf = useCallback((group: string) => groupMembers.get(group), [groupMembers]);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      setPrsFetchedAt(Date.now());
      fetchPrs().then(
        (r) => {
          if (!cancelled) takePrs(r);
        },
        (err: Error) => {
          if (!cancelled) prsFailed(err); // badges just stay empty
        },
      );
    };
    load();
    const timer = setInterval(load, PR_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [takePrs, prsFailed]);
  useEffect(() => {
    if (refreshKey === 0 || Date.now() - prsFetchedAt < PR_MIN_GAP_MS) return;
    setPrsFetchedAt(Date.now());
    fetchPrs().then(takePrs, prsFailed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  const prsFor: PrLookup = useCallback((s) => prsForSession(s, prs, membersOf), [prs, membersOf]);

  // -- Navigation handlers --------------------------------------------------
  const goTab = useCallback(
    (tab: DashboardTab) => {
      navigate({ tab, sessionId: null, sessionSubTab: 'term' });
    },
    [navigate],
  );
  // The Accounts page with its Add form showing.
  const openAddAccount = useCallback(() => {
    setAddingAccount(true);
    goTab('accounts');
  }, [goTab]);
  // First run: nothing set up, or no repo and no session yet — open on
  // Welcome (once, at load; a link to a session wins).
  const routeAtLoad = useRef(route);
  useEffect(() => {
    if (routeAtLoad.current.sessionId) return;
    void fetchSetup()
      .then((s) => {
        if (needsSetup(s)) goTab('welcome');
      })
      .catch(() => {});
  }, [goTab]);
  // The one session whose diff should open on "Last turn" (set when it is
  // opened to review finished work: the queue, or its inbox row).
  const [lastTurnFor, setLastTurnFor] = useState<string | null>(null);
  const openSession = useCallback(
    (sessionId: string, sub: SessionSubTab = 'term', opts: { lastTurn?: boolean } = {}) => {
      setLastTurnFor(opts.lastTurn ? sessionId : null);
      // Preserve the current tab as the breadcrumb target.
      navigate({
        tab: route.tab,
        sessionId,
        sessionSubTab: sub,
      });
    },
    [navigate, route.tab],
  );

  // Worktrees made in the background: a draft's Create hands the request over and the draft is over (the rail shows
  // each creation with a bar). Done: you are taken to its terminal when still where you were when you pressed Create —
  // not pulled out of what you moved on to; there, a toast says it is ready.
  const creationStart = useRef(new Map<string, string>());
  const { creations, start: startCreation } = useCreations({
    onDone: (c, res) => {
      const was = creationStart.current.get(c.opId);
      creationStart.current.delete(c.opId);
      const here = `${routeRef.current.tab}/${routeRef.current.sessionId ?? ''}`;
      const name = creationTitle(c);
      if (res.startError) showToast({ text: `Created ${name}, but Claude didn't start: ${res.startError}`, kind: 'error' });
      else if (res.warnings?.length) showToast(withWarnings('Created', res.warnings));
      else if (was !== here) showToast({ text: `Created ${name}: it is in the rail.` });
      if (was === here || res.startError) openSession(res.sessionId, 'term');
    },
    onFail: (c, message) => {
      creationStart.current.delete(c.opId);
      showToast({ text: `Couldn't create ${creationTitle(c)}: ${message}`, kind: 'error' });
    },
  });

  // The rail's drag order: shared by every window (state.db), applied at once here.
  const [sessionOrder, setSessionOrder] = useState<string[]>([]);
  useEffect(() => {
    void fetchSessionOrder().then(setSessionOrder, () => {});
  }, []);
  const reorderSessions = useCallback((order: string[]) => {
    setSessionOrder(order);
    void saveSessionOrder(order).catch(() => void fetchSessionOrder().then(setSessionOrder, () => {}));
  }, []);

  // The rail's rows as it shows them, for Alt+J/K.
  const railShownRef = useRef<string[]>([]);
  const onRailShownChange = useCallback((ids: string[]) => {
    railShownRef.current = ids;
  }, []);

  // How the PTY host is doing (host-health.ts): a warning when it's slow or not answering.
  const [hostHealth, setHostHealth] = useState<HostHealth | null>(null);
  useEffect(() => {
    void fetchHostHealth().then(setHostHealth, () => {});
  }, []);

  // The rail's pins and sections: every window's (state.db), applied as the server answers.
  const [railLayout, setRailLayout] = useState<RailLayout>(EMPTY_RAIL_LAYOUT);
  useEffect(() => {
    void fetchRailLayout().then(setRailLayout, () => {});
  }, []);
  const placeInRail = useCallback(
    (id: string, patch: PlacePatch) =>
      void placeSession(id, patch).then(setRailLayout, (err: Error) => showToast({ text: err.message, kind: 'error' })),
    [showToast],
  );
  // The view picked in the rail: kept on the server, since the browser's storage is lost with dirigent web's next address.
  const rememberRailView = useCallback(
    (view: RailViewId) => void saveRailView(view).then(setRailLayout, (err: Error) => showToast({ text: err.message, kind: 'error' })),
    [showToast],
  );
  const changeSections = useCallback(
    (op: SectionOp) =>
      changeRailSections(op).then(setRailLayout, (err: Error) => {
        showToast({ text: err.message, kind: 'error' });
        throw err;
      }),
    [showToast],
  );

  // Moving to another session (the rail, a notification) opens it on its terminal, not on the tab you were on. Alt+I
  // opens where the thing that waits is (`waitingTab`, as the Inbox row), Alt+O the tab you left it on.
  const hopTo = useCallback((sessionId: string) => openSession(sessionId, 'term'), [openSession]);
  // Alt+J/K walk the sessions with the keyboard: they keep the tab you are on (comparing diffs stays on the diff).
  const walkTo = useCallback(
    (sessionId: string) => openSession(sessionId, route.sessionId ? route.sessionSubTab : 'term'),
    [openSession, route.sessionId, route.sessionSubTab],
  );

  // Review queue ("Review all" on the inbox): finished sessions one by one.
  const [reviewQueue, setReviewQueue] = useState<ReviewQueue | null>(null);
  const startReview = useCallback(() => {
    const q = startQueue(sessions);
    if (!q) return;
    setReviewQueue(q);
    openSession(q.ids[0], 'diff', { lastTurn: true });
  }, [sessions, openSession]);
  const reviewNext = useCallback(() => {
    if (!reviewQueue) return;
    const next = nextInQueue(reviewQueue, route.sessionId, sessions);
    if (next) {
      openSession(next, 'diff', { lastTurn: true });
    } else {
      setReviewQueue(null);
      navigate({ ...DEFAULT_ROUTE, tab: 'inbox' });
    }
  }, [reviewQueue, route.sessionId, sessions, openSession, navigate]);
  const reviewNextRef = useRef(reviewNext);
  reviewNextRef.current = reviewNext;
  // The sessions that wanted you at the last Alt+I / Alt+Shift+I, in Inbox order (cycleWantsYou).
  const wantsYouOrder = useRef<string[]>([]);
  // What Alt+O goes back to: this window's sessions, newest first (recent-sessions.ts).
  useEffect(() => noteSessionShown(route.sessionId, route.sessionSubTab), [route.sessionId, route.sessionSubTab]);
  notifyTarget.current = { sessionId: route.sessionId, open: openSession };
  const setSubTab = useCallback(
    (sub: SessionSubTab) => {
      if (!route.sessionId) return;
      navigate({ ...route, sessionSubTab: sub });
    },
    [navigate, route],
  );
  const backFromSession = useCallback(() => {
    navigate({ tab: route.tab, sessionId: null, sessionSubTab: 'term' });
  }, [navigate, route.tab]);
  const goHome = useCallback(() => goTab('sessions'), [goTab]);
  // Sessions' two views: Now (the table) and Today (the digest).
  const sessionsView = useCallback((v: 'now' | 'today') => goTab(v === 'now' ? 'sessions' : 'today'), [goTab]);

  // Modal helpers — each tab passes its onPick handler that calls one of
  // these to open the modal with a sensible prefill.
  const routeRef = useRef(route);
  routeRef.current = route;
  const openNew = useCallback(
    (initial: NewInitial = null) => {
      const id = draftId(++draftCount.current);
      setDrafts((cur) => [...cur, { id, ...(initial ? { initial } : {}) }]);
      navigate({ tab: routeRef.current.tab, sessionId: id, sessionSubTab: 'term' });
    },
    [navigate],
  );
  // A draft is over: created (the real session replaces it) or discarded. Leaves the page only if it was on it.
  const endDraft = useCallback(
    (id: string, then?: () => void) => {
      setDrafts((cur) => cur.filter((d) => d.id !== id));
      if (routeRef.current.sessionId === id) {
        if (then) then();
        else navigate({ tab: routeRef.current.tab, sessionId: null, sessionSubTab: 'term' });
      }
    },
    [navigate],
  );

  const onSessionDeleted = useCallback(
    (id: string) => {
      setDeleting(null);
      // Drop it locally right away; the SSE-driven refetch confirms.
      setSessions((prev) => prev.filter((s) => s.id !== id));
      setRefreshKey((n) => n + 1);
      if (route.sessionId === id) {
        navigate({ tab: route.tab, sessionId: null, sessionSubTab: 'term' });
      }
    },
    [navigate, route.sessionId, route.tab],
  );

  const modalOpen = dashboardDialogOpen({
    newOpen: false /* New worktree is a page now, not a dialog */,
    deleting,
    forking,
    addingRepo,
    switchingAccount,
    snoozingUntil,
    blocking,
  });

  // The dashboard's keys (core/settings/keymap.ts → state/keyboard.ts): navigation, Go to, the open session's.
  // None while one of the dashboard's own dialogs is up (the dispatcher already stops them over any dialog or menu).
  const navKeys = useMemo(() => {
    const go = (t: DashboardTab) => () => goTab(t);
    const walk = (delta: 1 | -1) => () => {
      // Down/up through the rail, in the order it shows them (the rail reports its rows: headings folded or not,
      // Older among them); before it has, the same grouping it starts with, in the view it is on (Mine or State:
      // groupsForView). (Walking all sessions by recency jumped to rows the rail doesn't show.)
      const byId = new Map(sessions.map((s) => [s.id, s]));
      const shown = railShownRef.current.map((id) => byId.get(id)).filter((s): s is SessionSummary => !!s);
      const sorted = shown.length
        ? shown
        : groupsForView(readRailView(), sessions, { order: sessionOrder, layout: railLayout, activeId: route.sessionId })
            .groups.filter((g) => g.key !== OLDER_GROUP) // folded at first
            .flatMap((g) => g.sessions);
      if (sorted.length === 0) return false;
      const currentIdx = route.sessionId ? sorted.findIndex((s) => s.id === route.sessionId) : -1;
      const next = sorted[Math.max(0, Math.min(sorted.length - 1, currentIdx + delta))];
      if (!next) return false;
      walkTo(next.id);
    };
    // The next (previous) session that wants you, in Inbox order, round and round (cycleWantsYou), opened where what
    // waits is, as its Inbox row opens it (waitingTab); in the review queue, the next (previous) in the queue.
    const wantsYouStep = (dir: 1 | -1) => () => {
      if (reviewQueue && queuePosition(reviewQueue, route.sessionId) !== null) {
        if (dir === 1) return void reviewNextRef.current();
        const prev = prevInQueue(reviewQueue, route.sessionId, sessions);
        if (!prev) return false;
        return void openSession(prev, 'diff', { lastTurn: true });
      }
      const queue = sessions.filter((s) => !isArchived(s) && wantsYou(s)).sort(compareInbox);
      const ids = queue.map((s) => s.id);
      const id = cycleWantsYou(ids, route.sessionId, dir, wantsYouOrder.current);
      wantsYouOrder.current = ids;
      const next = queue.find((s) => s.id === id);
      if (!next) return false;
      const { sub, lastTurn } = waitingTab(next);
      openSession(next.id, sub, { lastTurn });
    };
    const handlers: Record<string, () => boolean | void> = {
      'help.shortcuts': () => setHelpOpen((o) => !o),
      'nav.new-worktree': () => openNew(null),
      'nav.next': walk(1),
      'nav.prev': walk(-1),
      'nav.next-wants-you': wantsYouStep(1),
      'nav.prev-wants-you': wantsYouStep(-1),
      // Back to the session you were on before this one, on the tab you left it on; again, and you're back.
      'nav.last-session': () => {
        const live = new Set(sessions.filter((s) => !isArchived(s)).map((s) => s.id));
        const back = lastSession(route.sessionId, (id) => live.has(id));
        // Nothing to go back to: the key is still ours (Alt+O in a terminal is ESC O, which starts a function key).
        if (back) openSession(back.id, back.sub);
      },
      'go.inbox': go('inbox'),
      'go.sessions': go('sessions'),
      'go.today': go('today'),
      'go.start': go('start'),
      'go.issues': go('issues'),
      'go.time': go('time'),
      'go.reviews': go('reviews'),
      'go.repos': go('repos'),
      'go.accounts': go('accounts'),
      'go.settings': go('settings'),
      'go.cleanup': go('cleanup'),
      'tasks.toggle': () => setTasksOpen((o) => !o),
    };
    // The open session's actions (state/shortcuts.ts): what the header's buttons and its row's menu do.
    const s = route.sessionId ? sessions.find((x) => x.id === route.sessionId) : undefined;
    if (s) {
      const near = () => {
        const r = document.querySelector('.wd-session-more')?.getBoundingClientRect();
        return r ? { x: r.right, y: r.bottom + 4 } : { x: window.innerWidth - 16, y: 64 };
      };
      const sessionHandlers: SessionKeyHandlers = {
        tab: setSubTab,
        setArchived: (archived) => menuActions.setArchived(s, archived),
        toggleKeep: () => menuActions.setKeep(s, !s.keepAfterMerge),
        snoozeMenu: () => {
          const items = sessionMenu(s).filter((i) => /^(Snooze|Unsnooze)/.test(i.label));
          setKeyMenu({ items: items.map((i) => ({ ...i, separated: false })), ...near() });
        },
        blockBy: () => menuActions.blockBy(s),
        openEditor: () => menuActions.openEditor(s),
        copyBranch: () => menuActions.copyBranch(s),
        fork: () => menuActions.fork(s),
        addRepo: () => menuActions.addRepo(s),
        account: () => openAccount(s),
        remove: () => menuActions.remove(s),
        header: (a) =>
          window.dispatchEvent(new CustomEvent<SessionActionDetail>(SESSION_ACTION_EVENT, { detail: { id: s.id, action: a } })),
      };
      // Its tabs' keys are SessionDetail's: it knows which tabs show.
      for (const action of SESSION_ACTIONS.filter((a) => !a.startsWith('tab-')))
        handlers[`session.${action}`] = () => runSessionKey(action, { archived: isArchived(s) }, sessionHandlers);
    }
    // Only a session page takes focus mode (its header's corner button and ⋯ do the same).
    if (route.sessionId) handlers['session.focus'] = toggleFocusMode;
    return handlers;
  }, [
    goTab,
    openSession,
    walkTo,
    route.sessionId,
    sessions,
    sessionOrder,
    railLayout,
    reviewQueue,
    openNew,
    setSubTab,
    menuActions,
    sessionMenu,
    openAccount,
  ]);
  useKeyCommands(navKeys, { enabled: !modalOpen });

  // Archived sessions while they're wanted (see wantArchived): the switcher lists
  // them last; a session page for one that isn't live needs its row. A change in
  // what's wanted fetches the list again at once.
  useEffect(() => wantArchived('switcher', switcherOpen), [switcherOpen, wantArchived]);
  // The palette's commands: the open session's only with one open, an archived one's only what it still does.
  const switcherSession = route.sessionId ? sessions.find((x) => x.id === route.sessionId) : undefined;
  const switcherArchived = switcherSession ? isArchived(switcherSession) : null;
  const switcherCurrent = useMemo(() => (switcherArchived === null ? null : { archived: switcherArchived }), [switcherArchived]);
  const routedOff = !!route.sessionId && !isDraftId(route.sessionId) && !sessions.some((s) => s.id === route.sessionId && !isArchived(s));
  useEffect(() => wantArchived('session-page', routedOff), [routedOff, wantArchived]);
  const firstWant = useRef(true);
  useEffect(() => {
    if (firstWant.current) {
      firstWant.current = false;
      return;
    }
    loadSessions().catch((err: Error) => setError(err.message));
  }, [withArchived, loadSessions]);

  // Current session (if route points at one).
  const activeSession = route.sessionId ? (sessions.find((s) => s.id === route.sessionId) ?? null) : null;
  // Focus mode: a session page alone, no top bar or rail (focus-mode.ts); every other page ignores it.
  const focusOn = useFocusMode() && !!route.sessionId;

  // Tell the assistant what is on screen while it is open (its prompt hook
  // adds this to every message), whenever the view changes.
  const assistantSeeing = activeSession
    ? `${activeSession.target} · ${activeSession.branch} (${route.sessionSubTab})`
    : `the ${TAB_LABEL[route.tab]} tab`;
  useEffect(() => {
    if (!assistantOpen) return;
    const view = route.sessionId
      ? { tab: 'session', sub: route.sessionSubTab, sessionId: route.sessionId }
      : {
          tab: route.tab,
          ...(route.tab === 'time' && timeMonth ? { month: timeMonth } : route.tab === 'time' && timeDay ? { day: timeDay } : {}),
          ...(route.tab === 'reviews' && reviewShown ? { review: reviewShown } : {}),
        };
    void reportAssistantView(view).catch(() => {});
  }, [assistantOpen, route.tab, route.sessionId, route.sessionSubTab, timeDay, timeMonth, reviewShown]);

  // Opening a session that wanted you counts as having seen it — once per
  // unseen episode (keyed by when it entered that state), and only while
  // you can see it: a minimised or unfocused window left on a session used
  // to clear every "Done" that landed there.
  const looking = useLooking();
  // Its PR's stage counts too: ready to merge, a conflict or failing checks
  // brought it back, and looking at it sends it out again until the stage changes.
  const doneUnseen = !!activeSession && needsAttention(activeSession.attention) && activeSession.attention!.state === 'idle';
  const stageUnseen = !!activeSession && prWantsYou(activeSession);
  const seenKey =
    activeSession && (doneUnseen || stageUnseen)
      ? `${activeSession.id}@${doneUnseen ? activeSession.attention!.since : ''}@${stageUnseen ? activeSession.prStage!.key : ''}`
      : null;
  const seenStage = stageUnseen ? (activeSession?.prStage ?? null) : null;
  useEffect(() => {
    if (!seenKey || !looking) return;
    void markSessionSeen(seenKey.slice(0, seenKey.indexOf('@')), seenStage).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seenKey carries the stage's key: once per stage, not per row refresh
  }, [seenKey, looking]);

  // Unread count in the browser tab, so a pinned tab shows it at a glance: in its title, and on its icon in the cue.
  const inboxCount = useMemo(() => sessions.filter((s) => !isArchived(s) && wantsYou(s)).length, [sessions]);
  useEffect(() => {
    document.title = inboxCount > 0 ? `(${inboxCount}) Dirigent` : 'Dirigent';
    showFaviconBadge(inboxCount);
  }, [inboxCount]);
  // In the desktop app, the same count on its taskbar / Dock icon, and a flash when a session newly waits on you.
  // Sorted: the set, not the rail's order, says whether it changed.
  const needingYouKey = useMemo(
    () =>
      sessions
        .filter((s) => !isArchived(s) && waitsOnYou(s))
        .map((s) => s.id)
        .sort()
        .join(','),
    [sessions],
  );
  const needingYou = useMemo(() => new Set(needingYouKey ? needingYouKey.split(',') : []), [needingYouKey]);
  // Which sessions still run the old Claude Code, by name (the card and the version menu list them).
  const agentNames = useMemo(() => outdatedNames(outdatedAgents.agents, sessions), [outdatedAgents.agents, sessions]);
  // A demo world's Inbox is not yours: the app's taskbar badge keeps your real count.
  const taskbar = useTaskbar(inboxCount, needingYou, { ready: sessionsLoaded, ...(demo ? { inApp: false } : {}) });

  // -- Render --------------------------------------------------------------
  let body: React.ReactNode;
  if (error && sessions.length === 0) {
    body = <div className="wd-tab-error">{error}</div>;
  } else if (isDraftId(route.sessionId) && drafts.some((d) => d.id === route.sessionId)) {
    body = null; // the draft's own form, below: it stays mounted while hidden
  } else if (activeSession) {
    const position = reviewQueue ? queuePosition(reviewQueue, activeSession.id) : null;
    body = (
      <>
        {reviewQueue && position !== null && (
          <ReviewQueueBar position={position} total={reviewQueue.ids.length} onNext={reviewNext} onStop={() => setReviewQueue(null)} />
        )}
        <SessionDetail
          accounts={accounts}
          startOnLastTurn={lastTurnFor === activeSession.id}
          onTermSlot={setTermSlot}
          onOpenSession={(id) => openSession(id)}
          session={activeSession}
          subTab={route.sessionSubTab}
          onSelectSubTab={setSubTab}
          onDelete={() => setDeleting(activeSession)}
          onAddRepo={() => menuActions.addRepo(activeSession)}
          onAccount={menuActions.account ? () => menuActions.account!(activeSession) : undefined}
          onKeep={(keep) => menuActions.setKeep(activeSession, keep)}
          prs={prsFor(activeSession)}
          onShipped={backFromSession}
        />
      </>
    );
  } else if (route.sessionId && !archivedLoaded) {
    // Not a live session: maybe an archived one, which is being fetched.
    body = <div className="wd-tab-empty">Loading…</div>;
  } else if (route.sessionId) {
    // Routed to a session that doesn't exist (yet?). Show a placeholder
    // rather than dropping the user back to Sessions.
    body = (
      <div className="wd-tab-empty">
        Session not found. It may have been removed.
        <br />
        <button type="button" className="wd-btn-secondary" onClick={backFromSession}>
          Back to {TAB_LABEL[route.tab]}
        </button>
      </div>
    );
  } else {
    switch (route.tab) {
      case 'inbox':
        body = <InboxTab sessions={sessions} onOpenSession={openSession} onReviewAll={startReview} layout={railLayout} />;
        break;
      case 'today':
        body = <TodayTab onOpenSession={openSession} viewToggle={<NowTodayToggle value="today" onChange={sessionsView} />} />;
        break;
      case 'cleanup':
        body = <CleanupTab onOpenSession={(id) => openSession(id)} />;
        break;
      case 'sessions':
        body = (
          <SessionsTab
            sessions={sessions}
            onShowArchived={(on) => wantArchived('sessions-table', on)}
            archivedLoaded={archivedLoaded}
            onOpenSession={openSession}
            onNewWorktree={() => openNew(null)}
            onDeleteSession={setDeleting}
            onCleanUp={() => goTab('cleanup')}
            menuFor={sessionMenu}
            layout={railLayout}
            viewToggle={<NowTodayToggle value="now" onChange={sessionsView} />}
          />
        );
        break;
      case 'start':
        body = (
          <StartTab
            sessions={sessions}
            prs={prsLoaded ? prs : null}
            prsNote={prsNote}
            membersOf={membersOf}
            onNewWorktree={() => openNew(null)}
            onPickPr={(pr) => openNew(prPick(pr))}
            onWorkOnPr={(pr) => openNew({ target: pr.repoAlias, branch: pr.branch, prompt: workOnPrPrompt(pr) })}
            onOpenSession={(id) => openSession(id)}
            onManageRepos={() => goTab('repos')}
          />
        );
        break;
      case 'issues':
        body = (
          <JiraTab
            sessions={sessions}
            onPickIssue={(issue) =>
              openNew({
                // Where your issue rules start it (Settings → Issues), when they say.
                ...(issue.startsIn ? { target: issue.startsIn } : {}),
                branch: `feat/${issue.key}`,
                issueKey: issue.key,
                prompt: jiraPrompt(issue),
              })
            }
            onOpenSession={(id) => openSession(id)}
          />
        );
        break;
      case 'reviews':
        body = (
          <ReviewsTab
            route={route.review ?? null}
            onRoute={(review: ReviewRoute | null) =>
              navigate({ tab: 'reviews', sessionId: null, sessionSubTab: 'term', ...(review ? { review } : {}) })
            }
            railFolded={reviewsRailFolded}
            onToggleRail={toggleReviewsRail}
            onShown={setReviewShown}
            onAsk={() => {
              setAssistantMounted(true);
              setAssistantOpen(true);
            }}
            // Fix it myself: the session with the comments, on its terminal.
            onOpenSession={hopTo}
            sessionName={(id) => {
              const s = sessions.find((x) => x.id === id);
              return s ? (s.titleIsYours && s.title ? s.title : `${s.target} · ${s.branch}`) : null;
            }}
          />
        );
        break;
      case 'time':
        body = (
          <TimeTab
            onOpenSession={(id) => openSession(id)}
            onDayChange={setTimeDay}
            onMonthChange={setTimeMonth}
            onAsk={() => {
              setAssistantMounted(true);
              setAssistantOpen(true);
            }}
          />
        );
        break;
      case 'repos':
        body = <ReposTab onBack={() => goTab('start')} settingsFor={route.repo} />;
        break;
      case 'accounts':
        body = <AccountsTab startAdding={addingAccount} onAddingShown={() => setAddingAccount(false)} />;
        break;
      case 'settings':
        body = <SettingsTab />;
        break;
      case 'welcome':
        body = <WelcomeTab onNewWorktree={() => openNew(null)} onDone={() => goTab('start')} onTour={beginTour} />;
        break;
    }
  }

  return (
    <>
      <DashboardLayout
        dev={dev}
        route={route}
        creating={creations}
        railFolded={route.tab === 'reviews' && !route.sessionId && reviewsRailFolded}
        focus={focusOn}
        sessions={sessions}
        accounts={accounts}
        onSelectTab={goTab}
        onSelectSession={hopTo}
        sessionOrder={sessionOrder}
        onReorderSessions={reorderSessions}
        sessionMenu={sessionMenu}
        railLayout={railLayout}
        onPlaceSession={placeInRail}
        onRailSections={changeSections}
        onRailView={rememberRailView}
        onRailShownChange={onRailShownChange}
        onHome={goHome}
        onNewWorktree={(project) => openNew(project ? { target: project } : null)}
        drafts={drafts.map((d) => d.id)}
        onDiscardDraft={(id) => endDraft(id)}
        inboxCount={inboxCount}
        reviewsCount={reviewsCount}
        prsFor={prsFor}
        onAssistant={toggleAssistant}
        usage={<UsageMeter onOpenSession={(id) => openSession(id)} onAccounts={() => goTab('accounts')} />}
        activity={<ActivityIndicator onOpenSession={(id) => openSession(id)} />}
        help={
          <HelpMenu
            updates={updates}
            onCheck={checkUpdates}
            checking={desk ? desk.update?.state === 'checking' : upd.checking}
            note={desk ? desk.note : upd.note}
            onWhatsNew={() => setWhatsNew({ focus: null })}
            onShortcuts={() => setHelpOpen(true)}
            onTour={beginTour}
            onAccounts={() => goTab('accounts')}
            onSettings={() => goTab('settings')}
            onRestart={() => void restartToUpdate()}
            agents={outdatedAgents.agents}
            onRestartAgents={outdatedAgents.restart}
            restartingAgents={outdatedAgents.restarting}
            agentsNote={outdatedAgents.note}
            agentNames={agentNames}
            onOpenSession={(id) => openSession(id)}
            taskbarFlash={taskbar.inApp ? { on: taskbar.flashOn, set: taskbar.setFlashOn } : undefined}
            // In the app: its own version against the dirigent web this window shows (the server's own `running`).
            mismatch={desk ? versionMismatch(desk.update.appVersion, upd.updates?.running) : null}
          />
        }
        tasks={<TasksPanel open={tasksOpen} onOpenChange={setTasksOpen} onPick={(t) => openNew({ branch: 'todo/' + taskSlug(t.text) })} />}
        assistantOpen={assistantOpen}
      >
        {drafts.map((d) => (
          <div key={d.id} className="wd-new-session" hidden={route.sessionId !== d.id}>
            <NewWorktreeModal
              page
              active={route.sessionId === d.id}
              title="New session"
              initial={d.initial}
              start={(req) => {
                // Create hands the request to the background creation (a row in the rail with a bar) and the draft is over:
                // the page it was on is the sessions list, where the creation's session is opened when it is ready.
                const opId = startCreation(req);
                const onDraft = routeRef.current.sessionId === d.id;
                creationStart.current.set(opId, `${routeRef.current.tab}/${onDraft ? '' : (routeRef.current.sessionId ?? '')}`);
                endDraft(d.id);
              }}
              onCreated={(id, result) => {
                // What setting it up warned about (a repo not in your config any more…): said, not lost.
                if (result?.warnings?.length) showToast(withWarnings('Created', result.warnings));
                // The real session replaces the draft. A new worktree has no diff yet: land on its terminal, if you were still here.
                endDraft(d.id, () => openSession(id, 'term'));
              }}
              onClose={() => endDraft(d.id)}
              onManageRepos={() => goTab('repos')}
              onAddAccount={openAddAccount}
            />
          </div>
        ))}
        {body}
      </DashboardLayout>
      <TerminalDeck
        activeId={activeSession && route.sessionSubTab === 'term' ? activeSession.id : null}
        slot={termSlot}
        sessions={sessions}
      />
      {assistantMounted && <AssistantPanel open={assistantOpen} onClose={() => setAssistantOpen(false)} seeing={assistantSeeing} />}
      <HostHealthBanner health={hostHealth} />
      <Toast toast={toast} onClose={hideToast} />
      {switcherOpen && (
        <QuickSwitcher
          key={switcherCount}
          sessions={sessions}
          onOpen={(id) => openSession(id)}
          onClose={closeSwitcher}
          layout={railLayout}
          initial={switcherInitial}
          current={switcherCurrent}
          back={lastSession(route.sessionId, (id) => sessions.some((s) => s.id === id && !isArchived(s)))?.id ?? null}
        />
      )}
      {helpOpen && (
        <ShortcutsHelp
          onClose={() => setHelpOpen(false)}
          onTour={() => {
            setHelpOpen(false);
            beginTour();
          }}
        />
      )}
      <LeaderStrip />
      <UpdateStrip
        updates={updates}
        onRestart={restartToUpdate}
        restarting={desk ? desk.update?.state === 'installing' : upd.restarting}
        onWhatsNew={() => setWhatsNew({ focus: updates?.available?.version ?? null })}
      />
      {/* One card at a time in that corner: Dirigent's own update first. */}
      {!updates?.available && (
        <AgentsRestartCard
          names={agentNames}
          onOpen={(id) => openSession(id)}
          agents={outdatedAgents.agents}
          onRestart={outdatedAgents.restart}
          restarting={outdatedAgents.restarting}
          note={outdatedAgents.note}
        />
      )}
      {/* Asked once, when that corner is free: the tour first, then the status line. */}
      {!updates?.available &&
        !outdatedText(outdatedAgents.agents) &&
        !outdatedAgents.note &&
        (tour.offer ? <TourOffer onTake={tour.begin} onLater={tour.later} /> : <StatusLineAsk />)}
      {tour.touring && <Tour stops={tour.stops} onEnd={tour.end} />}
      {tour.returnTo && <TourBanner touring={tour.touring} onLeave={tour.end} />}
      {whatsNew && <WhatsNew focus={whatsNew.focus} onClose={closeWhatsNew} />}
      {keyMenu && <Menu x={keyMenu.x} y={keyMenu.y} anchor="right" items={keyMenu.items} onClose={() => setKeyMenu(null)} />}
      {blocking && (
        <BlockedByDialog
          session={blocking}
          sessions={sessions}
          onClose={() => setBlocking(null)}
          onDone={(what) => {
            const x = blocking;
            setBlocking(null);
            showToast({ text: `${x.title ?? x.branch} waits on ${what}` });
          }}
        />
      )}
      {snoozingUntil && (
        <SnoozeUntilDialog
          onClose={() => setSnoozingUntil(null)}
          onPick={(until) => {
            const x = snoozingUntil;
            setSnoozingUntil(null);
            void snoozeSession(x, { until }).then(
              () => showToast({ text: `Snoozed ${x.title ?? x.branch}` }),
              (err: Error) => showToast({ text: err.message, kind: 'error' }),
            );
          }}
        />
      )}
      {forking && (
        <ForkSessionModal
          session={forking}
          sessions={sessions}
          onClose={() => setForking(null)}
          onForked={(id, info) => {
            const from = forking.title ?? forking.branch;
            setForking(null);
            refetch.trigger();
            openSession(id, 'term');
            showToast(
              info.startError
                ? { text: `Forked ${from}, but its Claude didn't start: ${info.startError}`, kind: 'error' }
                : { text: `Forked ${from}${info.summarized ? ', with a summary of the conversation' : ''}` },
            );
          }}
        />
      )}
      {addingRepo && (
        <AddRepoDialog
          session={addingRepo}
          onClose={() => setAddingRepo(null)}
          onAdded={(alias, w) => {
            setAddingRepo(null);
            refetch.trigger();
            showToast(addedRepoText(alias, w));
          }}
        />
      )}
      {switchingAccount && (
        <AccountDialog
          session={switchingAccount}
          onClose={() => setSwitchingAccount(null)}
          onSwitched={(to, w) => {
            setSwitchingAccount(null);
            refetch.trigger();
            showToast({ text: switchText(w.outcome, to, w.interrupted, w.continued, w.stoppedOn) });
          }}
          onAddAccount={() => {
            setSwitchingAccount(null);
            openAddAccount();
          }}
        />
      )}
      {deleting && <DeleteSessionModal session={deleting} onDeleted={onSessionDeleted} onClose={() => setDeleting(null)} />}
    </>
  );
}

export default DashboardApp;

/** The page is visible and has focus: someone is looking at it. */
export function useLooking(): boolean {
  const read = () => typeof document === 'undefined' || (document.visibilityState === 'visible' && document.hasFocus());
  const [looking, setLooking] = useState(read);
  useEffect(() => {
    const update = () => setLooking(read());
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return looking;
}
