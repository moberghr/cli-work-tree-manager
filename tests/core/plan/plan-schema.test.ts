import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { PLAN_LIMITS, parsePlan, parsePlanText } from '../../../src/core/plan/plan-schema.js';
import type { Plan, PlanIssue } from '../../../src/core/plan/plan-types.js';

/** The example, changed by `edit`, read back: its problems, [] when it parsed. */
function issuesOf(edit: (p: Plan) => void): PlanIssue[] {
  const plan = examplePlan();
  edit(plan);
  const r = parsePlan(plan);
  return r.ok ? [] : r.issues;
}

const pathsOf = (edit: (p: Plan) => void) => issuesOf(edit).map((i) => i.path);

/** The smallest plan there is: no data model, one behaviour. */
const minimal = () => ({
  version: 1,
  title: 'Fix the date in the footer',
  intent: { ask: 'The footer shows last year.', approach: 'Read the year from the clock.' },
  code: { behaviours: [{ id: 'b1', claim: 'The footer shows the current year.' }] },
});

describe('parsePlan: the example and normalizing', () => {
  it('accepts the example as it is', () => {
    const r = parsePlan(examplePlan());
    expect(r).toEqual({ ok: true, plan: examplePlan() });
  });

  it('drops unknown keys at every level', () => {
    const plan = examplePlan();
    Object.assign(plan, { extra: 1 });
    Object.assign(plan.dataModel.entities[0], { color: 'red' });
    Object.assign(plan.dataModel.entities[0].fields[0], { comment: 'x' });
    Object.assign(plan.code.behaviours[0].calls[0], { async: true });
    Object.assign(plan.decisions[0].options[0], { score: 3 });
    const r = parsePlan(plan);
    expect(r.ok && r.plan).toEqual(examplePlan());
  });

  it('says every key it dropped: a lint warning at its path, on the element it was in (none: no `dropped`)', () => {
    expect(parsePlan(examplePlan())).not.toHaveProperty('dropped');
    const plan = examplePlan();
    Object.assign(plan, { extra: 1 });
    Object.assign(plan.dataModel.entities[0], { color: 'red' });
    Object.assign(plan.dataModel.entities[0].fields[1], { comment: 'x' });
    Object.assign(plan.code.behaviours[0], { mitigations: ['retry'] });
    Object.assign(plan.code.behaviours[0].calls[2], { async: true });
    Object.assign(plan.decisions[0].options[0], { score: 3 });
    Object.assign(plan.risks[0], { severity: 'high' });
    const r = parsePlan(plan);
    if (!r.ok) throw new Error('should parse');
    const e = plan.dataModel.entities[0];
    const b = plan.code.behaviours[0];
    // In the input's order: `extra` was added to the plan last.
    expect(r.dropped).toEqual([
      {
        id: 'unknown-key:dataModel.entities[0].fields[1].comment',
        anchor: `field:${e.name}.${e.fields[1].name}`,
        level: 'warn',
        text: 'Unknown key, dropped: dataModel.entities[0].fields[1].comment.',
      },
      {
        id: 'unknown-key:dataModel.entities[0].color',
        anchor: `entity:${e.name}`,
        level: 'warn',
        text: 'Unknown key, dropped: dataModel.entities[0].color.',
      },
      {
        id: 'unknown-key:code.behaviours[0].calls[2].async',
        anchor: `call:${b.id}/${b.calls[2].id}`,
        level: 'warn',
        text: 'Unknown key, dropped: code.behaviours[0].calls[2].async.',
      },
      {
        id: 'unknown-key:code.behaviours[0].mitigations',
        anchor: `behaviour:${b.id}`,
        level: 'warn',
        text: 'Unknown key, dropped: code.behaviours[0].mitigations.',
      },
      {
        id: 'unknown-key:decisions[0].options[0].score',
        anchor: `decision:${plan.decisions[0].id}`,
        level: 'warn',
        text: 'Unknown key, dropped: decisions[0].options[0].score.',
      },
      {
        id: 'unknown-key:risks[0].severity',
        anchor: `risk:${plan.risks[0].id}`,
        level: 'warn',
        text: 'Unknown key, dropped: risks[0].severity.',
      },
      { id: 'unknown-key:extra', anchor: 'intent', level: 'warn', text: 'Unknown key, dropped: extra.' },
    ]);
  });

  it(`reports at most ${PLAN_LIMITS.unknownKeys} dropped keys, the last saying how many more`, () => {
    const plan = examplePlan();
    Object.assign(plan, Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k${i}`, i])));
    const r = parsePlan(plan);
    if (!r.ok) throw new Error('should parse');
    expect(r.dropped).toHaveLength(PLAN_LIMITS.unknownKeys);
    expect(r.dropped!.at(-2)!.text).toBe('Unknown key, dropped: k48.');
    expect(r.dropped!.at(-1)).toEqual({
      id: 'unknown-key:more',
      anchor: 'intent',
      level: 'warn',
      text: 'And 21 more unknown keys, dropped.',
    });
  });

  it('makes every omitted list an empty one, the data model included', () => {
    const r = parsePlan(minimal());
    expect(r.ok && r.plan).toEqual({
      version: 1,
      title: 'Fix the date in the footer',
      intent: { ask: 'The footer shows last year.', approach: 'Read the year from the clock.', alternatives: [], outOfScope: [] },
      dataModel: { entities: [], relations: [], migration: [] },
      code: { behaviours: [{ id: 'b1', claim: 'The footer shows the current year.', calls: [], files: [] }], contracts: [], tests: [] },
      decisions: [],
      risks: [],
    });
  });

  it('fills an empty data model and an entity with no lists', () => {
    const r = parsePlan({ ...minimal(), dataModel: { entities: [{ name: 'Footer', change: 'existing' }] } });
    expect(r.ok && r.plan.dataModel).toEqual({
      entities: [{ name: 'Footer', change: 'existing', fields: [], indexes: [], readBy: [], writtenBy: [] }],
      relations: [],
      migration: [],
    });
    const empty = parsePlan({ ...minimal(), dataModel: {} });
    expect(empty.ok && empty.plan.dataModel).toEqual({ entities: [], relations: [], migration: [] });
  });

  it('gives each plan lists of its own', () => {
    const a = parsePlan(minimal());
    const b = parsePlan(minimal());
    if (!a.ok || !b.ok) throw new Error('minimal plan refused');
    a.plan.risks.push({ id: 'x1', text: 'shared?' });
    a.plan.dataModel.entities.push({ name: 'E', change: 'new', fields: [], indexes: [], readBy: [], writtenBy: [] });
    expect(b.plan.risks).toEqual([]);
    expect(b.plan.dataModel.entities).toEqual([]);
  });

  it('trims required text', () => {
    const r = parsePlan({ ...minimal(), title: '  Fix the footer  ' });
    expect(r.ok && r.plan.title).toBe('Fix the footer');
  });
});

describe('parsePlan: the shape, each problem at its path', () => {
  it.each<[string, (p: Plan) => void, string]>([
    ['version 2', (p) => Object.assign(p, { version: 2 }), 'version'],
    [
      'a field type that is a number',
      (p) => Object.assign(p.dataModel.entities[0].fields[0], { type: 42 }),
      'dataModel.entities[0].fields[0].type',
    ],
    ['an unknown entity change', (p) => Object.assign(p.dataModel.entities[1], { change: 'added' }), 'dataModel.entities[1].change'],
    ['an unknown call mark', (p) => Object.assign(p.code.behaviours[1].calls[2], { mark: 'gone' }), 'code.behaviours[1].calls[2].mark'],
    ['an unknown contract kind', (p) => Object.assign(p.code.contracts[0], { kind: 'route' }), 'code.contracts[0].kind'],
    ['a negative depth', (p) => Object.assign(p.code.behaviours[0].calls[0], { depth: -1 }), 'code.behaviours[0].calls[0].depth'],
    ['a fractional depth', (p) => Object.assign(p.code.behaviours[0].calls[1], { depth: 1.5 }), 'code.behaviours[0].calls[1].depth'],
    [
      'a step that does not say whether it is destructive',
      (p) => delete (p.dataModel.migration[0] as Partial<Plan['dataModel']['migration'][0]>).destructive,
      'dataModel.migration[0].destructive',
    ],
    ['no behaviours', (p) => (p.code.behaviours = []), 'code.behaviours'],
    ['a blank title', (p) => (p.title = '   '), 'title'],
    ['a long title', (p) => (p.title = 'x'.repeat(PLAN_LIMITS.title + 1)), 'title'],
    ['an id with a space', (p) => (p.code.behaviours[0].id = 'b 1'), 'code.behaviours[0].id'],
    ['an id with a slash', (p) => (p.dataModel.relations[0].id = 'r/1'), 'dataModel.relations[0].id'],
    ['a long id', (p) => (p.risks[0].id = 'x'.repeat(PLAN_LIMITS.id + 1)), 'risks[0].id'],
    ['an entity name with a dot', (p) => (p.dataModel.entities[2].name = 'Auth.User'), 'dataModel.entities[2].name'],
    ['an entity name with a space', (p) => (p.dataModel.entities[2].name = 'App User'), 'dataModel.entities[2].name'],
    ['a field name with a colon', (p) => (p.dataModel.entities[0].fields[1].name = 'user:id'), 'dataModel.entities[0].fields[1].name'],
    ['an index with no fields', (p) => (p.dataModel.entities[0].indexes[0].fields = []), 'dataModel.entities[0].indexes[0].fields'],
    ['a call line of 0', (p) => (p.code.behaviours[0].calls[0].line = 0), 'code.behaviours[0].calls[0].line'],
  ])('refuses %s', (_what, edit, path) => {
    expect(pathsOf(edit)).toEqual([path]);
  });

  it('says a missing key is missing', () => {
    const issues = issuesOf((p) => delete (p as Partial<Plan>).title);
    expect(issues).toEqual([{ path: 'title', message: 'missing (expected string)' }]);
  });

  it('refuses what is not a plan at all, at the root', () => {
    for (const input of [null, undefined, 'a plan', 42, []]) {
      const r = parsePlan(input);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.issues[0].path).toBe('');
    }
  });

  it('refuses data JSON could not have made, without throwing', () => {
    const cyclic: Record<string, unknown> = { ...minimal() };
    cyclic.self = cyclic;
    expect(parsePlan(cyclic)).toEqual({ ok: false, issues: [{ path: '', message: 'not plain JSON data' }] });
    expect(parsePlan({ ...minimal(), version: 1n })).toEqual({ ok: false, issues: [{ path: '', message: 'not plain JSON data' }] });
  });

  it('reports at most the limit of problems, and how many more there were', () => {
    const r = parsePlan({
      ...minimal(),
      dataModel: { entities: Array.from({ length: 60 }, (_, i) => ({ name: `E${i}`, change: 'odd' })) },
    });
    if (r.ok) throw new Error('accepted');
    expect(r.issues).toHaveLength(PLAN_LIMITS.issues + 1);
    expect(r.issues[0].path).toBe('dataModel.entities[0].change');
    expect(r.issues.at(-1)).toEqual({ path: '', message: 'and 10 more problems' });
  });
});

describe('parsePlan: the bounds', () => {
  const entity = (name: string) => ({ name, change: 'existing' as const, fields: [], indexes: [], readBy: [], writtenBy: [] });
  const field = (name: string) => ({ name, type: 'int' });

  it.each<[string, (p: Plan) => void, string, string]>([
    [
      'entities',
      (p) => (p.dataModel.entities = Array.from({ length: PLAN_LIMITS.entities + 1 }, (_, i) => entity(`E${i}`))),
      'dataModel.entities',
      `at most ${PLAN_LIMITS.entities} entities`,
    ],
    [
      'fields of an entity',
      (p) => (p.dataModel.entities[0].fields = Array.from({ length: PLAN_LIMITS.fieldsPerEntity + 1 }, (_, i) => field(`f${i}`))),
      'dataModel.entities[0].fields',
      `at most ${PLAN_LIMITS.fieldsPerEntity} fields`,
    ],
    [
      'behaviours',
      (p) =>
        (p.code.behaviours = Array.from({ length: PLAN_LIMITS.behaviours + 1 }, (_, i) => ({
          id: `b${i}`,
          claim: 'x',
          calls: [],
          files: [],
        }))),
      'code.behaviours',
      `at most ${PLAN_LIMITS.behaviours} behaviours`,
    ],
    [
      'calls of a behaviour',
      (p) =>
        (p.code.behaviours[1].calls = Array.from({ length: PLAN_LIMITS.callsPerBehaviour + 1 }, (_, i) => ({
          id: `c${i}`,
          depth: 0,
          mark: 'new',
          text: 'f()',
        }))),
      'code.behaviours[1].calls',
      `at most ${PLAN_LIMITS.callsPerBehaviour} calls`,
    ],
    [
      'decisions',
      (p) => (p.decisions = Array.from({ length: PLAN_LIMITS.decisions + 1 }, (_, i) => ({ ...p.decisions[2], id: `d${i}` }))),
      'decisions',
      `at most ${PLAN_LIMITS.decisions} decisions`,
    ],
    ['one option', (p) => (p.decisions[0].options = p.decisions[0].options.slice(0, 1)), 'decisions[0].options', 'at least 2 options'],
    [
      'six options',
      (p) => (p.decisions[0].options = Array.from({ length: 6 }, (_, i) => ({ id: `o${i + 1}`, label: `Option ${i + 1}` }))),
      'decisions[0].options',
      'at most 5 options',
    ],
  ])('refuses too many %s', (_what, edit, path, message) => {
    expect(issuesOf(edit)).toEqual([{ path, message }]);
  });

  it('accepts each bound exactly', () => {
    expect(
      pathsOf((p) => {
        p.dataModel.entities = Array.from({ length: PLAN_LIMITS.entities }, (_, i) => entity(`E${i}`));
        p.dataModel.entities[0].fields = Array.from({ length: PLAN_LIMITS.fieldsPerEntity }, (_, i) => field(`f${i}`));
        p.code.behaviours[1].calls = Array.from({ length: PLAN_LIMITS.callsPerBehaviour }, (_, i) => ({
          id: `c${i}`,
          depth: 0,
          mark: 'new',
          text: 'f()',
        }));
        p.decisions = [];
      }),
    ).toEqual([]);
  });

  it('refuses a plan over the size bound, counted in bytes', () => {
    const big = parsePlan({ ...examplePlan(), padding: 'x'.repeat(PLAN_LIMITS.bytes) });
    expect(!big.ok && big.issues).toEqual([
      { path: '', message: expect.stringMatching(/^the plan is 2\d\d KB of JSON; at most 256 KB, so it stays reviewable$/) as unknown },
    ]);
    // Fewer characters than the bound, more bytes: 'č' is two in UTF-8.
    const wide = parsePlan({ ...examplePlan(), padding: 'č'.repeat(PLAN_LIMITS.bytes / 2) });
    expect(wide.ok).toBe(false);
  });
});

describe('parsePlan: ids unique within their kind', () => {
  it.each<[string, (p: Plan) => void, string]>([
    ['alternative ids', (p) => (p.intent.alternatives[1].id = 'a1'), 'intent.alternatives[1].id'],
    ['entity names', (p) => (p.dataModel.entities[3].name = 'User'), 'dataModel.entities[3].name'],
    ['field names within an entity', (p) => (p.dataModel.entities[0].fields[1].name = 'id'), 'dataModel.entities[0].fields[1].name'],
    [
      'index names within an entity',
      (p) => p.dataModel.entities[0].indexes.push({ name: 'ix_scheduled_due', fields: ['userId'] }),
      'dataModel.entities[0].indexes[1].name',
    ],
    ['relation ids', (p) => (p.dataModel.relations[2].id = 'r1'), 'dataModel.relations[2].id'],
    ['step ids', (p) => (p.dataModel.migration[1].id = 'm1'), 'dataModel.migration[1].id'],
    ['behaviour ids', (p) => (p.code.behaviours[2].id = 'b1'), 'code.behaviours[2].id'],
    ['call ids within a behaviour', (p) => (p.code.behaviours[0].calls[1].id = 'c1'), 'code.behaviours[0].calls[1].id'],
    ['contract ids', (p) => (p.code.contracts[4].id = 'k1'), 'code.contracts[4].id'],
    ['decision ids', (p) => (p.decisions[2].id = 'd1'), 'decisions[2].id'],
    ['option ids within a decision', (p) => (p.decisions[0].options[2].id = 'o1'), 'decisions[0].options[2].id'],
    ['risk ids', (p) => (p.risks[1].id = 'x1'), 'risks[1].id'],
  ])('refuses repeated %s at the second', (_what, edit, path) => {
    const issues = issuesOf(edit);
    expect(issues.map((i) => i.path)).toEqual([path]);
    expect(issues[0].message).toMatch(/is used twice \(also at /);
  });

  it('allows the same id in different kinds, and the same field name in different entities', () => {
    // The example already has an id field in every entity and c1 in every behaviour.
    expect(pathsOf((p) => (p.risks[0].id = 'k1'))).toEqual([]);
  });
});

describe('parsePlan: references', () => {
  it("refuses a decision's default that is none of its options", () => {
    expect(issuesOf((p) => (p.decisions[0].default = 'o9'))).toEqual([
      { path: 'decisions[0].default', message: `"o9" is none of this decision's options (o1, o2, o3)` },
    ]);
  });

  it('refuses an anchor that names no element', () => {
    expect(pathsOf((p) => (p.decisions[0].anchor = 'field:ScheduledMessage.nope'))).toEqual(['decisions[0].anchor']);
    expect(pathsOf((p) => (p.decisions[0].anchor = 'ScheduledMessage.sendAt'))).toEqual(['decisions[0].anchor']);
  });

  it.each([
    'intent',
    'alternative:a2',
    'entity:Message',
    'field:Message.sendAfter',
    'index:Message.ux_messages_scheduled',
    'relation:r3',
    'step:m3',
    'behaviour:b2',
    'call:b2/c5',
    'contract:k4',
    'decision:d1',
    'risk:x2',
  ])('accepts an anchor on %s', (id) => {
    expect(pathsOf((p) => (p.decisions[2].anchor = id))).toEqual([]);
  });

  it("refuses a first call that isn't at depth 0", () => {
    expect(issuesOf((p) => (p.code.behaviours[0].calls[0].depth = 1))).toEqual([
      { path: 'code.behaviours[0].calls[0].depth', message: "the first call's depth is 0, not 1" },
    ]);
  });

  it('refuses a call more than one deeper than the call before it', () => {
    expect(pathsOf((p) => (p.code.behaviours[0].calls[1].depth = 2))).toEqual(['code.behaviours[0].calls[1].depth']);
  });

  it('allows a call to come back up any number of levels', () => {
    expect(pathsOf((p) => (p.code.behaviours[0].calls[4].depth = 0))).toEqual([]);
  });

  it('reports every reference problem at once', () => {
    expect(
      pathsOf((p) => {
        p.decisions[0].default = 'o9';
        p.decisions[1].anchor = 'step:m9';
        p.risks[1].id = 'x1';
      }),
    ).toEqual(['decisions[0].default', 'decisions[1].anchor', 'risks[1].id']);
  });
});

