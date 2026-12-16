import type { PermissionRequest, SessionQuestion } from '../api-types.js';
import type { AgentInput, DialogCheck, MenuCheck } from '../agents/types.js';

/**
 * Answering an agent's permission prompt or question menu from the dashboard (`POST /api/sessions/:id/answer`,
 * `dirigent answer`): the screen checked to show exactly what you were shown, then its keys. In the PTY host both are
 * one step behind its prompt gate (`PromptGate.act`, `PtySession.answer`): your keys in its terminal are held while
 * they go in, and it is refused while you type there — a key of yours between the check and the answer (an Enter
 * that sends your draft, an arrow that moves the selection) can't change what it answers.
 */
export type AnswerCheck = { request: PermissionRequest } | { questions: SessionQuestion[] };
export type AnswerSpec = AnswerCheck & {
  /** One step each (the agent's `permissionDialog.keys` / `questionMenu.keys`). */
  keys: string[];
  /** The pause between two steps. */
  gapMs?: number;
};

type ScreenRefusal = Extract<DialogCheck, { ok: false }>['reason'] | Extract<MenuCheck, { ok: false }>['reason'];
/**
 * Why it wasn't answered: what the screen showed (the agent's check), `typing` (you typed in its terminal a moment ago),
 * `dirigent` (Dirigent types into it now), `gone`, `no-reader` (its agent can't be answered by keys), `old-host` (a
 * PTY host from before this, with a terminal attached: someone may be typing, and it can't hold their keys).
 */
export type AnswerRefusal = ScreenRefusal | 'typing' | 'dirigent' | 'gone' | 'no-reader' | 'old-host';
export type AnswerOutcome = { answered: true } | { answered: false; why: AnswerRefusal };

const REFUSALS: readonly string[] = [
  'no-dialog',
  'other-request',
  'not-default',
  'draft',
  'no-menu',
  'other-menu',
  'multi-select',
  'typing',
  'dirigent',
  'gone',
  'no-reader',
  'old-host',
];
export const isAnswerRefusal = (v: unknown): v is AnswerRefusal => typeof v === 'string' && REFUSALS.includes(v);

/** May the screen be answered as `check` says, by its agent's own reading. Pure. */
export function checkAnswerScreen(
  input: Pick<AgentInput, 'permissionDialog' | 'questionMenu'>,
  screen: string,
  check: AnswerCheck,
): AnswerOutcome {
  let r: DialogCheck | MenuCheck | undefined;
  try {
    r = 'request' in check ? input.permissionDialog?.check(screen, check.request) : input.questionMenu?.check(screen, check.questions);
  } catch {
    // A request or questions it can't read (off the wire): not what it shows.
    return { answered: false, why: 'request' in check ? 'other-request' : 'other-menu' };
  }
  if (!r) return { answered: false, why: 'no-reader' };
  return r.ok ? { answered: true } : { answered: false, why: r.reason };
}

/** A spec off the wire, shape-checked (the host's `/answer`): null when it isn't one. */
export function answerSpecFrom(v: unknown): AnswerSpec | null {
  const o = v as Partial<{ request: unknown; questions: unknown; keys: unknown; gapMs: unknown }> | null;
  if (!o || !Array.isArray(o.keys) || !o.keys.length || !o.keys.every((k) => typeof k === 'string')) return null;
  const gapMs = typeof o.gapMs === 'number' && o.gapMs >= 0 && o.gapMs <= 5000 ? o.gapMs : undefined;
  const base = { keys: o.keys as string[], ...(gapMs !== undefined ? { gapMs } : {}) };
  const req = o.request as Partial<PermissionRequest> | undefined;
  if (req && typeof req === 'object' && typeof req.tool === 'string') return { ...base, request: req as PermissionRequest };
  if (Array.isArray(o.questions)) return { ...base, questions: o.questions as SessionQuestion[] };
  return null;
}
