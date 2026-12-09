import { describe, expect, it } from 'vitest';
import { elementIds } from '../../../src/core/plan/plan-elements.js';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { lintPlan } from '../../../src/core/plan/plan-lint.js';
import type { LintFinding, Plan, PlanEntity } from '../../../src/core/plan/plan-types.js';

/** The example plan after `edit`, linted. */
function lint(edit: (p: Plan) => void, opts?: Parameters<typeof lintPlan>[1]): LintFinding[] {
  const plan = examplePlan();
  edit(plan);
  return lintPlan(plan, opts);
}

const ids = (findings: LintFinding[]) => findings.map((f) => f.id);
const byId = (findings: LintFinding[], id: string) => findings.find((f) => f.id === id);

function entity(name: string, change: PlanEntity['change'], extra: Partial<PlanEntity> = {}): PlanEntity {
  return {
    name,
    change,
    fields: [{ name: 'id', type: 'uuid', nullable: false, key: 'pk' }],
    indexes: [],
    readBy: [{ where: `${name}.read()` }],
    writtenBy: [],
    ...extra,
  };
}

const message = (p: Plan) => p.dataModel.entities.find((e) => e.name === 'Message')!;
const step = (p: Plan, id: string) => p.dataModel.migration.find((s) => s.id === id)!;

describe('lintPlan: the example', () => {
  it('finds nothing in the example plan', () => {
    expect(lintPlan(examplePlan())).toEqual([]);
    expect(lintPlan(examplePlan(), { fileExists: () => true })).toEqual([]);
  });

  it('puts every finding on an element of the plan, ids unique and the same each time, warnings first', () => {
    const edit = (p: Plan) => {
      p.dataModel.relations[0].to = 'Usr';
      p.dataModel.migration = [];
      p.code.tests = [];
      p.dataModel.entities.push(entity('Team', 'existing'));
    };
    const plan = examplePlan();
    edit(plan);
    const findings = lintPlan(plan, { fileExists: () => false });
    expect(findings.length).toBeGreaterThan(4);
    const anchors = elementIds(plan);
    for (const f of findings) {
      expect(anchors.has(f.anchor)).toBe(true);
      expect(f.id.endsWith(`:${f.anchor}`)).toBe(true);
    }
    expect(new Set(ids(findings)).size).toBe(findings.length);
    expect(ids(lint(edit, { fileExists: () => false }))).toEqual(ids(findings));
    const levels = findings.map((f) => f.level);
    expect(levels.indexOf('note')).toBeGreaterThan(levels.lastIndexOf('warn'));
  });
});

