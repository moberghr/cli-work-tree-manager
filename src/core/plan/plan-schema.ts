/**
 * PURE — a submitted plan, read strictly: the shape (zod; server side only, the SPA imports `plan-types.ts`), the
 * bounds that keep a plan reviewable, and the checks that make one unusable — an id used twice within its kind, a
 * decision whose default is none of its options or whose anchor names no element, a call deeper than its parent + 1.
 * Each problem is reported with its path in the plan (`dataModel.entities[2].fields[0].type`), so the agent can fix
 * it from the message alone. Unknown keys are dropped — each reported as a lint warning at its path (`dropped`), so
 * the agent learns that what it wrote there was not kept — and omitted lists become empty ones. Never throws.
 *
 * What is merely doubtful (a relation to an unknown entity, a NOT NULL field with no backfill) is lint's
 * (`plan-lint.ts`), not an error here.
 */

import { z } from 'zod';
import { PLAN_LIMITS, anchor, elementIds } from './plan-elements.js';
import type { LintFinding, Plan, PlanIssue } from './plan-types.js';

/** The bounds live in the pure `plan-elements.ts`; re-exported here, where they are enforced. */
export { PLAN_LIMITS };

const L = PLAN_LIMITS;

/** Ids are short tokens: they are part of element ids (`call:b1/c2`) and typed on command lines. */
const PLAN_ID = /^[A-Za-z0-9_.-]+$/;
/** An entity's name: `field:<Entity>.<field>` reads back only if the entity's name has no `.`. */
const ENTITY_NAME = /^[^\s.:/]+$/;
/** A field's or index's name (a `.` is fine: `Address.Street`). */
const MEMBER_NAME = /^[^\s:/]+$/;

const id = z.string().max(L.id, `at most ${L.id} characters`).regex(PLAN_ID, "an id: letters, digits, '_', '.' and '-' only");
const text = (max: number) => z.string().trim().min(1, 'must not be empty').max(max, `at most ${max} characters`);
const maybeText = (max: number) => z.string().max(max, `at most ${max} characters`).optional();
const name = (pattern: RegExp, chars: string) =>
  z
    .string()
    .min(1, 'must not be empty')
    .max(L.name, `at most ${L.name} characters`)
    .regex(pattern, `no whitespace, ${chars}: it is part of element ids`);
const list = <T extends z.ZodType>(item: T, max: number, what: string) =>
  z
    .array(item)
    .max(max, `at most ${max} ${what}`)
    .default(() => []);

const memberChange = z.enum(['new', 'changed', 'removed']);
const entityChange = z.enum(['new', 'changed', 'removed', 'existing']);

const fieldSchema = z.object({
  name: name(MEMBER_NAME, "':' or '/'"),
  type: text(L.shortText),
  change: memberChange.optional(),
  nullable: z.boolean().optional(),
  key: z.enum(['pk', 'fk', 'unique']).optional(),
  default: maybeText(L.shortText),
  was: maybeText(L.shortText),
  note: maybeText(L.text),
});

const indexSchema = z.object({
  name: name(MEMBER_NAME, "':' or '/'"),
  fields: z.array(text(L.name)).min(1, 'at least one field').max(L.fieldsPerIndex, `at most ${L.fieldsPerIndex} fields`),
  unique: z.boolean().optional(),
  change: memberChange.optional(),
});

const codeRefSchema = z.object({ where: text(L.shortText), file: maybeText(L.shortText) });

const entitySchema = z.object({
  name: name(ENTITY_NAME, "'.', ':' or '/'"),
  change: entityChange,
  table: maybeText(L.shortText),
  source: maybeText(L.shortText),
  summary: maybeText(L.text),
  fields: list(fieldSchema, L.fieldsPerEntity, 'fields'),
  indexes: list(indexSchema, L.indexesPerEntity, 'indexes'),
  readBy: list(codeRefSchema, L.refsPerEntity, 'places'),
  writtenBy: list(codeRefSchema, L.refsPerEntity, 'places'),
});

const relationSchema = z.object({
  id,
  from: text(L.name),
  to: text(L.name),
  kind: z.enum(['n-1', '1-1', '1-n', 'n-n']),
  via: maybeText(L.shortText),
  onDelete: maybeText(L.shortText),
  change: entityChange.optional(),
  note: maybeText(L.text),
});

