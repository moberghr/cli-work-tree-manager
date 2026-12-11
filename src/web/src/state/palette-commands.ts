import { COMMANDS, type CommandDef } from '../../../core/settings/keymap.js';
import { SESSION_ACTIONS, sessionActionApplies, type SessionAction } from './shortcuts.js';

/**
 * What the command palette (Ctrl+P then `>`, or Ctrl+Shift+P) lists: the commands that do something now. Pure: what
 * runs a command (`has`, state/keyboard.ts's hasCommand) and its keys (`keys`, keyLabels) are passed in.
 *
 * - a command needs a mounted handler (a diff's comment keys only with a diff shown, a review's only in a review);
 * - the open session's commands only with a session open — an archived one's only what runSessionKey still does;
 * - not the ones that need a place the palette can't give (`noPalette`: Alt+1…9, a rail row's moves, the palette).
 *
 * Typed words: each must start a word of the title or its group ("arch" Archive, "go set" Go to Settings); the
 * ones whose title starts with the whole query first, else in the keymap's order.
 */

export interface PaletteCommand {
  id: string;
  title: string;
  group: string;
  /** Its keys, as shown (`Alt+J`, `Ctrl+Space then E`); empty when it has none. */
  keys: string[];
}

export interface PaletteContext {
  /** The open session, if any. */
  session: { archived: boolean } | null;
  /** Something mounted runs it now. */
  has: (id: string) => boolean;
  keys: (id: string) => string[];
}

const ACTIONS = new Set<string>(SESSION_ACTIONS);

function applies(c: CommandDef, ctx: PaletteContext): boolean {
  if (c.noPalette || !ctx.has(c.id)) return false;
  if (c.scope !== 'session') return true;
  if (!ctx.session) return false;
  const action = c.id.slice('session.'.length);
  return !ACTIONS.has(action) || sessionActionApplies(action as SessionAction, ctx.session);
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

export function paletteCommands(query: string, ctx: PaletteContext): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  const typed = words(q);
  const out: Array<PaletteCommand & { first: boolean }> = [];
  for (const c of COMMANDS) {
    if (!applies(c, ctx)) continue;
    const own = words(`${c.title} ${c.group}`);
    if (!typed.every((w) => own.some((o) => o.startsWith(w)))) continue;
    out.push({ id: c.id, title: c.title, group: c.group, keys: ctx.keys(c.id), first: !!q && c.title.toLowerCase().startsWith(q) });
  }
  return out.sort((a, b) => Number(b.first) - Number(a.first)).map(({ first: _first, ...c }) => c);
}
