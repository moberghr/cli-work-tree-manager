/**
 * PURE — what is doubtful in a plan that parsed (`plan-schema.ts` refuses what is unusable; this only points), each
 * finding on the element it is about. `warn`: the plan as written is likely wrong or incomplete (a relation to an
 * entity it doesn't have, a removal no step owns up to). `note`: worth a reviewer's look, often fine.
 *
 * A finding's id is its rule and its element's id, so it is the same in every revision that still has the problem.
 * Whether a file exists is asked of `fileExists` (the caller's folder); without it, that check is skipped.
 */

import { anchor } from './plan-elements.js';
import type { LintFinding, Plan, PlanEntity } from './plan-types.js';

interface LintOptions {
  /** Whether a path the plan names exists, as the plan means it (relative to the session's folder). */
  fileExists?: (path: string) => boolean;
}

/** Past this many new and changed files, a plan is better as two. */
const LARGE_PLAN_FILES = 30;

export function lintPlan(plan: Plan, opts: LintOptions = {}): LintFinding[] {
  const out: LintFinding[] = [];
  const find = (rule: string, at: string, level: LintFinding['level'], text: string) =>
    out.push({ id: `${rule}:${at}`, anchor: at, level, text });

  const { entities, relations, migration } = plan.dataModel;
  const byName = new Map(entities.map((e) => [e.name, e]));
  const hasBackfill = migration.some((s) => s.backfill?.trim());
  const hasDestructive = migration.some((s) => s.destructive);

  // A relation must join entities the plan has.
  for (const r of relations) {
    const unknown = [r.from, r.to].filter((name, i, both) => !byName.has(name) && both.indexOf(name) === i);
    if (unknown.length === 0) continue;
    const names = unknown.join(' and ');
    const what = unknown.length === 1 ? 'which is not an entity' : 'which are not entities';
    find(
      'relation-unknown-entity',
      anchor.relation(r.id),
      'warn',
      `Relation ${r.id} (${r.from} → ${r.to}) names ${names}, ${what} in the plan: add it, or fix the name.`,
    );
  }

  for (const e of entities) {
    const existingTable = e.change === 'changed' || e.change === 'existing';
    const where = e.table ? `the existing table ${e.table}` : `the existing entity ${e.name}`;

    // Existing rows need a value for a new NOT NULL column.
    if (existingTable && !hasBackfill) {
      for (const f of e.fields) {
        if (f.change !== 'new' || f.nullable !== false || f.default?.trim()) continue;
        find(
          'not-null-without-backfill',
          anchor.field(e.name, f.name),
          'warn',
          `Field ${e.name}.${f.name} is new and NOT NULL on ${where}, but has no default and no migration step backfills it.`,
        );
      }
    }

    // A removal loses data: some step must say so.
    if (!hasDestructive) {
      if (e.change === 'removed') {
        find(
          'removal-without-destructive-step',
          anchor.entity(e.name),
          'warn',
          `Entity ${e.name} is removed, but no migration step is marked destructive.`,
        );
      } else {
        for (const f of e.fields) {
          if (f.change !== 'removed') continue;
          find(
            'removal-without-destructive-step',
            anchor.field(e.name, f.name),
            'warn',
            `Field ${e.name}.${f.name} is removed, but no migration step is marked destructive.`,
          );
        }
      }
    }

    // A change to the data model with no step to make it.
    if (migration.length === 0 && changesEntity(e)) {
      const how = e.change === 'existing' ? 'has changed fields or indexes' : `is ${e.change}`;
      find('change-without-migration', anchor.entity(e.name), 'warn', `Entity ${e.name} ${how}, but the plan has no migration steps.`);
    }
  }

  // Files the plan changes or removes must be there.
  if (opts.fileExists) {
    const exists = opts.fileExists;
    const missing = (path: string) => !exists(withoutLine(path));
    for (const b of plan.code.behaviours) {
      const gone = b.files.filter((f) => f.change !== 'new' && missing(f.path));
      if (gone.length > 0) {
        const list = gone.map((f) => `${withoutLine(f.path)} (${f.change})`).join(', ');
        const what = gone.length === 1 ? 'which does not exist' : 'which do not exist';
        find('missing-file', anchor.behaviour(b.id), 'warn', `Behaviour ${b.id} lists ${list}, ${what}.`);
      }
      const reported = new Set(gone.map((f) => withoutLine(f.path)));
      for (const c of b.calls) {
        if (!c.file || (c.mark !== 'changed' && c.mark !== 'removed')) continue;
        const path = withoutLine(c.file);
        if (reported.has(path) || !missing(c.file)) continue;
        find(
          'missing-file',
          anchor.call(b.id, c.id),
          'warn',
          `Call ${c.text} in behaviour ${b.id} is marked ${c.mark}, but its file ${path} does not exist.`,
        );
      }
    }
  }

  // Notes.
  for (const s of migration) {
    if (s.destructive && !s.rollback?.trim()) {
      find('destructive-without-rollback', anchor.step(s.id), 'note', `Step ${s.id} (${s.title}) is destructive but gives no rollback.`);
    }
  }

  const related = new Set(relations.flatMap((r) => [r.from, r.to]));
  for (const e of entities) {
    for (const f of e.fields) {
      if (f.change === 'changed' && !f.was?.trim()) {
        find(
          'changed-field-without-was',
          anchor.field(e.name, f.name),
          'note',
          `Field ${e.name}.${f.name} is changed but does not say what it was.`,
        );
      }
    }
    if ((e.change === 'new' || e.change === 'changed') && e.readBy.length === 0 && e.writtenBy.length === 0) {
      find(
        'entity-without-uses',
        anchor.entity(e.name),
        'note',
        `Entity ${e.name} is ${e.change} but the plan says neither where it is read nor where it is written.`,
      );
    }
    if (!changesEntity(e) && !related.has(e.name)) {
      find(
        'existing-entity-unrelated',
        anchor.entity(e.name),
        'note',
        `Entity ${e.name} is an existing neighbour that no relation touches, so it adds nothing to the picture: relate it or leave it out.`,
      );
    }
  }

  for (const r of relations) {
    const from = byName.get(r.from);
    const to = byName.get(r.to);
    if (!r.via || !from || !to) continue;
    const listed = [...from.fields, ...to.fields].some((f) => f.name === r.via);
    // A many-to-many relation is often via its join table.
    const joinTable = r.kind === 'n-n' && byName.has(r.via);
    if (!listed && !joinTable) {
      find(
        'relation-via-unknown-field',
        anchor.relation(r.id),
        'note',
        `Relation ${r.id} is via ${r.via}, which neither ${r.from} nor ${r.to} lists as a field.`,
      );
    }
  }

  if (changesDataModel(plan) && plan.code.tests.length === 0) {
    find('data-model-without-tests', anchor.intent, 'note', 'The plan changes the data model but lists no tests.');
  }

  const files = new Set(plan.code.behaviours.flatMap((b) => b.files.filter((f) => f.change !== 'removed').map((f) => f.path)));
  if (files.size > LARGE_PLAN_FILES) {
    find('large-plan', anchor.intent, 'note', `The plan adds or changes ${files.size} files, which is large: consider splitting it.`);
  }

  return out.filter((f) => f.level === 'warn').concat(out.filter((f) => f.level === 'note'));
}

/** Whether the entity, its fields or its indexes change. */
function changesEntity(e: PlanEntity): boolean {
  return e.change !== 'existing' || e.fields.some((f) => f.change) || e.indexes.some((i) => i.change);
}

function changesDataModel(plan: Plan): boolean {
  const { entities, relations, migration } = plan.dataModel;
  return migration.length > 0 || entities.some(changesEntity) || relations.some((r) => r.change !== undefined && r.change !== 'existing');
}

/** `src/a.ts:40` (or `:40:7`) → `src/a.ts`. */
function withoutLine(path: string): string {
  return path.replace(/(?::\d+){1,2}$/, '');
}