const stepSchema = z.object({
  id,
  title: text(L.shortText),
  detail: maybeText(L.longText),
  sql: maybeText(L.longText),
  file: maybeText(L.shortText),
  destructive: z.boolean(),
  backfill: maybeText(L.text),
  lock: maybeText(L.text),
  rollback: maybeText(L.text),
});

const callSchema = z.object({
  id,
  depth: z.number().int('a whole number').min(0, 'at least 0'),
  mark: z.enum(['new', 'changed', 'removed', 'context']),
  text: text(L.shortText),
  file: maybeText(L.shortText),
  line: z.number().int('a whole number').min(1, 'at least 1').optional(),
  note: maybeText(L.text),
});

const behaviourSchema = z.object({
  id,
  claim: text(L.text),
  calls: list(callSchema, L.callsPerBehaviour, 'calls'),
  files: list(z.object({ path: text(L.shortText), change: memberChange }), L.filesPerBehaviour, 'files'),
});

const contractSchema = z.object({
  id,
  kind: z.enum(['endpoint', 'command', 'event', 'type', 'setting']),
  signature: text(L.shortText),
  change: memberChange,
});

const decisionSchema = z.object({
  id,
  question: text(L.text),
  anchor: maybeText(L.shortText),
  options: z
    .array(z.object({ id, label: text(L.shortText), detail: maybeText(L.text), effect: maybeText(L.text) }))
    .min(L.optionsMin, `at least ${L.optionsMin} options`)
    .max(L.optionsMax, `at most ${L.optionsMax} options`),
  default: id,
  why: maybeText(L.text),
});

const planSchema = z.object({
  version: z.literal(1, 'must be 1'),
  title: text(L.title),
  intent: z.object({
    ask: text(L.longText),
    approach: text(L.longText),
    alternatives: list(z.object({ id, title: text(L.shortText), whyNot: text(L.text) }), L.alternatives, 'alternatives'),
    outOfScope: list(text(L.shortText), L.outOfScope, 'items'),
    confidence: z.object({ level: z.enum(['high', 'medium', 'low']), why: text(L.text) }).optional(),
  }),
  dataModel: z
    .object({
      entities: list(entitySchema, L.entities, 'entities'),
      relations: list(relationSchema, L.relations, 'relations'),
      migration: list(stepSchema, L.migrationSteps, 'migration steps'),
    })
    .default(() => ({ entities: [], relations: [], migration: [] })),
  code: z.object({
    behaviours: z
      .array(behaviourSchema)
      .min(1, 'at least one behaviour: what the change makes true')
      .max(L.behaviours, `at most ${L.behaviours} behaviours`),
    contracts: list(contractSchema, L.contracts, 'contracts'),
    tests: list(z.object({ path: text(L.shortText), covers: text(L.text) }), L.tests, 'tests'),
  }),
  decisions: list(decisionSchema, L.decisions, 'decisions'),
  risks: list(z.object({ id, text: text(L.text), mitigation: maybeText(L.text) }), L.risks, 'risks'),
});

/** `dropped`: the keys the format doesn't have, as lint warnings (absent when there were none). */
type PlanParse = { ok: true; plan: Plan; dropped?: LintFinding[] } | { ok: false; issues: PlanIssue[] };

/** A plan from parsed JSON: the plan, normalized, or every problem with its path. */
export function parsePlan(input: unknown): PlanParse {
  let size: number;
  try {
    size = utf8Bytes(JSON.stringify(input) ?? '');
  } catch {
    // A cycle or a BigInt: nothing JSON.parse could have made.
    return fail('', 'not plain JSON data');
  }
  if (size > L.bytes) return fail('', `the plan is ${kb(size)} KB of JSON; at most ${kb(L.bytes)} KB, so it stays reviewable`);

  const shaped = planSchema.safeParse(input, { error: missing });
  if (!shaped.success) return { ok: false, issues: capped(shaped.error.issues.map((i) => ({ path: pathOf(i.path), message: i.message }))) };
  const plan: Plan = shaped.data;
  const issues = referenceIssues(plan);
  if (issues.length) return { ok: false, issues: capped(issues) };
  const dropped = unknownKeyFindings(plan, droppedKeys(input, plan));
  return dropped.length ? { ok: true, plan, dropped } : { ok: true, plan };
}

