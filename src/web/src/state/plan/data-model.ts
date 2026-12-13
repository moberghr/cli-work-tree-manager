import type {
  EntityChange,
  FieldKey,
  MemberChange,
  Plan,
  PlanEntity,
  PlanField,
  PlanRelation,
  PlanStep,
  PlanThreadWire,
} from '../../../../core/plan/plan-types.js';
import { count } from './common.js';

/** PURE — The data model as the cards say it: entities, fields, relations, migration steps. */

/** What a field's key is called in its row. */
export const KEY_LABELS: Record<FieldKey, string> = { pk: 'PK', fk: 'FK', unique: 'UQ' };

/** What a key's label means (its tooltip). */
export const KEY_TITLES: Record<FieldKey, string> = { pk: 'Primary key', fk: 'Foreign key', unique: 'Unique' };

/** The mark before a field, an index or a file the plan adds (+), changes (~) or removes (−); none when unchanged. */
export function changeSymbol(change: MemberChange | EntityChange | undefined): string {
  return change === 'new' ? '+' : change === 'changed' ? '~' : change === 'removed' ? '−' : '';
}

/** Whether a field may be null, as its column says it: `yes`, `no`, or '' when the plan doesn't say. */
export function nullLabel(nullable: boolean | undefined): string {
  return nullable === true ? 'yes' : nullable === false ? 'no' : '';
}

/** A field's definition now, written as its `was` writes the one before: `text not null default 'composer'`. */
export function fieldDefinition(f: Pick<PlanField, 'type' | 'nullable' | 'default'>): string {
  return [
    f.type,
    f.nullable === false ? 'not null' : f.nullable === true ? 'null' : '',
    f.default !== undefined ? `default ${f.default}` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The entities as the cards list them: the ones the change adds, changes or removes, then the existing neighbours shown for context — each group in the plan's order. */
export function entityGroups(plan: Plan): { changed: PlanEntity[]; context: PlanEntity[] } {
  const all = plan.dataModel.entities;
  return { changed: all.filter((e) => e.change !== 'existing'), context: all.filter((e) => e.change === 'existing') };
}

/** An entity's relations, both ways, in the plan's order. */
export function relationsOf(plan: Plan, entity: string): PlanRelation[] {
  return plan.dataModel.relations.filter((r) => r.from === entity || r.to === entity);
}

/**
 * The card a relation's line has its home in (its element id, its threads): the first card, in the cards' order,
 * that lists it — a relation of a changed entity is at home in that entity's card, not in a neighbour's shown for
 * context. The other end's card lists it too, as a pointer.
 */
export function relationHomes(plan: Plan): Map<string, string> {
  const { changed, context } = entityGroups(plan);
  const out = new Map<string, string>();
  for (const e of [...changed, ...context]) for (const r of relationsOf(plan, e.name)) if (!out.has(r.id)) out.set(r.id, e.name);
  return out;
}

type RelationWords = Pick<PlanRelation, 'from' | 'to' | 'kind' | 'via' | 'onDelete'>;

/** A relation as its line reads, in parts: `ScheduledMessage` `n—1` `User`, `via userId`, `on delete cascade`. */
export function relationParts(r: RelationWords): { from: string; kind: string; to: string; via?: string; onDelete?: string } {
  return {
    from: r.from,
    kind: r.kind.replace('-', '—'),
    to: r.to,
    ...(r.via ? { via: `via ${r.via}` } : {}),
    ...(r.onDelete ? { onDelete: `on delete ${r.onDelete}` } : {}),
  };
}

/** `ScheduledMessage n—1 User via userId · on delete cascade`. */
export function relationText(r: RelationWords): string {
  const p = relationParts(r);
  return [`${p.from} ${p.kind} ${p.to}${p.via ? ` ${p.via}` : ''}`, p.onDelete ?? ''].filter(Boolean).join(' · ');
}

/**
 * The open (not resolved) threads on an element — on an entity, on its fields and indexes too: how many, and
 * whether the critic's doubts are among them.
 */
export function openThreads(threads: ReadonlyMap<string, readonly PlanThreadWire[]>, anchor: string): { count: number; critic: boolean } {
  const entity = anchor.startsWith('entity:') ? anchor.slice('entity:'.length) : null;
  let n = 0;
  let critic = false;
  for (const [at, list] of threads) {
    const mine = at === anchor || (entity !== null && (at.startsWith(`field:${entity}.`) || at.startsWith(`index:${entity}.`)));
    if (!mine) continue;
    for (const t of list) {
      if (t.resolved) continue;
      n++;
      if (t.author === 'critic') critic = true;
    }
  }
  return { count: n, critic };
}

/** What a screen reader says for an entity's box: `ScheduledMessage, new entity, 8 fields, 1 comment`. */
export function entityLabel(name: string, change: EntityChange, fields: number, comments: number): string {
  return [`${name}, ${change} entity`, count(fields, 'field'), comments > 0 ? count(comments, 'comment') : ''].filter(Boolean).join(', ');
}

/** A step's notes as labelled lines — backfill, lock, rollback; a destructive step that states no rollback says so, as a warning. */
export function stepNotes(step: PlanStep): Array<{ label: 'Backfill' | 'Lock' | 'Rollback'; text: string; warn: boolean }> {
  const out: Array<{ label: 'Backfill' | 'Lock' | 'Rollback'; text: string; warn: boolean }> = [];
  if (step.backfill) out.push({ label: 'Backfill', text: step.backfill, warn: false });
  if (step.lock) out.push({ label: 'Lock', text: step.lock, warn: false });
  if (step.rollback) out.push({ label: 'Rollback', text: step.rollback, warn: false });
  else if (step.destructive) out.push({ label: 'Rollback', text: 'No rollback stated', warn: true });
  return out;
}

/**
 * Whether a step's lock is worth a badge: it states one, and not that there is none ("None on existing tables.",
 * "no lock"); the Lock line says what it is either way.
 */
export function stepLocks(step: PlanStep): boolean {
  const lock = step.lock?.trim() ?? '';
  return lock !== '' && !/^(none|no lock|no locks|nothing)\b/i.test(lock);
}

/** A step's SQL longer than this many lines starts folded behind "Show SQL". */
export const SQL_FOLD_LINES = 12;

/** How many lines a step's SQL has (trailing blank lines aside), and whether it starts folded. */
export function sqlFold(sql: string): { lines: number; folded: boolean } {
  const lines = sql.replace(/\s+$/, '').split('\n').length;
  return { lines, folded: lines > SQL_FOLD_LINES };
}
