/**
 * PURE — every element of a plan that can be commented on, with its id (the anchor comments, decisions and lint
 * findings point at), a label a person reads, and a signature: the element's own content as canonical JSON, so the
 * same id in two revisions can be compared. A parent's signature leaves out its children (an entity's, its fields and
 * indexes; a behaviour's, its calls; the intent's, its alternatives), so a changed field shows as that field alone.
 *
 * Signatures are for comparing on the server side; the wire carries ids and labels only.
 */

import type { LintFinding, Plan, PlanElement, PlanElementKind } from './plan-types.js';

/**
 * The bounds a submitted plan is held to (`plan-schema.ts`, which re-exports them) and the format's description
 * states (`plan-example.ts`). Here, not in the schema, so the pure modules the demo imports pull in no zod.
 */
export const PLAN_LIMITS = {
  /** The plan as compact JSON. */
  bytes: 256 * 1024,
  /** The text `parsePlanText` is given, before it is parsed: pretty-printed JSON runs larger than compact. */
  textBytes: 1024 * 1024,
  entities: 60,
  fieldsPerEntity: 40,
  indexesPerEntity: 20,
  /** An entity's readBy, and its writtenBy, each. */
  refsPerEntity: 20,
  fieldsPerIndex: 16,
  relations: 120,
  migrationSteps: 40,
  behaviours: 12,
  callsPerBehaviour: 40,
  filesPerBehaviour: 60,
  contracts: 60,
  tests: 80,
  decisions: 12,
  optionsMin: 2,
  optionsMax: 5,
  risks: 20,
  alternatives: 8,
  outOfScope: 20,
  /** Characters. */
  title: 120,
  id: 64,
  /** An entity's, field's or index's name. */
  name: 120,
  /** A type, a path, a signature, a call, a label. */
  shortText: 300,
  /** A note, a summary, a claim, a question. */
  text: 4000,
  /** The ask, the approach, a step's detail or SQL. */
  longText: 16000,
  /** Problems reported for one plan; past them a last line says how many more. */
  issues: 50,
  /** Unknown keys reported (as lint warnings) for one plan; past them a last finding says how many more. */
  unknownKeys: 50,
  /** Messages (comments and replies, the user's and the agent's) one plan record holds. */
  threadMessages: 500,
} as const;

/** The element ids, as built everywhere else (lint, the critic, the page). */
export const anchor = {
  intent: 'intent',
  alternative: (id: string) => `alternative:${id}`,
  entity: (name: string) => `entity:${name}`,
  field: (entity: string, field: string) => `field:${entity}.${field}`,
  index: (entity: string, index: string) => `index:${entity}.${index}`,
  relation: (id: string) => `relation:${id}`,
  step: (id: string) => `step:${id}`,
  behaviour: (id: string) => `behaviour:${id}`,
  call: (behaviourId: string, callId: string) => `call:${behaviourId}/${callId}`,
  contract: (id: string) => `contract:${id}`,
  decision: (id: string) => `decision:${id}`,
  risk: (id: string) => `risk:${id}`,
} as const;

/** How long a label's free text may run before it is cut at a word. */
const LABEL_TEXT = 80;

/** Every element of the plan, in the order the page shows them: intent, data model, code, decisions, risks. */
export function planElements(plan: Plan): PlanElement[] {
  const out: PlanElement[] = [];
  const add = (id: string, kind: PlanElementKind, label: string, own: unknown) =>
    out.push({ id, kind, label, signature: canonicalJson(own) });

  const { alternatives, ...intent } = plan.intent;
  add(anchor.intent, 'intent', 'Intent', intent);
  for (const a of alternatives) add(anchor.alternative(a.id), 'alternative', `Alternative: ${clip(a.title)}`, a);

  for (const e of plan.dataModel.entities) {
    const { fields, indexes, ...entity } = e;
    add(anchor.entity(e.name), 'entity', `Entity ${e.name}`, entity);
    for (const f of fields) add(anchor.field(e.name, f.name), 'field', `${e.name}.${f.name}`, f);
    for (const i of indexes) add(anchor.index(e.name, i.name), 'index', `Index ${e.name}.${i.name}`, i);
  }
  for (const r of plan.dataModel.relations) {
    add(anchor.relation(r.id), 'relation', `Relation ${r.from} → ${r.to}${r.via ? ` (${clip(r.via)})` : ''}`, r);
  }
  for (const s of plan.dataModel.migration) add(anchor.step(s.id), 'step', `Step ${s.id}: ${clip(s.title)}`, s);

  for (const b of plan.code.behaviours) {
    const { calls, ...behaviour } = b;
    add(anchor.behaviour(b.id), 'behaviour', `Behaviour: ${clip(b.claim)}`, behaviour);
    for (const c of calls) add(anchor.call(b.id, c.id), 'call', `Call: ${clip(c.text)}`, c);
  }
  for (const k of plan.code.contracts) add(anchor.contract(k.id), 'contract', `Contract: ${clip(k.signature)}`, k);

  for (const d of plan.decisions) add(anchor.decision(d.id), 'decision', `Decision: ${clip(d.question)}`, d);
  for (const r of plan.risks) add(anchor.risk(r.id), 'risk', `Risk: ${clip(r.text)}`, r);
  return out;
}

export function elementIds(plan: Plan): Set<string> {
  return new Set(planElements(plan).map((e) => e.id));
}

/** The label of the element with this id; undefined when the plan has none. */
export function elementLabel(plan: Plan, id: string): string | undefined {
  return planElements(plan).find((e) => e.id === id)?.label;
}

/** How an element reads: its label in `plan`, else its id (an element `plan` doesn't have, or no plan). */
export function labelFor(plan: Plan | null | undefined, id: string): string {
  return labelsIn(plan)(id);
}

/** Lint findings, each with its element's label in `plan` (`labelFor`). */
export function labelledLint(plan: Plan, lint: readonly LintFinding[]): Array<LintFinding & { label: string }> {
  const label = labelsIn(plan);
  return lint.map((f) => ({ ...f, label: label(f.anchor) }));
}

/** `labelFor` over one plan, its elements listed once (a list of findings is labelled with one listing). */
function labelsIn(plan: Plan | null | undefined): (id: string) => string {
  const labels = new Map<string, string>();
  if (plan) for (const e of planElements(plan)) if (!labels.has(e.id)) labels.set(e.id, e.label);
  return (id) => labels.get(id) ?? id;
}

/**
 * JSON with every object's keys sorted and undefined values left out, so the same content is the same string
 * whatever order its keys were written in.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** One line of text, cut at a word past `max` characters. */
function clip(text: string, max = LABEL_TEXT): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
