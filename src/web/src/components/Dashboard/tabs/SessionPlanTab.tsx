import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { PlanMode, PlanWire } from '../../../../../core/plan/plan-types.js';
import {
  fetchPlanExport,
  fetchPlanRevision,
  fetchSessionPlan,
  postPlanAnswer,
  postPlanApprove,
  postPlanComment,
  postPlanCritic,
  postPlanMode,
  postPlanRequestChanges,
  postPlanResolve,
  postPlanSeen,
  type PlanRevisionWire,
  type SessionSummary,
} from '../../../api/client.js';
import { useSse } from '../../../api/events.js';
import { PlanCode } from '../../Plan/PlanCode.js';
import { PlanDataModel } from '../../Plan/PlanDataModel.js';
import { PlanDecisions } from '../../Plan/PlanDecisions.js';
import { PlanHeader, type PlanBusy } from '../../Plan/PlanHeader.js';
import { PlanIntent } from '../../Plan/PlanIntent.js';
import { PlanResultSection } from '../../Plan/PlanResult.js';
import { PlanRisks } from '../../Plan/PlanRisks.js';
import { PlanSince } from '../../Plan/PlanSince.js';
import { ElementThreads, PlanThreadsProvider } from '../../Plan/PlanThreads.js';
import { ThreadList } from '../../Plan/PlanThreadList.js';
import { ask } from '../../../state/ask.js';
import { Badge, Button, SectionTitle, Select } from '../../../ui/index.js';
import { planDomId, type PlanElementThreadsProps, type PlanMark, type PlanSectionProps } from '../../../state/plan/common.js';
import { diffMarks, diffSummary } from '../../../state/plan/diff.js';
import {
  approveHint,
  deliveryLine,
  criticLine,
  modeChoices,
  planSizeOf,
  reopenQuestion,
  sizeLine,
  staleLine,
} from '../../../state/plan/header.js';
import { lintRows, sectionHeadMeta, sectionOf, sections, type PlanSectionInfo, type PlanSectionKey } from '../../../state/plan/sections.js';
import { threadsByAnchor } from '../../../state/plan/threads.js';

// ---------------------------------------------------------------------------------------------------------------
// The slots: what the Data model, Code added, Decisions and Result sections, and an element's threads, are drawn
// with. Each gets `PlanSectionProps` (state/plan/); the data model, the code and the decisions get the element
// threads too, to place beside each element. The plan against the result is components/Plan/PlanResult.tsx.

/** The data model (components/Plan/PlanDataModel.tsx), with the element threads it places beside each element. */
function DataModelSection(p: PlanSectionProps) {
  return <PlanDataModel {...p} Threads={planSlots.elementThreads} />;
}

/** The call trees, contracts and tests (components/Plan/PlanCode.tsx). */
function CodeSection(p: PlanSectionProps) {
  return <PlanCode {...p} Threads={planSlots.elementThreads} />;
}

/** The decisions with their options, answers and notes (components/Plan/PlanDecisions.tsx). */
function DecisionsSection(p: PlanSectionProps) {
  return <PlanDecisions {...p} Threads={planSlots.elementThreads} />;
}

/** Where the sections drawn elsewhere plug in (each receives `PlanSectionProps`; an element's threads, with its anchor). */
export const planSlots: {
  dataModel: ComponentType<PlanSectionProps>;
  code: ComponentType<PlanSectionProps>;
  decisions: ComponentType<PlanSectionProps>;
  result: ComponentType<PlanSectionProps>;
  elementThreads: ComponentType<PlanElementThreadsProps>;
  threadList: ComponentType<PlanSectionProps>;
} = {
  dataModel: DataModelSection,
  code: CodeSection,
  decisions: DecisionsSection,
  result: PlanResultSection,
  elementThreads: ElementThreads,
  threadList: ThreadList,
};

// ---------------------------------------------------------------------------------------------------------------
// The sections drawn here: Intent, Risks, Checks

