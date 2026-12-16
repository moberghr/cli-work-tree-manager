import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import type { SessionSummary } from '../../api/client.js';
import { StatusIcon } from './StatusIcon.js';
import type { PrInfo } from '../../api/panes.js';
import { DISPLAY_LABEL, displayStatus, formatDiffStat, agentName, owedClass } from '../../state/session-display.js';
import { badgeClass, type BadgeTone } from '../../ui/index.js';
import { relativeTime } from '../../utils/time.js';
import {
  DEFAULT_ACCOUNT,
  hasAccounts,
  hasMultipleAccounts,
  identityOf,
  loggedInAsText,
  showsAccountChip,
  type KnownAccounts,
} from '../../state/accounts.js';
import { lastActiveAt, statusHint } from '../../state/session-display.js';
import { railPillsFit, type RailPrMark } from '../../state/rail-row.js';
import { prsBeyondStage, stagePhrase, stageTone, type PrStageKind } from '../../../../core/pr/pr-stage.js';

/**
 * Small shared pieces of a session's at-a-glance state, used by the rail,
 * the Sessions table, the Inbox and the session header so they all say
 * the same thing the same way.
 */

/** A PR pill's tone: green once it can merge, red when it can't, purple once merged, grey otherwise. */
export const prTone = (kind: PrStageKind): BadgeTone => {
  const t = stageTone(kind);
  return t === 'good' ? 'ok' : t === 'bad' ? 'danger' : t === 'merged' ? 'merged' : 'neutral';
};

/** A PR pill's classes: the shared tag, its tone, and the page's classes (`wd-pr-chip`, its stage) tests find it by. */
export const prChipClass = (kind: PrStageKind | null, extra = '') =>
  badgeClass(
    'tag',
    kind ? prTone(kind) : 'neutral',
    'wd-pr-chip' + (kind ? ' wd-pr-stage' + toneClass(kind) : '') + extra,
    // A draft: dashed, so it doesn't read as an open PR.
    (kind !== null && stageTone(kind) === 'draft') || extra.includes('wd-pr-chip-draft'),
  );

/** What waits on you (owedBadge) as a pill: a finished turn in the app's blue, the rest in the review colour. */
export const owedBadgeClass = (owed: { kind: string }, extra = '') =>
  badgeClass('status', owed.kind === 'turn' ? 'accent' : 'review', owedClass(owed) + extra);

/** A PR pill's class for its stage. */
export const toneClass = (kind: PrStageKind) => {
  const t = stageTone(kind);
  return t === 'good'
    ? ' wd-pr-stage-good'
    : t === 'bad'
      ? ' wd-pr-stage-bad'
      : t === 'draft'
        ? ' wd-pr-chip-draft'
        : t === 'merged'
          ? ' wd-pr-stage-merged'
          : '';
};

/**
 * Where its pull requests stand, one pill per PR: "#212 · waiting for
 * review" (a group's say their repo: "backend #12 · ready to merge"), each
 * linked to its PR. The session header shows them in place of the plain
 * PR numbers once the PR watch has looked (pr-stage.ts). A PR the watch
 * doesn't hold — a second one from the same branch, into another base —
 * follows as a plain pill from the dashboard's list (`prs`).
 */
export function PrStageChip({ session, prs = [] }: { session: SessionSummary; prs?: PrInfo[] }) {
  const st = session.prStage;
  if (!st) return null;
  const many = st.prs.length > 1;
  return (
    <>
      {st.prs.map((p) => (
        <a
          key={`${p.repo}#${p.number}`}
          className={prChipClass(p.kind)}
          href={p.url}
          target="_blank"
          rel="noreferrer"
          title={`Open ${p.repo} #${p.number}`}
        >
          {many ? `${p.repo} #${p.number}` : `#${p.number}`} · {stagePhrase(p.kind)}
        </a>
      ))}
      <PrChips prs={prsBeyondStage(st, prs)} link />
    </>
  );
}

/**
 * The rail's PR marks (`railPrMarks`): each PR as its numbered pill (`#12`, in its stage's tone) when every one of
 * them fits and the row's text (`data-rail-fill`: its project, or its name on a one-line row) stays whole; else a
 * small dot per PR in the same colour (green can merge, red can't, purple merged, grey otherwise, a ring for a draft),
 * at most five, then `+N`. Never some pills and some dots. Measured on the row itself (`railPillsFit`): a hidden
 * copy of the pills gives their width, and the row's line is watched so a wider rail brings them back. A click on a
 * mark opens its PR without selecting the row (the row itself is a button, so not a link); hovering says
 * `repo #number · stage`.
 */
