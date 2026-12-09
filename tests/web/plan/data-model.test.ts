import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import {
  KEY_LABELS,
  SQL_FOLD_LINES,
  changeSymbol,
  entityGroups,
  entityLabel,
  fieldDefinition,
  nullLabel,
  openThreads,
  relationHomes,
  relationParts,
  relationText,
  relationsOf,
  sqlFold,
  stepLocks,
  stepNotes,
} from '../../../src/web/src/state/plan/data-model.js';
import { threadsByAnchor } from '../../../src/web/src/state/plan/threads.js';
import { entity, modelPlan, thread } from './helpers.js';

describe('the data model as the cards say it', () => {
  it('fields: their mark, whether null, their definition as `was` writes it, their key', () => {
    expect([
      changeSymbol('new'),
      changeSymbol('changed'),
      changeSymbol('removed'),
      changeSymbol(undefined),
      changeSymbol('existing'),
    ]).toEqual(['+', '~', '−', '', '']);
    expect([nullLabel(true), nullLabel(false), nullLabel(undefined)]).toEqual(['yes', 'no', '']);
    expect(fieldDefinition({ type: 'text', nullable: false, default: "'composer'" })).toBe("text not null default 'composer'");
    expect(fieldDefinition({ type: 'uuid', nullable: true })).toBe('uuid null');
    expect(fieldDefinition({ type: 'int' })).toBe('int');
    expect(KEY_LABELS).toEqual({ pk: 'PK', fk: 'FK', unique: 'UQ' });
  });
  it('entities: the changed ones first, the neighbours for context after, each in the plan’s order', () => {
    const { changed, context } = entityGroups(examplePlan());
    expect(changed.map((e) => e.name)).toEqual(['ScheduledMessage', 'Message']);
    expect(context.map((e) => e.name)).toEqual(['User', 'Channel']);
    expect(entityGroups(modelPlan([]))).toEqual({ changed: [], context: [] });
  });
  it('relations: both ways for an entity; at home in the first card that lists them; read as one line', () => {
    const plan = examplePlan();
    expect(relationsOf(plan, 'ScheduledMessage').map((r) => r.id)).toEqual(['r1', 'r2', 'r3']);
    expect(relationsOf(plan, 'User').map((r) => r.id)).toEqual(['r1']);
    expect(Object.fromEntries(relationHomes(plan))).toEqual({ r1: 'ScheduledMessage', r2: 'ScheduledMessage', r3: 'ScheduledMessage' });
    // Two neighbours related to each other: at home in the first of them.
    const ctx = modelPlan([entity('A', 'new'), entity('B'), entity('C')], [{ id: 'bc', from: 'C', to: 'B', kind: 'n-1' }]);
    expect(relationHomes(ctx).get('bc')).toBe('B');
    const r1 = plan.dataModel.relations[0];
    expect(relationParts(r1)).toEqual({
      from: 'ScheduledMessage',
      kind: 'n—1',
      to: 'User',
      via: 'via userId',
      onDelete: 'on delete cascade',
    });
    expect(relationText(r1)).toBe('ScheduledMessage n—1 User via userId · on delete cascade');
    expect(relationText({ from: 'A', to: 'B', kind: 'n-n' })).toBe('A n—n B');
  });
  it('openThreads: an element’s open threads — an entity’s with its fields’ and indexes’ — and whether the critic’s are among them', () => {
    const threads = threadsByAnchor([
      thread({ id: 'a', anchor: 'entity:Message' }),
      thread({ id: 'b', anchor: 'field:Message.source', author: 'critic' }),
      thread({ id: 'c', anchor: 'index:Message.ux', resolved: true }),
      thread({ id: 'd', anchor: 'field:MessageLog.id' }),
      thread({ id: 'e', anchor: 'relation:r3' }),
    ]);
    expect(openThreads(threads, 'entity:Message')).toEqual({ count: 2, critic: true });
    expect(openThreads(threads, 'field:Message.source')).toEqual({ count: 1, critic: true });
    expect(openThreads(threads, 'relation:r3')).toEqual({ count: 1, critic: false });
    expect(openThreads(threads, 'entity:User')).toEqual({ count: 0, critic: false });
  });
  it('entityLabel says what a box is to a screen reader', () => {
    expect(entityLabel('ScheduledMessage', 'new', 8, 1)).toBe('ScheduledMessage, new entity, 8 fields, 1 comment');
    expect(entityLabel('User', 'existing', 1, 0)).toBe('User, existing entity, 1 field');
  });
  it('steps: backfill, lock and rollback as lines; a destructive step with no rollback says so; long SQL folds', () => {
    const [m1, m2, m3] = examplePlan().dataModel.migration;
    expect(stepNotes(m1).map((n) => n.label)).toEqual(['Lock', 'Rollback']);
    expect(stepNotes(m2).map((n) => n.label)).toEqual(['Backfill', 'Lock', 'Rollback']);
    expect(stepNotes({ ...m3, rollback: undefined })).toContainEqual({ label: 'Rollback', text: 'No rollback stated', warn: true });
    expect(stepNotes({ ...m1, rollback: undefined }).some((n) => n.label === 'Rollback')).toBe(false);
    expect(sqlFold('a\nb\n')).toEqual({ lines: 2, folded: false });
    expect(sqlFold(Array.from({ length: SQL_FOLD_LINES }, () => 'x').join('\n')).folded).toBe(false);
    expect(sqlFold(Array.from({ length: SQL_FOLD_LINES + 1 }, () => 'x').join('\n'))).toEqual({ lines: SQL_FOLD_LINES + 1, folded: true });
  });
  it('stepLocks: a lock badge only for a step that locks something', () => {
    const [m1, m2, m3] = examplePlan().dataModel.migration;
    expect(stepLocks(m1)).toBe(false); // "None on existing tables."
    expect(stepLocks(m2)).toBe(true);
    expect(stepLocks(m3)).toBe(true);
    expect(stepLocks({ ...m2, lock: undefined })).toBe(false);
    expect(stepLocks({ ...m2, lock: '  ' })).toBe(false);
    expect(stepLocks({ ...m2, lock: 'No lock: built concurrently.' })).toBe(false);
    expect(stepLocks({ ...m2, lock: 'Nonetheless a SHARE lock' })).toBe(true);
  });
});
