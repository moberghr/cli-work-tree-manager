/**
 * PURE — the plan against what the session changed (SC12): the planned files the changes don't touch, the changed
 * files the plan doesn't name (and which of those look like the data model), each migration step's file, and for each
 * new or changed entity and field whether its name shows in the lines the changes add.
 *
 * The file lists are exact (up to where a path is written from: see `samePath`). Whether a name was seen is a HINT
 * only: a name can show in a comment, or be built from parts, and a field may be spelled differently in a migration.
 */

import type { ParsedFile } from '../diff/diff-parse.js';
import { matchesAny } from './plan-mode.js';
import type { MemberChange, Plan, PlanResult, PlanResultFile } from './plan-types.js';

/** A file the session changed, as git says it, with the lines it adds (for the names' hint). */
export interface ChangedFile {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  /** The lines the change adds, joined; absent: not read. */
  addedLines?: string;
}

/** The characters of added lines read for the plan's name hints, over all files (`changedFiles`). */
export const MAX_ADDED_CHARS = 1_000_000;

/**
 * A session's diff (by repo, as the Diff tab gets it) as the files the plan is held against: a group's paths start
 * with their repo's folder, a binary file counts as modified, and the added lines are kept up to `MAX_ADDED_CHARS`.
 */
export function changedFiles(repos: ReadonlyArray<{ name: string; files: readonly ParsedFile[] }>): ChangedFile[] {
  const several = repos.length > 1;
  let budget = MAX_ADDED_CHARS;
  return repos.flatMap((repo) =>
    repo.files.map((f): ChangedFile => {
      const lines: string[] = [];
      for (const h of f.hunks)
        for (const l of h.lines) {
          if (l.kind !== 'add' || budget <= 0) continue;
          const text = l.content.slice(0, budget);
          lines.push(text);
          budget -= text.length + 1;
        }
      return {
        path: several ? `${repo.name}/${f.path}` : f.path,
        status: f.status === 'binary' ? 'modified' : f.status,
        ...(lines.length ? { addedLines: lines.join('\n') } : {}),
      };
    }),
  );
}

/** `/`-separated, without a leading `./`. */
function normalize(p: string): string {
  return p
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '');
}

/** A path the plan names, normalized; a `path:line` reference without its line. */
function plannedPath(p: string): string {
  return normalize(p).replace(/:\d+(?::\d+)?$/, '');
}

/**
 * The same file: equal, or one ends with `/` + the other — a group session's changed path starts with its repo's
 * folder while the plan's is relative to the repo, and a plan may name a file from further up. Case-sensitive.
 */
function samePath(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/**
 * The files the plan names, each once, with what it says it does to each: the behaviours' files, the files of calls
 * that aren't context, the tests, the migration steps' files, and where each new, changed or removed entity is
 * defined. Where several name one file, the first says its change (behaviours' files come first); one that says none
 * (a test, a step's file) gives way to one that does.
 */
function plannedFiles(plan: Plan): PlanResultFile[] {
  const out = new Map<string, MemberChange | null>();
  const add = (raw: string | undefined, change: MemberChange | null) => {
    if (!raw) return;
    const path = plannedPath(raw);
    if (!path) return;
    if (!out.has(path) || (out.get(path) === null && change !== null)) out.set(path, change);
  };
  for (const b of plan.code.behaviours) for (const f of b.files) add(f.path, f.change);
  for (const b of plan.code.behaviours) for (const c of b.calls) if (c.mark !== 'context') add(c.file, c.mark);
  for (const e of plan.dataModel.entities) if (e.change !== 'existing') add(e.source, e.change);
  for (const s of plan.dataModel.migration) add(s.file, null);
  for (const t of plan.code.tests) add(t.path, null);
  return [...out].map(([path, change]) => ({ path, change }));
}

/** `name` as a whole word (letters, digits and `_` around it don't count) in `text`. */
function seenIn(text: string, name: string): boolean {
  if (!name || !text) return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(text);
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The plan against the session's changes. `patterns`: the data-model patterns (`planSettingsFor`), matched against a
 * changed path as `matchesAny` does.
 */
export function planResult(plan: Plan, changes: readonly ChangedFile[], opts: { patterns: readonly string[] }): PlanResult {
  const changed = changes.map((c) => ({ ...c, path: normalize(c.path) })).filter((c) => c.path);
  const touched = (path: string) => changed.some((c) => samePath(c.path, path));

  const planned = plannedFiles(plan);
  const untouched = planned.filter((f) => !touched(f.path));
  const unplanned = changed
    .filter((c) => !planned.some((f) => samePath(c.path, f.path)))
    .map((c) => ({ path: c.path, dataModel: matchesAny(c.path, opts.patterns) }));

  // The hint: an entity by its name or its table, a field by its name, in any changed file's added lines.
  const added = changed.flatMap((c) => (c.addedLines ? [c.addedLines] : [])).join('\n');
  const entities = plan.dataModel.entities.flatMap((e) =>
    e.change === 'new' || e.change === 'changed'
      ? [
          {
            name: e.name,
            change: e.change,
            seen: seenIn(added, e.name) || (!!e.table && seenIn(added, e.table)),
            fields: e.fields.flatMap((f) =>
              f.change === 'new' || f.change === 'changed' ? [{ name: f.name, change: f.change, seen: seenIn(added, f.name) }] : [],
            ),
          },
        ]
      : [],
  );

  const steps = plan.dataModel.migration.map((s) => {
    const file = s.file ? plannedPath(s.file) : '';
    return { id: s.id, title: s.title, ...(file ? { file } : {}), fileTouched: file ? touched(file) : null };
  });

  const unplannedDataModel = unplanned.filter((u) => u.dataModel).map((u) => u.path);
  const touchedFiles = planned.length - untouched.length;
  const outside = unplanned.length
    ? `${count(unplanned.length, 'file')} outside the plan${unplannedDataModel.length ? ` (${unplannedDataModel.length} in the data model)` : ''}`
    : 'nothing outside the plan';
  const summary = planned.length
    ? `${touchedFiles} of ${count(planned.length, 'planned file')} touched · ${outside}`
    : `The plan names no file · ${outside}`;

  return {
    plannedFiles: planned.length,
    touchedFiles,
    untouched,
    unplanned,
    unplannedDataModel,
    entities,
    steps,
    summary,
  };
}
