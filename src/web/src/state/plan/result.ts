import type { PlanResult } from '../../../../core/plan/plan-types.js';
import { type PlanTone, count } from './common.js';

/** PURE — The plan against the result (the Result section, the Review tab's card). */

/** Said instead of the lists while the session has changed nothing the result could set against the plan. */
export const RESULT_EMPTY = 'Nothing changed yet — this fills in as the agent builds.';

/** Over the entities: a name in the added lines is a hint that it was built, not proof (core/plan/plan-result.ts). */
export const RESULT_NAMES_HINT = 'Names found in the added lines (a hint, not proof)';

/** Over the touched files the plan doesn't name, when some of them look like the data model. */
export const RESULT_DATA_MODEL_WARNING = 'These change the data model but the plan does not name them.';

/** The session has changed nothing yet: no planned file touched, and none outside the plan. */
export function resultIsEmpty(r: Pick<PlanResult, 'touchedFiles' | 'unplanned'>): boolean {
  return r.touchedFiles === 0 && r.unplanned.length === 0;
}

/** Touched, not in the plan: the ones that look like the data model first, each group in the server's order. */
export function unplannedRows(r: Pick<PlanResult, 'unplanned'>): PlanResult['unplanned'] {
  return [...r.unplanned.filter((u) => u.dataModel), ...r.unplanned.filter((u) => !u.dataModel)];
}

/** Planned and touched, as a count: `6 of 7 planned files`. */
export function plannedTouchedLine(r: Pick<PlanResult, 'touchedFiles' | 'plannedFiles'>): string {
  return `${r.touchedFiles} of ${count(r.plannedFiles, 'planned file')}`;
}

/** An entity's or a field's mark: its name is in the added lines, or not (yet). */
export function seenMark(seen: boolean): { text: string; title: string; tone: PlanTone } {
  return seen
    ? { text: 'seen', title: 'Its name is in the lines the session added', tone: 'ok' }
    : { text: 'not seen', title: 'Its name is not in the lines the session added (yet)', tone: 'neutral' };
}

/** A migration step's file: touched, not yet, or the step names none. */
export function stepResult(step: Pick<PlanResult['steps'][number], 'fileTouched'>): { text: string; tone: PlanTone } {
  if (step.fileTouched === null) return { text: 'names no file', tone: 'neutral' };
  return step.fileTouched ? { text: 'touched', tone: 'ok' } : { text: 'not yet', tone: 'warn' };
}

/** A line of the Review tab's card: what it says, the paths it names (`more`: how many it leaves out), its tone. */
interface ResultCardLine {
  text: string;
  paths: string[];
  more: number;
  tone: PlanTone | 'danger';
}

/** How many paths a card line names before it says how many more. */
export const CARD_PATHS_MAX = 2;

/**
 * The Review tab's card: at most `max` lines, the most important first — the data-model files the plan doesn't name,
 * then how many files were touched outside the plan, then how many planned ones aren't touched yet. One line saying
 * so when nothing changed yet, or when everything is as planned.
 */
export function resultCardLines(r: PlanResult, max = 3): ResultCardLine[] {
  if (resultIsEmpty(r)) return [{ text: RESULT_EMPTY, paths: [], more: 0, tone: 'neutral' }];
  const out: ResultCardLine[] = [];
  const dm = r.unplannedDataModel;
  if (dm.length) {
    out.push({
      text: `${count(dm.length, 'data-model file')} the plan doesn’t name:`,
      paths: dm.slice(0, CARD_PATHS_MAX),
      more: Math.max(0, dm.length - CARD_PATHS_MAX),
      tone: 'danger',
    });
  }
  if (r.unplanned.length)
    out.push({ text: `${count(r.unplanned.length, 'file')} touched outside the plan`, paths: [], more: 0, tone: 'warn' });
  if (r.untouched.length) {
    out.push({ text: `${count(r.untouched.length, 'planned file')} not touched yet`, paths: [], more: 0, tone: 'neutral' });
  }
  if (!out.length) return [{ text: 'Every planned file is touched, and nothing outside the plan.', paths: [], more: 0, tone: 'ok' }];
  return out.slice(0, max);
}
