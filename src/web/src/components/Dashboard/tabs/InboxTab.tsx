import { sessionColor } from '../../../../../core/rail/rail-layout.js';
import { useMemo, useState } from 'react';
import { SnoozeUntilDialog } from '../SnoozeUntilDialog.js';
import { useNotificationPermission } from '../../../hooks/use-presence.js';
import {
  answerPermission,
  markSessionReviewSeen,
  markSessionSeen,
  type AnswerRequest,
  type SessionSummary,
  snoozeSession,
  unsnoozeSession,
} from '../../../api/client.js';
import { snoozeLabel } from '../../../../../core/rail/snooze.js';
import { isArchived, lastActiveAt, agentCan, agentName, displayStatus, waitingOnOthers } from '../../../state/session-display.js';
import { prNeedsLine } from '../../../state/pr-tab.js';
import { StatusIcon } from '../StatusIcon.js';
import { InboxFollowUp } from '../InboxFollowUp.js';
import { ColorMark } from '../ColorMark.js';
import { Mark } from '../Mark.js';
import type { RailLayout } from '../../../../../core/rail/rail-layout.js';
import type { SessionSubTab } from '../../../state/dashboard-route.js';
import { compareInbox, inboxRank } from '../../../../../core/status/attention.js';
import { waitingTab } from '../../../state/wants-you.js';
import { keyLabel } from '../../../state/keyboard.js';
import { relativeTime } from '../../../utils/time.js';
import { Menu, PageHeader } from '../../../ui/index.js';

interface Props {
  sessions: SessionSummary[];
  /** Open a session on the sub-tab that fits why it's here: the terminal to
   *  answer a question, the diff to review finished work. */
  onOpenSession: (id: string, sub: SessionSubTab, opts?: { lastTurn?: boolean }) => void;
  /** Start the review queue over the Done section. */
  onReviewAll?: () => void;
  /** Clear a finished session's unseen flag without opening it. Defaults
   *  to the API call; injectable for tests. */
  onMarkSeen?: (id: string, prStage?: { kind: string; key: string } | null) => Promise<unknown>;
  /** Allow / Deny a permission prompt. Defaults to the API call. */
  onAnswer?: (id: string, req: AnswerRequest) => Promise<unknown>;
  /** The follow-up panel's calls (its reply, and the send); tests swap them. */
  followUp?: { load?: (id: string) => Promise<string | null>; send?: (id: string, body: string) => Promise<void> };
  /** The rail's places: each session's color, a square before its name. */
  layout?: Pick<RailLayout, 'places'>;
}

interface Section {
  rank: number;
  title: string;
  hint: string;
  /** Its rows' icon; none: each row's own status (what its Claude is doing). */
  kind: 'needs_input' | 'done' | null;
  /** Its rows' one action's name (where a row opens: `waitingTab`). */
  action: string;
}

/** Only what wants you: a question, finished work, what waits on you on GitHub. Everything else is in the rail. */
const SECTIONS: Section[] = [
  { rank: 0, title: 'Needs your input', hint: 'Blocked on a permission or question', kind: 'needs_input', action: 'Open' },
  { rank: 1, title: 'Done', hint: 'Finished a turn since you last opened it', kind: 'done', action: 'Review' },
  {
    rank: 2,
    title: 'Needs you',
    hint: 'A plan to review, replies to post, review threads with no answer, a PR ready to merge, conflicting or failing its checks — whatever its Claude is doing',
    kind: null,
    action: 'Open',
  },
];

/** What a row's tooltip calls the tab it opens. */
const TAB_WORDS: Partial<Record<SessionSubTab, string>> = {
  term: 'terminal',
  pr: 'PR tab',
  review: 'Review tab',
  plan: 'Plan tab',
};

type RestCounts = { working: number; background?: number; inReview: number; quiet: number; snoozed: number; waiting: number };

