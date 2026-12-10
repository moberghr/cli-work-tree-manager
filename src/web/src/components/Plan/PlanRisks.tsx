import type { ComponentType } from 'react';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import { PlanMarkBadge } from './PlanBadges.js';

/** An element's threads beside it: the row is a grid, the threads its last column (plan-data-model.css, "Threads"). */
function ThreadsOf({ Threads, ...p }: PlanSectionProps & { anchor: string; Threads: ComponentType<PlanElementThreadsProps> }) {
  return (
    <div className="plan-el-threads">
      <Threads {...p} />
    </div>
  );
}

/** The Risks section: each risk with its mitigation, its mark and its threads. */
export function PlanRisks({ Threads, ...p }: PlanSectionProps & { Threads: ComponentType<PlanElementThreadsProps> }) {
  if (p.plan.risks.length === 0) return <p className="wd-start-note">The plan names no risk.</p>;
  return (
    <ul className="plan-list">
      {p.plan.risks.map((r) => (
        <li key={r.id} id={planDomId(`risk:${r.id}`)} className="plan-element plan-risk">
          <div className="plan-el-row">
            <div className="plan-el-main">
              <span>{r.text}</span> <PlanMarkBadge mark={p.marks.get(`risk:${r.id}`)} />
              {r.mitigation && <span className="plan-why">Mitigation: {r.mitigation}</span>}
            </div>
            <ThreadsOf {...p} Threads={Threads} anchor={`risk:${r.id}`} />
          </div>
        </li>
      ))}
    </ul>
  );
}