describe('lintPlan: warnings (SC10)', () => {
  it('warns on a relation to an unknown entity, naming it', () => {
    const f = byId(
      lint((p) => (p.dataModel.relations[0].to = 'Usr')),
      'relation-unknown-entity:relation:r1',
    );
    expect(f).toMatchObject({ anchor: 'relation:r1', level: 'warn' });
    expect(f!.text).toContain('Usr');
    expect(f!.text).toContain('r1');

    const both = byId(
      lint((p) => Object.assign(p.dataModel.relations[0], { from: 'A', to: 'B' })),
      'relation-unknown-entity:relation:r1',
    );
    expect(both!.text).toContain('A and B');
  });

  it('does not warn on a relation between entities the plan has', () => {
    expect(ids(lintPlan(examplePlan())).filter((id) => id.startsWith('relation-unknown-entity'))).toEqual([]);
  });

  it('warns on a new NOT NULL field of an existing table with no default and no backfill step', () => {
    const add = (p: Plan) => message(p).fields.push({ name: 'priority', type: 'int', change: 'new', nullable: false });
    const findings = lint((p) => {
      add(p);
      delete step(p, 'm2').backfill;
    });
    const f = byId(findings, 'not-null-without-backfill:field:Message.priority');
    expect(f).toMatchObject({ anchor: 'field:Message.priority', level: 'warn' });
    expect(f!.text).toContain('Message.priority');
    expect(f!.text).toContain('messages');

    // An `existing` entity is an existing table too.
    const onExisting = lint((p) => {
      p.dataModel.entities.find((e) => e.name === 'User')!.fields.push({ name: 'tz', type: 'text', change: 'new', nullable: false });
      delete step(p, 'm2').backfill;
    });
    expect(ids(onExisting)).toContain('not-null-without-backfill:field:User.tz');
  });

  it('does not warn on such a field with a default, a backfill step, a nullable one, or on a new table', () => {
    const rule = (findings: LintFinding[]) => ids(findings).filter((id) => id.startsWith('not-null-without-backfill'));
    const field = { name: 'priority', type: 'int', change: 'new' as const, nullable: false };
    // A backfill step (the example's m2) covers it.
    expect(rule(lint((p) => message(p).fields.push(field)))).toEqual([]);
    expect(
      rule(
        lint((p) => {
          message(p).fields.push({ ...field, default: '0' });
          delete step(p, 'm2').backfill;
        }),
      ),
    ).toEqual([]);
    expect(
      rule(
        lint((p) => {
          message(p).fields.push({ ...field, nullable: true });
          delete step(p, 'm2').backfill;
        }),
      ),
    ).toEqual([]);
    // ScheduledMessage is new: its NOT NULL fields with no default need no backfill.
    expect(rule(lint((p) => delete step(p, 'm2').backfill))).toEqual([]);
  });

  it('warns on a removed field or a removed entity with no destructive step', () => {
    const field = lint((p) => (step(p, 'm3').destructive = false));
    expect(byId(field, 'removal-without-destructive-step:field:Message.sendAfter')).toMatchObject({
      anchor: 'field:Message.sendAfter',
      level: 'warn',
    });

    const gone = lint((p) => {
      step(p, 'm3').destructive = false;
      p.dataModel.entities.push(entity('Draft', 'removed', { fields: [{ name: 'body', type: 'text', change: 'removed' }] }));
    });
    expect(byId(gone, 'removal-without-destructive-step:entity:Draft')!.text).toContain('Draft');
    // The entity's own warning covers its fields.
    expect(ids(gone)).not.toContain('removal-without-destructive-step:field:Draft.body');
  });

  it('does not warn on a removal when a step is destructive', () => {
    const findings = lint((p) => p.dataModel.entities.push(entity('Draft', 'removed')));
    expect(ids(findings).filter((id) => id.startsWith('removal-without-destructive-step'))).toEqual([]);
  });

  it('warns on a new, changed or removed entity, or one with changed members, when there are no migration steps', () => {
    const findings = lint((p) => {
      p.dataModel.migration = [];
      p.dataModel.entities.find((e) => e.name === 'Channel')!.indexes.push({ name: 'ix_name', fields: ['name'], change: 'new' });
    });
    const rule = ids(findings).filter((id) => id.startsWith('change-without-migration'));
    expect(rule).toEqual([
      'change-without-migration:entity:ScheduledMessage',
      'change-without-migration:entity:Message',
      'change-without-migration:entity:Channel',
    ]);
    expect(byId(findings, 'change-without-migration:entity:ScheduledMessage')!.text).toContain('is new');
  });

  it('does not warn on missing migration steps when nothing in the data model changes', () => {
    const findings = lint((p) => {
      p.dataModel.migration = [];
      p.dataModel.entities = p.dataModel.entities.filter((e) => e.change === 'existing');
    });
    expect(ids(findings).filter((id) => id.startsWith('change-without-migration'))).toEqual([]);
  });

  it('warns on a changed or removed file that does not exist, on its behaviour, and checks no new file', () => {
    const asked: string[] = [];
    const findings = lintPlan(examplePlan(), {
      fileExists: (path) => {
        asked.push(path);
        return false;
      },
    });
    expect(ids(findings)).toEqual(['missing-file:behaviour:b1', 'missing-file:behaviour:b2']);
    expect(byId(findings, 'missing-file:behaviour:b2')!.text).toContain('src/workers/send-worker.ts (changed)');
    expect(byId(findings, 'missing-file:behaviour:b2')!.text).toContain('src/services/messages.ts (changed)');
    expect(asked).not.toContain('src/api/scheduled.ts');
  });

  it("warns on a changed call's file that does not exist and its behaviour doesn't list, the line cut off", () => {
    const asked: string[] = [];
    const findings = lint(
      (p) => {
        Object.assign(p.code.behaviours[0].calls[1], { mark: 'changed', file: 'src/api/auth.ts:30' });
        p.code.behaviours[0].files[3].path = 'src/web/composer/Composer.tsx:12:4';
      },
      {
        fileExists: (path) => {
          asked.push(path);
          return path !== 'src/api/auth.ts';
        },
      },
    );
    expect(ids(findings)).toEqual(['missing-file:call:b1/c2']);
    expect(byId(findings, 'missing-file:call:b1/c2')).toMatchObject({ anchor: 'call:b1/c2', level: 'warn' });
    expect(byId(findings, 'missing-file:call:b1/c2')!.text).toContain('src/api/auth.ts does not exist');
    expect(asked).toContain('src/web/composer/Composer.tsx');
    expect(asked.some((path) => /:\d+$/.test(path))).toBe(false);
  });

  it('checks no file without fileExists, and finds nothing when every file exists', () => {
    expect(ids(lintPlan(examplePlan())).filter((id) => id.startsWith('missing-file'))).toEqual([]);
    expect(ids(lintPlan(examplePlan(), { fileExists: () => true })).filter((id) => id.startsWith('missing-file'))).toEqual([]);
  });
});