/** The closing line's parts, each with what it counts ("2 snoozed" can be opened). Pure. */
export function inboxRestParts(c: RestCounts): Array<{ key: keyof RestCounts; text: string }> {
  return [
    { key: 'working' as const, text: `${c.working} working` },
    { key: 'background' as const, text: `${c.background ?? 0} in background` },
    { key: 'inReview' as const, text: `${c.inReview} in review` },
    { key: 'quiet' as const, text: `${c.quiet} quiet` },
    { key: 'snoozed' as const, text: `${c.snoozed} snoozed` },
    { key: 'waiting' as const, text: `${c.waiting} waiting on others` },
  ].filter((p) => (c[p.key] ?? 0) > 0);
}

/** "they're in the list on the left." (or "it's", for one). */
const restTail = (c: RestCounts) =>
  `${c.working + (c.background ?? 0) + c.inReview + c.quiet + c.snoozed + c.waiting === 1 ? "it's" : "they're"} in the list on the left.`;

/** What the Inbox leaves to the rail, in a line: "1 working, 3 quiet — they're in the list on the left." Pure. */
export function inboxRestLine(c: RestCounts): string | null {
  const parts = inboxRestParts(c);
  return parts.length ? `${parts.map((p) => p.text).join(', ')} — ${restTail(c)}` : null;
}

/** Browser notifications need a click to ask for permission: offered once, quietly, until granted or refused. */
function NotificationOffer() {
  const { state, request } = useNotificationPermission();
  if (state !== 'default') return null;
  return (
    <button
      type="button"
      className="wd-link-button wd-notify-enable"
      onClick={request}
      title="Sessions that want you notify here (click to jump), only when you're not looking at them"
    >
      Enable notifications
    </button>
  );
}

/**
 * The attention inbox: only the sessions that want you, in the order to get
 * to them — blocked first (longest-waiting on top), then finished and not
 * looked at, then review comments. One action a row (Allow / Deny, Review,
 * Open); Snooze, Mark seen and Terminal show on hover. Everything else is
 * one line at the end, pointing to the rail. Driven by Claude's own hooks
 * (see core/status/session-status.ts).
 */
