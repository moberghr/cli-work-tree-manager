/**
 * The dashboard's commands and the keys that run them: the one list the key dispatcher, the command palette, the
 * shortcuts overlay, menus' hints and Settings → Keyboard read. Pure and import-free (shared with the SPA).
 *
 * A letter is the letter it types: `KeyZ` is Z on every Latin layout (Croatian QWERTZ included, where it sits where
 * US has Y), so a mnemonic — Z snoozes, Y yanks — stays one. Every other key is a *physical* key —
 * `KeyboardEvent.code` — the same key on every layout (`BracketRight` is `]` on a US keyboard and `Đ` on a Croatian
 * one); only its label follows the layout. A letter falls back to its physical key where the key types no Latin
 * letter (a Cyrillic layout, macOS Option's symbols). A binding may also name a *character* (`?`, `/`): it fires
 * on whatever key types it on this layout, Shift implied (`?` is Shift+/ on US, Shift+' on Croatian).
 *
 * A binding is a chord, `[Ctrl+][Mod+][Alt+][Shift+]<code>` — Mod is Ctrl, ⌘ on macOS; Ctrl is the Control key on
 * either — or a leader sequence, `Leader <chord> [<chord>]`, which fires only while a leader is set
 * (`KeysConfig.leader`). The defaults hold no bare key (one without Ctrl, Mod or Alt, an F-key aside): a bare key
 * can't fire in a terminal, where the user mostly is. A user may still bind one; it fires outside fields only.
 */

export type KeyScope = 'global' | 'session' | 'diff' | 'review' | 'row';

export interface CommandDef {
  id: string;
  title: string;
  /** Where it applies: everywhere, the open session, its diff, an open review, the focused rail row. */
  scope: KeyScope;
  /** The palette's and the overlay's heading. */
  group: string;
  /** Default chords. */
  keys: string[];
  /** Default keys after the leader (each one or two chords, space-separated). */
  leader?: string[];
  /** Not in the palette (Alt+1…9, a row's moves): it needs a place the palette can't give. */
  noPalette?: boolean;
}

export type KeyLabels = 'auto' | 'us' | 'hr';

/** `keys` in config.json, as checked. */
export interface KeysConfig {
  /** The leader chord; null: none (the default). */
  leader: string | null;
  /** How keys are labelled where the browser can't say: auto (the browser's layout, else US), US, Croatian. */
  labels: KeyLabels;
  /** What differs from the defaults, by command id: its whole list of bindings ([] removes them). */
  bind: Record<string, string[]>;
}

export const DEFAULT_KEYS_CONFIG: KeysConfig = { leader: null, labels: 'auto', bind: {} };

const tab = (n: number, id: string, title: string): CommandDef => ({
  id: `session.tab-${id}`,
  title,
  scope: 'session',
  group: 'Session',
  keys: [`Mod+Digit${n}`, `Alt+Shift+Digit${n}`],
  leader: [`Digit${n}`],
});
const rail = (n: number): CommandDef => ({
  id: `nav.rail-${n}`,
  title: `Open the rail's session ${n}`,
  scope: 'global',
  group: 'Navigate',
  keys: [`Alt+Digit${n}`],
  noPalette: true,
});
const go = (id: string, title: string, key: string): CommandDef => ({
  id: `go.${id}`,
  title: `Go to ${title}`,
  scope: 'global',
  group: 'Go to',
  keys: [],
  leader: [`KeyG ${key}`],
});
const s = (id: string, title: string, leader: string[], keys: string[] = []): CommandDef => ({
  id: `session.${id}`,
  title,
  scope: 'session',
  group: 'Session',
  keys,
  leader,
});