describe('lintPlan: notes', () => {
  /** The ids of one rule's findings, after `edit`. */
  const rule = (name: string, edit: (p: Plan) => void) => ids(lint(edit)).filter((id) => id.startsWith(`${name}:`));

  it('notes a destructive step with no rollback', () => {
    expect(rule('destructive-without-rollback', (p) => delete step(p, 'm3').rollback)).toEqual(['destructive-without-rollback:step:m3']);
    expect(rule('destructive-without-rollback', (p) => delete step(p, 'm1').rollback)).toEqual([]);
    expect(
      byId(
        lint((p) => delete step(p, 'm3').rollback),
        'destructive-without-rollback:step:m3',
      )!.level,
    ).toBe('note');
  });

  it('notes a changed field that does not say what it was', () => {
    const source = (p: Plan) => message(p).fields.find((f) => f.name === 'source')!;
    expect(rule('changed-field-without-was', (p) => delete source(p).was)).toEqual(['changed-field-without-was:field:Message.source']);
    expect(rule('changed-field-without-was', () => {})).toEqual([]);
  });

  it('notes a new or changed entity read and written nowhere', () => {
    const scheduled = (p: Plan) => p.dataModel.entities[0];
    expect(
      rule('entity-without-uses', (p) => {
        scheduled(p).readBy = [];
        scheduled(p).writtenBy = [];
      }),
    ).toEqual(['entity-without-uses:entity:ScheduledMessage']);
    expect(rule('entity-without-uses', (p) => (scheduled(p).readBy = []))).toEqual([]);
  });

  it('notes an existing entity no relation touches', () => {
    expect(rule('existing-entity-unrelated', (p) => p.dataModel.entities.push(entity('Team', 'existing')))).toEqual([
      'existing-entity-unrelated:entity:Team',
    ]);
    // One with a changed member adds something.
    expect(
      rule('existing-entity-unrelated', (p) =>
        p.dataModel.entities.push(entity('Team', 'existing', { fields: [{ name: 'slug', type: 'text', change: 'new' }] })),
      ),
    ).toEqual([]);
  });

  it('notes a relation via a field neither of its entities lists', () => {
    expect(rule('relation-via-unknown-field', (p) => (p.dataModel.relations[0].via = 'ownerId'))).toEqual([
      'relation-via-unknown-field:relation:r1',
    ]);
    // The key on the `to` side (a 1-n), and an n-n through its join entity, are fine.
    expect(
      rule('relation-via-unknown-field', (p) => {
        p.dataModel.relations.push({ id: 'r4', from: 'User', to: 'ScheduledMessage', kind: '1-n', via: 'userId' });
        p.dataModel.relations.push({ id: 'r5', from: 'User', to: 'Channel', kind: 'n-n', via: 'Message' });
      }),
    ).toEqual([]);
  });

  it('notes a data-model change with no tests', () => {
    expect(rule('data-model-without-tests', (p) => (p.code.tests = []))).toEqual(['data-model-without-tests:intent']);
    expect(
      rule('data-model-without-tests', (p) => {
        p.code.tests = [];
        p.dataModel = { entities: [], relations: [], migration: [] };
      }),
    ).toEqual([]);
  });

  it('notes a plan of more than 30 new or changed files', () => {
    const files = (n: number) => (p: Plan) =>
      (p.code.behaviours = [
        { ...p.code.behaviours[0], files: Array.from({ length: n }, (_, i) => ({ path: `src/f${i}.ts`, change: 'new' as const })) },
      ]);
    expect(rule('large-plan', files(31))).toEqual(['large-plan:intent']);
    expect(byId(lint(files(31)), 'large-plan:intent')!.text).toContain('31 files');
    expect(rule('large-plan', files(30))).toEqual([]);
  });
});
