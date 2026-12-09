import type { Plan, PlanThreadWire, PlanWire } from '../../../../core/plan/plan-types.js';

/** PURE — What every plan module shares: the section props, the marks, the tones, element ids on the page, small text helpers. */

/** How an element changed since the revision before (the diff's marks); removed ones are listed apart. */
export type PlanMark = 'added' | 'changed';

/**
 * The props of a section of the Plan tab. `plan` is the revision shown (the current one, or an earlier one being
 * read: then `readOnly`); `marks` and `threads` are by element id (anchor). The callbacks reject with the server's
 * words when it refuses.
 */
export interface PlanSectionProps {
  /** The session the plan is of (what a section loads by, what its drafts are kept under). */
  sessionId: string;
  wire: PlanWire;
  plan: Plan;
  readOnly: boolean;
  marks: Map<string, PlanMark>;
  threads: Map<string, PlanThreadWire[]>;
  onComment(anchor: string, body: string, parentId?: string): Promise<void>;
  onResolve(id: string, resolved: boolean): Promise<void>;
  onAnswer(decision: string, option: string, note?: string): Promise<void>;
  /** Open the element's section and bring it into view: a section gives each element it draws `id={planDomId(anchor)}`. */
  focus(anchor: string): void;
}

/** What an element's own threads are drawn with (beside the element): the section's props and the element's id. */
export type PlanElementThreadsProps = PlanSectionProps & { anchor: string };

export type PlanTone = 'review' | 'warn' | 'ok' | 'neutral';

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An element's id on the page (`plan-el-…`): the anchor with every character an id can't hold spelled out. */
export function planDomId(anchor: string): string {
  return `plan-el-${anchor.replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`;
}

/** Text cut to at most `max` characters: at a space when that keeps a word or more (`text check …`), else short with `…`. */
export function fitText(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 1) return '…';
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return space >= 3 ? `${cut.slice(0, space)} …` : `${cut.trimEnd()}…`;
}
