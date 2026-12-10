import type { ComponentType, ReactNode } from 'react';
import type { PlanBehaviour, PlanCall } from '../../../../core/plan/plan-types.js';
import { CALL_MARKS, callGuides, callWhere, type CallGuide } from '../../state/plan/code.js';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import { changeSymbol } from '../../state/plan/data-model.js';
import { Badge, Chip, SectionTitle } from '../../ui/index.js';
import { PlanChangeBadge, PlanMarkBadge } from './PlanBadges.js';

/**
 * The Code added section of the Plan tab: a card per behaviour — its claim, its call tree (indented by depth, with
 * guide lines; + new, ~ changed, − removed, · there already), its files —, then the contracts and the tests. Every
 * element has its id (`planDomId`), its mark from the revision diff and its threads (`Threads`, the tab's slot) as
 * the last child of its row. Plan text is text, never HTML.
 */
export function PlanCode({ Threads, ...p }: PlanSectionProps & { Threads: ComponentType<PlanElementThreadsProps> }) {
  const { behaviours, contracts, tests } = p.plan.code;
  const slot = (anchor: string) => (
    <div className="plan-el-threads">
      <Threads {...p} anchor={anchor} />
    </div>
  );
  return (
    <div className="plan-code">
      {behaviours.map((b) => (
        <Behaviour key={b.id} behaviour={b} p={p} slot={slot} />
      ))}
      {contracts.length > 0 && (
        <>
          <SectionTitle as="h3" className="plan-sub" meta={contracts.length}>
            Contracts
          </SectionTitle>
          <div className="plan-table plan-contracts" role="table" aria-label="Contracts">
            <div className="plan-row plan-table-head" role="row">
              <span role="columnheader">Kind</span>
              <span role="columnheader">Signature</span>
              <span role="columnheader">Change</span>
              <span role="columnheader" aria-label="Comments" />
            </div>
            {contracts.map((k) => {
              const anchor = `contract:${k.id}`;
              return (
                <div key={k.id} id={planDomId(anchor)} className={`plan-row plan-contract plan-contract-${k.change}`} role="row">
                  <span role="cell" className="plan-contract-kind">
                    <Badge kind="tag">{k.kind}</Badge>
                  </span>
                  <span role="cell" className="plan-contract-sig">
                    <code className="plan-contract-text">{k.signature}</code>
                    <PlanMarkBadge mark={p.marks.get(anchor)} />
                  </span>
                  <span role="cell" className="plan-contract-change">
                    <PlanChangeBadge change={k.change} />
                  </span>
                  {slot(anchor)}
                </div>
              );
            })}
          </div>
        </>
      )}
      {tests.length > 0 && (
        <>
          <SectionTitle as="h3" className="plan-sub" meta={tests.length}>
            Tests
          </SectionTitle>
          <ul className="plan-tests">
            {tests.map((t, i) => (
              <li key={`${t.path}-${i}`} className="plan-test">
                <code className="plan-test-path">{t.path}</code>
                <span className="plan-test-covers">{t.covers}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

type Slot = (anchor: string) => ReactNode;

/** A behaviour: its claim as the heading, its call tree, its files. */
function Behaviour({ behaviour: b, p, slot }: { behaviour: PlanBehaviour; p: PlanSectionProps; slot: Slot }) {
  const anchor = `behaviour:${b.id}`;
  const guides = callGuides(b.calls);
  return (
    <article id={planDomId(anchor)} className="plan-behaviour">
      <div className="plan-behaviour-head">
        <h4 className="plan-behaviour-claim">
          <span className="plan-behaviour-id">{b.id}</span>
          <span className="plan-behaviour-text">{b.claim}</span>
          <PlanMarkBadge mark={p.marks.get(anchor)} />
        </h4>
        {slot(anchor)}
      </div>
      {b.calls.length > 0 && (
        <ol className="plan-calls" aria-label={`What runs for ${b.id}`}>
          {b.calls.map((c, i) => (
            <CallRow key={c.id} behaviour={b.id} call={c} guide={guides[i]} p={p} slot={slot} />
          ))}
        </ol>
      )}
      {b.files.length > 0 && (
        <div className="plan-behaviour-files">
          <span className="plan-behaviour-files-label">Files</span>
          {b.files.map((f) => (
            <Chip key={f.path} className={`plan-file plan-file-${f.change}`} title={`${f.change} file`}>
              <span className="plan-file-sym" aria-label={f.change}>
                {changeSymbol(f.change)}
              </span>
              <code className="plan-file-path">{f.path}</code>
            </Chip>
          ))}
        </div>
      )}
    </article>
  );
}

const MARK_WORDS: Record<PlanCall['mark'], string> = { new: 'new', changed: 'changed', removed: 'removed', context: 'there already' };

/**
 * A call: its guide lines (one column per level above it, its own └ or ├), its mark, its text, where it is on the
 * right, its note under it; a line runs down from its mark to its first child. Its threads go last.
 */
function CallRow({
  behaviour,
  call: c,
  guide,
  p,
  slot,
}: {
  behaviour: string;
  call: PlanCall;
  guide: CallGuide;
  p: PlanSectionProps;
  slot: Slot;
}) {
  const anchor = `call:${behaviour}/${c.id}`;
  const where = callWhere(c);
  return (
    <li id={planDomId(anchor)} className={`plan-call plan-call-${c.mark}`}>
      <span className="plan-call-guides" aria-hidden>
        {guide.rails.map((on, k) => (
          <span key={k} className={`plan-call-guide${on ? ' plan-call-rail' : ''}`} />
        ))}
        {c.depth > 0 && <span className={`plan-call-guide ${guide.last ? 'plan-call-end' : 'plan-call-tee'}`} />}
      </span>
      <span className="plan-call-mark" title={MARK_WORDS[c.mark]}>
        {CALL_MARKS[c.mark]}
      </span>
      <span className="plan-call-main">
        <code className="plan-call-text">{c.text}</code>
        <PlanMarkBadge mark={p.marks.get(anchor)} />
      </span>
      <span className="plan-call-where" title={where || undefined}>
        {where}
      </span>
      {c.note && <span className="plan-call-note">{c.note}</span>}
      {guide.kids && <span className="plan-call-stem" aria-hidden />}
      {slot(anchor)}
    </li>
  );
}