type Seg = string | number;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The keys of `input` that its parsed form `output` doesn't have — what the schema dropped — as paths in the plan.
 * Objects are compared key by key, arrays by index (a parsed array keeps every item, in order).
 */
function droppedKeys(input: unknown, output: unknown, at: Seg[] = [], out: Seg[][] = []): Seg[][] {
  if (Array.isArray(input) && Array.isArray(output)) {
    input.forEach((v, i) => {
      if (i < output.length) droppedKeys(v, output[i], [...at, i], out);
    });
  } else if (isRecord(input) && isRecord(output)) {
    for (const k of Object.keys(input)) {
      if (Object.hasOwn(output, k)) droppedKeys(input[k], output[k], [...at, k], out);
      else out.push([...at, k]);
    }
  }
  return out;
}

/** The element a path in the plan is part of (its nearest one with an id), else the intent. */
function ownerOf(plan: Plan, p: readonly Seg[]): string {
  const [a, b, c, d, e] = p;
  const at = <T>(list: readonly T[], i: Seg | undefined): T | undefined => (typeof i === 'number' ? list[i] : undefined);
  if (a === 'intent' && b === 'alternatives') {
    const alt = at(plan.intent.alternatives, c);
    if (alt) return anchor.alternative(alt.id);
  }
  if (a === 'dataModel') {
    const { entities, relations, migration } = plan.dataModel;
    const entity = b === 'entities' ? at(entities, c) : undefined;
    if (entity) {
      const field = d === 'fields' ? at(entity.fields, e) : undefined;
      const index = d === 'indexes' ? at(entity.indexes, e) : undefined;
      return field ? anchor.field(entity.name, field.name) : index ? anchor.index(entity.name, index.name) : anchor.entity(entity.name);
    }
    const relation = b === 'relations' ? at(relations, c) : undefined;
    if (relation) return anchor.relation(relation.id);
    const step = b === 'migration' ? at(migration, c) : undefined;
    if (step) return anchor.step(step.id);
  }
  if (a === 'code') {
    const behaviour = b === 'behaviours' ? at(plan.code.behaviours, c) : undefined;
    if (behaviour) {
      const call = d === 'calls' ? at(behaviour.calls, e) : undefined;
      return call ? anchor.call(behaviour.id, call.id) : anchor.behaviour(behaviour.id);
    }
    const contract = b === 'contracts' ? at(plan.code.contracts, c) : undefined;
    if (contract) return anchor.contract(contract.id);
  }
  const decision = a === 'decisions' ? at(plan.decisions, b) : undefined;
  if (decision) return anchor.decision(decision.id);
  const risk = a === 'risks' ? at(plan.risks, b) : undefined;
  if (risk) return anchor.risk(risk.id);
  return anchor.intent;
}

/**
 * Each dropped key as a lint warning on the element it was in, its path in the text; at most `PLAN_LIMITS.unknownKeys`,
 * the last of them saying how many more when there are more.
 */
function unknownKeyFindings(plan: Plan, paths: readonly Seg[][]): LintFinding[] {
  const max = L.unknownKeys;
  const shown = paths.length > max ? paths.slice(0, max - 1) : paths;
  const findings = shown.map((p): LintFinding => {
    const at = pathOf(p);
    return { id: `unknown-key:${at}`, anchor: ownerOf(plan, p), level: 'warn', text: `Unknown key, dropped: ${at}.` };
  });
  if (paths.length > shown.length) {
    findings.push({
      id: 'unknown-key:more',
      anchor: anchor.intent,
      level: 'warn',
      text: `And ${paths.length - shown.length} more unknown keys, dropped.`,
    });
  }
  return findings;
}