/** Every command, in the order the overlay lists them. Earlier wins a conflict. */
export const COMMANDS: readonly CommandDef[] = [
  {
    id: 'palette.sessions',
    title: 'Go to a session…',
    scope: 'global',
    group: 'Navigate',
    keys: ['Mod+KeyP'],
    leader: ['/'],
    noPalette: true,
  },
  { id: 'palette.commands', title: 'Commands…', scope: 'global', group: 'Navigate', keys: ['Mod+Shift+KeyP'], noPalette: true },
  { id: 'nav.new-worktree', title: 'New worktree…', scope: 'global', group: 'Navigate', keys: ['Mod+KeyN', 'Alt+KeyN'], leader: ['KeyC'] },
  { id: 'nav.next', title: 'Next session in the rail', scope: 'global', group: 'Navigate', keys: ['Alt+KeyJ'] },
  { id: 'nav.prev', title: 'Previous session in the rail', scope: 'global', group: 'Navigate', keys: ['Alt+KeyK'] },
  {
    id: 'nav.next-wants-you',
    title: 'Next session that wants you',
    scope: 'global',
    group: 'Navigate',
    keys: ['Alt+KeyI'],
  },
  {
    id: 'nav.prev-wants-you',
    title: 'Previous session that wants you',
    scope: 'global',
    group: 'Navigate',
    keys: ['Alt+Shift+KeyI'],
  },
  // O: the other one. Not Alt+` (GNOME's switch between an app's windows), not Ctrl+Tab (the browser's).
  { id: 'nav.last-session', title: 'Back to the last session', scope: 'global', group: 'Navigate', keys: ['Alt+KeyO'] },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(rail),
  { id: 'ask', title: 'Ask (the assistant)', scope: 'global', group: 'Navigate', keys: ['Mod+KeyK'] },
  { id: 'help.shortcuts', title: 'Keyboard shortcuts', scope: 'global', group: 'Navigate', keys: ['Mod+Slash'], leader: ['?'] },
  go('inbox', 'Inbox', 'KeyI'),
  go('sessions', 'Sessions', 'KeyS'),
  go('today', 'Today', 'KeyD'),
  go('start', 'Start', 'KeyW'),
  go('issues', 'Issues', 'KeyJ'),
  go('time', 'Time', 'KeyH'),
  go('reviews', 'Reviews', 'KeyV'),
  go('repos', 'Repos & groups', 'KeyR'),
  go('accounts', 'Claude accounts', 'KeyA'),
  go('settings', 'Settings', 'Comma'),
  go('cleanup', 'Clean up', 'KeyC'),
  { id: 'tasks.toggle', title: 'Tasks (open / close)', scope: 'global', group: 'Go to', keys: [], leader: ['KeyG KeyT'] },
  tab(1, 'term', 'Terminal tab'),
  tab(2, 'diff', 'Diff tab'),
  tab(3, 'pr', 'PR tab'),
  tab(4, 'code', 'Code tab'),
  tab(5, 'review', 'Review tab'),
  tab(6, 'plan', 'Plan tab'),
  tab(7, 'branches', 'Branches tab'),
  s('code-search', 'Search its code…', [], ['Mod+KeyT']),
  // H: hide the rest. Not Alt+F (readline's word forward), not Alt+Z (on a QWERTZ Mac, ⌥ and the key marked Z reads
  // as its position, US's Y), not Alt+M (Claude Code's permission modes), not Alt+Enter (its new line).
  s('focus', 'Focus mode: only this session', [], ['Alt+KeyH']),
  s('prompt', 'Send a prompt…', ['KeyP']),
  s('catchup', 'Catch me up', ['KeyR']),
  s('copy-reply', 'Copy Claude’s last reply', []),
  s('timeline', 'Timeline', ['KeyL']),
  s('notes', 'Notes', ['KeyN']),
  s('menu', 'Its ⋯ menu', ['Period']),
  s('ship', 'Ship (push, PR, merge)…', ['KeyS'], ['Alt+KeyS']),
  s('archive', 'Archive / Restore', ['KeyE']),
  s('keep', 'Keep after its PR merges (again: archive after)', ['KeyK']),
  s('snooze', 'Snooze…', ['KeyZ']),
  s('block', 'Blocked by…', ['KeyB']),
  s('terminal', 'Open in a terminal', ['KeyT']),
  s('reconnect', 'Reconnect its terminal', []),
  s('editor', 'Open in editor', ['KeyO']),
  s('copy', 'Copy branch name', ['KeyY']),
  s('fork', 'Fork…', ['KeyF']),
  s('add-repo', 'Add a repo…', ['KeyA']),
  s('account', 'Claude account…', []),
  s('dev', 'Start / stop the dev server', ['KeyD']),
  s('rename', 'Rename', [], ['F2']),
  s('delete', 'Delete…', ['Delete']),
  { id: 'diff.next-comment', title: 'Next comment', scope: 'diff', group: 'Diff', keys: ['Alt+BracketRight'], leader: ['BracketRight'] },
  { id: 'diff.prev-comment', title: 'Previous comment', scope: 'diff', group: 'Diff', keys: ['Alt+BracketLeft'], leader: ['BracketLeft'] },
  {
    id: 'review.next',
    title: 'Next story / comment',
    scope: 'review',
    group: 'Review',
    keys: ['Alt+BracketRight'],
    leader: ['BracketRight'],
  },
  {
    id: 'review.prev',
    title: 'Previous story / comment',
    scope: 'review',
    group: 'Review',
    keys: ['Alt+BracketLeft'],
    leader: ['BracketLeft'],
  },
  { id: 'review.overview', title: 'The overview', scope: 'review', group: 'Review', keys: ['Alt+Shift+KeyO'] },
  { id: 'review.stories', title: 'The stories, one at a time', scope: 'review', group: 'Review', keys: ['Alt+Shift+KeyS'] },
  { id: 'review.comments', title: 'Walk through the comments', scope: 'review', group: 'Review', keys: ['Alt+Shift+KeyM'] },
  {
    id: 'review.files',
    title: 'Every file in one scroll',
    scope: 'review',
    group: 'Review',
    keys: ['Alt+Shift+KeyF'],
  },
  { id: 'row.move-up', title: 'Move it up the list', scope: 'row', group: 'Rail row', keys: ['Alt+ArrowUp'], noPalette: true },
  { id: 'row.move-down', title: 'Move it down the list', scope: 'row', group: 'Rail row', keys: ['Alt+ArrowDown'], noPalette: true },
];

