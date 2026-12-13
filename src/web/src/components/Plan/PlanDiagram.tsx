import { useMemo, useState, type KeyboardEvent } from 'react';
import { type PlanSectionProps } from '../../state/plan/common.js';
import { KEY_LABELS, KEY_TITLES, changeSymbol, entityLabel, openThreads, relationText } from '../../state/plan/data-model.js';
import { DIAGRAM, cardinalityMark, diagramLayout, headerPath, type DiagramEdge, type DiagramNode } from '../../state/plan/diagram.js';

/**
 * The entity diagram of a plan's data model: inline SVG drawn from `diagramLayout` (state/plan/) — numbers and
 * escaped text only, its colours the theme's through the `plan-diagram-*` classes (plan-diagram.css). A box is a button
 * that goes to the entity's card; pointing at one (or focusing it) lights its relations and dims the rest.
 */
export function PlanDiagram({ plan, threads, focus }: Pick<PlanSectionProps, 'plan' | 'threads' | 'focus'>) {
  const layout = useMemo(() => diagramLayout(plan), [plan]);
  const relations = useMemo(() => new Map(plan.dataModel.relations.map((r) => [r.id, r])), [plan]);
  const [hot, setHot] = useState<string | null>(null);
  if (layout.nodes.length === 0) return null;

  const lit = hot ? new Set([hot, ...layout.edges.filter((e) => e.from === hot || e.to === hot).flatMap((e) => [e.from, e.to])]) : null;
  const edgeClass = (e: DiagramEdge) =>
    [
      'plan-diagram-edge',
      `plan-diagram-edge-${e.change ?? 'existing'}`,
      lit ? (e.from === hot || e.to === hot ? 'plan-diagram-lit' : 'plan-diagram-dim') : '',
    ]
      .filter(Boolean)
      .join(' ');
  const { width: W, height: H } = layout;
  return (
    <figure className="plan-diagram">
      <div className="plan-diagram-scroll">
        <svg
          className="plan-diagram-svg"
          viewBox={`0 0 ${W} ${H}`}
          width={W}
          height={H}
          // Drawn 1:1 when it fits; scaled down to fit its column, but never past `minScale` (it scrolls instead).
          style={{ maxWidth: W, minWidth: Math.round(W * DIAGRAM.minScale) }}
          preserveAspectRatio="xMinYMin meet"
          role="group"
          aria-label={`Entity diagram: ${layout.nodes.length} entities, ${layout.edges.length} relations`}
        >
          <g className="plan-diagram-edges">
            {layout.edges.map((e) => {
              const r = relations.get(e.id);
              return (
                <g key={e.id} className={edgeClass(e)} onClick={() => focus(`relation:${e.id}`)}>
                  <title>{r ? relationText(r) : e.id}</title>
                  <path className="plan-diagram-hit" d={e.path} />
                  <path className="plan-diagram-line" d={e.path} />
                  <path className="plan-diagram-marks" d={e.marks} />
                </g>
              );
            })}
          </g>
          <g className="plan-diagram-nodes">
            {layout.nodes.map((n) => (
              <DiagramBox
                key={n.name}
                node={n}
                comments={openThreads(threads, `entity:${n.name}`)}
                state={lit ? (n.name === hot ? 'hot' : lit.has(n.name) ? 'lit' : 'dim') : null}
                onGo={() => focus(`entity:${n.name}`)}
                onHot={(on) => setHot((h) => (on ? n.name : h === n.name ? null : h))}
              />
            ))}
          </g>
          <g className="plan-diagram-labels" aria-hidden>
            {layout.edges.map((e) => {
              const c = openThreads(threads, `relation:${e.id}`);
              const dim = lit && !(e.from === hot || e.to === hot) ? ' plan-diagram-dim' : '';
              return (
                <g key={e.id} className={`plan-diagram-edge-label${dim}`}>
                  {e.label && (
                    <text className="plan-diagram-label" x={e.labelAt.x} y={e.labelAt.y} dy="0.35em" textAnchor={e.labelAnchor}>
                      {e.label}
                    </text>
                  )}
                  {c.count > 0 && (
                    <g
                      className={`plan-diagram-dot${c.critic ? ' plan-diagram-dot-critic' : ''}`}
                      transform={`translate(${e.badgeAt.x} ${e.badgeAt.y})`}
                      onClick={() => focus(`relation:${e.id}`)}
                    >
                      <circle r={8} />
                      <text dy="0.35em" textAnchor="middle">
                        {c.count}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <figcaption className="plan-diagram-legend">
        {(['new', 'changed', 'removed', 'existing'] as const).map((c) => (
          <span key={c} className="plan-diagram-legend-item">
            <span className={`plan-diagram-swatch plan-diagram-swatch-${c}`} aria-hidden />
            {c}
          </span>
        ))}
        <span className="plan-diagram-legend-item">
          <LegendMark many />
          many
        </span>
        <span className="plan-diagram-legend-item">
          <LegendMark many={false} />
          one
        </span>
        <span className="plan-diagram-legend-hint">Click an entity to jump to its card</span>
      </figcaption>
    </figure>
  );
}

/** A relation's end as the legend shows it: a short line and its mark. */
function LegendMark({ many }: { many: boolean }) {
  return (
    <svg className="plan-diagram-legend-mark" width={26} height={12} viewBox="0 0 26 12" aria-hidden>
      <path className="plan-diagram-line" d="M 0 6 H 26" />
      <path className="plan-diagram-marks" d={cardinalityMark({ x: 26, y: 6, dir: -1, many })} />
    </svg>
  );
}

/** One entity's box: its header (name, change tag, a comment mark), its shown fields, and "+ n more". */
function DiagramBox({
  node: n,
  comments,
  state,
  onGo,
  onHot,
}: {
  node: DiagramNode;
  comments: { count: number; critic: boolean };
  state: 'hot' | 'lit' | 'dim' | null;
  onGo: () => void;
  onHot: (on: boolean) => void;
}) {
  const onKey = (e: KeyboardEvent<SVGGElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    onGo();
  };
  const r = 6;
  const mid = DIAGRAM.rowH / 2;
  return (
    <g
      className={['plan-diagram-node', `plan-diagram-node-${n.change}`, state ? `plan-diagram-${state}` : ''].filter(Boolean).join(' ')}
      transform={`translate(${n.x} ${n.y})`}
      tabIndex={0}
      role="button"
      aria-label={entityLabel(n.name, n.change, n.fieldCount, comments.count)}
      onClick={onGo}
      onKeyDown={onKey}
      onMouseEnter={() => onHot(true)}
      onMouseLeave={() => onHot(false)}
      onFocus={() => onHot(true)}
      onBlur={() => onHot(false)}
    >
      <title>{n.title === n.name ? `Go to ${n.name}` : `${n.name} — go to its card`}</title>
      <rect className="plan-diagram-box" width={n.w} height={n.h} rx={r} />
      <path className="plan-diagram-head" d={headerPath(n.w, DIAGRAM.headH, r)} />
      <line className="plan-diagram-rule" x1={0} x2={n.w} y1={DIAGRAM.headH} y2={DIAGRAM.headH} />
      <rect className="plan-diagram-frame" width={n.w} height={n.h} rx={r} />
      <text className="plan-diagram-title" x={DIAGRAM.titleX} y={DIAGRAM.headH / 2} dy="0.35em">
        {n.title}
      </text>
      {n.tag && (
        <g className="plan-diagram-tag" transform={`translate(${n.tag.x} ${DIAGRAM.headH / 2 - 8})`}>
          <rect width={n.tag.w} height={16} rx={8} />
          <text x={n.tag.w / 2} y={8} dy="0.35em" textAnchor="middle">
            {n.change}
          </text>
        </g>
      )}
      {n.fields.map((f, i) => (
        <g
          key={f.name}
          className={`plan-diagram-field plan-diagram-field-${f.change ?? 'same'}`}
          transform={`translate(0 ${DIAGRAM.headH + i * DIAGRAM.rowH})`}
        >
          {(f.shownName !== f.name || f.shownType !== f.type) && <title>{`${f.name}: ${f.type}`}</title>}
          <text className="plan-diagram-sym" x={DIAGRAM.symX} y={mid} dy="0.35em" textAnchor="middle">
            {changeSymbol(f.change)}
          </text>
          {f.key && (
            <text className="plan-diagram-key" x={DIAGRAM.keyX} y={mid} dy="0.35em">
              <title>{KEY_TITLES[f.key]}</title>
              {KEY_LABELS[f.key]}
            </text>
          )}
          <text className="plan-diagram-fname" x={DIAGRAM.nameX} y={mid} dy="0.35em">
            {f.shownName}
          </text>
          <text className="plan-diagram-ftype" x={n.w - DIAGRAM.typeR} y={mid} dy="0.35em" textAnchor="end">
            {f.shownType}
          </text>
        </g>
      ))}
      {n.moreFields > 0 && (
        <text className="plan-diagram-more" x={DIAGRAM.nameX} y={DIAGRAM.headH + n.fields.length * DIAGRAM.rowH + mid} dy="0.35em">
          + {n.moreFields} more
        </text>
      )}
      {comments.count > 0 && (
        <g className={`plan-diagram-dot${comments.critic ? ' plan-diagram-dot-critic' : ''}`} transform={`translate(${n.w} 0)`}>
          <circle r={9} />
          <text dy="0.35em" textAnchor="middle">
            {comments.count}
          </text>
        </g>
      )}
    </g>
  );
}
