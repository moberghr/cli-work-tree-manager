import { useEffect, useMemo, useState } from 'react';
import type { PlanThreadWire } from '../../../../core/plan/plan-types.js';
import type { PlanSectionProps } from '../../state/plan/common.js';
import { THREADS_SIDE_QUERY, authorName, excerpt, orphanThreads, threadGroups } from '../../state/plan/threads.js';
import { Button, ListRow, SectionTitle } from '../../ui/index.js';
import { ThreadView, useThreadsState } from './PlanThreads.js';

/** Whether the window is wide enough for the list to stand beside the plan. */
function useSideBySide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(THREADS_SIDE_QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia?.(THREADS_SIDE_QUERY);
    if (!m) return;
    const on = () => setWide(m.matches);
    on();
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/**
 * Every thread, grouped: to send (what Request changes sends, counted as its button counts), waiting on the agent,
 * the agent replied, resolved (folded). A row opens its thread and brings its element into view. Threads on elements
 * the plan no longer has are drawn here in full: there is nowhere else for them. Beside the plan in a wide window, a
 * block you unfold above it otherwise.
 */
export function ThreadList(p: PlanSectionProps) {
  const s = useThreadsState();
  const all = p.wire.threads;
  const groups = useMemo(() => threadGroups(all, p.wire.unsent), [all, p.wire.unsent]);
  const orphans = useMemo(() => orphanThreads(all), [all]);
  const side = useSideBySide();
  const [unfoldedHere, setUnfoldedHere] = useState(false);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const shown = side || unfoldedHere;
  const toSend = p.wire.unsent;
  const go = (t: PlanThreadWire) => {
    if (!t.inPlan) {
      document.getElementById(`plan-thread-${t.id}`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    s.setOpen(t.anchor, true);
    if (t.resolved) s.setUnfolded(t.id, true);
    p.focus(t.anchor);
  };
  const summary =
    all.length === 0
      ? 'none yet'
      : [`${all.length} thread${all.length === 1 ? '' : 's'}`, toSend ? `${toSend} to send` : ''].filter(Boolean).join(' · ');
  return (
    <aside className={`plan-threads${shown ? '' : ' plan-threads-folded'}`} aria-label="Comments on the plan">
      <SectionTitle className="plan-threads-title" meta={summary}>
        {side ? (
          'Comments'
        ) : (
          <Button
            variant="link"
            tone="inherit"
            className="plan-threads-toggle"
            aria-expanded={shown}
            onClick={() => setUnfoldedHere((o) => !o)}
          >
            <span className="plan-caret" aria-hidden>
              {shown ? '▾' : '▸'}
            </span>
            Comments
          </Button>
        )}
      </SectionTitle>
      {shown && (
        <div className="plan-threads-body">
          {all.length === 0 && (
            <p className="plan-threads-none">No comments yet. Every element of the plan has a comment button at the end of its line.</p>
          )}
          {groups.map((g) => {
            const folded = g.folded && !resolvedOpen;
            return (
              <section key={g.key} className={`plan-threads-group plan-threads-group-${g.key}`}>
                <SectionTitle as="h3" className="plan-threads-group-title" meta={g.count}>
                  {g.folded ? (
                    <Button variant="link" tone="inherit" aria-expanded={!folded} onClick={() => setResolvedOpen((o) => !o)}>
                      <span className="plan-caret" aria-hidden>
                        {folded ? '▸' : '▾'}
                      </span>
                      {g.title}
                    </Button>
                  ) : (
                    g.title
                  )}
                </SectionTitle>
                {!folded && (
                  <ul className="plan-threads-rows">
                    {g.threads.map((t) => (
                      <li key={t.id}>
                        <ListRow
                          className={`plan-threads-row plan-threads-row-${t.author}`}
                          title={
                            <>
                              <span className="plan-threads-label">{t.label}</span>
                              {!t.inPlan && <span className="plan-threads-gone"> · no longer in the plan</span>}
                            </>
                          }
                          meta={
                            <>
                              <span className={`plan-author plan-author-${t.author}`}>{authorName(t.author)}</span>{' '}
                              <span className="plan-threads-excerpt">{excerpt(t.body)}</span>
                              {t.replies.length > 0 && (
                                <span className="plan-threads-replies">
                                  {' '}
                                  · {t.replies.length} repl{t.replies.length === 1 ? 'y' : 'ies'}
                                </span>
                              )}
                            </>
                          }
                          onClick={() => go(t)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
          {orphans.length > 0 && (
            <section className="plan-threads-group plan-threads-orphans">
              <SectionTitle as="h3" className="plan-threads-group-title" meta={orphans.length}>
                On elements no longer in the plan
              </SectionTitle>
              {orphans.map((t) => (
                <div key={t.id} className="plan-threads-orphan">
                  <p className="plan-threads-orphan-label">
                    {t.label} <span className="plan-quiet">· revision {t.rev}</span>
                  </p>
                  <ThreadView thread={t} readOnly={p.readOnly} onComment={p.onComment} onResolve={p.onResolve} listed />
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </aside>
  );
}
