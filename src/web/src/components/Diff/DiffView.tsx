import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  fetchDiffSeen,
  fetchSessionDiff,
  fetchSessionHistory,
  markDiffSeen,
  revertChange,
  sessionDiffPage,
  type CheckpointEntry,
  type RepoData,
  type SessionBranchSpan,
  type SessionCommit,
  type SessionSummary,
} from '../../api/client.js';
import { sessionReviewApi } from '../../api/review-api.js';
import { useSse } from '../../api/events.js';
import { useDeferredDiffLoad } from '../../hooks/use-deferred-diff-load.js';
import { ReviewProvider, useReview } from '../../state/ReviewProvider.js';
import { ExpandProvider } from '../../state/ExpandProvider.js';
import { RevertContext, type RevertApi } from '../../state/RevertProvider.js';
import { DiffRepo } from './DiffRepo.js';
import { DiffUpdateChip } from './DiffUpdateChip.js';
import { DiffModeToggle } from './DiffModeToggle.js';
import { HistoryPicker } from './HistoryPicker.js';
import { Button, Segmented, buttonClass } from '../../ui/index.js';
import { RepoSwitch } from './RepoSwitch.js';
import { FileTree } from '../Sidebar/FileTree.js';
import { anchorFor } from '../../utils/tree.js';
import { CommentsPanel } from '../Sidebar/CommentsPanel.js';
import { GeneralPane } from '../Review/GeneralPane.js';
import { PendingPill } from '../Review/PendingPill.js';
import { useViewedFiles } from '../../hooks/use-viewed-files.js';
import { useCommentJump } from '../../hooks/use-comment-jump.js';
import { useFollowActiveInSidebar, useScrollspy } from '../../hooks/use-scrollspy.js';
import { COMMENTS_SPEC, ResizeDivider, useResizableSize, useSidebarWidth } from '../Layout/ResizeDivider.js';
import { useLookedFor } from '../../hooks/use-looked.js';
import { modalOpen } from '../../state/modal-open.js';
import { fileSignature, newestCheckpoint } from '../../state/diff-seen.js';
import {
  allHistoryItems,
  branchGroups,
  branchSelection,
  lastTurn,
  linesRef,
  liveLabel,
  selectionKey,
  selectionRange,
  shownBranchOf,
  sinceLooked,
  turnBranchFor,
  onlyNew,
  yourLooks,
  SINCE_BRANCH,
  emptyFallbacks,
  NOTHING_IN_SESSION,
  UNCOMMITTED,
  type DiffSelection,
} from '../../state/diff-history.js';
import { emptyDiffMessage, preferredRepo, repoSwitch, sessionRepoNames } from '../../state/diff-view.js';
import { BranchSwitch } from './BranchSwitch.js';
import type { DiffSeen } from '../../../../core/api-types.js';
import { pointParam } from '../../../../core/diff/diff-points.js';

/** Looked at this long (visible, focused) and the diff counts as seen. */
const LOOKED_MS = 5000;
/** A change outside a turn (a commit by hand) re-reads the commit list at most this often. */
const HISTORY_RELOAD_MS = 5000;

interface Props {
  session: SessionSummary;
  /** Open on "Last turn" once the session's turns are known (the review
   *  queue, and finished sessions opened from the inbox). */
  startOnLastTurn?: boolean;
  /** The diff fills the window (the session page hides its header, tabs and the rail around it); Esc leaves. */
  fullScreen?: boolean;
  onFullScreen?: (on: boolean) => void;
  /** Show another branch the session worked on (the header's Branches line): all its commits, once per `seq`. */
  showBranch?: { name: string; repo: string; seq: number } | null;
}

/**
 * The single-session view inside `dirigent web`: the standalone review page's
 * shape (a toolbar over the file tree and the diff) with the session's whole
 * history to pick from — the branch's commits and Claude's turns, any one or
 * any span of them, in either scope.
 *
 * All hooks must run unconditionally on every render — branching on
 * `diff === null` happens after the hooks.
 */
