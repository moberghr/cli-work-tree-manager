import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { DEFAULT_DATA_MODEL_PATTERNS } from '../../../src/core/plan/plan-mode.js';
import { planResult } from '../../../src/core/plan/plan-result.js';
import type { Plan } from '../../../src/core/plan/plan-types.js';
import {
  CARD_PATHS_MAX,
  RESULT_DATA_MODEL_WARNING,
  RESULT_EMPTY,
  RESULT_NAMES_HINT,
  unplannedRows,
  plannedTouchedLine,
  resultCardLines,
  resultIsEmpty,
  seenMark,
  stepResult,
} from '../../../src/web/src/state/plan/result.js';

describe('the plan against the result', () => {
  const plan = examplePlan();
  const patterns = { patterns: DEFAULT_DATA_MODEL_PATTERNS };
  const built = planResult(
    plan,
    [
      { path: 'src/api/scheduled.ts', status: 'added', addedLines: 'export const ScheduledMessage = table({ sendAt })' },
      { path: 'drizzle/0042_scheduled_messages.sql', status: 'added', addedLines: 'CREATE TABLE scheduled_messages' },
      { path: 'README.md', status: 'modified', addedLines: 'docs' },
      { path: 'drizzle/0099_extra.sql', status: 'added', addedLines: 'ALTER TABLE x' },
      { path: 'src/db/migrations/0001.ts', status: 'added', addedLines: '' },
      { path: 'src/db/Entities/Thing.cs', status: 'added', addedLines: '' },
    ],
    patterns,
  );

  it('nothing changed yet: said so instead of the lists, on the card too', () => {
    const none = planResult(plan, [], patterns);
    expect(resultIsEmpty(none)).toBe(true);
    expect(resultIsEmpty(built)).toBe(false);
    expect(resultCardLines(none)).toEqual([{ text: RESULT_EMPTY, paths: [], more: 0, tone: 'neutral' }]);
    expect(RESULT_EMPTY).toBe('Nothing changed yet — this fills in as the agent builds.');
  });

  it('lists the touched files outside the plan with the data-model ones first, in the order given', () => {
    const rows = unplannedRows({
      unplanned: [
        { path: 'a.md', dataModel: false },
        { path: 'm1.sql', dataModel: true },
        { path: 'b.md', dataModel: false },
        { path: 'm2.sql', dataModel: true },
      ],
    });
    expect(rows.map((r) => r.path)).toEqual(['m1.sql', 'm2.sql', 'a.md', 'b.md']);
    expect(unplannedRows(built)[0].dataModel).toBe(true);
    expect(RESULT_DATA_MODEL_WARNING).toBe('These change the data model but the plan does not name them.');
  });

  it('counts the planned files touched, and marks names seen or not, honestly as a hint', () => {
    expect(plannedTouchedLine({ touchedFiles: 6, plannedFiles: 7 })).toBe('6 of 7 planned files');
    expect(plannedTouchedLine({ touchedFiles: 1, plannedFiles: 1 })).toBe('1 of 1 planned file');
    expect(seenMark(true)).toMatchObject({ text: 'seen', tone: 'ok' });
    expect(seenMark(false)).toMatchObject({ text: 'not seen', tone: 'neutral' });
    expect(RESULT_NAMES_HINT).toBe('Names found in the added lines (a hint, not proof)');
  });

  it("says a migration step's file: touched, not yet, or none named", () => {
    expect(stepResult({ fileTouched: true })).toEqual({ text: 'touched', tone: 'ok' });
    expect(stepResult({ fileTouched: false })).toEqual({ text: 'not yet', tone: 'warn' });
    expect(stepResult({ fileTouched: null })).toEqual({ text: 'names no file', tone: 'neutral' });
  });

  it('the card leads with the data-model files the plan does not name, then the counts, three lines at most', () => {
    const lines = resultCardLines(built);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({ tone: 'danger', text: '3 data-model files the plan doesn’t name:', more: 1 });
    expect(lines[0].paths).toHaveLength(CARD_PATHS_MAX);
    expect(lines[1]).toEqual({ text: '4 files touched outside the plan', paths: [], more: 0, tone: 'warn' });
    expect(lines[2].text).toMatch(/^\d+ planned files not touched yet$/);
    expect(resultCardLines(built, 1)).toHaveLength(1);
  });

  it('the card says when everything is as planned', () => {
    const all = planResult(taxLike(), [{ path: 'src/a.ts', status: 'added', addedLines: '' }], patterns);
    expect(resultCardLines(all)).toEqual([
      { text: 'Every planned file is touched, and nothing outside the plan.', paths: [], more: 0, tone: 'ok' },
    ]);
  });
});

/** A plan naming one file only (no data model, no tests). */
function taxLike(): Plan {
  const p = examplePlan();
  return {
    ...p,
    dataModel: { entities: [], relations: [], migration: [] },
    code: { behaviours: [{ ...p.code.behaviours[0], calls: [], files: [{ path: 'src/a.ts', change: 'new' }] }], contracts: [], tests: [] },
  };
}