const BY_ID = new Map(COMMANDS.map((c) => [c.id, c]));
export const commandById = (id: string): CommandDef | undefined => BY_ID.get(id);

/**
 * Alt keys a terminal needs: readline's and Claude Code's word moves and edits (B F D U Y L C T .), Claude Code's model
 * picker (P), and the browsers' own (Alt+E, Alt+F, Alt+D menus and the address bar). No default takes one.
 */
export const RESERVED_ALT = ['KeyB', 'KeyF', 'KeyD', 'KeyU', 'KeyY', 'KeyL', 'KeyC', 'KeyT', 'Period', 'KeyP', 'KeyE'];

/** Chords a browser tab keeps for itself (no page can stop them): they fire only in the desktop app. */
export const BROWSER_KEEPS = [
  'Mod+KeyT',
  'Mod+KeyN',
  'Mod+KeyW',
  'Mod+Shift+KeyT',
  'Mod+Shift+KeyN',
  'Mod+Shift+KeyW',
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `Mod+Digit${n}`),
];

// ---- Chords --------------------------------------------------------------------------------------------------

const MODS = ['Ctrl', 'Mod', 'Alt', 'Shift'] as const;
type ModName = (typeof MODS)[number];

/** A character a binding may name (`?`, `/`): printable punctuation, not `+` (the chord's separator). */
const CHAR = /^[!-*,\-/:-@[-`{-~]$/;

/** Codes a binding may name: letters, digits, punctuation, F-keys, the named keys — or a character (`CHAR`). */
const CODE =
  /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2])|Numpad[0-9]|Arrow(Up|Down|Left|Right)|Bracket(Left|Right)|Slash|Backslash|Period|Comma|Semicolon|Quote|Backquote|Minus|Equal|Space|Enter|Tab|Escape|Delete|Backspace|Home|End|PageUp|PageDown|Insert|IntlBackslash)$/;

export interface Chord {
  ctrl: boolean;
  mod: boolean;
  alt: boolean;
  shift: boolean;
  code: string;
}

/** A chord from its text, or null. Modifiers in any order; case-insensitive (`alt+keyj`). */
export function parseChord(text: string): Chord | null {
  const parts = text.trim().split('+');
  if (parts.length === 0) return null;
  const rawCode = parts.pop()!;
  const code = canonicalCode(rawCode);
  if (!code) return null;
  const c: Chord = { ctrl: false, mod: false, alt: false, shift: false, code };
  for (const p of parts) {
    const m = MODS.find((x) => x.toLowerCase() === p.trim().toLowerCase());
    if (!m) return null;
    const k = m.toLowerCase() as Lowercase<ModName>;
    if (c[k]) return null;
    c[k] = true;
  }
  return c;
}

function canonicalCode(raw: string): string | null {
  const t = raw.trim();
  if (CODE.test(t) || CHAR.test(t)) return t;
  // keyj, digit1, bracketleft…: the same names in another case.
  const hit = t.toLowerCase();
  for (const probe of [`Key${hit.slice(3).toUpperCase()}`, `Digit${hit.slice(5)}`])
    if (probe.toLowerCase() === hit && CODE.test(probe)) return probe;
  const named = NAMED_CODES.find((n) => n.toLowerCase() === hit);
  return named ?? null;
}
const NAMED_CODES = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'BracketLeft',
  'BracketRight',
  'Slash',
  'Backslash',
  'Period',
  'Comma',
  'Semicolon',
  'Quote',
  'Backquote',
  'Minus',
  'Equal',
  'Space',
  'Enter',
  'Tab',
  'Escape',
  'Delete',
  'Backspace',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'IntlBackslash',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
];

/**
 * A chord's one spelling on a platform: off macOS Ctrl and Mod are the same key, so `Ctrl+KeyP` is `Mod+KeyP`.
 * Modifiers in the order Ctrl, Mod, Alt, Shift.
 */
export function chordText(c: Chord, mac: boolean): string {
  const ctrl = mac && c.ctrl;
  const mod = c.mod || (!mac && c.ctrl);
  return [ctrl && 'Ctrl', mod && 'Mod', c.alt && 'Alt', c.shift && 'Shift', c.code].filter(Boolean).join('+');
}

/** The canonical text of a binding (chord or leader sequence) on a platform, or null when it isn't one. */
export function canonicalBinding(text: string, mac: boolean): string | null {
  const words = text.trim().split(/\s+/);
  if (words[0]?.toLowerCase() === 'leader') {
    const rest = words.slice(1);
    if (rest.length < 1 || rest.length > 2) return null;
    const chords = rest.map(parseChord);
    if (chords.some((c) => !c)) return null;
    return ['Leader', ...chords.map((c) => chordText(c!, mac))].join(' ');
  }
  if (words.length !== 1) return null;
  const c = parseChord(words[0]);
  return c ? chordText(c, mac) : null;
}

/** Whether a chord is bare: no Ctrl, Mod or Alt (Shift alone counts as bare), and not an F-key. */
export function isBare(chord: string): boolean {
  const c = parseChord(chord);
  if (!c) return false;
  return !c.ctrl && !c.mod && !c.alt && !/^F\d/.test(c.code);
}

/** The parts of a key event a chord is read from. */
export interface KeyEventLike {
  code: string;
  key?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const MODIFIER_CODES = /^(Shift|Control|Alt|Meta|OS|AltGraph|CapsLock|Fn)/;

/**
 * The chord a key event is, canonical for the platform, or null: a modifier pressed alone, an unknown code, or the
 * Windows/Super key off macOS (it's the system's). AltGr (Ctrl+Alt on Windows, `key` AltGraph) is typing, not a chord.
 */
export function chordOf(e: KeyEventLike, mac: boolean): string | null {
  if (!e.code || MODIFIER_CODES.test(e.code)) return null;
  if (!CODE.test(e.code)) return null;
  if (!mac && e.metaKey) return null;
  if (e.key === 'AltGraph') return null;
  // A letter key is the letter it types (Croatian: the key US calls Y types z — it is KeyZ), else its position.
  const key = e.key ?? '';
  const code = e.code.startsWith('Key') && /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : e.code;
  const c: Chord = {
    ctrl: mac ? !!e.ctrlKey : false,
    mod: mac ? !!e.metaKey : !!e.ctrlKey,
    alt: !!e.altKey,
    shift: !!e.shiftKey,
    code,
  };
  return chordText(c, mac);
}

/**
 * Every chord a key event can run, the character's first: the character it types (`?`, Shift implied) when it is
 * punctuation, then its key (`chordOf`). A binding names one or the other.
 */
export function chordsOf(e: KeyEventLike, mac: boolean): string[] {
  const key = chordOf(e, mac);
  if (!key) return [];
  const ch = e.key ?? '';
  if (!CHAR.test(ch)) return [key];
  const c = parseChord(key)!;
  return [chordText({ ...c, shift: false, code: ch }, mac), key];
}

// ---- Config --------------------------------------------------------------------------------------------------

export interface CheckedKeys {
  config: KeysConfig;
  /** What was dropped, and why: shown in Settings, refused by the route. */
  dropped: string[];
}

/**
 * `keys` from config.json, checked: a leader that is a chord with Ctrl, Mod or Alt; labels one of the three; each
 * binding a chord or a leader sequence. An unknown command's bindings are kept (a newer work may know it) but run
 * nothing. Bindings are kept as written; `resolveKeymap` reads them per platform.
 */
export function checkKeys(raw: unknown): CheckedKeys {
  const dropped: string[] = [];
  const config: KeysConfig = { leader: null, labels: 'auto', bind: {} };
  if (raw === undefined || raw === null) return { config, dropped };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { config, dropped: ['keys: not an object'] };
  const r = raw as Record<string, unknown>;
  if (r.leader !== undefined && r.leader !== null) {
    const text = typeof r.leader === 'string' ? r.leader.trim() : String(r.leader);
    const c = typeof r.leader === 'string' ? parseChord(text) : null;
    if (!c) dropped.push(`leader: "${text}" is not a key`);
    else if (!c.ctrl && !c.mod && !c.alt) dropped.push(`leader: "${text}" needs Ctrl, Mod or Alt (a bare key is typed into the terminal)`);
    else config.leader = text;
  }
  if (r.labels !== undefined) {
    if (r.labels === 'auto' || r.labels === 'us' || r.labels === 'hr') config.labels = r.labels;
    else dropped.push(`labels: "${String(r.labels)}" is not auto, us or hr`);
  }
  if (r.bind !== undefined) {
    if (typeof r.bind !== 'object' || r.bind === null || Array.isArray(r.bind)) dropped.push('bind: not an object');
    else
      for (const [id, v] of Object.entries(r.bind as Record<string, unknown>)) {
        const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
        if (!list) {
          dropped.push(`${id}: not a key or a list of keys`);
          continue;
        }
        const kept: string[] = [];
        for (const b of list) {
          if (typeof b === 'string' && canonicalBinding(b, false) !== null) kept.push(b.trim());
          else dropped.push(`${id}: "${String(b)}" is not a key`);
        }
        config.bind[id] = kept;
      }
  }
  return { config, dropped };
}

/** One binding as resolved: canonical text, and whether a browser tab keeps it (it fires in the desktop app only). */
export interface Binding {
  text: string;
  appOnly: boolean;
}

export interface Conflict {
  binding: string;
  /** The commands that share it, in COMMANDS order; the first one runs. */
  ids: string[];
}

export interface Keymap {
  /** Each command's bindings (leader sequences only while a leader is set). */
  bindings: Map<string, Binding[]>;
  /** The leader chord, canonical, or null. */
  leader: string | null;
  labels: KeyLabels;
  conflicts: Conflict[];
}

/** Scopes that can be active at once: global with every other; session with diff, review (its Review tab) and row. */
function overlaps(a: KeyScope, b: KeyScope): boolean {
  if (a === b || a === 'global' || b === 'global') return true;
  const together = new Set([
    'session|diff',
    'diff|session',
    'session|row',
    'row|session',
    'diff|row',
    'row|diff',
    // A session's Review tab answers the review keys.
    'session|review',
    'review|session',
    'review|row',
    'row|review',
  ]);
  return together.has(`${a}|${b}`);
}

/** The keymap: the defaults, with the user's `bind` replacing a command's list. */
export function resolveKeymap(cfg: KeysConfig, mac: boolean): Keymap {
  const leader = cfg.leader ? canonicalBinding(cfg.leader, mac) : null;
  const bindings = new Map<string, Binding[]>();
  for (const c of COMMANDS) {
    const own = cfg.bind[c.id];
    const list = own ?? [...c.keys, ...(c.leader ?? []).map((l) => `Leader ${l}`)];
    const out: Binding[] = [];
    for (const b of list) {
      const text = canonicalBinding(b, mac);
      if (!text || (text.startsWith('Leader ') && !leader)) continue;
      if (out.some((x) => x.text === text)) continue;
      out.push({ text, appOnly: BROWSER_KEEPS.includes(text) });
    }
    bindings.set(c.id, out);
  }
  const conflicts: Conflict[] = [];
  const seen: Array<{ text: string; id: string; scope: KeyScope }> = [];
  for (const c of COMMANDS) {
    for (const b of bindings.get(c.id) ?? []) {
      const clash = seen.filter((x) => x.text === b.text && overlaps(x.scope, c.scope) && x.id !== c.id);
      if (clash.length) {
        const existing = conflicts.find((x) => x.binding === b.text && x.ids.includes(clash[0].id));
        if (existing) existing.ids.push(c.id);
        else conflicts.push({ binding: b.text, ids: [clash[0].id, c.id] });
      }
      seen.push({ text: b.text, id: c.id, scope: c.scope });
    }
  }
  // A binding that is the leader itself would never fire.
  if (leader)
    for (const c of COMMANDS)
      if ((bindings.get(c.id) ?? []).some((b) => b.text === leader)) conflicts.push({ binding: leader, ids: ['leader', c.id] });
  return { bindings, leader, labels: cfg.labels, conflicts };
}

/** The commands that lost a conflict: their binding never fires. */
export function shadowed(map: Keymap): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const c of map.conflicts)
    for (const id of c.ids.slice(1)) {
      if (!out.has(id)) out.set(id, new Set());
      out.get(id)!.add(c.binding);
    }
  return out;
}

// ---- Labels --------------------------------------------------------------------------------------------------

const US: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Slash: '/',
  Backslash: '\\',
  Period: '.',
  Comma: ',',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  IntlBackslash: '<',
};
/** Croatian: the punctuation keys carry the Croatian letters (letters are named by the letter: Y is Y, wherever it is). */
const HR: Record<string, string> = {
  BracketLeft: 'Š',
  BracketRight: 'Đ',
  Semicolon: 'Č',
  Quote: 'Ć',
  Backslash: 'Ž',
  Slash: '-',
  Minus: "'",
  Equal: '+',
  Backquote: '¸',
  Period: '.',
  Comma: ',',
  IntlBackslash: '<',
};
const NAMED: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Escape: 'Esc',
  Delete: 'Del',
  Backspace: '⌫',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  Insert: 'Ins',
};

/** A code's label from a fixed layout (the fallback where the browser can't say). */
export function fixedLabel(code: string, layout: 'us' | 'hr'): string {
  if (NAMED[code]) return NAMED[code];
  if (/^F\d+$/.test(code)) return code;
  if (code.startsWith('Numpad')) return `Num${code.slice(6)}`;
  const table = layout === 'hr' ? HR : US;
  if (table[code]) return table[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return US[code] ?? code;
}

/** How a binding is written: `Alt+J`, `⌥⇧1`, `Ctrl+Space then E`. `label` names a code (the layout's). */
export function bindingLabel(text: string, mac: boolean, label: (code: string) => string, leaderLabel = 'Leader'): string {
  const words = text.split(' ');
  if (words[0] === 'Leader') return [leaderLabel, ...words.slice(1).map((w) => chordLabel(w, mac, label))].join(' then ');
  return chordLabel(text, mac, label);
}

function chordLabel(text: string, mac: boolean, label: (code: string) => string): string {
  const c = parseChord(text);
  if (!c) return text;
  const key = label(c.code);
  if (mac) return `${c.ctrl ? '⌃' : ''}${c.alt ? '⌥' : ''}${c.shift ? '⇧' : ''}${c.mod ? '⌘' : ''}${key}`;
  return [c.ctrl || c.mod ? 'Ctrl' : '', c.alt ? 'Alt' : '', c.shift ? 'Shift' : '', key].filter(Boolean).join('+');
}

/**
 * What to write to config.json for a `keys` value from the Settings page: all of it must fit (nothing is dropped
 * quietly on a write), and only what differs from the defaults is kept — the defaults take the key out (null).
 */
export function keysToWrite(value: unknown): { ok: true; value: Record<string, unknown> | null } | { ok: false; error: string } {
  if (value === null) return { ok: true, value: null };
  const { config, dropped } = checkKeys(value);
  if (dropped.length) return { ok: false, error: dropped.join('; ') };
  const out: Record<string, unknown> = {};
  if (config.leader) out.leader = config.leader;
  if (config.labels !== 'auto') out.labels = config.labels;
  if (Object.keys(config.bind).length) out.bind = config.bind;
  return { ok: true, value: Object.keys(out).length ? out : null };
}
