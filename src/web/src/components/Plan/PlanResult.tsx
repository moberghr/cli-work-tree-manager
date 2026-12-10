import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlanResult } from '../../../../core/plan/plan-types.js';
import { fetchPlanResult, type SessionSummary } from '../../api/client.js';
import { useSse } from '../../api/events.js';
import { toHash } from '../../state/dashboard-route.js';
import { type PlanSectionProps, type PlanTone } from '../../state/plan/common.js';
import { changeSymbol } from '../../state/plan/data-model.js';
import {
  RESULT_DATA_MODEL_WARNING,
  RESULT_EMPTY,
  RESULT_NAMES_HINT,
  plannedTouchedLine,
  resultCardLines,
  resultIsEmpty,
  seenMark,
  stepResult,
  unplannedRows,
} from '../../state/plan/result.js';
import { Badge, Button, SectionTitle, buttonClass, type BadgeTone } from '../../ui/index.js';
import { PlanChangeBadge } from './PlanBadges.js';

/**
 * The plan against what the session changed (`GET …/plan/result`, core/plan/plan-result.ts): the Plan tab's Result
 * section once the plan is approved, and a one-card summary of it on the Review tab. The file lists are exact; whether
 * an entity's or a field's name shows in the added lines is a hint, and said to be one. Paths are text.
 */

const TONE: Record<PlanTone | 'danger', BadgeTone> = { review: 'review', warn: 'warn', ok: 'ok', neutral: 'neutral', danger: 'danger' };

interface ResultState {
  /** The last answer: the result, `none` (no plan), or undefined before the first. */
  result: PlanResult | 'none' | undefined;
  /** Why the last read failed (the last result, if any, still shows). */
  error: string | null;
  busy: boolean;
}

/**
 * The result, read when shown and again when the plan changes (`session-plan-changed`), when the window comes back
 * (the agent kept building meanwhile) and on `reload`. `enabled` false: nothing is read.
 */