/** A plan from its JSON text (a file, stdin): invalid JSON and size are problems like any other. */
export function parsePlanText(text: string): PlanParse {
  // A UTF-8 byte per UTF-16 unit at least, so a string this long is over without encoding it.
  if (text.length > L.textBytes || utf8Bytes(text) > L.textBytes) return fail('', `the file is over ${kb(L.textBytes)} KB`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return fail('', `not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parsePlan(data);
}

/** The checks across elements, on a plan of the right shape. */
function referenceIssues(plan: Plan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const unique = <T>(items: readonly T[], key: (t: T) => string, at: (i: number) => string, what: string) => {
    const first = new Map<string, number>();
    items.forEach((item, i) => {
      const k = key(item);
      const before = first.get(k);
      if (before === undefined) first.set(k, i);
      else issues.push({ path: at(i), message: `${what} "${k}" is used twice (also at ${at(before)})` });
    });
  };

  unique(
    plan.intent.alternatives,
    (a) => a.id,
    (i) => `intent.alternatives[${i}].id`,
    'alternative id',
  );

  const entities = plan.dataModel.entities;
  unique(
    entities,
    (e) => e.name,
    (i) => `dataModel.entities[${i}].name`,
    'entity name',
  );
  entities.forEach((e, n) => {
    unique(
      e.fields,
      (f) => f.name,
      (i) => `dataModel.entities[${n}].fields[${i}].name`,
      `field name in ${e.name}`,
    );
    unique(
      e.indexes,
      (x) => x.name,
      (i) => `dataModel.entities[${n}].indexes[${i}].name`,
      `index name in ${e.name}`,
    );
  });
  unique(
    plan.dataModel.relations,
    (r) => r.id,
    (i) => `dataModel.relations[${i}].id`,
    'relation id',
  );
  unique(
    plan.dataModel.migration,
    (s) => s.id,
    (i) => `dataModel.migration[${i}].id`,
    'step id',
  );

  const behaviours = plan.code.behaviours;
  unique(
    behaviours,
    (b) => b.id,
    (i) => `code.behaviours[${i}].id`,
    'behaviour id',
  );
  behaviours.forEach((b, n) => {
    unique(
      b.calls,
      (c) => c.id,
      (i) => `code.behaviours[${n}].calls[${i}].id`,
      `call id in behaviour ${b.id}`,
    );
    b.calls.forEach((c, i) => {
      const at = `code.behaviours[${n}].calls[${i}].depth`;
      if (i === 0 && c.depth !== 0) issues.push({ path: at, message: `the first call's depth is 0, not ${c.depth}` });
      else if (i > 0 && c.depth > b.calls[i - 1].depth + 1) {
        issues.push({ path: at, message: `depth ${c.depth} is more than one deeper than the call before it (${b.calls[i - 1].depth})` });
      }
    });
  });
  unique(
    plan.code.contracts,
    (k) => k.id,
    (i) => `code.contracts[${i}].id`,
    'contract id',
  );

  const known = elementIds(plan);
  unique(
    plan.decisions,
    (d) => d.id,
    (i) => `decisions[${i}].id`,
    'decision id',
  );
  plan.decisions.forEach((d, n) => {
    unique(
      d.options,
      (o) => o.id,
      (i) => `decisions[${n}].options[${i}].id`,
      `option id in decision ${d.id}`,
    );
    if (!d.options.some((o) => o.id === d.default)) {
      issues.push({
        path: `decisions[${n}].default`,
        message: `"${d.default}" is none of this decision's options (${d.options.map((o) => o.id).join(', ')})`,
      });
    }
    if (d.anchor !== undefined && !known.has(d.anchor)) {
      issues.push({
        path: `decisions[${n}].anchor`,
        message: `"${d.anchor}" names no element of this plan (an id such as field:Entity.field or step:m1)`,
      });
    }
  });
  unique(
    plan.risks,
    (r) => r.id,
    (i) => `risks[${i}].id`,
    'risk id',
  );
  return issues;
}

/** zod's own words for a missing key are "expected string, received undefined". */
function missing(issue: { code?: string; input?: unknown; expected?: unknown }): string | undefined {
  if (issue.code === 'invalid_type' && issue.input === undefined) return `missing (expected ${String(issue.expected)})`;
  return undefined;
}

/** `dataModel.entities[2].fields[0].type`. */
function pathOf(path: readonly PropertyKey[]): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out;
}

function capped(issues: PlanIssue[]): PlanIssue[] {
  if (issues.length <= L.issues) return issues;
  return [...issues.slice(0, L.issues), { path: '', message: `and ${issues.length - L.issues} more problems` }];
}

function fail(path: string, message: string): PlanParse {
  return { ok: false, issues: [{ path, message }] };
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function kb(bytes: number): number {
  return Math.ceil(bytes / 1024);
}