/** The arrows between hunks need the session's diff scope (set up when the tab opens); until then none are shown. */
function MaybeExpand({
  scopeHash,
  refFor,
  children,
}: {
  scopeHash: string | null;
  refFor: (repo: string) => string | null | undefined;
  children: ReactNode;
}) {
  return (
    <ExpandProvider scopeHash={scopeHash ?? undefined} refFor={refFor} ready={scopeHash !== null}>
      {children}
    </ExpandProvider>
  );
}

export function DiffView({ session, startOnLastTurn = false, fullScreen = false, onFullScreen, showBranch = null }: Props) {
  const [activeRepoName, setActiveRepoName] = useState<string | null>(null);
  // The diff's page of its own (the one wd opens), set up when the tab opens, so the link is plain by the time it's clicked.
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  useEffect(() => {
    setPageUrl(null);
    if (session.archivedAt) return;
    let live = true;
    sessionDiffPage(session.id).then(
      (url) => live && setPageUrl(url),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [session.id, session.archivedAt]);
  useEffect(() => {
    if (!fullScreen) return;
    // Esc leaves — unless it closed something on the way (the diff's pickers mark it used) or a menu or dialog is
    // open and takes it: that Esc is theirs. (The top bar's popovers are under the full-screen diff.)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || modalOpen()) return;
      onFullScreen?.(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreen, onFullScreen]);
  // A repo tab you clicked stays yours; otherwise the first repo with changes is shown.
  const pickedRepo = useRef<string | null>(null);
  const [selection, setSelection] = useState<DiffSelection>(UNCOMMITTED);
  // Work's own pick (the default, Since you looked, a fallback) until you pick something: only its own pick falls
  // back when it shows nothing (`emptyFallback`); yours stays, empty or not.
  const autoPick = useRef(true);
  const [fellBack, setFellBack] = useState<string | null>(null);
  // Every place it fell back to was empty too: the session changed nothing.
  const [nothingAtAll, setNothingAtAll] = useState(false);
  // What it already showed empty this visit (by selectionKey): never shown again by a fallback.
  const triedEmpty = useRef(new Set<string>());
  const choose = (sel: DiffSelection) => {
    autoPick.current = false;
    setFellBack(null);
    setNothingAtAll(false);
    setSelection(sel);
  };
  const [entries, setEntries] = useState<CheckpointEntry[]>([]);
  const [commits, setCommits] = useState<SessionCommit[]>([]);
  // Each other branch's whole work (the server's: its base and tip).
  const [spans, setSpans] = useState<SessionBranchSpan[]>([]);
  // A late answer for the previous session must not land on this one.
  const historyFor = useRef(session.id);
  historyFor.current = session.id;
  const historyAt = useRef(0);
  // Its turns' scope: every Diff tab hears every session's checkpoints-changed.
  const scopeHash = useRef<string | null>(null);
  const historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadHistory = () => {
    const id = session.id;
    historyAt.current = Date.now();
    fetchSessionHistory(id).then(
      (h) => {
        if (historyFor.current !== id) return;
        scopeHash.current = h.scopeHash;
        setEntries(h.entries);
        setCommits(h.commits);
        setSpans(h.spans);
      },
      () => historyFor.current === id && setEntries([]),
    );
  };
  // At most once per HISTORY_RELOAD_MS, and never dropped: a change inside the
  // window is read at its end (a commit made right after a turn must show up).
  const loadHistorySoon = () => {
    const wait = HISTORY_RELOAD_MS - (Date.now() - historyAt.current);
    if (wait <= 0) return loadHistory();
    historyTimer.current ??= setTimeout(() => {
      historyTimer.current = null;
      loadHistory();
    }, wait);
  };
  // "Since you looked": how far you had looked when this visit began (kept for
  // the whole visit; looking now moves the server's mark, not this one).
  const [seenAtOpen, setSeenAtOpen] = useState<DiffSeen | null | undefined>(undefined);
  // Your looks (diff-looks.ts), kept current: a look this visit adds one, to see again later.
  const [seenNow, setSeenNow] = useState<DiffSeen | null>(null);
  useEffect(() => {
    setSelection(UNCOMMITTED);
    autoPick.current = true;
    setFellBack(null);
    setNothingAtAll(false);
    triedEmpty.current = new Set();
    setEntries([]);
    setCommits([]);
    setSpans([]);
    setSeenAtOpen(undefined);
    setSeenNow(null);
    pickedRepo.current = null;
    scopeHash.current = null;
    if (historyTimer.current) clearTimeout(historyTimer.current);
    historyTimer.current = null;
    loadHistory();
    const id = session.id;
    fetchDiffSeen(id).then(
      (s) => {
        if (historyFor.current !== id) return;
        setSeenAtOpen(s);
        setSeenNow(s);
      },
      () => historyFor.current === id && setSeenAtOpen(null),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);
  useEffect(
    () => () => {
      if (historyTimer.current) clearTimeout(historyTimer.current);
    },
    [],
  );

  const readAt = useRef(new WeakMap<object, number>());
  const isGroup = session.paths.length > 1;
  // Every repo's commits, for what a pick means (a commit of another repo
  // stays picked when you switch tabs); the tab's own, for the list.
  // The checked-out branch's history, then the other branches' commits (session-branches.ts), each under its own.
  const otherOn = isGroup ? session.onOtherBranch?.find((o) => o.repo === activeRepoName) : session.onOtherBranch?.[0];
  const currentBranch = otherOn ? otherOn.branch : session.branch;
  // The repo on screen, and which of its branches each turn was on: a turn on another branch is listed under it.
  const repoOnScreen = isGroup ? activeRepoName : (sessionRepoNames(session.paths)[0] ?? null);
  const turnBranch = useMemo(() => (repoOnScreen ? turnBranchFor(repoOnScreen, currentBranch) : undefined), [repoOnScreen, currentBranch]);
  const allItems = useMemo(() => allHistoryItems(entries, commits, null, turnBranch), [entries, commits, turnBranch]);
  const items = useMemo(
    () => allHistoryItems(entries, commits, isGroup ? activeRepoName : null, turnBranch),
    [entries, commits, isGroup, activeRepoName, turnBranch],
  );
  const groups = useMemo(
    () => branchGroups(commits, isGroup ? activeRepoName : null, entries, turnBranch),
    [commits, isGroup, activeRepoName, entries, turnBranch],
  );
  // Asked to show a branch (the header's Branches line): all of it, once its commits are listed.
  const shownBranch = useRef(0);
  useEffect(() => {
    if (!showBranch || shownBranch.current === showBranch.seq) return;
    // A group's repo by its folder (the header names it so); a single repo's record names it by its alias, which
    // isn't its commits' folder name — and there's only the one repo (reported: a click there opened nothing).
    const repo = isGroup && showBranch.repo ? showBranch.repo : null;
    const ofRepo = allItems.filter((x) => x.after.kind !== 'commit' || !repo || x.after.repo === repo);
    const sel = branchSelection(ofRepo, showBranch.name, spans, repo ?? repoOnScreen);
    if (!sel) return;
    shownBranch.current = showBranch.seq;
    opened.current = session.id; // what was asked for wins over "since you looked" opening by itself
    if (isGroup && showBranch.repo) {
      pickedRepo.current = showBranch.repo;
      setActiveRepoName(showBranch.repo);
    }
    choose(sel);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ask (seq), whatever session the tab shows
  }, [showBranch, allItems, isGroup, spans]);
  const turnShortcut = useMemo(() => lastTurn(allItems), [allItems]);
  const lookedShortcut = useMemo(
    () => sinceLooked(allItems, entries, seenAtOpen?.checkpointId, seenAtOpen?.ts),
    [allItems, entries, seenAtOpen],
  );
  const lookEntries = useMemo(() => yourLooks(allItems, entries, seenNow?.looks), [allItems, entries, seenNow]);

  const newest = newestCheckpoint(entries);
  // Once per visit: open on the last turn when asked to (the review queue),
  // else on what changed since you last looked, when Claude finished a turn after it.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (opened.current === session.id) return;
    // A pick of yours made before this could decide stays yours.
    if (!autoPick.current) return void (opened.current = session.id);
    if (startOnLastTurn) {
      if (!turnShortcut) return;
      opened.current = session.id;
      setFellBack(null);
      setSelection(turnShortcut);
      return;
    }
    if (seenAtOpen === undefined || entries.length === 0) return;
    opened.current = session.id;
    if (lookedShortcut) {
      setFellBack(null);
      setSelection(lookedShortcut);
    }
  }, [startOnLastTurn, turnShortcut, lookedShortcut, seenAtOpen, entries.length, session.id]);
  // Looked at it for a few seconds: that's how far you have seen, for next time.
  useLookedFor(newest === null ? null : `${session.id}:${newest}`, LOOKED_MS, () => {
    if (newest === null) return;
    const id = session.id;
    // The mark's turn as this list has it now: another time (or none) means the scope was re-baselined.
    const marked = seenNow
      ? { checkpointId: seenNow.checkpointId, ts: entries.find((e) => e.id === seenNow.checkpointId)?.ts ?? null }
      : undefined;
    void markDiffSeen(id, newest, entries.find((e) => e.id === newest)?.ts, marked).then(
      (s) => s && historyFor.current === id && setSeenNow(s),
      () => {},
    );
  });

  // A span whose rows are gone (a commit rewritten by a rebase) shows what's uncommitted instead.
  const range = selectionRange(allItems, selection);
  const shown: DiffSelection = selection.kind === 'range' && !range ? UNCOMMITTED : selection;
  const base = shown.kind === 'scope' ? shown.base : 'uncommitted';
  // A span from or to a commit is that commit's repo alone (rangeRefs): say so in a group.
  // The arrows between hunks (more lines around a change), as wd's own page has them: read at the version the newer
  // side is — the working tree (Uncommitted, Since branch, a span to it), HEAD, a commit, or a turn's snapshot.
  const expandHash = pageUrl?.startsWith('/diff/') ? pageUrl.slice('/diff/'.length) : null;
  const toPoint = range?.to;
  const commitRepo = range
    ? ([range.from, range.to].map((p) => (p.kind === 'commit' || p.kind === 'parent' ? p.repo : null)).find((r) => r) ?? null)
    : null;
  const {
    data: diff,
    error,
    loading,
    pending,
    stale,
    applyPending,
    reload,
    checkForUpdates,
  } = useDeferredDiffLoad(() => {
    // When each diff's request started (keyed by the payload): "Only new" diffs from the newest turn before it.
    const started = Date.now();
    return (range ? fetchSessionDiff(session.id, 'uncommitted', range) : fetchSessionDiff(session.id, base)).then((d) => {
      readAt.current.set(d, started);
      return d;
    });
  }, [session.id, selectionKey(shown), range && pointParam(range.from), range && pointParam(range.to)]);
  // Lines are read at the version of the diff ON SCREEN: a new pick's still loading while the last one shows (stale),
  // so the point is taken when the diff arrives (stale answers are dropped, so it's the pick it was fetched for).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- on purpose: follows the diff shown, not the pick
  const shownTo = useMemo(() => toPoint, [diff]);
  const shownCheckpoint = shownTo?.kind === 'checkpoint' ? entries.find((e) => e.id === shownTo.id) : undefined;
  const refFor = useMemo(() => (repo: string) => linesRef(shownTo, shownCheckpoint?.repos, repo), [shownTo, shownCheckpoint]);

  useSse(`/events?session=${encodeURIComponent(session.id)}`, {
    events: {
      // Stage the new diff instead of swapping it in — a Claude turn writing
      // files must not re-render the diff under someone reading it. The
      // update chip hands control to the user. A commit made by hand shows
      // up here too, so the commit list is read again (not too often).
      'diff-changed': () => {
        checkForUpdates();
        loadHistorySoon();
      },
      // A turn finished → a new checkpoint (and maybe commits): this session's, not another's.
      'checkpoints-changed': (d) => {
        const hash = (d as { scopeHash?: string } | null)?.scopeHash;
        if (!hash || !scopeHash.current || hash === scopeHash.current) loadHistory();
      },
    },
  });

  const api = useMemo(() => sessionReviewApi(session.id), [session.id]);

  useEffect(() => {
    if (!diff || diff.repos.length === 0) return;
    const want = preferredRepo(diff.repos, activeRepoName, pickedRepo.current);
    if (want !== activeRepoName) setActiveRepoName(want);
  }, [diff, activeRepoName]);
  const openRepo = (name: string) => {
    pickedRepo.current = name;
    setActiveRepoName(name);
  };
  // The toolbar's switch: a commit belongs to one repo, so leaving a commit's repo shows the other one's branch.
  const switchRepo = (name: string) => {
    if (commitRepo && commitRepo !== name) choose(SINCE_BRANCH);
    openRepo(name);
  };

  const repoStartIndex = useMemo(() => {
    const map = new Map<string, number>();
    let i = 0;
    if (diff) {
      for (const r of diff.repos) {
        map.set(r.name, i);
        i += r.files.length;
      }
    }
    return map;
  }, [diff]);

  const activeRepo: RepoData | null = useMemo(() => {
    if (!diff || diff.repos.length === 0) return null;
    return diff.repos.find((r) => r.name === activeRepoName) ?? diff.repos[0];
  }, [diff, activeRepoName]);
  const activeStart = activeRepo ? (repoStartIndex.get(activeRepo.name) ?? 0) : 0;

  const pathToAnchor = useMemo(() => {
    const map = new Map<string, string>();
    if (!activeRepo) return map;
    activeRepo.files.forEach((f, i) => {
      map.set(f.path, anchorFor(activeStart + i));
    });
    return map;
  }, [activeRepo, activeStart]);

  const scopeKey = activeRepo ? `session:${session.id}:${activeRepo.name}` : `session:${session.id}:_pending`;
  // A Viewed tick holds while the file's change is the one you ticked (fileSignature).
  const signatures = useMemo(() => new Map((activeRepo?.files ?? []).map((f) => [f.path, fileSignature(f)])), [activeRepo]);
  const { viewedPaths, viewedAnchors, toggle: toggleViewed, setMany: markViewed } = useViewedFiles(scopeKey, pathToAnchor, signatures);
  const activeAnchor = useScrollspy(`${session.id}:${activeRepo?.name ?? '_pending'}`);
  const { width: sidebarWidth, setWidth: setSidebarWidth } = useSidebarWidth();
  const { size: commentsHeight, setSize: setCommentsHeight } = useResizableSize(COMMENTS_SPEC);
  const layoutRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  // The dashboard diff scrolls inside <main> (not the document), so "back to
  // the top" on reload has to move that element.
  const mainRef = useRef<HTMLElement>(null);
  useCommentJump(mainRef);

  // The "Reload" action: refetch from the server and return to the top —
  // a browser refresh's useful half, without tearing down the dashboard
  // (attached terminal, route, sidebar width all survive).
  const reloadFromTop = () => {
    reload();
    mainRef.current?.scrollTo({ top: 0 });
  };

  // The sidebar splits into file tree (top, own scroller) | drag handle |
  // comments panel (bottom, resizable height).
  const treeScrollRef = useRef<HTMLDivElement>(null);

  // The tree pane is always its own scroller, so the active row drifts
  // off-screen without this — always enabled here.
  useFollowActiveInSidebar(treeScrollRef, activeAnchor, true);

  // Revert is for the Uncommitted scope only: that's the diff against the
  // working tree it undoes. (A turn or the branch diff would mean undoing
  // committed or partial history.)
  const canRevert = shown.kind === 'scope' && shown.base === 'uncommitted';
  const revertApi = useMemo<RevertApi | null>(
    () =>
      canRevert
        ? {
            revert: async (repo, path, lines) => {
              await revertChange(session.id, { repo, path, lines });
              reload();
            },
          }
        : null,
    [canRevert, session.id, reload],
  );

  // The group's repo switch: the same list until the repos or the diff change, so RepoSwitch measures the toolbar
  // when they do, not on every render of this view.
  const repoItems = useMemo(() => repoSwitch(sessionRepoNames(session.paths), diff?.repos), [session.paths, diff?.repos]);
  // ---- Hooks above this line, branches below ----------------------------

  // Busy: a pick or a session switch is loading. A quiet bar under the
  // toolbar (after a moment, so a fast load shows nothing) — the diff stays
  // put and readable; a background check after Claude writes shows nothing
  // until it has something (the update chip).
  const busy = stale || loading;
  const totalFiles = diff ? diff.repos.reduce((s, r) => s + r.files.length, 0) : 0;
  // Its own pick shows nothing (Claude committed it all): the next place that may have something, until every one
  // was empty — only then is the tab empty, and it says the session changed nothing (`emptyFallbacks`).
  const fallbacks = useMemo(() => emptyFallbacks(allItems, groups, spans, repoOnScreen), [allItems, groups, spans, repoOnScreen]);
  useEffect(() => {
    if (!autoPick.current || !diff || busy) return;
    if (totalFiles > 0) return setNothingAtAll(false);
    triedEmpty.current.add(selectionKey(shown));
    const next = fallbacks.find((f) => !triedEmpty.current.has(selectionKey(f.to)));
    if (!next) return setNothingAtAll(true);
    setFellBack(next.why);
    setSelection(next.to);
  }, [diff, busy, totalFiles, shown, fallbacks]);
  // Committed while you were on its own Uncommitted: the update would be empty — the branch has those changes.
  const pendingEmpty = !!pending && pending.repos.every((r) => r.files.length === 0);
  useEffect(() => {
    if (!autoPick.current || !pendingEmpty || shown.kind !== 'scope' || shown.base !== 'uncommitted') return;
    setFellBack('Committed: showing everything on the branch');
    setSelection(SINCE_BRANCH);
  }, [pendingEmpty, shown]);
  const added = diff ? diff.repos.reduce((s, r) => s + r.files.reduce((a, f) => a + f.added, 0), 0) : 0;
  const deleted = diff ? diff.repos.reduce((s, r) => s + r.files.reduce((a, f) => a + f.deleted, 0), 0) : 0;
  const reposWithChanges = diff ? diff.repos.filter((r) => r.files.length > 0).length : 0;
  // File count of the staged (not-yet-shown) diff, for the chip's summary.
  const pendingFileCount = pending ? pending.repos.reduce((s, r) => s + r.files.length, 0) : null;
  // Only what came since the diff on screen was read (a pick refetches, which drops the staged one).
  const newOnly = pending && diff ? onlyNew(allItems, entries, readAt.current.get(diff)) : null;

  const toolbar = (
    <div className="wd-web-difftoolbar wd-dash-difftoolbar" role="toolbar" aria-label="Diff">
      <div className="wd-dash-difftoolbar-pick">
        {isGroup && <RepoSwitch items={repoItems} active={activeRepo?.name ?? activeRepoName} onPick={switchRepo} />}
        {groups.length > 0 && (
          <BranchSwitch
            current={currentBranch}
            groups={groups}
            shownBranch={shownBranchOf(allItems, shown)}
            branches={session.branches}
            repo={isGroup ? activeRepoName : null}
            onPick={(name) => {
              if (name === null) return choose(SINCE_BRANCH);
              const sel = branchSelection(items, name, spans, repoOnScreen);
              if (sel) choose(sel);
            }}
          />
        )}
        <Segmented
          kind="tabs"
          className="wd-web-diff-scope"
          label="Diff scope"
          // A commit or turn picked in Changes: neither scope is on.
          value={shown.kind === 'scope' ? shown.base : null}
          onChange={(base) => choose(base === 'uncommitted' ? UNCOMMITTED : SINCE_BRANCH)}
          options={[
            { value: 'uncommitted', label: 'Uncommitted', title: "What isn't committed yet (git diff HEAD)" },
            {
              value: 'branch',
              label: 'Since branch',
              title: session.baseBranch
                ? `Everything since this branch left ${session.baseBranch}: its commits and what isn't committed`
                : "Everything since this branch left its parent (found by itself): its commits and what isn't committed",
            },
          ]}
        />
        <HistoryPicker
          // A Shift+click span starts at the last click in this session and this repo's list, never another's.
          key={`${session.id}:${isGroup ? activeRepoName : ''}`}
          items={items}
          selection={shown}
          onSelect={choose}
          lastTurn={turnShortcut}
          sinceLooked={lookedShortcut}
          looks={lookEntries}
          commitsOf={isGroup ? activeRepoName : null}
          groups={groups}
          branches={session.branches}
          current={currentBranch}
          spans={spans}
        />
      </div>
      <div className="wd-web-difftoolbar-info">
        {diff && (
          <span className="wd-web-difftoolbar-count">
            {totalFiles === 0 ? (
              'no changes'
            ) : (
              <>
                {totalFiles} file{totalFiles === 1 ? '' : 's'}
                {reposWithChanges > 1 ? ` in ${reposWithChanges} repos` : ''} <span className="wd-add">+{added}</span>{' '}
                <span className="wd-del">−{deleted}</span>
              </>
            )}
          </span>
        )}
        {fellBack && <span className="wd-web-difftoolbar-compare wd-web-muted wd-diff-fellback">{fellBack}</span>}
        {diff && shown.kind === 'scope' && shown.base === 'branch' && diff.resolvedBase && diff.resolvedBase !== 'HEAD' && (
          <span className="wd-web-difftoolbar-compare wd-web-muted">vs {diff.resolvedBase}</span>
        )}
        {commitRepo && isGroup && (
          <span
            className="wd-web-difftoolbar-compare wd-web-muted"
            title="A commit belongs to one repo: a span from or to one shows that repo's changes"
          >
            {commitRepo} only
          </span>
        )}
        {pending && (
          <DiffUpdateChip
            filesChanged={pendingFileCount}
            onShow={applyPending}
            onReload={reloadFromTop}
            onShowNewOnly={newOnly ? () => choose(newOnly) : undefined}
          />
        )}
      </div>
      <div className="wd-web-difftoolbar-controls">
        <DiffModeToggle />
        {pageUrl && (
          <a
            className={buttonClass('secondary', { size: 'sm', className: 'wd-diff-open-page' })}
            href={pageUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open this diff in your browser, on a page of its own (as wd does)"
          >
            Open in browser ↗
          </a>
        )}
        {onFullScreen && (
          <Button
            size="sm"
            className="wd-diff-fullscreen"
            aria-pressed={fullScreen}
            onClick={() => onFullScreen(!fullScreen)}
            title={fullScreen ? 'Back to the session (Esc)' : 'Fill the window with the diff'}
          >
            {fullScreen ? 'Exit full screen' : 'Full screen'}
          </Button>
        )}
      </div>
      <div
        className={'wd-diff-progress' + (busy ? ' wd-diff-progress-on' : '')}
        role="progressbar"
        aria-hidden={!busy}
        aria-label="Loading the diff"
      />
    </div>
  );

  if (error)
    return (
      <>
        {toolbar}
        <div className="wd-web-error">{error}</div>
      </>
    );
  if (!diff)
    return (
      <>
        {toolbar}
        <div className="wd-web-empty wd-web-empty-diff">
          <p className="wd-web-muted">Loading the diff…</p>
        </div>
      </>
    );

  const isEmpty = totalFiles === 0 || !activeRepo;
  const emptyMessage = nothingAtAll ? NOTHING_IN_SESSION : emptyDiffMessage(shown, diff.resolvedBase, liveLabel(allItems, shown));

  return (
    <ReviewProvider api={api}>
      <MaybeExpand scopeHash={expandHash} refFor={refFor}>
        <RevertContext.Provider value={revertApi}>
          {toolbar}
          <div ref={layoutRef} className="wd-web-review-layout" style={{ ['--sidebar-width' as string]: `${sidebarWidth}px` }}>
            <aside
              ref={sidebarRef}
              className="wd-web-review-sidebar wd-web-review-sidebar-split"
              style={{ [COMMENTS_SPEC.cssVar as string]: `${commentsHeight}px` }}
            >
              {!isEmpty && activeRepo ? (
                <>
                  <div ref={treeScrollRef} className={'wd-sidebar-split-top' + (stale ? ' wd-diff-stale-soft' : '')} inert={stale}>
                    <FileTree
                      files={activeRepo.files}
                      startIndex={activeStart}
                      selectedAnchor={activeAnchor}
                      viewedAnchors={viewedAnchors}
                      onMarkViewed={markViewed}
                    />
                  </div>
                  <SidebarComments
                    sidebarRef={sidebarRef}
                    height={commentsHeight}
                    onHeight={setCommentsHeight}
                    repoName={activeRepo.name}
                    onOpenRepo={openRepo}
                  />
                </>
              ) : (
                // Nothing changed (Claude committed it all): the comments are still here.
                <div className="wd-sidebar-split-bottom wd-sidebar-comments-only">
                  <CommentsPanel />
                </div>
              )}
            </aside>
            <ResizeDivider layoutRef={layoutRef} size={sidebarWidth} onCommit={setSidebarWidth} />
            <main
              ref={mainRef}
              // `stale` = still showing the previous pick's (or session's) diff
              // while this one loads: dimmed a little after a moment, and not
              // clickable, so it can't be mistaken for the new one.
              className={'wd-web-review-main' + (stale ? ' wd-diff-stale-soft' : '')}
              aria-busy={busy}
              inert={stale}
              // The repos are switched in the toolbar, so nothing sticks above
              // the file headers: --tabs-offset stays set (0px) so a pane that
              // flips from hidden to visible paints its sticky headers in place.
              style={{ ['--tabs-offset' as string]: '0px' }}
            >
              {isEmpty || !activeRepo ? (
                <>
                  {/* Comments live here (the session has no Comments tab): with
                    nothing changed they still show, and can still be written. */}
                  <GeneralPane />
                  <div className="wd-web-empty wd-web-empty-diff">
                    <p>{emptyMessage}</p>
                    {shown.kind === 'scope' && shown.base === 'uncommitted' && (
                      <p className="wd-web-empty-hint">
                        Try{' '}
                        <button type="button" className="wd-web-link-btn" onClick={() => choose(SINCE_BRANCH)}>
                          Since branch
                        </button>{' '}
                        for everything on this branch, or pick a commit or a turn under Changes.
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <GeneralPane />
                  <DiffRepo repo={activeRepo} startIndex={activeStart} review viewedPaths={viewedPaths} onToggleViewed={toggleViewed} />
                </>
              )}
            </main>
            {!isEmpty && <PendingPill />}
          </div>
        </RevertContext.Provider>
      </MaybeExpand>
    </ReviewProvider>
  );
}

/**
 * The comments under the file tree: resizable while there are some; with
 * none, one line at the bottom, so the tree gets the room.
 */
function SidebarComments({
  sidebarRef,
  height,
  onHeight,
  repoName,
  onOpenRepo,
}: {
  sidebarRef: React.RefObject<HTMLElement | null>;
  height: number;
  onHeight: (h: number) => void;
  repoName: string;
  onOpenRepo: (repo: string) => void;
}) {
  const none = useReview().comments.length === 0;
  return (
    <>
      {!none && <ResizeDivider layoutRef={sidebarRef} size={height} onCommit={onHeight} spec={COMMENTS_SPEC} />}
      <div className={'wd-sidebar-split-bottom' + (none ? ' wd-sidebar-comments-none' : '')}>
        <CommentsPanel repoName={repoName} onOpenRepo={onOpenRepo} />
      </div>
    </>
  );
}