function usePlanResult(sessionId: string, enabled = true): ResultState & { reload: () => void } {
  const [state, setState] = useState<ResultState>({ result: undefined, error: null, busy: false });
  const request = useRef(0);
  const reload = useCallback(() => {
    if (!enabled) return;
    const n = ++request.current;
    setState((s) => ({ ...s, busy: true }));
    fetchPlanResult(sessionId).then(
      (r) => {
        if (n === request.current) setState({ result: 'none' in r ? 'none' : r, error: null, busy: false });
      },
      (e: Error) => {
        if (n === request.current) setState((s) => ({ ...s, error: e.message, busy: false }));
      },
    );
  }, [sessionId, enabled]);
  useEffect(reload, [reload]);
  useSse('/events', {
    events: {
      'session-plan-changed': (d: unknown) => {
        if ((d as { sessionId?: unknown } | null)?.sessionId === sessionId) reload();
      },
    },
  });
  useEffect(() => {
    const again = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [reload]);
  return { ...state, reload };
}

function SeenBadge({ seen }: { seen: boolean }) {
  const m = seenMark(seen);
  return (
    <Badge kind="status" tone={TONE[m.tone]} className="plan-result-seen" title={m.title}>
      {m.text}
    </Badge>
  );
}

/** The Plan tab's Result section (the `result` slot): the plan against the session's changes, once approved. */
export function PlanResultSection(p: PlanSectionProps) {
  const { result, error, busy, reload } = usePlanResult(p.sessionId);
  const r = result && result !== 'none' ? result : null;
  const empty = r ? resultIsEmpty(r) : false;
  const unplanned = r ? unplannedRows(r) : [];
  const dataModel = unplanned.filter((u) => u.dataModel).length;
  return (
    <div className="plan-result">
      <div className="plan-result-bar">
        <p className="plan-result-summary" role="status">
          {r && !empty
            ? r.summary
            : r
              ? RESULT_EMPTY
              : result === 'none'
                ? 'There is no plan to set the changes against.'
                : error
                  ? ''
                  : 'Reading what the session changed…'}
        </p>
        <Button size="sm" onClick={reload} disabled={busy} title="Read the session's changes again">
          {busy && result !== undefined ? 'Reading…' : 'Refresh'}
        </Button>
      </div>
      {error && (
        <p className="plan-result-error" role="alert">
          Couldn’t read the changes: {error}
        </p>
      )}
      {r && !empty && (
        <>
          <SectionTitle as="h3" className="plan-sub" meta={String(r.untouched.length)}>
            Planned, not touched yet
          </SectionTitle>
          {r.untouched.length ? (
            <ul className="plan-list plan-result-files">
              {r.untouched.map((f) => (
                <li key={f.path} className="plan-result-file">
                  <span className="plan-result-path">{f.path}</span>
                  {f.change && (
                    <span className="plan-quiet plan-result-change">
                      {changeSymbol(f.change)} {f.change}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="plan-result-none">Every planned file is touched.</p>
          )}

          <SectionTitle as="h3" className="plan-sub" meta={String(unplanned.length)}>
            Touched, not in the plan
          </SectionTitle>
          {dataModel > 0 && <p className="plan-result-warning">{RESULT_DATA_MODEL_WARNING}</p>}
          {unplanned.length ? (
            <ul className="plan-list plan-result-files plan-result-unplanned">
              {unplanned.map((u) => (
                <li key={u.path} className={`plan-result-file${u.dataModel ? ' plan-result-file-dm' : ''}`}>
                  <span className="plan-result-path">{u.path}</span>
                  {u.dataModel && (
                    <Badge kind="status" tone="danger" className="plan-result-dm">
                      data model
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="plan-result-none">Nothing outside the plan.</p>
          )}

          <p className="plan-result-count">
            <SectionTitle as="h3" className="plan-sub plan-sub-inline">
              Planned and touched
            </SectionTitle>{' '}
            {plannedTouchedLine(r)}
          </p>

          {r.entities.length > 0 && (
            <>
              <SectionTitle as="h3" className="plan-sub">
                {RESULT_NAMES_HINT}
              </SectionTitle>
              <ul className="plan-list plan-result-entities">
                {r.entities.map((e) => (
                  <li key={e.name} className="plan-result-entity">
                    <span className="plan-result-entity-head">
                      <Button variant="link" tone="inherit" onClick={() => p.focus(`entity:${e.name}`)} title="Show it in the plan">
                        <span className="plan-result-name">{e.name}</span>
                      </Button>
                      <PlanChangeBadge change={e.change} />
                      <SeenBadge seen={e.seen} />
                    </span>
                    {e.fields.length > 0 && (
                      <ul className="plan-result-fields">
                        {e.fields.map((f) => (
                          <li key={f.name} className="plan-result-field">
                            <span className="plan-result-path">{f.name}</span>
                            <SeenBadge seen={f.seen} />
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}

          {r.steps.length > 0 && (
            <>
              <SectionTitle as="h3" className="plan-sub" meta={String(r.steps.length)}>
                Migration steps
              </SectionTitle>
              <ul className="plan-list plan-result-steps">
                {r.steps.map((s) => {
                  const st = stepResult(s);
                  return (
                    <li key={s.id} className="plan-result-step">
                      <span className="plan-result-step-title">{s.title}</span>
                      {s.file && <span className="plan-result-path">{s.file}</span>}
                      <Badge kind="status" tone={TONE[st.tone]} className="plan-result-step-state">
                        {st.text}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The Review tab's card: the plan against the result in a few lines — the data-model files the plan doesn't name
 * first — and a way to the Plan tab (`onOpen`; on a page of its own, a link to the session's Plan tab). Nothing without
 * an approved plan.
 */
export function PlanResultCard({ session, onOpen }: { session: SessionSummary; onOpen?: () => void }) {
  const approved = session.plan?.status === 'approved';
  const { result, error } = usePlanResult(session.id, approved);
  if (!approved || result === 'none') return null;
  const lines = result ? resultCardLines(result) : [];
  const open = onOpen ? (
    <Button variant="link" className="plan-result-card-open" onClick={onOpen}>
      Open the Plan tab →
    </Button>
  ) : (
    <a
      className={buttonClass('link', { className: 'plan-result-card-open' })}
      href={`/${toHash({ tab: 'sessions', sessionId: session.id, sessionSubTab: 'plan' })}`}
    >
      Open the Plan tab →
    </a>
  );
  return (
    <section className="plan-result-card" aria-label="Plan against result">
      <div className="plan-result-card-head">
        <SectionTitle as="h3" className="plan-result-card-title">
          Plan against result
        </SectionTitle>
        {open}
      </div>
      {error ? (
        <p className="plan-result-error" role="alert">
          Couldn’t read the changes: {error}
        </p>
      ) : !result ? (
        <p className="plan-quiet plan-result-card-line">Reading what the session changed…</p>
      ) : (
        <>
          {!resultIsEmpty(result) && <p className="plan-result-card-summary">{result.summary}</p>}
          <ul className="plan-result-card-lines">
            {lines.map((l, i) => (
              <li key={i} className={`plan-result-card-line plan-result-card-line-${l.tone}`}>
                {l.text}
                {l.paths.map((path) => (
                  <span key={path} className="plan-result-path">
                    {' '}
                    {path}
                  </span>
                ))}
                {l.more > 0 && <span className="plan-quiet"> and {l.more} more</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