export function RailPrMarks({ marks, plain }: { marks: { shown: RailPrMark[]; more: RailPrMark[] }; plain?: boolean }) {
  const boxRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const [pills, setPills] = useState(false);
  const all = [...marks.shown, ...marks.more];
  const fit = useCallback(() => {
    const box = boxRef.current;
    const measure = measureRef.current;
    const line = box?.closest('.wd-dash-rail-line');
    const fill = line?.querySelector<HTMLElement>('[data-rail-fill]');
    if (!box || !measure || !fill) return;
    const range = document.createRange();
    // No layout (a test's DOM): dots.
    if (typeof range.getBoundingClientRect !== 'function') return;
    range.selectNodeContents(fill);
    const slack = fill.clientWidth - range.getBoundingClientRect().width;
    setPills(railPillsFit({ slack, current: box.getBoundingClientRect().width, pills: measure.getBoundingClientRect().width }));
  }, []);
  // Every render: what is beside the marks (a status, keep) changes with the row.
  useLayoutEffect(fit);
  useEffect(() => {
    const line = boxRef.current?.closest('.wd-dash-rail-line');
    if (!line || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(line);
    if (measureRef.current) ro.observe(measureRef.current);
    return () => ro.disconnect();
  }, [fit, all.length]);
  if (all.length === 0) return null;
  const open = (m: RailPrMark) => (e: MouseEvent) => {
    e.stopPropagation();
    window.open(m.url, '_blank', 'noopener');
  };
  const pillClass = (m: RailPrMark, extra: string) =>
    prChipClass(m.kind, ' wd-rail-pr-pill' + (m.draft ? ' wd-pr-chip-draft' : '') + extra);
  return (
    <span ref={boxRef} className={'wd-rail-pr-marks' + (pills ? ' wd-rail-pr-marks-pills' : '')}>
      {/* Every PR's pill, laid out but never seen: how wide they would be. */}
      <span ref={measureRef} className="wd-rail-pr-measure" aria-hidden="true">
        {all.map((m) => (
          <span key={m.key} className={pillClass(m, '')}>
            {m.number}
          </span>
        ))}
      </span>
      {pills ? (
        all.map((m) => (
          <span
            key={m.key}
            className={pillClass(m, '')}
            role="link"
            tabIndex={-1}
            aria-label={m.label}
            title={plain ? undefined : `${m.label}\nClick to open it`}
            onClick={open(m)}
          >
            {m.number}
          </span>
        ))
      ) : (
        <>
          {marks.shown.map((m) => (
            <span
              key={m.key}
              className={`wd-rail-pr-mark wd-rail-pr-mark-${m.tone}`}
              role="link"
              tabIndex={-1}
              aria-label={m.label}
              title={plain ? undefined : `${m.label}\nClick to open it`}
              onClick={open(m)}
            />
          ))}
          {marks.more.length > 0 && (
            <span
              className="wd-rail-pr-more"
              title={plain ? undefined : marks.more.map((m) => m.label).join('\n')}
              aria-label={`${marks.more.length} more: ${marks.more.map((m) => m.label).join(', ')}`}
            >
              +{marks.more.length}
            </span>
          )}
        </>
      )}
    </span>
  );
}

export function PrChips({ prs, link = false }: { prs: PrInfo[]; link?: boolean }) {
  if (prs.length === 0) return null;
  return (
    <>
      {prs.map((p) => {
        // A pill says one thing: this PR is open (or a draft). Its checks are
        // not shown here; failing CI has its own strip on the session.
        const label = `#${p.number}`;
        const title = `${p.repoAlias} #${p.number} — ${p.isDraft ? 'draft' : 'open'}: ${p.title}`;
        const cls = prChipClass(null, p.isDraft ? ' wd-pr-chip-draft' : '');
        return link ? (
          <a
            key={`${p.repoAlias}#${p.number}`}
            className={cls}
            href={p.url}
            target="_blank"
            rel="noreferrer"
            title={title}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </a>
        ) : (
          // Inside a row that is itself a button (the rail, the inbox), where a
          // link isn't allowed: opens the PR without also selecting the row.
          <span
            key={`${p.repoAlias}#${p.number}`}
            className={cls + ' wd-pr-chip-open'}
            title={`${title}\nClick to open it`}
            role="link"
            onClick={(e) => {
              e.stopPropagation();
              e.preventDefault();
              window.open(p.url, '_blank', 'noopener');
            }}
          >
            {label}
          </span>
        );
      })}
    </>
  );
}

export function DiffStatChip({ session }: { session: SessionSummary }) {
  const text = formatDiffStat(session);
  if (!text) return null;
  const d = session.diffStat!;
  return (
    <span className="wd-diffstat" title={`${d.files} file${d.files === 1 ? '' : 's'} changed`}>
      <span className="wd-diffstat-add">+{d.added}</span> <span className="wd-diffstat-del">−{d.deleted}</span>
    </span>
  );
}

export { formatTokens } from '../../utils/tokens.js';
import { formatTokens } from '../../utils/tokens.js';

/** Where a conversation's fill level starts to matter (shared with the PR watch's notes). */
export { CONTEXT_WARN, CONTEXT_FULL } from '../../state/session-display.js';
import { CONTEXT_FULL, CONTEXT_WARN } from '../../state/session-display.js';
import { branchLabel, branchNote, branchTitle, branchUnpushed, headerBranches } from '../../state/branches.js';

/**
 * "Context 62%" with a small bar: how full the session's Claude
 * conversation is. Near the window Claude compacts it (and answers get
 * vaguer before that), so past 70% it's worth wrapping up and starting a
 * fresh conversation for the next task.
 */
export function ContextChip({ session, quiet = false }: { session: SessionSummary; quiet?: boolean }) {
  const c = session.context;
  if (!c || c.window <= 0) return null;
  const ratio = Math.min(1, c.used / c.window);
  const pct = Math.round(ratio * 100);
  const level = ratio >= CONTEXT_FULL ? 'full' : ratio >= CONTEXT_WARN ? 'warn' : 'ok';
  // Quiet (the session header): only once it's worth acting on.
  if (quiet && level === 'ok') return null;
  const advice =
    level === 'ok'
      ? ''
      : `\nNearly full: ${agentName(session)} will compact it soon. For the next task, start fresh (dirigent tree … --fresh, or /clear).`;
  return (
    <span
      className={`wd-ctx wd-ctx-${level}`}
      title={`${formatTokens(c.used)} of ${formatTokens(c.window)} tokens in this conversation${c.model ? ` (${c.model})` : ''}.${advice}`}
    >
      <span className="wd-ctx-bar" aria-hidden>
        <span className="wd-ctx-fill" style={{ width: `${pct}%` }} />
      </span>
      Context {pct}%
    </span>
  );
}

/** Hover text: which files, shared with which session. */
export function overlapTitle(session: SessionSummary): string {
  return (
    (session.overlaps ?? [])
      .map((o) => {
        const more = o.count > o.files.length ? `, and ${o.count - o.files.length} more` : '';
        return `Also changed by ${o.target} · ${o.branch}:\n  ${o.files.map((f) => `${f.repo}/${f.path}`).join('\n  ')}${more}`;
      })
      .join('\n\n') + '\n\nThese will conflict when both merge.'
  );
}

/**
 * "⚠ Same files as chore/deps-update": another live session changes some
 * of the same files, so the second of the two to merge will conflict.
 * With `onOpen` (the session header) each name opens that session; in
 * rows (which are buttons themselves) it's plain text with the list on hover.
 */
/**
 * Where the session's Claude runs right now — your terminal, or the app —
 * and a warning when two run on one conversation. `compact` for the rail.
 */
export function ClaudesChip({ session, compact, quiet = false }: { session: SessionSummary; compact?: boolean; quiet?: boolean }) {
  const c = session.agents ?? session.claudes;
  if (!c) return null;
  // Quiet (the session header): running in the dashboard is the normal case;
  // say so only for two at once, or one in a terminal outside it.
  if (quiet && !c.duplicate && !c.inTerminal) return null;
  const name = agentName(session);
  const where = [
    c.inTerminal ? `${c.inTerminal > 1 ? `${c.inTerminal}× ` : ''}terminal` : '',
    c.inApp ? `${c.inApp > 1 ? `${c.inApp}× ` : ''}app` : '',
  ]
    .filter(Boolean)
    .join(' + ');
  const title = c.duplicate
    ? `More than one ${name} is running on this conversation. They would both write to it: close all but one (/exit in its terminal tab).`
    : `${name} is running (${c.busy ? 'busy' : 'at its prompt'}) in ${where}.`;
  if (c.duplicate) {
    return (
      <span className="wd-claudes wd-claudes-dup" title={title}>
        <span aria-hidden>⚠</span> {compact ? `2× ${name}` : `Two of ${name} on one conversation (${where})`}
      </span>
    );
  }
  return (
    <span className={'wd-claudes' + (c.busy ? ' wd-claudes-busy' : '')} title={title}>
      {compact ? (c.inTerminal ? '▣ terminal' : '▣ app') : `Running in ${where}`}
    </span>
  );
}

/**
 * Where it sits in a stack (stack.ts): "⤷ on feat/x" — the session it was
 * made from, whose new commits it takes in — and "2 stacked on this".
 */
export function StackChip({ session, onOpen }: { session: SessionSummary; onOpen?: (id: string) => void }) {
  const parent = session.stackedOn;
  const children = session.stackedChildren ?? 0;
  if (!parent && !children) return null;
  return (
    <span
      className="wd-stack"
      title="Stacked sessions: one made from another session's branch builds on it, and takes in its new commits (when idle and clean)."
    >
      {parent && (
        <span>
          <span aria-hidden>⤷</span> on{' '}
          {onOpen ? (
            <button type="button" className="wd-overlap-link" onClick={() => onOpen(parent.id)}>
              {parent.title ?? parent.branch}
            </button>
          ) : (
            <span className="wd-overlap-name">{parent.title ?? parent.branch}</span>
          )}
        </span>
      )}
      {parent && children > 0 && ' · '}
      {children > 0 && <span>{children} stacked on this</span>}
    </span>
  );
}

export function OverlapChip({ session, onOpen }: { session: SessionSummary; onOpen?: (id: string) => void }) {
  const list = session.overlaps ?? [];
  if (list.length === 0) return null;
  const files = list.reduce((n, o) => n + o.count, 0);
  return (
    <span className="wd-overlap" title={overlapTitle(session)}>
      <span aria-hidden>⚠</span> Same files as{' '}
      {list.slice(0, 2).map((o, i) => (
        <span key={o.sessionId}>
          {i > 0 && ', '}
          {onOpen ? (
            <button type="button" className="wd-overlap-link" onClick={() => onOpen(o.sessionId)}>
              {o.branch}
            </button>
          ) : (
            <span className="wd-overlap-name">{o.branch}</span>
          )}
        </span>
      ))}
      {list.length > 2 && ` +${list.length - 2}`}
      <span className="wd-overlap-count">
        {' '}
        ({files} file{files === 1 ? '' : 's'})
      </span>
    </span>
  );
}

/** "Needs your input · 4m — Claude needs your permission to use Bash". */
/** Its status, how long, and (`summary`) its last summary line — the session header leaves that out: it's the
 *  rail's tooltip and the Sessions table's, and on the page it was read by nobody (reported). */
export function StatusLine({ session, summary = true }: { session: SessionSummary; summary?: boolean }) {
  const kind = displayStatus(session);
  const a = session.attention;
  const since = a ? relativeTime(a.since) : relativeTime(lastActiveAt(session));
  return (
    <span className={`wd-status-line wd-status-line-${kind}`} title={statusHint(kind)}>
      <StatusIcon kind={kind} />
      <span className="wd-status-label">{DISPLAY_LABEL[kind]}</span>
      {since && <span className="wd-status-since"> · {since}</span>}
      {a?.stale && (
        <span className="wd-status-since" title="No activity for 15 minutes">
          {' '}
          (quiet)
        </span>
      )}
      {summary && a?.summary && <span className="wd-status-summary"> — {a.summary}</span>}
    </span>
  );
}

/**
 * "on fix/terminal-encryption-key-nexo": the branch its worktree is really on,
 * when that isn't the one the session started on (Claude switched, or you
 * did). Ship and the PR watch follow the real one; this is so you see it too.
 */
export function otherBranchText(session: SessionSummary): string | null {
  const other = session.onOtherBranch ?? [];
  if (other.length === 0) return null;
  const on = (o: (typeof other)[number]) => (o.noGit ? 'not a git checkout any more' : `on ${o.branch ?? 'a detached HEAD'}`);
  return session.isGroup ? other.map((o) => `${o.repo} ${on(o)}`).join(', ') : on(other[0]);
}

export function OtherBranchChip({ session }: { session: SessionSummary }) {
  const text = otherBranchText(session);
  if (!text) return null;
  return (
    <span
      className={badgeClass('tag', 'warn', 'wd-other-branch')}
      title={
        (session.onOtherBranch ?? []).some((o) => o.noGit)
          ? `Its folder has no git left in it: removing the worktree stopped halfway (a file in use). dirigent tree ${session.target} ${session.branch} makes it again, with the files that were left.`
          : `Started on ${session.branch}; its worktree is ${text} now. Ship, CI and the diffs use the branch that's checked out.`
      }
    >
      {text}
    </span>
  );
}

/**
 * The Claude account a session runs on (the session header's strip): one that isn't the default always, the default
 * one too once several accounts exist (`accounts`, handed in: with one account there is nothing to tell apart). Its
 * organisation follows the name when known ("default · Acme"); the tooltip says who it is logged in as.
 * A click opens Claude account… when it can (more than one account exists).
 */
export function AccountChip({ session, onOpen, accounts }: { session: SessionSummary; onOpen?: () => void; accounts?: KnownAccounts }) {
  const account = session.account ?? DEFAULT_ACCOUNT;
  // The accounts handed in are those of an agent that has them: a session of another agent (no accounts) is not on one.
  const known = hasAccounts(session) ? accounts : null;
  if (!showsAccountChip(account, hasMultipleAccounts(known))) return null;
  const identity = identityOf(known, account);
  const who = loggedInAsText(identity);
  const title =
    `Its ${agentName(session)} runs on the “${account}” account.` + (who ? ` ${who}` : '') + (onOpen ? ' Click to change it.' : '');
  // The status line's chip style (the stack chip's): muted text, the account a link when it opens the dialog.
  return (
    <span className="wd-stack wd-account-chip" title={title}>
      account:{' '}
      {onOpen ? (
        <button type="button" className="wd-overlap-link" onClick={onOpen}>
          {account}
        </button>
      ) : (
        <span className="wd-overlap-name">{account}</span>
      )}
      {identity?.organization && <span className="wd-account-org"> · {identity.organization}</span>}
    </span>
  );
}

/**
 * "Branches: fix/a (checked out) 1 commit · not pushed · fix/b 1 commit · not pushed · feat/x PR #3592 merged":
 * every branch the session worked on, when more than one (session-branches.ts) — Claude often moves on to a new
 * branch in the same worktree once a PR merges, and the earlier work must not look gone. A click shows that
 * branch's changes in the Diff tab.
 */
export function BranchesLine({ session, onShow }: { session: SessionSummary; onShow?: (repo: string, name: string) => void }) {
  const list = headerBranches(session);
  if (list.length < 2) return null;
  return (
    <div className="wd-branches-line" aria-label="Branches it worked on">
      <span className="wd-branches-label">Branches:</span>
      {list.map((b) => {
        const note = branchNote(b, false);
        return (
          <span
            key={`${b.repo}\u0000${b.name}`}
            className={'wd-branch' + (b.current ? ' wd-branch-current' : '') + (branchUnpushed(b) ? ' wd-branch-unpushed' : '')}
            title={branchTitle(b)}
          >
            {onShow && !b.current ? (
              <button type="button" className="wd-overlap-link" onClick={() => onShow(b.repo, b.name)}>
                {branchLabel(b, session.isGroup)}
              </button>
            ) : (
              <span className="wd-branch-name">{branchLabel(b, session.isGroup)}</span>
            )}
            {b.current && <span className="wd-branch-tag"> (checked out)</span>}
            {note && <span className="wd-branch-note"> {note}</span>}
            {b.pr && (
              <a
                className={prChipClass(b.pr.kind)}
                href={b.pr.url}
                target="_blank"
                rel="noreferrer"
                title={`Open #${b.pr.number}: ${stagePhrase(b.pr.kind)}`}
              >
                #{b.pr.number} · {stagePhrase(b.pr.kind)}
              </a>
            )}
          </span>
        );
      })}
    </div>
  );
}
