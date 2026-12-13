import type { LintFinding, Plan, PlanElementKind, PlanWire } from '../../../../core/plan/plan-types.js';
import { count } from './common.js';
import { planSizeOf } from './header.js';

/** PURE — The Plan tab's sections: their order, counts and which start open, the element-to-section map, the checks' order. */

export type PlanSectionKey = 'intent' | 'data-model' | 'code' | 'decisions' | 'risks' | 'checks' | 'result';

export interface PlanSectionInfo {
  key: PlanSectionKey;
  title: string;
  /** What it holds, counted (null: nothing to count). */
  count: number | null;
  /** A quiet line beside the count ("1 new, 1 changed", "2 warnings"). */
  meta: string;
  /** Decisions still to answer (the section's call to act); 0 elsewhere. */
  toAnswer: number;
  /** It starts open (the closed page is the summary; the data model opens first). */
  open: boolean;
}

/** What a revision shown holds besides the plan: its checks. */
interface ShownRevision {
  plan: Plan;
  lint: ReadonlyArray<LintFinding>;
}

/**
 * The sections in their order, with their counts and whether each starts open: Intent, Data model (open when it has
 * entities), Code added (open when there is no data model), Decisions (with how many are still to answer), Risks,
 * Checks (only when there are findings), Result (only for the current revision, once approved). `reading`: an earlier
 * revision is shown (no Result; its decisions aren't the ones answered).
 */
export function sections(wire: PlanWire, reading?: ShownRevision): PlanSectionInfo[] {
  const shown: ShownRevision | null = reading ?? wire.current;
  if (!shown) return [];
  const { plan, lint } = shown;
  const size = planSizeOf(plan);
  const dm = plan.dataModel;
  const hasEntities = dm.entities.length > 0;
  const entityBy = (['new', 'changed', 'removed'] as const).filter((c) => size.entities[c] > 0).map((c) => `${size.entities[c]} ${c}`);
  const dmMeta = [
    hasEntities ? `${count(dm.entities.length, 'entity', 'entities')}${entityBy.length ? ` (${entityBy.join(', ')})` : ''}` : '',
    dm.migration.length
      ? `${count(dm.migration.length, 'migration step')}${size.steps.destructive ? ` (${size.steps.destructive} destructive)` : ''}`
      : '',
  ].filter(Boolean);
  const code = plan.code;
  const toAnswer = reading ? 0 : wire.unanswered.length;
  const warns = lint.filter((f) => f.level === 'warn').length;
  const notes = lint.length - warns;
  const out: PlanSectionInfo[] = [
    {
      key: 'intent',
      title: 'Intent',
      count: null,
      meta: [
        plan.intent.alternatives.length ? `${count(plan.intent.alternatives.length, 'alternative')} not taken` : '',
        plan.intent.confidence ? `${plan.intent.confidence.level} confidence` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      toAnswer: 0,
      open: false,
    },
    {
      key: 'data-model',
      title: 'Data model',
      count: dm.entities.length,
      meta: dmMeta.length ? dmMeta.join(' · ') : 'no change to the data model',
      toAnswer: 0,
      open: hasEntities,
    },
    {
      key: 'code',
      title: 'Code added',
      count: code.behaviours.length,
      meta: [
        count(code.behaviours.length, 'behaviour'),
        size.files.total ? count(size.files.total, 'file') : '',
        code.contracts.length ? count(code.contracts.length, 'contract') : '',
        code.tests.length ? count(code.tests.length, 'test') : '',
      ]
        .filter(Boolean)
        .join(' · '),
      toAnswer: 0,
      open: !hasEntities,
    },
    {
      key: 'decisions',
      title: 'Decisions',
      count: plan.decisions.length,
      meta: plan.decisions.length === 0 ? 'none' : toAnswer > 0 ? '' : reading ? '' : 'all answered',
      toAnswer,
      open: false,
    },
    { key: 'risks', title: 'Risks', count: plan.risks.length, meta: plan.risks.length ? '' : 'none said', toAnswer: 0, open: false },
  ];
  if (lint.length > 0) {
    out.push({
      key: 'checks',
      title: 'Checks',
      count: lint.length,
      meta: [warns ? count(warns, 'warning') : '', notes ? count(notes, 'note') : ''].filter(Boolean).join(' · '),
      toAnswer: 0,
      open: false,
    });
  }
  if (!reading && wire.status === 'approved') {
    out.push({ key: 'result', title: 'Result', count: null, meta: 'the plan against what the session changed', toAnswer: 0, open: false });
  }
  return out;
}

/** What a section's heading says after its title: the count, then the quiet line — the count once ("4 entities (…)", not "4 · 4 entities (…)"). */
export function sectionHeadMeta(info: Pick<PlanSectionInfo, 'count' | 'meta'>): string {
  const lead = info.count !== null && !info.meta.startsWith(`${info.count} `) ? String(info.count) : '';
  return [lead, info.meta].filter(Boolean).join(' · ');
}

const SECTION_OF: Record<PlanElementKind, PlanSectionKey> = {
  intent: 'intent',
  alternative: 'intent',
  entity: 'data-model',
  field: 'data-model',
  index: 'data-model',
  relation: 'data-model',
  step: 'data-model',
  behaviour: 'code',
  call: 'code',
  contract: 'code',
  decision: 'decisions',
  risk: 'risks',
};

/** The section an element (by its id) is shown in; intent for an id it can't tell. */
export function sectionOf(anchor: string): PlanSectionKey {
  const kind = anchor.split(':')[0] as PlanElementKind;
  return SECTION_OF[kind] ?? 'intent';
}

/** The checks, warnings first (each kept in the order the server gave). */
export function lintRows<T extends LintFinding>(lint: readonly T[]): T[] {
  return [...lint.filter((f) => f.level === 'warn'), ...lint.filter((f) => f.level !== 'warn')];
}
