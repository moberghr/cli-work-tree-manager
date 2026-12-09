import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import {
  ANSWER_SETTLE_MS,
  choiceLine,
  decisionState,
  nextUnanswered,
  toAnswerLine,
  withPick,
  type DecisionView,
} from '../../state/plan/decisions.js';
import { Badge, Button, TextArea } from '../../ui/index.js';
import { PlanMarkBadge } from './PlanBadges.js';
import { noteDraftKey, planDrafts } from './PlanThreads.js';

/** An answer on its way: the option picked, and whether the server took it (it holds until the plan is read again). */
type Pick = { option: string; done: boolean };

/**
 * A choice sent as the tab went (nobody left to show a refusal to) and refused: kept by session and decision until the
 * tab is drawn again, which shows it once.
 */
const refusedBySession = new Map<string, Map<string, string>>();

const without = <T,>(rec: Record<string, T>, key: string): Record<string, T> => {
  const { [key]: _gone, ...rest } = rec;
  return rest;
};

/**
 * The Decisions section of the Plan tab: how many are still to answer (and the next one, and "Accept all defaults"
 * behind one confirm), then a card per decision — its question, the element it is about, the agent's reasoning, its
 * options as a radio group (the agent's default tagged), a note for the agent. Choosing an option shows at once and is
 * sent once the choice settles (`ANSWER_SETTLE_MS`; at once when focus leaves the options or the tab goes), taken back
 * with the server's refusal. A note typed is kept with the session's drafts until saved. Approved, or read only:
 * nothing can be changed.
 */