function ChecksSection({
  lint,
  focus,
}: {
  lint: Array<{ id: string; anchor: string; level: 'warn' | 'note'; text: string; label: string }>;
  focus: (a: string) => void;
}) {
  return (
    <ul className="plan-list plan-checks">
      {lintRows(lint).map((f) => (
        <li key={f.id} className="plan-check">
          <Badge kind="status" tone={f.level === 'warn' ? 'warn' : 'neutral'} className="plan-check-level">
            {f.level === 'warn' ? 'warning' : 'note'}
          </Badge>
          <span className="plan-check-text">{f.text}</span>
          <Button variant="link" tone="muted" className="plan-check-on" onClick={() => focus(f.anchor)} title="Show it in the plan">
            {f.label}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** A section: its heading (a button that folds it, the count and a quiet line), and its body while open. */
function PlanSectionView({
  info,
  open,
  onToggle,
  onToAnswer,
  children,
}: {
  info: PlanSectionInfo;
  open: boolean;
  onToggle: () => void;
  onToAnswer?: () => void;
  children: ReactNode;
}) {
  const bodyId = `plan-section-${info.key}`;
  const meta = sectionHeadMeta(info);
  return (
    <section className={`plan-section plan-section-${info.key}`} data-section={info.key}>
      <SectionTitle
        className="plan-section-head"
        meta={
          meta || info.toAnswer > 0 ? (
            <>
              {meta}
              {info.toAnswer > 0 && (
                <>
                  {' '}
                  <Button variant="link" className="plan-to-answer" onClick={onToAnswer} title="Go to the first decision still to answer">
                    <Badge kind="status" tone="warn">
                      {info.toAnswer} to answer
                    </Badge>
                  </Button>
                </>
              )}
            </>
          ) : undefined
        }
      >
        <Button
          variant="link"
          tone="inherit"
          className="plan-section-toggle"
          aria-expanded={open}
          {...(open ? { 'aria-controls': bodyId } : {})}
          onClick={onToggle}
        >
          <span className="plan-caret" aria-hidden>
            {open ? '▾' : '▸'}
          </span>
          {info.title}
        </Button>
      </SectionTitle>
      {open && (
        <div className="plan-section-body" id={bodyId}>
          {children}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The tab

type Busy = PlanBusy;
type Where = 'header' | 'mode' | 'critic';

/**
 * A session's Plan tab: the plan its agent submitted (`dirigent plan submit`), to read, comment on, answer and approve —
 * or send back with Request changes. With none yet, what plan mode is and its select. Plan text is shown as text
 * (the approach through the sanitizing Markdown), never as HTML.
 */
export function SessionPlanTab({ session }: { session: SessionSummary }) {
  const id = session.id;
  const archived = !!session.archivedAt;
  const [wire, setWire] = useState<PlanWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** An earlier revision being read (null: the current one). */
  const [reading, setReading] = useState<PlanRevisionWire | null>(null);
  /** Sections you opened or closed (the rest as `sections` says). */
  const [opened, setOpened] = useState<Partial<Record<PlanSectionKey, boolean>>>({});
  const [focused, setFocused] = useState<{ anchor: string; seq: number } | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [failed, setFailed] = useState<{ where: Where; text: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  const request = useRef(0);
  const load = useCallback(() => {
    const n = ++request.current;
    fetchSessionPlan(id).then(
      (w) => {
        if (n !== request.current) return;
        setWire(w);
        setError(null);
      },
      (e: Error) => {
        if (n === request.current) setError(e.message);
      },
    );
  }, [id]);
  useEffect(load, [load]);
  useSse('/events', {
    events: {
      'session-plan-changed': (d: unknown) => {
        if ((d as { sessionId?: unknown } | null)?.sessionId === id) load();
      },
    },
  });
  // Back to the window (another app, another tab): read it again, an event may have been missed meanwhile.
  useEffect(() => {
    const again = () => {
      if (!document.hidden) load();
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  // Shown with a plan in review you haven't seen: you have now (it stays owed until you act).
  const unseen = session.plan?.status === 'review' && !session.plan.seen;
  const unseenRev = session.plan?.rev;
  useEffect(() => {
    if (unseen) void postPlanSeen(id);
  }, [id, unseen, unseenRev]);

  // A focused element: its section opens (below), and a folded card holding it (a neighbour shown for context, a
  // `<details>`) unfolds; then it is brought into view and lit for a moment — without the glide when motion is reduced.
  const focus = useCallback((anchor: string) => {
    setOpened((o) => ({ ...o, [sectionOf(anchor)]: true }));
    setFocused((f) => ({ anchor, seq: (f?.seq ?? 0) + 1 }));
  }, []);
  useEffect(() => {
    if (!focused) return;
    const el =
      document.getElementById(planDomId(focused.anchor)) ??
      document.querySelector<HTMLElement>(`.plan-section[data-section="${sectionOf(focused.anchor)}"]`);
    if (!el) return;
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    el.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
    el.classList.remove('plan-focused');
    void el.offsetWidth; // the same element again: start its light over
    el.classList.add('plan-focused');
    const t = setTimeout(() => el.classList.remove('plan-focused'), 1500);
    return () => {
      clearTimeout(t);
      el.classList.remove('plan-focused');
    };
  }, [focused]);

  const act = (what: Exclude<Busy, null>, where: Where, run: () => Promise<string | void>) => {
    setBusy(what);
    setFailed(null);
    setDone(null);
    run()
      .then(
        (said) => {
          if (said) setDone(said);
          load();
        },
        (e: Error) => setFailed({ where, text: e.message }),
      )
      .finally(() => setBusy(null));
  };
  const setMode = (value: string) =>
    act('mode', 'mode', () => postPlanMode(id, value === 'default' ? null : (value as PlanMode)).then(() => undefined));
  /** The revision on screen: Approve and Request changes are on that one, and refused once there is a newer. */
  const shownRev = () => wire?.current?.rev ?? 0;
  const approve = () => act('approve', 'header', () => postPlanApprove(id, shownRev()).then((r) => deliveryLine('approve', r)));
  const requestChanges = () =>
    act('changes', 'header', () => postPlanRequestChanges(id, shownRev()).then((r) => deliveryLine('changes', r)));
  // An approved plan sent back: its agent may be editing already, so it is asked first.
  const reopen = (w: PlanWire) =>
    void ask(reopenQuestion(w), { ok: 'Reopen' }).then((yes) => {
      if (!yes) return;
      act('changes', 'header', () =>
        postPlanRequestChanges(id, shownRev()).then(
          (r) =>
            `Reopened: ${r.sent} comment${r.sent === 1 ? '' : 's'} went to the agent with your answers. Its edits are held until you approve its next revision.`,
        ),
      );
    });
  const runCritic = () => act('critic', 'critic', () => postPlanCritic(id).then(() => undefined));
  const readRevision = (n: number) => {
    setFailed(null);
    if (!wire?.current || n === wire.current.rev) return setReading(null);
    setBusy('revision');
    fetchPlanRevision(id, n)
      .then(setReading, (e: Error) => setFailed({ where: 'header', text: e.message }))
      .finally(() => setBusy(null));
  };
  const copyMarkdown = () => {
    const flash = (v: 'ok' | 'failed') => {
      setCopied(v);
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(null), 2000);
    };
    fetchPlanExport(id, 'md')
      .then((text) => navigator.clipboard.writeText(text))
      .then(
        () => flash('ok'),
        (e: Error) => {
          flash('failed');
          setFailed({ where: 'header', text: `Couldn't copy it: ${e.message}` });
        },
      );
  };

  // What the sections get: the comment, resolve and answer calls reject with the server's words.
  const onComment = useCallback(
    async (anchor: string, body: string, parentId?: string) => {
      await postPlanComment(id, { anchor, body, ...(parentId ? { parentId } : {}) });
      load();
    },
    [id, load],
  );
  const onResolve = useCallback(
    async (threadId: string, resolved: boolean) => {
      await postPlanResolve(id, threadId, resolved);
      load();
    },
    [id, load],
  );
  const onAnswer = useCallback(
    async (decision: string, option: string, note?: string) => {
      await postPlanAnswer(id, decision, option, note);
      load();
    },
    [id, load],
  );

  const threads = useMemo(() => threadsByAnchor(wire?.threads ?? []), [wire]);
  const marks = useMemo(() => (reading ? new Map<string, PlanMark>() : diffMarks(wire?.current?.diff)), [wire, reading]);

  if (!wire) {
    return (
      <div className="plan-tab">
        <p className={error ? 'wd-tab-error' : 'wd-start-note plan-loading'}>{error ?? 'Loading…'}</p>
      </div>
    );
  }

  const choices = modeChoices(wire.mode);
  const modeSelect = (
    <Select
      compact
      aria-label="Plan mode for this session"
      className="plan-mode"
      value={choices.value}
      disabled={busy === 'mode' || archived}
      onChange={(e) => setMode(e.target.value)}
      title="Whether this session's agent must plan before it edits: never, only for files that look like the data model, or always. Default: the repo's setting, else the global one."
    >
      {choices.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
  );
  const errorAt = (where: Where) =>
    failed?.where === where ? (
      <p className="plan-action-error" role="alert">
        {failed.text}
      </p>
    ) : null;

  const cur = wire.current;
  if (!cur) {
    return (
      <div className="plan-tab">
        <div className="plan-body">
          <div className="plan-none">
            <p>
              Plan mode has this session’s agent write a plan before it edits files — the data model it will change, the code it will add
              and the decisions it needs from you — and holds its edits until you approve the plan here. No plan has been submitted yet.
            </p>
            <p className="plan-none-mode">
              <span className="plan-quiet">Plan mode for this session</span> {modeSelect}
            </p>
            {errorAt('mode')}
            <p className="wd-start-note">
              The agent runs <code>dirigent plan submit</code> when its plan is ready; it shows here.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // A refresh that failed leaves the last plan on screen, maybe out of date: it is said, and Approve / Request changes wait.
  const stale = error !== null;
  const readOnly = !!reading || archived;
  const shown = reading ?? cur;
  const plan = shown.plan;
  const hint = approveHint(wire);
  const critic = criticLine(wire);
  const since = reading ? null : diffSummary(wire);
  const list = sections(wire, reading ? { plan: reading.plan, lint: reading.lint } : undefined);
  const firstToAnswer = wire.unanswered[0];
  const props: PlanSectionProps = { sessionId: id, wire, plan, readOnly, marks, threads, onComment, onResolve, onAnswer, focus };
  // Approved (this revision): said plainly, and only Reopen with changes… offered — Request changes and Approve are
  // for a plan in review.
  const approvedNow = wire.status === 'approved' && wire.approved?.rev === cur.rev ? wire.approved : null;
  const Slot = planSlots;
  const body = (key: PlanSectionKey): ReactNode => {
    switch (key) {
      case 'intent':
        return <PlanIntent {...props} Threads={Slot.elementThreads} />;
      case 'data-model':
        return <Slot.dataModel {...props} />;
      case 'code':
        return <Slot.code {...props} />;
      case 'decisions':
        return <Slot.decisions {...props} />;
      case 'risks':
        return <PlanRisks {...props} Threads={Slot.elementThreads} />;
      case 'checks':
        return <ChecksSection lint={shown.lint} focus={focus} />;
      case 'result':
        return <Slot.result {...props} />;
    }
  };

  return (
    <div className="plan-tab">
      <PlanHeader
        wire={wire}
        shown={shown}
        approvedNow={approvedNow}
        reading={!!reading}
        archived={archived}
        readOnly={readOnly}
        stale={stale}
        busy={busy}
        copied={copied}
        hint={hint}
        modeSelect={modeSelect}
        onReadRevision={readRevision}
        onCopy={copyMarkdown}
        onReopen={() => reopen(wire)}
        onRequestChanges={requestChanges}
        onApprove={approve}
      />
      {stale && (
        <p className="plan-banner" role="alert">
          {staleLine(error)}{' '}
          <Button variant="link" onClick={load}>
            Retry
          </Button>
        </p>
      )}
      {errorAt('header')}
      {errorAt('mode')}
      {done && (
        <p className="plan-action-done" role="status">
          {done}
        </p>
      )}
      <PlanThreadsProvider sessionId={id} wire={wire}>
        <div className="plan-body">
          {/* Every thread: beside the plan in a wide window, a block to unfold above it otherwise (plan.css). */}
          <Slot.threadList {...props} />
          <div className="plan-main">
            {reading && (
              <p className="plan-banner" role="status">
                You are reading revision {reading.rev} —{' '}
                <Button variant="link" onClick={() => setReading(null)}>
                  back to the current one
                </Button>
              </p>
            )}
            <p className="plan-size">{sizeLine(reading ? planSizeOf(plan) : cur.size)}</p>
            {critic && !reading && (
              <p className={`plan-critic plan-critic-${critic.tone}`} role="status">
                {critic.text}
                {critic.rerun && !archived && (
                  <>
                    {' · '}
                    <Button variant="link" disabled={busy !== null} onClick={runCritic}>
                      Run again
                    </Button>
                  </>
                )}
              </p>
            )}
            {errorAt('critic')}
            {since && <PlanSince since={since} focus={focus} />}
            {list.map((s) => {
              const open = opened[s.key] ?? s.open;
              return (
                <PlanSectionView
                  key={s.key}
                  info={s}
                  open={open}
                  onToggle={() => setOpened((o) => ({ ...o, [s.key]: !open }))}
                  {...(firstToAnswer ? { onToAnswer: () => focus(`decision:${firstToAnswer}`) } : {})}
                >
                  {body(s.key)}
                </PlanSectionView>
              );
            })}
          </div>
        </div>
      </PlanThreadsProvider>
    </div>
  );
}
