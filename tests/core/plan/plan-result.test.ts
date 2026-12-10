import { describe, expect, it } from 'vitest';
import { DEFAULT_DATA_MODEL_PATTERNS } from '../../../src/core/plan/plan-mode.js';
import { planResult, type ChangedFile } from '../../../src/core/plan/plan-result.js';
import type { Plan } from '../../../src/core/plan/plan-types.js';

const opts = { patterns: DEFAULT_DATA_MODEL_PATTERNS };

/** A small plan naming files every way a plan can: behaviours' files, calls, entities' sources, steps, tests. */
function plan(): Plan {
  const entity = { indexes: [], readBy: [], writtenBy: [] };
  return {
    version: 1,
    title: 'Scheduled sends',
    intent: { ask: 'Send later.', approach: 'A table and a worker.', alternatives: [], outOfScope: [] },
    dataModel: {
      entities: [
        {
          ...entity,
          name: 'ScheduledMessage',
          change: 'new',
          table: 'scheduled_messages',
          source: 'src/db/scheduled.ts:12',
          fields: [
            { name: 'sendAt', type: 'timestamptz', change: 'new' },
            { name: 'id', type: 'uuid' },
          ],
        },
        {
          ...entity,
          name: 'Message',
          change: 'changed',
          source: './src/db/messages.ts',
          fields: [
            { name: 'source', type: 'text', change: 'changed' },
            { name: 'sendAfter', type: 'timestamptz', change: 'removed' },
          ],
        },
        { ...entity, name: 'User', change: 'existing', source: 'src/db/users.ts:5', fields: [] },
        { ...entity, name: 'Draft', change: 'removed', source: 'src/db/drafts.ts', fields: [] },
      ],
      relations: [],
      migration: [
        { id: 'm1', title: 'Add scheduled_messages', file: 'drizzle/0042_scheduled.sql', destructive: false },
        { id: 'm2', title: 'Backfill the drafts', destructive: false },
        { id: 'm3', title: 'Drop drafts', file: 'drizzle/0043_drop.sql', destructive: true },
      ],
    },
    code: {
      behaviours: [
        {
          id: 'b1',
          claim: 'The user can send later.',
          calls: [
            { id: 'c1', depth: 0, mark: 'new', text: 'POST /api/scheduled', file: 'src/api/scheduled.ts' },
            { id: 'c2', depth: 1, mark: 'context', text: 'requireMember()', file: 'src/api/auth.ts' },
            { id: 'c3', depth: 1, mark: 'changed', text: 'SendWorker.tick()', file: 'src/workers/send.ts' },
          ],
          files: [
            { path: 'src/api/scheduled.ts', change: 'new' },
            { path: 'src\\web\\SendLater.tsx', change: 'new' },
          ],
        },
      ],
      contracts: [],
      tests: [{ path: 'tests/scheduled.test.ts', covers: 'create and cancel' }],
    },
    decisions: [],
    risks: [],
  };
}

/** A group session's changes: one repo's paths start with its folder (`api/`). */
const changes: ChangedFile[] = [
  { path: 'api/src/api/scheduled.ts', status: 'added', addedLines: "export const route = post('/api/scheduled');" },
  { path: 'src/web/SendLater.tsx', status: 'added', addedLines: 'export function SendLater() {}' },
  { path: 'src/db/messages.ts', status: 'modified', addedLines: '  sourceKind: text(), // ScheduledMessages' },
  { path: './drizzle/0042_scheduled.sql', status: 'added', addedLines: 'CREATE TABLE scheduled_messages (\n  sendAt timestamptz\n);' },
  { path: 'src/db/drafts.ts', status: 'deleted' },
  { path: 'src/other/util.ts', status: 'modified', addedLines: '' },
  { path: 'api/migrations/0050_extra.sql', status: 'added', addedLines: 'ALTER TABLE users ADD x int;' },
];

