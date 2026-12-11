import {
  canonicalBinding,
  commandById,
  type CommandDef,
  COMMANDS,
  type KeyLabels,
  type KeysConfig,
} from '../../../core/settings/keymap.js';

/**
 * Settings → Keyboard's edits to config.json's `keys` (pure): each returns the whole new value the page saves
 * (`PUT /api/settings/keys`). A command's `bind` entry is its whole list: the first change to a command copies its
 * defaults in, Reset takes the entry out again.
 */

/** A command's bindings as written (its `bind` entry, else its defaults — leader ones as `Leader …`). */
export function writtenBindings(cfg: KeysConfig, id: string): string[] {
  const own = cfg.bind[id];
  if (own) return own;
  const c = commandById(id);
  return c ? [...c.keys, ...(c.leader ?? []).map((l) => `Leader ${l}`)] : [];
}

const same = (a: string, b: string, mac: boolean): boolean => canonicalBinding(a, mac) === canonicalBinding(b, mac);

export function addBinding(cfg: KeysConfig, id: string, binding: string, mac: boolean): KeysConfig {
  const list = writtenBindings(cfg, id);
  if (list.some((b) => same(b, binding, mac))) return cfg;
  return { ...cfg, bind: { ...cfg.bind, [id]: [...list, binding] } };
}

export function removeBinding(cfg: KeysConfig, id: string, binding: string, mac: boolean): KeysConfig {
  return { ...cfg, bind: { ...cfg.bind, [id]: writtenBindings(cfg, id).filter((b) => !same(b, binding, mac)) } };
}

/** Back to the command's defaults. */
export function resetBindings(cfg: KeysConfig, id: string): KeysConfig {
  const bind = { ...cfg.bind };
  delete bind[id];
  return { ...cfg, bind };
}

export const withLeader = (cfg: KeysConfig, leader: string | null): KeysConfig => ({ ...cfg, leader });
export const withLabels = (cfg: KeysConfig, labels: KeyLabels): KeysConfig => ({ ...cfg, labels });

/** The leader suggested when it is turned on: Ctrl+Space; Ctrl+; on macOS, where Ctrl+Space switches input source. */
export const suggestedLeader = (mac: boolean): string => (mac ? 'Ctrl+Semicolon' : 'Ctrl+Space');

/** Whether a command's keys differ from its defaults. */
export const isChanged = (cfg: KeysConfig, id: string): boolean => cfg.bind[id] !== undefined;

/** The commands by group, in the keymap's order; a filter keeps those whose title or group has every word. */
export function keyboardGroups(filter: string): Array<{ group: string; commands: CommandDef[] }> {
  const words = filter.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out = new Map<string, CommandDef[]>();
  for (const c of COMMANDS) {
    const text = `${c.title} ${c.group} keyboard shortcuts keys`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    if (!out.has(c.group)) out.set(c.group, []);
    out.get(c.group)!.push(c);
  }
  return [...out].map(([group, commands]) => ({ group, commands }));
}
