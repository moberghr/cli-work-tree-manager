import { useState, type ComponentType, type ReactNode } from 'react';
import type { PlanEntity, PlanField, PlanIndex, PlanRelation, PlanStep } from '../../../../core/plan/plan-types.js';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import {
  KEY_LABELS,
  KEY_TITLES,
  changeSymbol,
  entityGroups,
  fieldDefinition,
  nullLabel,
  openThreads,
  relationHomes,
  relationParts,
  relationsOf,
  sqlFold,
  stepLocks,
  stepNotes,
} from '../../state/plan/data-model.js';
import { Badge, Button, SectionTitle } from '../../ui/index.js';
import { PlanChangeBadge, PlanMarkBadge } from './PlanBadges.js';
import { PlanDiagram } from './PlanDiagram.js';

/**
 * The Data model section of the Plan tab: the entity diagram, a card per entity (the changed ones, then the
 * neighbours shown for context, folded to a line each), and the migration steps in the order they run. Every element
 * has its id (`planDomId`), its mark from the revision diff and its threads (`Threads`, the tab's `elementThreads`
 * slot), placed as the last child of its row: a CSS grid whose last column is the slot's (plan-threads.css / plan-data-model.css, "Threads").
 * Plan text is text, never HTML.
 */
export function PlanDataModel({ Threads, ...p }: PlanSectionProps & { Threads: ComponentType<PlanElementThreadsProps> }) {
  const { entities, migration } = p.plan.dataModel;
  const { changed, context } = entityGroups(p.plan);
  const homes = relationHomes(p.plan);
  const slot = (anchor: string) => (
    <div className="plan-el-threads">
      <Threads {...p} anchor={anchor} />
    </div>
  );
  const card = { ...p, homes, slot };
  return (
    <div className="plan-dm">
      {entities.length === 0 ? (
        <p className="plan-dm-none">This change has no data-model part.</p>
      ) : (
        <>
          <PlanDiagram plan={p.plan} threads={p.threads} focus={p.focus} />
          {changed.length > 0 && (
            <>
              <SectionTitle as="h3" className="plan-sub" meta={changed.length}>
                Entities changed
              </SectionTitle>
              {changed.map((e) => (
                <EntityCard key={e.name} entity={e} {...card} />
              ))}
            </>
          )}
          {context.length > 0 && (
            <>
              <SectionTitle as="h3" className="plan-sub" meta="unchanged, the neighbours they relate to">
                Shown for context
              </SectionTitle>
              {context.map((e) => (
                <ContextCard key={e.name} entity={e} {...card} />
              ))}
            </>
          )}
        </>
      )}
      {migration.length > 0 && (
        <>
          <SectionTitle as="h3" className="plan-sub" meta="in the order they run">
            Migration
          </SectionTitle>
          <ol className="plan-steps">
            {migration.map((s, i) => (
              <StepCard key={s.id} step={s} n={i + 1} {...card} />
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

type CardProps = PlanSectionProps & {
  /** Each relation's home card (the entity whose card gives its line the id and the threads). */
  homes: Map<string, string>;
  /** An element's threads, placed (the tab's slot in its wrapper). */
  slot: (anchor: string) => ReactNode;
};

/** A new, changed or removed entity: its header, then what it holds. */
function EntityCard({ entity: e, ...p }: CardProps & { entity: PlanEntity }) {
  const anchor = `entity:${e.name}`;
  return (
    <article id={planDomId(anchor)} className={`plan-entity plan-entity-${e.change}`}>
      <div className="plan-entity-head">
        <div className="plan-entity-title">
          <span className="plan-entity-name">{e.name}</span>
          <PlanChangeBadge change={e.change} />
          {e.table && (
            <code className="plan-entity-table" title="Table">
              {e.table}
            </code>
          )}
          <PlanMarkBadge mark={p.marks.get(anchor)} />
          {e.source && (
            <code className="plan-entity-source" title="Where it is defined">
              {e.source}
            </code>
          )}
        </div>
        {p.slot(anchor)}
      </div>
      <EntityBody entity={e} {...p} />
    </article>
  );
}

/** A neighbour shown for context: one line (name, table, how many fields, where), unfolded to the same body. */
function ContextCard({ entity: e, ...p }: CardProps & { entity: PlanEntity }) {
  const anchor = `entity:${e.name}`;
  const comments = openThreads(p.threads, anchor).count;
  // Open from the start when something on it is being discussed; the tab opens it too when it brings an element of it into view.
  const [startOpen] = useState(comments > 0);
  return (
    <details id={planDomId(anchor)} className="plan-entity plan-entity-existing" {...(startOpen ? { open: true } : {})}>
      <summary className="plan-entity-line">
        <span className="plan-entity-name">{e.name}</span>
        {e.table && <code className="plan-entity-table">{e.table}</code>}
        <span className="plan-quiet">
          {e.fields.length} field{e.fields.length === 1 ? '' : 's'}
        </span>
        {e.source && <code className="plan-entity-source">{e.source}</code>}
        <PlanMarkBadge mark={p.marks.get(anchor)} />
        {comments > 0 && (
          <span className="plan-entity-comments">
            {comments} comment{comments === 1 ? '' : 's'}
          </span>
        )}
      </summary>
      <div className="plan-entity-head plan-entity-head-context">
        <p className="plan-entity-title plan-entity-summary">{e.summary}</p>
        {p.slot(anchor)}
      </div>
      <EntityBody entity={e} {...p} summary={false} />
    </details>
  );
}

/** What an entity holds: its summary (unless its header has it), fields, indexes, relations, and where it is read and written. */
function EntityBody({ entity: e, summary = true, ...p }: CardProps & { entity: PlanEntity; summary?: boolean }) {
  const relations = relationsOf(p.plan, e.name);
  return (
    <>
      {summary && e.summary && <p className="plan-entity-summary">{e.summary}</p>}
      {e.fields.length > 0 && (
        <div className="plan-table plan-fields" role="table" aria-label={`Fields of ${e.name}`}>
          <div className="plan-row plan-table-head" role="row">
            <span role="columnheader" aria-label="Change" />
            <span role="columnheader">Field</span>
            <span role="columnheader">Type</span>
            <span role="columnheader">Null</span>
            <span role="columnheader">Key</span>
            <span role="columnheader">Default</span>
            <span role="columnheader" aria-label="Comments" />
          </div>
          {e.fields.map((f) => (
            <FieldRow key={f.name} entity={e.name} field={f} {...p} />
          ))}
        </div>
      )}
      {e.indexes.length > 0 && (
        <div className="plan-table plan-indexes" role="table" aria-label={`Indexes of ${e.name}`}>
          <div className="plan-row plan-table-head" role="row">
            <span role="columnheader" aria-label="Change" />
            <span role="columnheader">Index</span>
            <span role="columnheader">On</span>
            <span role="columnheader">Unique</span>
            <span role="columnheader" aria-label="Comments" />
          </div>
          {e.indexes.map((ix) => (
            <IndexRow key={ix.name} entity={e.name} index={ix} {...p} />
          ))}
        </div>
      )}
      {relations.length > 0 && (
        <div className="plan-entity-block">
          <h4 className="plan-entity-label">Relations</h4>
          <ul className="plan-rels">
            {relations.map((r) => (
              <RelationLine key={r.id} relation={r} home={p.homes.get(r.id) === e.name} {...p} />
            ))}
          </ul>
        </div>
      )}
      {(e.readBy.length > 0 || e.writtenBy.length > 0) && (
        <div className="plan-entity-refs">
          <CodeRefs title="Read by" refs={e.readBy} />
          <CodeRefs title="Written by" refs={e.writtenBy} />
        </div>
      )}
    </>
  );
}

/** A field's row: its mark, name, type, null, key, default; under it what it was (a changed field) and its note. */
function FieldRow({ entity, field: f, ...p }: CardProps & { entity: string; field: PlanField }) {
  const anchor = `field:${entity}.${f.name}`;
  const sym = changeSymbol(f.change);
  return (
    <div id={planDomId(anchor)} className={`plan-row plan-field plan-field-${f.change ?? 'same'}`} role="row">
      <span role="cell" className="plan-field-sym" title={f.change}>
        {sym}
      </span>
      <span role="cell" className="plan-field-name">
        <span className="plan-field-text">{f.name}</span>
        <PlanMarkBadge mark={p.marks.get(anchor)} />
      </span>
      <span role="cell" className="plan-field-type">
        {f.type}
      </span>
      <span role="cell" className={`plan-field-null${f.nullable === undefined ? ' plan-quiet' : ''}`}>
        {nullLabel(f.nullable) || '—'}
      </span>
      <span role="cell" className="plan-field-key">
        {f.key && (
          <span className={`plan-key plan-key-${f.key}`} title={KEY_TITLES[f.key]}>
            {KEY_LABELS[f.key]}
          </span>
        )}
      </span>
      <span role="cell" className="plan-field-default">
        {f.default}
      </span>
      {f.change === 'changed' && f.was && (
        <div className="plan-field-under plan-field-was" role="cell">
          <span className="plan-field-under-label">was</span>
          <s className="plan-field-old">{f.was}</s>
          <span className="plan-field-arrow" aria-label="now">
            →
          </span>
          <span className="plan-field-new-def">{fieldDefinition(f)}</span>
        </div>
      )}
      {f.note && (
        <div className="plan-field-under plan-field-note" role="cell">
          {f.note}
        </div>
      )}
      {/* Last: its first child sits at the row's end, anything it opens under the row's own lines (plan.css). */}
      {p.slot(anchor)}
    </div>
  );
}

/** An index's row: its mark, name, fields, whether unique. */
function IndexRow({ entity, index: ix, ...p }: CardProps & { entity: string; index: PlanIndex }) {
  const anchor = `index:${entity}.${ix.name}`;
  return (
    <div id={planDomId(anchor)} className={`plan-row plan-field plan-field-${ix.change ?? 'same'}`} role="row">
      <span role="cell" className="plan-field-sym" title={ix.change}>
        {changeSymbol(ix.change)}
      </span>
      <span role="cell" className="plan-field-name">
        <span className="plan-field-text">{ix.name}</span>
        <PlanMarkBadge mark={p.marks.get(anchor)} />
      </span>
      <span role="cell" className="plan-field-type">
        {ix.fields.join(', ')}
      </span>
      <span role="cell" className="plan-field-key">
        {ix.unique ? (
          <span className="plan-key plan-key-unique" title="Unique">
            UQ
          </span>
        ) : (
          <span className="plan-quiet">no</span>
        )}
      </span>
      {p.slot(anchor)}
    </div>
  );
}

/**
 * A relation as a line: `ScheduledMessage n—1 User via userId · on delete cascade`, the other entity a link to its
 * card. In its home card it has its id, its mark and its threads; in the other end's, it is a pointer.
 */
function RelationLine({ relation: r, home, ...p }: CardProps & { relation: PlanRelation; home: boolean }) {
  const anchor = `relation:${r.id}`;
  const parts = relationParts(r);
  const entity = (name: string) =>
    p.plan.dataModel.entities.some((e) => e.name === name) ? (
      <Button variant="link" tone="inherit" className="plan-rel-entity" onClick={() => p.focus(`entity:${name}`)} title={`Go to ${name}`}>
        {name}
      </Button>
    ) : (
      <span className="plan-rel-entity plan-rel-missing" title="Not an entity of this plan">
        {name}
      </span>
    );
  return (
    <li
      {...(home ? { id: planDomId(anchor) } : {})}
      className={`plan-rel plan-rel-${r.change ?? 'existing'}${home ? '' : ' plan-rel-away'}`}
    >
      <span className="plan-rel-text">
        <span className="plan-field-sym">{changeSymbol(r.change)}</span>
        {entity(parts.from)} <span className="plan-rel-kind">{parts.kind}</span> {entity(parts.to)}
        {parts.via && <span className="plan-rel-via"> {parts.via}</span>}
        {parts.onDelete && <span className="plan-quiet"> · {parts.onDelete}</span>}
        <PlanChangeBadge change={r.change} />
        {home && <PlanMarkBadge mark={p.marks.get(anchor)} />}
        {r.note && <span className="plan-rel-note">{r.note}</span>}
      </span>
      {home ? (
        p.slot(anchor)
      ) : (
        <Button
          variant="link"
          tone="muted"
          className="plan-rel-home"
          onClick={() => p.focus(anchor)}
          title="Its comments are with it there"
        >
          in {p.homes.get(r.id)}
        </Button>
      )}
    </li>
  );
}

/** Where an entity is read or written: a function, and its file. */
function CodeRefs({ title, refs }: { title: string; refs: PlanEntity['readBy'] }) {
  return (
    <div className="plan-entity-block">
      <h4 className="plan-entity-label">{title}</h4>
      {refs.length === 0 ? (
        <p className="plan-quiet plan-refs-none">—</p>
      ) : (
        <ul className="plan-refs">
          {refs.map((r, i) => (
            <li key={i}>
              <code className="plan-ref-where">{r.where}</code>
              {r.file && <code className="plan-ref-file">{r.file}</code>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A migration step: its number, title, marks, detail, notes (backfill, lock, rollback), file and SQL. Its first line
 * (number, title, marks) shares a row with its threads' count; the rest runs under it, the card's width.
 */
function StepCard({ step: s, n, ...p }: CardProps & { step: PlanStep; n: number }) {
  const anchor = `step:${s.id}`;
  const notes = stepNotes(s);
  return (
    <li id={planDomId(anchor)} className={`plan-step${s.destructive ? ' plan-step-destructive' : ''}`}>
      <span className="plan-step-num" aria-label={`Step ${n}`}>
        {n}
      </span>
      <div className="plan-step-head">
        <span className="plan-step-title">{s.title}</span>
        {s.destructive && (
          <Badge kind="status" tone="danger" title="It drops or narrows something that holds data">
            destructive
          </Badge>
        )}
        {s.backfill && (
          <Badge kind="status" tone="neutral" title="It gives existing rows a value">
            backfill
          </Badge>
        )}
        {stepLocks(s) && (
          <Badge kind="status" tone="warn" title="It locks a table while it runs">
            lock
          </Badge>
        )}
        <PlanMarkBadge mark={p.marks.get(anchor)} />
      </div>
      <div className="plan-step-body">
        {s.detail && <p className="plan-step-detail">{s.detail}</p>}
        {notes.length > 0 && (
          <dl className="plan-step-notes">
            {notes.map((x) => (
              <div key={x.label} className={`plan-step-note${x.warn ? ' plan-step-note-warn' : ''}`}>
                <dt>{x.label}</dt>
                <dd>{x.text}</dd>
              </div>
            ))}
          </dl>
        )}
        {s.file && <code className="plan-step-file">{s.file}</code>}
        {s.sql && <StepSql sql={s.sql} />}
      </div>
      {p.slot(anchor)}
    </li>
  );
}

/** A step's SQL as text: shown, or folded behind "Show SQL" when it is long. */
function StepSql({ sql }: { sql: string }) {
  const fold = sqlFold(sql);
  const [open, setOpen] = useState(!fold.folded);
  return (
    <div className="plan-step-sql">
      {fold.folded && (
        <Button variant="link" className="plan-step-sql-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? 'Hide SQL' : `Show SQL (${fold.lines} lines)`}
        </Button>
      )}
      {open && <pre className="plan-sql">{sql}</pre>}
    </div>
  );
}