describe('planResult (SC12)', () => {
  const r = planResult(plan(), changes, opts);

  it('counts the planned files (each once; context calls and existing entities are not planned) and those touched', () => {
    // scheduled.ts, SendLater.tsx, workers/send.ts, db/scheduled.ts, db/messages.ts, db/drafts.ts, two steps' files, the test.
    expect(r.plannedFiles).toBe(9);
    expect(r.touchedFiles).toBe(5);
  });

  it('lists the planned files not touched, with what the plan says it does to each (null: it does not say)', () => {
    expect(r.untouched).toEqual([
      { path: 'src/workers/send.ts', change: 'changed' },
      { path: 'src/db/scheduled.ts', change: 'new' },
      { path: 'drizzle/0043_drop.sql', change: null },
      { path: 'tests/scheduled.test.ts', change: null },
    ]);
  });

  it('lists the changed files the plan does not name, marking those that look like the data model', () => {
    expect(r.unplanned).toEqual([
      { path: 'src/other/util.ts', dataModel: false },
      { path: 'api/migrations/0050_extra.sql', dataModel: true },
    ]);
    expect(r.unplannedDataModel).toEqual(['api/migrations/0050_extra.sql']);
  });

  it('says it in one line', () => {
    expect(r.summary).toBe('5 of 9 planned files touched · 2 files outside the plan (1 in the data model)');
    expect(planResult(plan(), [], opts).summary).toBe('0 of 9 planned files touched · nothing outside the plan');
    const none = plan();
    none.dataModel = { entities: [], relations: [], migration: [] };
    none.code.behaviours[0] = { ...none.code.behaviours[0], calls: [], files: [] };
    none.code.tests = [];
    expect(planResult(none, [{ path: 'a.ts', status: 'added' }], opts).summary).toBe('The plan names no file · 1 file outside the plan');
  });

  it("gives each migration step's file and whether it was touched (null: it names none)", () => {
    expect(r.steps).toEqual([
      { id: 'm1', title: 'Add scheduled_messages', file: 'drizzle/0042_scheduled.sql', fileTouched: true },
      { id: 'm2', title: 'Backfill the drafts', fileTouched: null },
      { id: 'm3', title: 'Drop drafts', file: 'drizzle/0043_drop.sql', fileTouched: false },
    ]);
  });

  it('hints whether each new or changed entity and field shows as a whole word in the added lines', () => {
    expect(r.entities).toEqual([
      // By its table in the SQL; sendAt in it too.
      { name: 'ScheduledMessage', change: 'new', seen: true, fields: [{ name: 'sendAt', change: 'new', seen: true }] },
      // `ScheduledMessages` and `sourceKind` hold the names but not as words; a removed field is not looked for.
      { name: 'Message', change: 'changed', seen: false, fields: [{ name: 'source', change: 'changed', seen: false }] },
    ]);
  });
});

describe('planResult: paths', () => {
  const only = (planned: string, changed: string) => {
    const p = plan();
    p.dataModel = { entities: [], relations: [], migration: [] };
    p.code.tests = [];
    p.code.behaviours[0] = { ...p.code.behaviours[0], calls: [], files: [{ path: planned, change: 'changed' }] };
    return planResult(p, [{ path: changed, status: 'modified' }], opts);
  };

  it('matches a path written from further up either way, with \\ or a leading ./', () => {
    expect(only('src/a.ts', 'web/src/a.ts').touchedFiles).toBe(1); // a group's repo folder before it
    expect(only('/home/me/proj/src/a.ts', 'src/a.ts').touchedFiles).toBe(1); // the plan names it from further up
    expect(only('.\\src\\a.ts', './src/a.ts').touchedFiles).toBe(1);
  });

  it('matches whole path parts only, and case-sensitively', () => {
    expect(only('src/a.ts', 'src/ba.ts').touchedFiles).toBe(0);
    expect(only('src/a.ts', 'xsrc/a.ts').touchedFiles).toBe(0);
    expect(only('src/A.ts', 'src/a.ts').touchedFiles).toBe(0);
    expect(only('src/A.ts', 'src/a.ts').unplanned).toEqual([{ path: 'src/a.ts', dataModel: false }]);
  });

  it('a changed file outside the plan matching a repo-added pattern is in the data model', () => {
    const p = plan();
    const result = planResult(p, [{ path: 'src/Model/Order.cs', status: 'modified' }], { patterns: ['**/Model/**'] });
    expect(result.unplannedDataModel).toEqual(['src/Model/Order.cs']);
  });
});

describe('planResult: the names hint', () => {
  const p = plan();
  const seen = (addedLines: string) => planResult(p, [{ path: 'x.ts', status: 'modified', addedLines }], opts).entities;

  it('needs the name as a whole word, case-sensitive, in any file', () => {
    expect(seen('class ScheduledMessage {}')[0].seen).toBe(true);
    expect(seen('class ScheduledMessageRow {}')[0].seen).toBe(false);
    expect(seen('scheduledmessage')[0].seen).toBe(false);
    expect(seen('const m: Message = x; m.source = 1;')[1]).toEqual({
      name: 'Message',
      change: 'changed',
      seen: true,
      fields: [{ name: 'source', change: 'changed', seen: true }],
    });
    expect(seen('')[0].seen).toBe(false);
  });
});