describe('parsePlanText', () => {
  it('reads a pretty-printed plan', () => {
    expect(parsePlanText(JSON.stringify(examplePlan(), null, 2))).toEqual({ ok: true, plan: examplePlan() });
  });

  it('refuses text that is not JSON, never throwing', () => {
    for (const text of ['', '{', 'plan: yes', '{"version": 1,}']) {
      const r = parsePlanText(text);
      expect(r.ok).toBe(false);
      expect(!r.ok && r.issues).toEqual([{ path: '', message: expect.stringMatching(/^not valid JSON: /) as unknown }]);
    }
  });

  it('refuses text over its own bound before parsing it', () => {
    const r = parsePlanText(' '.repeat(PLAN_LIMITS.textBytes + 1));
    expect(!r.ok && r.issues).toEqual([{ path: '', message: 'the file is over 1024 KB' }]);
  });

  it('measures the plan, not the whitespace around it', () => {
    const text = JSON.stringify(examplePlan(), null, 2) + ' '.repeat(PLAN_LIMITS.bytes);
    expect(parsePlanText(text).ok).toBe(true);
  });

  it('refuses a plan over the size bound', () => {
    const r = parsePlanText(JSON.stringify({ ...examplePlan(), padding: 'x'.repeat(PLAN_LIMITS.bytes) }));
    expect(!r.ok && r.issues[0].message).toMatch(/at most 256 KB/);
  });
});