export function InboxTab({
  sessions,
  onOpenSession,
  onMarkSeen = markSessionSeen,
  onAnswer = answerPermission,
  onReviewAll,
  followUp,
  layout,
}: Props) {
  /** The finished session whose follow-up panel is open (one at a time). */
  const [following, setFollowing] = useState<string | null>(null);
  // Per session: the answer being sent, or why the server refused it.
  const [answering, setAnswering] = useState<Record<string, 'allow' | 'deny'>>({});
  const [answerError, setAnswerError] = useState<Record<string, string>>({});
  const answer = (s: SessionSummary, choice: 'allow' | 'deny') => {
    const request = s.attention?.request;
    if (!request) return;
    setAnswering((a) => ({ ...a, [s.id]: choice }));
    setAnswerError(({ [s.id]: _, ...rest }) => rest);
    onAnswer(s.id, { answer: choice, request })
      .catch((err: unknown) => setAnswerError((e) => ({ ...e, [s.id]: err instanceof Error ? err.message : String(err) })))
      .finally(() => setAnswering(({ [s.id]: _, ...rest }) => rest));
  };
  const [marking, setMarking] = useState<Set<string>>(new Set());
  const markSeen = (id: string, prStage: { kind: string; key: string } | null = null) => {
    setMarking((m) => new Set(m).add(id));
    // A failed mark leaves the row as it was; the next refresh shows the truth.
    onMarkSeen(id, prStage)
      .catch(() => {})
      .finally(() =>
        setMarking((m) => {
          const next = new Set(m);
          next.delete(id);
          return next;
        }),
      );
  };
  const { bySection, rest, tracked, snoozed, waiting } = useMemo(() => {
    const sorted = sessions.filter((s) => !isArchived(s)).sort(compareInbox);
    const bySection = new Map<number, SessionSummary[]>();
    const rest = { working: 0, background: 0, inReview: 0, quiet: 0, snoozed: 0, waiting: 0 };
    const snoozed: SessionSummary[] = [];
    const waiting: SessionSummary[] = [];
    let tracked = 0;
    for (const s of sorted) {
      const rank = inboxRank(s);
      if (s.attention || rank === 2) tracked++;
      if (rank === 6) snoozed.push(s);
      else if (rank === 7) waiting.push(s);
      else if (rank >= 3 && displayStatus(s) === 'background') rest.background++;
      else if (rank === 3) rest.working++;
      else if (rank > 3 && waitingOnOthers(s)) rest.inReview++;
      else if (rank > 3) rest.quiet++;
      else bySection.set(rank, [...(bySection.get(rank) ?? []), s]);
    }
    rest.snoozed = snoozed.length;
    rest.waiting = waiting.length;
    return { bySection, rest, tracked, snoozed, waiting };
  }, [sessions]);
  const [snoozeMenu, setSnoozeMenu] = useState<{ s: SessionSummary; x: number; y: number } | null>(null);
  const [snoozeError, setSnoozeError] = useState<string | null>(null);
  const [untilFor, setUntilFor] = useState<SessionSummary | null>(null);
  const runSnooze = (fn: () => Promise<unknown>) => {
    setSnoozeError(null);
    fn().catch((err: Error) => setSnoozeError(err.message));
  };

  const waitingCount = SECTIONS.reduce((n, sec) => n + (bySection.get(sec.rank)?.length ?? 0), 0);
  const restParts = inboxRestParts(rest);
  // "2 snoozed" / "1 waiting on others" open a short list: until when (Unsnooze), and on what.
  const [restOpen, setRestOpen] = useState<'snoozed' | 'waiting' | null>(null);
  const name = (s: SessionSummary) => (s.titleIsYours && s.title ? s.title : s.branch);

  // What the Inbox leaves to the rail, and the short lists "2 snoozed" / "1 waiting on others" open: after the
  // sections, or under the empty state's line when nothing waits.
  const restBlock = (
    <>
      {tracked > 0 && restParts.length > 0 && (
        <p className="wd-inbox-rest">
          {restParts.map((p, i) => (
            <span key={p.key}>
              {i > 0 && ', '}
              {p.key === 'snoozed' || p.key === 'waiting' ? (
                <button
                  type="button"
                  className="wd-link-button"
                  aria-expanded={restOpen === p.key}
                  onClick={() => setRestOpen((o) => (o === p.key ? null : (p.key as 'snoozed' | 'waiting')))}
                >
                  {p.text}
                </button>
              ) : (
                p.text
              )}
            </span>
          ))}{' '}
          — {restTail(rest)}
        </p>
      )}
      {restOpen === 'snoozed' && snoozed.length > 0 && (
        <ul className="wd-inbox-rest-list" aria-label="Snoozed">
          {snoozed.map((s) => (
            <li key={s.id}>
              <button type="button" className="wd-link-button" onClick={() => onOpenSession(s.id, 'term')}>
                {name(s)}
              </button>{' '}
              <span className="wd-inbox-target">{s.target}</span> <span className="wd-inbox-since">{snoozeLabel(s.snoozed!)}</span>{' '}
              <button type="button" className="wd-link-button" onClick={() => runSnooze(() => unsnoozeSession(s.id))}>
                Unsnooze
              </button>
            </li>
          ))}
        </ul>
      )}
      {restOpen === 'waiting' && waiting.length > 0 && (
        <ul className="wd-inbox-rest-list" aria-label="Waiting on others">
          {waiting.map((s) => (
            <li key={s.id}>
              <button type="button" className="wd-link-button" onClick={() => onOpenSession(s.id, 'term')}>
                {name(s)}
              </button>{' '}
              <span className="wd-inbox-target">{s.target}</span>{' '}
              <span className="wd-inbox-since">waits on {(s.blockedBy ?? []).map((b) => b.label).join(', ')}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );

  return (
    <div className="wd-dash-tab-pane wd-tab-inbox">
      <PageHeader title="Inbox" meta={waitingCount > 0 ? `${waitingCount} need${waitingCount === 1 ? 's' : ''} you` : undefined}>
        <NotificationOffer />
      </PageHeader>
      {tracked === 0 ? (
        <div className="wd-tab-empty">
          No session has reported its status yet. Status comes from Claude&apos;s hooks, which the full <code>dirigent web</code> installs
          (not the lean one <code>wd</code> starts) — they apply to Claudes started, or prompted, after that.
        </div>
      ) : waitingCount === 0 ? (
        // Nothing waits: the mark with its cue quiet, and what the agents are doing instead.
        <div className="wd-inbox-empty">
          <Mark size={40} quiet className="wd-inbox-empty-mark" />
          <p className="wd-inbox-empty-line">Nothing waits for your cue.</p>
          {restBlock}
        </div>
      ) : (
        SECTIONS.filter((sec) => bySection.get(sec.rank)?.length).map((sec, i) => (
          // The tour's Inbox stop points at the first section: what waits on you most (guided-tour.md).
          <section key={sec.rank} className={`wd-inbox-section wd-inbox-rank-${sec.rank}`} data-tour={i === 0 ? 'inbox' : undefined}>
            <h2 className="wd-inbox-section-title" title={sec.hint}>
              {sec.title} · {bySection.get(sec.rank)!.length}
              {sec.rank === 1 && onReviewAll && (
                <button
                  type="button"
                  className="wd-link-button wd-inbox-review-all"
                  onClick={onReviewAll}
                  title={`Walk them one by one, each on what its last instruction changed${keyLabel('nav.next-wants-you') ? ` (${keyLabel('nav.next-wants-you')} for the next)` : ''}`}
                >
                  Review all
                </button>
              )}
            </h2>
            <ul className="wd-inbox-list">
              {bySection.get(sec.rank)!.map((s) => {
                const request = sec.rank === 0 ? s.attention!.request : undefined;
                const canAnswer = !!request && s.ptyStatus === 'running' && agentCan(s, 'answer');
                // Where it opens: where what waits is (waitingTab — Alt+I opens the same).
                const opens = waitingTab(s);
                const opensOn = opens.sub;
                // A plan waits for your review: it holds the agent, so the row is the plan's — it opens the Plan tab, and
                // only Approve or Request changes there takes it out (no Mark seen).
                const planRow = opensOn === 'plan';
                // Only its PR's state (no replies, no threads): Mark seen takes it out until that changes.
                const prRow = sec.rank === 2 && !planRow && !s.openReviewThreads && !s.replyDrafts && !!s.prStage;
                // Its icon is what its Claude is doing; the section says what waits on you.
                const kind = sec.kind ?? displayStatus(s);
                // Only its own review waits (nothing on its PRs): the row is the review's — it opens there, and Mark seen clears it.
                const reviewRow = opensOn === 'review';
                const open = () => onOpenSession(s.id, opensOn, opens.lastTurn ? { lastTurn: true } : undefined);
                return (
                  <li key={s.id} className="wd-inbox-item">
                    <button
                      type="button"
                      className="wd-inbox-row"
                      onClick={open}
                      title={`Open ${s.target} · ${s.branch} (${TAB_WORDS[opensOn] ?? 'diff'})`}
                    >
                      <StatusIcon kind={kind} />
                      <span className="wd-inbox-name">
                        <ColorMark color={sessionColor(layout, s)} />
                        <span className="wd-inbox-branch">{s.titleIsYours && s.title ? s.title : s.branch}</span>
                        <span className="wd-inbox-target">{s.target}</span>
                      </span>
                      <span className="wd-inbox-summary">
                        {answerError[s.id] ? (
                          <span className="wd-inbox-answer-error" role="alert">
                            {answerError[s.id]}
                          </span>
                        ) : sec.rank === 2 ? (
                          <span className="wd-inbox-owed">{prNeedsLine(s) ?? s.prStage?.text}</span>
                        ) : request ? (
                          <code className="wd-inbox-request" title={`${request.tool}: ${request.detail}`}>
                            <span className="wd-inbox-request-tool">{request.tool}</span> {request.detail}
                          </code>
                        ) : (
                          (s.attention!.summary ?? '')
                        )}
                      </span>
                      <span className="wd-inbox-since">{relativeTime(sec.rank === 2 ? lastActiveAt(s) : s.attention!.since)}</span>
                    </button>
                    <span className="wd-inbox-actions">
                      {/* On hover: what you do now and then. */}
                      <span className="wd-inbox-more">
                        {sec.rank === 1 && (
                          <button
                            type="button"
                            className="wd-link-button"
                            aria-expanded={following === s.id}
                            onClick={() => setFollowing((f) => (f === s.id ? null : s.id))}
                            title="Read what it said and tell it what to do next, without leaving the Inbox"
                          >
                            Follow up
                          </button>
                        )}
                        {reviewRow && (
                          <button
                            type="button"
                            className="wd-link-button"
                            onClick={() => void markSessionReviewSeen(s.id)}
                            title="Clear it from the inbox without opening the review"
                          >
                            Mark seen
                          </button>
                        )}
                        {!reviewRow && (sec.rank === 1 || prRow) && (
                          <button
                            type="button"
                            className="wd-link-button"
                            disabled={marking.has(s.id)}
                            onClick={() => markSeen(s.id, prRow ? s.prStage : null)}
                            title="Clear it from the inbox without opening it"
                          >
                            {marking.has(s.id) ? 'Marking…' : 'Mark seen'}
                          </button>
                        )}
                        <button
                          type="button"
                          className="wd-link-button"
                          title="Out of the Inbox for a while, or until it changes"
                          onClick={(e) => {
                            const r = e.currentTarget.getBoundingClientRect();
                            setSnoozeMenu({ s, x: r.left, y: r.bottom + 2 });
                          }}
                        >
                          Snooze
                        </button>
                        {opensOn !== 'term' && (
                          <button type="button" className="wd-link-button" onClick={() => onOpenSession(s.id, 'term')}>
                            Terminal
                          </button>
                        )}
                      </span>
                      {canAnswer ? (
                        <>
                          <button
                            type="button"
                            className="wd-row-action wd-row-action-allow"
                            disabled={!!answering[s.id]}
                            onClick={() => answer(s, 'allow')}
                            title="Press Yes in its terminal — only if the prompt on screen is still this one"
                          >
                            {answering[s.id] === 'allow' ? 'Allowing…' : 'Allow'}
                          </button>
                          <button
                            type="button"
                            className="wd-row-action wd-row-action-danger"
                            disabled={!!answering[s.id]}
                            onClick={() => answer(s, 'deny')}
                            title={`Say No; ${agentName(s)} stops and waits for you to say what to do instead`}
                          >
                            {answering[s.id] === 'deny' ? 'Denying…' : 'Deny'}
                          </button>
                        </>
                      ) : (
                        <button type="button" className="wd-row-action" onClick={open}>
                          {sec.action}
                        </button>
                      )}
                    </span>
                    {sec.rank === 1 && following === s.id && (
                      <InboxFollowUp
                        session={s}
                        onClose={() => setFollowing(null)}
                        onSent={() => {
                          setFollowing(null);
                          markSeen(s.id);
                        }}
                        {...(followUp?.load ? { load: followUp.load } : {})}
                        {...(followUp?.send ? { send: followUp.send } : {})}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
      {snoozeError && <div className="wd-tab-empty wd-tab-error">{snoozeError}</div>}
      {waitingCount > 0 && restBlock}
      {snoozeMenu && (
        <Menu
          x={snoozeMenu.x}
          y={snoozeMenu.y}
          onClose={() => setSnoozeMenu(null)}
          items={[
            { label: '2 hours', run: () => runSnooze(() => snoozeSession(snoozeMenu.s, '2h')) },
            { label: 'Until tomorrow 9:00', run: () => runSnooze(() => snoozeSession(snoozeMenu.s, 'tomorrow')) },
            { label: 'Until it changes', run: () => runSnooze(() => snoozeSession(snoozeMenu.s, 'change')) },
            { label: 'Until…', run: () => setUntilFor(snoozeMenu.s) },
          ]}
        />
      )}
      {untilFor && (
        <SnoozeUntilDialog
          onClose={() => setUntilFor(null)}
          onPick={(until) => {
            const x = untilFor;
            setUntilFor(null);
            runSnooze(() => snoozeSession(x, { until }));
          }}
        />
      )}
    </div>
  );
}
