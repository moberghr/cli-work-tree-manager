import type { Plan, PlanOption, PlanWire } from '../../../../core/plan/plan-types.js';

/** PURE — Decisions: each one's state with the answer given, and the lines around answering. */

export interface DecisionView {
  id: string;
  question: string;
  anchor?: string;
  why?: string;
  options: PlanOption[];
  /** The agent's choice. */
  defaultId: string;
  /** The option that holds: the answer, else the agent's default. */
  chosen: string;
  chosenLabel: string;
  /** The option that holds is the agent's default. */
  isDefault: boolean;
  note?: string;
  /** Answered with an option it still has. */
  answered: boolean;
}

/** Each decision of the plan shown (the current one by default) with the answer given and what holds. */
export function decisionState(wire: PlanWire, plan: Plan | null | undefined = wire.current?.plan): DecisionView[] {
  if (!plan) return [];
  return plan.decisions.map((d) => {
    const a = wire.answers[d.id];
    const answered = !!a && d.options.some((o) => o.id === a.option);
    const chosen = answered ? a.option : d.default;
    return {
      id: d.id,
      question: d.question,
      ...(d.anchor ? { anchor: d.anchor } : {}),
      ...(d.why ? { why: d.why } : {}),
      options: d.options,
      defaultId: d.default,
      chosen,
      chosenLabel: d.options.find((o) => o.id === chosen)?.label ?? chosen,
      isDefault: chosen === d.default,
      ...(answered && a.note ? { note: a.note } : {}),
      answered,
    };
  });
}

/** A decision as it shows while an answer you just gave is on its way: that option holds, answered. */
export function withPick(d: DecisionView, option: string | undefined): DecisionView {
  if (option === undefined || !d.options.some((o) => o.id === option)) return d;
  return {
    ...d,
    chosen: option,
    chosenLabel: d.options.find((o) => o.id === option)?.label ?? option,
    isDefault: option === d.defaultId,
    answered: true,
  };
}

/** The decisions bar's count: `2 of 3 to answer`, or `All 3 answered`. */
export function toAnswerLine(total: number, open: number): string {
  if (open === 0) return total === 1 ? 'Answered' : `All ${total} answered`;
  return `${open} of ${total} to answer`;
}

/** What an answered decision says under its options. */
export function choiceLine(d: Pick<DecisionView, 'answered' | 'isDefault'>): string {
  if (!d.answered) return '';
  return d.isDefault ? 'You chose the agent’s default' : 'You chose differently from the agent — it will be told';
}

/** The next decision to answer after `after` (in the plan's order), from the top again past the last; null when none is. */
export function nextUnanswered(order: readonly string[], open: readonly string[], after?: string | null): string | null {
  const waiting = new Set(open);
  const from = after ? order.indexOf(after) + 1 : 0;
  for (let k = 0; k < order.length; k++) {
    const id = order[(from + k) % order.length];
    if (waiting.has(id)) return id;
  }
  return null;
}

/**
 * An option chosen is sent this long after the last change: the arrow keys walk a radio group, choosing at every
 * step, and only where they stop is the answer. Leaving the group, or the tab, sends it at once.
 */
export const ANSWER_SETTLE_MS = 400;
