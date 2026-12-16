import { describe, expect, it, vi } from 'vitest';

const logged = vi.hoisted(() => [] as string[]);
vi.mock('../../../src/core/platform/logger.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/platform/logger.js')>()),
  debugLog: (_level: string, ...args: unknown[]) => void logged.push(args.join(' ')),
}));
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { addComment, emptyRecord, setMode, submitRevision } from '../../../src/core/plan/plan-state.js';
import { planRows, readPlan, UNREADABLE_PLAN, UnreadablePlanError, updatePlan } from '../../../src/core/plan/plan-store.js';
import type { PlanRecord } from '../../../src/core/plan/plan-types.js';
import { purgeSessionRows, revision, tx, withDb } from '../../../src/core/platform/db.js';

/** A session's plan in state.db `session_plans` (each test file has its own temp HOME: tests/setup). */
const NOW = '2026-12-09T10:00:00.000Z';

/** Submit the example plan to the session's record, in the store. */
function submit(sessionId: string): number {
  return updatePlan(sessionId, (record) => {
    const r = submitRevision(record, examplePlan(), [], NOW);
    if (!r.ok) throw new Error(r.error);
    return { record: r.record, result: r.rev };
  });
}

const putRow = (sessionId: string, data: string) =>
  withDb((d) => d.prepare('INSERT OR REPLACE INTO session_plans (session_id, data) VALUES (?, ?)').run(sessionId, data));
const hasRow = (sessionId: string) => !!withDb((d) => d.prepare('SELECT 1 FROM session_plans WHERE session_id = ?').get(sessionId));
const rowOf = (sessionId: string) =>
  withDb((d) => (d.prepare('SELECT data FROM session_plans WHERE session_id = ?').get(sessionId) as { data: string } | undefined)?.data);

describe('the stored plan', () => {
  it('none: null; written and read back whole', () => {
    expect(readPlan('s1')).toBeNull();
    expect(submit('s1')).toBe(1);
    expect(submit('s1')).toBe(2);
    const back = readPlan('s1')!;
    expect(back.revisions.map((r) => r.n)).toEqual([1, 2]);
    expect(back.revisions[1].plan).toEqual(examplePlan());
    expect(back).toMatchObject({ status: 'review', seen: false, mode: null });
  });

  it('a row that is not a plan record (corrupt, or a newer work’s) is not "no plan": reading it throws, said in plain words', () => {
    putRow('bad1', 'not json');
    putRow('bad2', JSON.stringify({ ...emptyRecord(), status: 'done' }));
    for (const s of ['bad1', 'bad2']) {
      expect(() => readPlan(s)).toThrow(UnreadablePlanError);
      expect(() => readPlan(s)).toThrow(UNREADABLE_PLAN);
    }
    expect(UNREADABLE_PLAN).toBe('This plan record cannot be read by this version of Dirigent (written by a newer one?).');
  });

  it('updatePlan never writes over an unreadable row: it throws, fn is not run, the row is as it was', () => {
    const newer = JSON.stringify({ ...emptyRecord(), mode: 'always', status: 'reviewing-v2', revisions: [{ n: 4 }] });
    putRow('newer', newer);
    const fn = vi.fn((record: PlanRecord) => ({ record, result: null }));
    expect(() => updatePlan('newer', fn)).toThrow(UnreadablePlanError);
    expect(fn).not.toHaveBeenCalled();
    expect(() => submit('newer')).toThrow(UnreadablePlanError);
    expect(rowOf('newer')).toBe(newer);
  });

  it('planRows skips an unreadable row; each read path logs it once, not on every read', () => {
    putRow('bad3', '{"mode": 7}');
    submit('good');
    const ids = () => planRows().map((r) => r.sessionId);
    expect(ids()).toContain('good');
    expect(ids()).not.toContain('bad3');
    for (let i = 0; i < 3; i++) expect(() => readPlan('bad3')).toThrow(UnreadablePlanError);
    for (let i = 0; i < 2; i++) expect(() => updatePlan('bad3', (record) => ({ record, result: null }))).toThrow(UnreadablePlanError);
    const lines = (where: string) => logged.filter((l) => l.includes(`${where}: the plan record of session bad3`));
    expect(lines('planRows')).toHaveLength(1);
    expect(lines('readPlan')).toHaveLength(1);
    expect(lines('updatePlan')).toHaveLength(1);
  });

  it('planRows: every session with a plan, with its record', () => {
    submit('a');
    submit('b');
    expect(
      planRows()
        .filter((r) => r.sessionId === 'a' || r.sessionId === 'b')
        .map((r) => [r.sessionId, r.record.revisions.length]),
    ).toEqual([
      ['a', 1],
      ['b', 1],
    ]);
  });
});

describe('updatePlan', () => {
  it('reads and writes in one transaction; one that throws writes nothing', () => {
    submit('tx');
    const inside = updatePlan('tx', (record) => ({ record, result: withDb((d) => d.inTransaction) }));
    expect(inside).toBe(true);
    const before = readPlan('tx');
    expect(() =>
      updatePlan('tx', (record) => {
        const r = addComment(record, { anchor: 'intent', body: 'x' }, 'user', NOW, 'c1');
        if (!r.ok) throw new Error(r.error);
        // The record is changed and written … then this throws: the transaction rolls back.
        withDb((d) => d.prepare('UPDATE session_plans SET data = ? WHERE session_id = ?').run(JSON.stringify(r.record), 'tx'));
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(readPlan('tx')).toEqual(before);
  });

  it('returns what fn returns; a record returned unchanged is not written (no sessions change)', () => {
    submit('same');
    const rev = revision('sessions');
    expect(updatePlan('same', (record) => ({ record, result: 42 }))).toBe(42);
    expect(revision('sessions')).toBe(rev);
    updatePlan('same', (record) => ({ record: { ...record, seen: true }, result: null }));
    expect(revision('sessions')).toBeGreaterThan(rev); // a written plan bumps the sessions counter (its status is on the row)
    expect(readPlan('same')?.seen).toBe(true);
  });

  it('a record left with nothing in it (no revision, no mode) deletes the row', () => {
    const mode = (m: PlanRecord['mode']) =>
      updatePlan('m', (record) => {
        const r = setMode(record, m);
        if (!r.ok) throw new Error(r.error);
        return { record: r.record, result: null };
      });
    mode('always');
    expect(readPlan('m')?.mode).toBe('always');
    mode(null);
    expect(hasRow('m')).toBe(false);
    expect(readPlan('m')).toBeNull();
  });
});

describe('gone with the session (SC14)', () => {
  it('purgeSessionRows deletes it', () => {
    submit('d2');
    submit('keep');
    tx((d) => purgeSessionRows(d, 'd2'));
    expect(hasRow('d2')).toBe(false);
    expect(readPlan('keep')).not.toBeNull();
  });
});
