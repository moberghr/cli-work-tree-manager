import type { ComponentType } from 'react';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import { Badge, SectionTitle } from '../../ui/index.js';
import { Markdown } from '../Markdown.js';
import { PlanMarkBadge } from './PlanBadges.js';

/** An element's threads beside it: the row is a grid, the threads its last column (plan-data-model.css, "Threads"). */
function ThreadsOf({ Threads, ...p }: PlanSectionProps & { anchor: string; Threads: ComponentType<PlanElementThreadsProps> }) {
  return (
    <div className="plan-el-threads">
      <Threads {...p} />
    </div>
  );
}

/** The Intent section: the ask, the approach, the alternatives not taken, what is out of scope, the confidence; each element with its threads. */
export function PlanIntent({ Threads, ...p }: PlanSectionProps & { Threads: ComponentType<PlanElementThreadsProps> }) {
  const { ask, approach, alternatives, outOfScope, confidence } = p.plan.intent;
  return (
    <div className="plan-intent">
      <div id={planDomId('intent')} className="plan-element plan-el-row">
        <div className="plan-el-main">
          <blockquote className="plan-ask" title="The ask, in the user's own words">
            {ask}
          </blockquote>
          <Markdown source={approach} block className="plan-approach" />
          <PlanMarkBadge mark={p.marks.get('intent')} />
        </div>
        <ThreadsOf {...p} Threads={Threads} anchor="intent" />
      </div>
      {alternatives.length > 0 && (
        <>
          <SectionTitle as="h3" className="plan-sub">
            Alternatives not taken
          </SectionTitle>
          <ul className="plan-list">
            {alternatives.map((a) => (
              <li key={a.id} id={planDomId(`alternative:${a.id}`)} className="plan-element">
                <div className="plan-el-row">
                  <div className="plan-el-main">
                    <span className="plan-strong">{a.title}</span> <PlanMarkBadge mark={p.marks.get(`alternative:${a.id}`)} />
                    <span className="plan-why">Why not: {a.whyNot}</span>
                  </div>
                  <ThreadsOf {...p} Threads={Threads} anchor={`alternative:${a.id}`} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {outOfScope.length > 0 && (
        <>
          <SectionTitle as="h3" className="plan-sub">
            Out of scope
          </SectionTitle>
          <ul className="plan-list">
            {outOfScope.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ul>
        </>
      )}
      {confidence && (
        <p className="plan-confidence">
          <SectionTitle as="h3" className="plan-sub plan-sub-inline">
            Confidence
          </SectionTitle>{' '}
          <Badge kind="status" tone={confidence.level === 'high' ? 'ok' : confidence.level === 'low' ? 'danger' : 'warn'}>
            {confidence.level}
          </Badge>{' '}
          {confidence.why}
        </p>
      )}
    </div>
  );
}