export function PlanDecisions({ Threads, ...p }: PlanSectionProps & { Threads: ComponentType<PlanElementThreadsProps> }) {
  // The notes typed and not saved yet live with the session's drafts: leaving the tab (or the session) loses none.
  const drafts = planDrafts(p.sessionId);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [notes, setNotes] = useState<Record<string, string>>(() => {
    const kept: Record<string, string> = {};
    for (const d of p.plan.decisions) {
      const v = drafts.get(noteDraftKey(d.id));
      if (v !== undefined) kept[d.id] = v;
    }
    return kept;
  });
  const [errors, setErrors] = useState<Record<string, string>>(() => {
    const kept: Record<string, string> = {};
    for (const [id, reason] of refusedBySession.get(p.sessionId) ?? []) kept[id] = `Your last choice was not saved: ${reason}`;
    return kept;
  });
  // Said once: drawn above, forgotten now.
  useEffect(() => {
    refusedBySession.delete(p.sessionId);
  }, [p.sessionId]);
  const [saved, setSaved] = useState<Record<string, 'saving' | 'saved'>>({});
  const [lastNext, setLastNext] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [allBusy, setAllBusy] = useState(false);
  const queue = useRef(new Map<string, Promise<boolean>>());
  /** Options chosen and not sent yet (ANSWER_SETTLE_MS), by decision: the option, and the note as it was then. */
  const pending = useRef(new Map<string, { option: string; note: string; timer: ReturnType<typeof setTimeout> }>());
  // The plan read again: the answers taken are in it now.
  useEffect(() => {
    setPicks((ps) => (Object.values(ps).some((x) => x.done) ? Object.fromEntries(Object.entries(ps).filter(([, x]) => !x.done)) : ps));
  }, [p.wire]);
  // The tab goes (another tab, another session) with a choice still settling: it is sent now. Nobody is left to show a
  // refusal to; the decision shows unanswered when the tab is opened again.
  const waiting = pending.current;
  const onAnswer = p.onAnswer;
  const sessionId = p.sessionId;
  useEffect(
    () => () => {
      for (const [id, x] of waiting) {
        clearTimeout(x.timer);
        onAnswer(id, x.option, drafts.get(noteDraftKey(id)) ?? x.note).catch((e: Error) => {
          const m = refusedBySession.get(sessionId) ?? new Map<string, string>();
          m.set(id, e.message);
          refusedBySession.set(sessionId, m);
        });
      }
      waiting.clear();
    },
    [waiting, onAnswer, drafts, sessionId],
  );

  const locked = p.readOnly || p.wire.status === 'approved';
  const views = decisionState(p.wire, p.plan).map((d) => withPick(d, picks[d.id]?.option));
  if (views.length === 0) return <p className="wd-start-note">The plan asks you nothing.</p>;
  const order = views.map((d) => d.id);
  const open = views.filter((d) => !d.answered).map((d) => d.id);
  const noteOf = (d: DecisionView) => notes[d.id] ?? d.note ?? '';

  const answer = (id: string, option: string, note: string): Promise<boolean> => {
    setPicks((ps) => ({ ...ps, [id]: { option, done: false } }));
    setErrors((e) => without(e, id));
    // One decision's answers go one after another (a note saved on blur, then the option clicked): the last one holds.
    const before = queue.current.get(id) ?? Promise.resolve(true);
    const run = before
      .then(() => p.onAnswer(id, option, note))
      .then(
        () => {
          setPicks((ps) => (ps[id]?.option === option ? { ...ps, [id]: { option, done: true } } : ps));
          // Saved: the draft has done its work (unless more was typed meanwhile).
          if (drafts.get(noteDraftKey(id)) === note) drafts.delete(noteDraftKey(id));
          return true;
        },
        (e: Error) => {
          setPicks((ps) => (ps[id]?.option === option && !ps[id].done ? without(ps, id) : ps));
          setErrors((x) => ({ ...x, [id]: e.message }));
          return false;
        },
      );
    queue.current.set(id, run);
    return run;
  };
  /** Send a decision's settling choice now (with its note as typed by then); nothing when none waits. */
  const flush = (id: string) => {
    const x = pending.current.get(id);
    if (!x) return;
    clearTimeout(x.timer);
    pending.current.delete(id);
    void answer(id, x.option, drafts.get(noteDraftKey(id)) ?? x.note);
  };
  const choose = (d: DecisionView, option: string) => {
    if (locked) return;
    // Shown at once; sent once the choice settles (the arrow keys choose at every step).
    setPicks((ps) => ({ ...ps, [d.id]: { option, done: false } }));
    setErrors((e) => without(e, d.id));
    const was = pending.current.get(d.id);
    if (was) clearTimeout(was.timer);
    pending.current.set(d.id, { option, note: noteOf(d), timer: setTimeout(() => flush(d.id), ANSWER_SETTLE_MS) });
  };
  const saveNote = (d: DecisionView) => {
    // A choice still settling takes the note with it.
    if (pending.current.has(d.id)) return flush(d.id);
    const note = notes[d.id];
    // Unanswered: the note goes with the choice. Unchanged: nothing to save.
    if (locked || !d.answered || note === undefined) return;
    if (note.trim() === (d.note ?? '')) {
      drafts.delete(noteDraftKey(d.id));
      return;
    }
    setSaved((s) => ({ ...s, [d.id]: 'saving' }));
    void answer(d.id, d.chosen, note).then((ok) => setSaved((s) => (ok ? { ...s, [d.id]: 'saved' } : without(s, d.id))));
  };
  const goNext = () => {
    const n = nextUnanswered(order, open, lastNext);
    if (!n) return;
    setLastNext(n);
    p.focus(`decision:${n}`);
    // Keyboard focus into its options too (it doesn't choose one).
    requestAnimationFrame(() =>
      document
        .getElementById(planDomId(`decision:${n}`))
        ?.querySelector<HTMLInputElement>('input[type="radio"]')
        ?.focus({ preventScroll: true }),
    );
  };
  const acceptAll = async () => {
    setAllBusy(true);
    for (const d of views.filter((x) => !x.answered)) {
      if (!(await answer(d.id, d.defaultId, noteOf(d)))) break;
    }
    setAllBusy(false);
    setConfirmAll(false);
  };

  return (
    <div className="plan-decisions">
      <div className="plan-decisions-bar" role="group" aria-label="Decisions to answer">
        <span className={`plan-decisions-count${open.length ? ' plan-decisions-count-open' : ''}`}>
          {toAnswerLine(views.length, open.length)}
        </span>
        {!locked && open.length > 0 && (
          <>
            <Button size="sm" onClick={goNext}>
              Next unanswered
            </Button>
            {confirmAll ? (
              <span className="plan-decisions-confirm" role="group" aria-label="Accept all defaults">
                Answer {open.length === 1 ? 'the decision' : `${open.length} decisions`} with the agent’s default
                {open.length === 1 ? '' : 's'}?
                <Button size="sm" variant="primary" disabled={allBusy} onClick={() => void acceptAll()}>
                  {allBusy ? 'Answering…' : 'Yes'}
                </Button>
                <Button size="sm" disabled={allBusy} onClick={() => setConfirmAll(false)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <Button size="sm" variant="link" tone="muted" onClick={() => setConfirmAll(true)}>
                Accept all defaults
              </Button>
            )}
          </>
        )}
        {p.wire.status === 'approved' && !p.readOnly && (
          <span className="plan-quiet">Approved: the answers are fixed until you request changes.</span>
        )}
      </div>
      {views.map((d) => (
        <DecisionCard
          key={d.id}
          d={d}
          p={p}
          locked={locked}
          note={noteOf(d)}
          setNote={(v) => {
            setNotes((n) => ({ ...n, [d.id]: v }));
            drafts.set(noteDraftKey(d.id), v);
            setSaved((s) => without(s, d.id));
          }}
          saveNote={() => saveNote(d)}
          choose={(o) => choose(d, o)}
          settle={() => flush(d.id)}
          error={errors[d.id]}
          saved={saved[d.id]}
          threads={
            <div className="plan-el-threads">
              <Threads {...p} anchor={`decision:${d.id}`} />
            </div>
          }
        />
      ))}
    </div>
  );
}

function DecisionCard({
  d,
  p,
  locked,
  note,
  setNote,
  saveNote,
  choose,
  settle,
  error,
  saved,
  threads,
}: {
  d: DecisionView;
  p: PlanSectionProps;
  locked: boolean;
  note: string;
  setNote: (v: string) => void;
  saveNote: () => void;
  choose: (option: string) => void;
  /** Send the choice still settling now (focus left its options). */
  settle: () => void;
  error?: string;
  saved?: 'saving' | 'saved';
  threads: ReactNode;
}) {
  const anchor = `decision:${d.id}`;
  const qid = `${planDomId(anchor)}-q`;
  const about = d.anchor ? (p.wire.current?.elements.find((e) => e.id === d.anchor)?.label ?? d.anchor) : null;
  const noteHint =
    !d.answered && note.trim() ? 'Your note goes with your choice.' : saved === 'saving' ? 'Saving…' : saved === 'saved' ? 'Saved.' : '';
  return (
    <article
      id={planDomId(anchor)}
      className={`plan-decision ${d.answered ? 'plan-decision-answered' : 'plan-decision-open'}`}
      aria-labelledby={qid}
    >
      <div className="plan-decision-head">
        <div className="plan-decision-title">
          <h4 id={qid} className="plan-decision-q">
            {d.question}
          </h4>
          {!d.answered && !locked && (
            <Badge kind="status" tone="warn" className="plan-decision-needs">
              Needs your answer
            </Badge>
          )}
          <PlanMarkBadge mark={p.marks.get(anchor)} />
        </div>
        {threads}
      </div>
      {d.anchor && about && (
        <p className="plan-decision-about">
          <span className="plan-quiet">About:</span>{' '}
          <Button variant="link" className="plan-decision-about-link" onClick={() => p.focus(d.anchor!)} title="Show it in the plan">
            {about}
          </Button>
        </p>
      )}
      {d.why && (
        <p className="plan-decision-why">
          <span className="plan-decision-why-label">The agent’s reasoning:</span> {d.why}
        </p>
      )}
      <div
        role="radiogroup"
        aria-labelledby={qid}
        className="plan-options"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) settle();
        }}
      >
        {d.options.map((o) => {
          const on = d.answered && d.chosen === o.id;
          return (
            <label key={o.id} className={`plan-option${on ? ' plan-option-on' : ''}${locked ? ' plan-option-locked' : ''}`}>
              <input
                type="radio"
                className="plan-option-radio"
                name={`plan-decision-${d.id}`}
                value={o.id}
                checked={on}
                disabled={locked}
                onChange={() => choose(o.id)}
              />
              <span className="plan-option-body">
                <span className="plan-option-head">
                  <span className="plan-option-label">{o.label}</span>
                  {o.id === d.defaultId && (
                    <Badge kind="tag" className="plan-option-default">
                      agent’s default
                    </Badge>
                  )}
                </span>
                {o.detail && <span className="plan-option-detail">{o.detail}</span>}
                {o.effect && <span className="plan-option-effect">Changes: {o.effect}</span>}
              </span>
            </label>
          );
        })}
      </div>
      {locked ? (
        d.note && (
          <p className="plan-decision-note-text">
            <span className="plan-decision-why-label">Your note:</span> {d.note}
          </p>
        )
      ) : (
        <div className="plan-decision-note">
          <TextArea
            rows={1}
            className="plan-decision-note-input"
            aria-label={`A note for the agent on: ${d.question}`}
            placeholder="Add a note for the agent"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={saveNote}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                saveNote();
              }
            }}
          />
          {noteHint && <span className="plan-decision-note-hint">{noteHint}</span>}
        </div>
      )}
      {d.answered && <p className={`plan-decision-choice${d.isDefault ? '' : ' plan-decision-choice-differs'}`}>{choiceLine(d)}</p>}
      {error && (
        <p className="plan-decision-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}
