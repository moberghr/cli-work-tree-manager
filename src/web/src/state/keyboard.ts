import { useEffect, useRef, useSyncExternalStore } from 'react';
import {
  bindingLabel,
  chordsOf,
  COMMANDS,
  DEFAULT_KEYS_CONFIG,
  fixedLabel,
  isBare,
  resolveKeymap,
  shadowed,
  type Binding,
  type KeyEventLike,
  type Keymap,
  type KeysConfig,
} from '../../../core/settings/keymap.js';
import { inDesktopApp } from '../hooks/use-desktop.js';
import { dictationShortcutText } from './dictation.js';
import { modalOpen } from './modal-open.js';
import { platformOf } from './terminal-links.js';

/**
 * The dashboard's one key dispatcher: a capture-phase `keydown` listener on the window reads the chord
 * (`chordsOf`: the character it types, `?`, then the key — a letter by its letter, any other by `KeyboardEvent.code`), finds the commands bound to it in the resolved keymap
 * (core/settings/keymap.ts), and runs the first one a mounted component registered (`useKeyCommand`).
 *
 * Capture phase, so a key fires from inside a terminal too (xterm would otherwise take it). Guards:
 * - a field (input, textarea, select, contenteditable — not the terminal's textarea) keeps its keys, unless the
 *   command asked for them (`inFields`: the palette, Ask);
 * - a bare key (no Ctrl, ⌘ or Alt) never fires in a field or a terminal: it is typing there;
 * - a dialog or a menu (`modalOpen`) keeps the keyboard, unless the command asked (`overModal`: toggles that close
 *   their own dialog);
 * - a chord a browser tab keeps (`BROWSER_KEEPS`) fires in the desktop app only.
 *
 * With a leader set, the leader chord starts a wait for the bare key(s) after it: no time limit; Esc, or a key
 * that leads nowhere, ends it.
 */

/** What a handler says: `false` — not mine now (the key goes on to the next command, or to the page). */
export type KeyHandler = (e: KeyboardEvent) => boolean | void;

export interface KeyCommandOptions {
  /** Off: as if not registered. Default on. */
  enabled?: boolean;
  /** Fires while typing in a field too (modifier chords only). */
  inFields?: boolean;
  /** Fires over a dialog or a menu too. */
  overModal?: boolean;
}

interface Registration {
  handler: { current: KeyHandler };
  opts: { current: KeyCommandOptions };
}

// ---- The keymap store ---------------------------------------------------------------------------------------

let mac = typeof navigator !== 'undefined' && platformOf(navigator.platform || navigator.userAgent) === 'mac';
let config: KeysConfig = DEFAULT_KEYS_CONFIG;
let keymap: Keymap = resolveKeymap(config, mac);
let losers = shadowed(keymap);
/** Command ids by binding text, in COMMANDS order (earlier wins). */
let byBinding = indexOf(keymap);
let layout: Map<string, string> | null = null;
let version = 0;
const listeners = new Set<() => void>();

function indexOf(map: Keymap): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of COMMANDS)
    for (const b of map.bindings.get(c.id) ?? []) {
      if (!out.has(b.text)) out.set(b.text, []);
      out.get(b.text)!.push(c.id);
    }
  return out;
}

function changed(): void {
  version++;
  for (const l of listeners) l();
}

function rebuild(): void {
  keymap = resolveKeymap(config, mac);
  losers = shadowed(keymap);
  byBinding = indexOf(keymap);
  cancelLeader();
  changed();
}

/** Take config.json's `keys` (the settings' read, or a save's answer). Absent: the defaults. */
export function takeKeysConfig(cfg: KeysConfig | undefined): void {
  const next = cfg ?? DEFAULT_KEYS_CONFIG;
  if (JSON.stringify(next) === JSON.stringify(config)) return;
  config = next;
  rebuild();
}

export function getKeymap(): Keymap {
  return keymap;
}

export function subscribeKeymap(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Re-render when the keymap (or its labels) changes. */
export function useKeymap(): Keymap {
  useSyncExternalStore(subscribeKeymap, () => version);
  return keymap;
}

/** For tests: the platform the chords are read for. */
export function setKeyPlatform(isMac: boolean): void {
  mac = isMac;
  rebuild();
}

/** Ask the browser for its layout's labels (Chromium); elsewhere the `labels` setting (or US) names the keys. */
export function loadLayoutLabels(): void {
  const kb = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard;
  if (!kb?.getLayoutMap) return;
  kb.getLayoutMap().then(
    (m) => {
      layout = new Map(m);
      changed();
    },
    () => undefined, // not allowed here (a frame, an insecure origin): the fallback labels stand
  );
}

/** In the desktop app (a page without a window — a node test — is not). */
const inApp = (): boolean => typeof window !== 'undefined' && inDesktopApp();

// ---- Labels ---------------------------------------------------------------------------------------------------

/** A code's label: the browser's layout's (when `labels` is auto and it can say), else the chosen fixed layout. */
export function codeLabel(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3); // a letter is the letter it types (chordOf)
  if (config.labels === 'us' || config.labels === 'hr') return fixedLabel(code, config.labels);
  const k = layout?.get(code);
  if (k && k.length === 1 && k.trim()) return k.toUpperCase();
  return fixedLabel(code, 'us');
}

/** The bindings that fire here (a browser tab's kept chords only in the desktop app). */
export function liveBindings(id: string): Binding[] {
  const app = inApp();
  const lost = losers.get(id);
  return (keymap.bindings.get(id) ?? []).filter((b) => (app || !b.appOnly) && !lost?.has(b.text));
}

/** The leader's own label (`Ctrl+Space`), '' when none is set. */
export function leaderLabel(): string {
  return keymap.leader ? bindingLabel(keymap.leader, mac, codeLabel) : '';
}

/** A binding written for people; `short`: a leader sequence as `Leader E` (the overlay, which names the leader once). */
export function labelOf(text: string, short = false): string {
  const label = bindingLabel(text, mac, codeLabel, short ? 'Leader' : leaderLabel() || 'Leader');
  return short ? label.replace(/^Leader then /, 'Leader ') : label;
}

/** Every key a command has here, written for people (`Alt+J`, `Ctrl+Space then E`). */
export function keyLabels(id: string): string[] {
  return liveBindings(id).map((b) => labelOf(b.text));
}

/** A command's first key, for a menu's hint; '' when it has none. */
export function keyLabel(id: string): string {
  return keyLabels(id)[0] ?? '';
}

// ---- Registrations ----------------------------------------------------------------------------------------

const registry = new Map<string, Registration[]>();

/** Register a component's handler for a command while it is mounted. The latest mounted is asked first. */
export function useKeyCommand(id: string, handler: KeyHandler, opts: KeyCommandOptions = {}): void {
  const h = useRef(handler);
  h.current = handler;
  const o = useRef(opts);
  o.current = opts;
  useEffect(() => registerKeyCommand(id, { handler: h, opts: o }), [id]);
}

/**
 * Register several commands at once (a page that owns many: DashboardApp's navigation and session keys). The ids
 * are read on every render; a change of the set re-registers.
 */
export function useKeyCommands(handlers: Record<string, KeyHandler>, opts: KeyCommandOptions = {}): void {
  const h = useRef(handlers);
  h.current = handlers;
  const o = useRef(opts);
  o.current = opts;
  const ids = Object.keys(handlers).join('\n');
  useEffect(() => {
    const offs = ids
      .split('\n')
      .filter(Boolean)
      .map((id) =>
        registerKeyCommand(id, {
          handler: {
            get current() {
              return h.current[id] ?? (() => false);
            },
          },
          opts: o,
        }),
      );
    return () => offs.forEach((off) => off());
  }, [ids]);
}

/** The same outside React (tests, a module's own listener). Returns the unregister. */
export function registerKeyCommand(id: string, reg: Registration): () => void {
  const list = registry.get(id) ?? [];
  list.push(reg);
  registry.set(id, list);
  changed();
  return () => {
    const l = registry.get(id);
    if (!l) return;
    const i = l.indexOf(reg);
    if (i >= 0) l.splice(i, 1);
    if (l.length === 0) registry.delete(id);
    changed();
  };
}

/** Whether a mounted component runs this command now (the palette lists only those). */
export function hasCommand(id: string): boolean {
  return (registry.get(id) ?? []).some((r) => r.opts.current.enabled !== false);
}

/** Run a command as its key would (the palette's Enter), without the key guards. True when something ran it. */
export function runCommand(id: string, e?: KeyboardEvent): boolean {
  const list = registry.get(id) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (r.opts.current.enabled === false) continue;
    if (r.handler.current(e ?? new KeyboardEvent('keydown')) !== false) return true;
  }
  return false;
}

// ---- The leader -------------------------------------------------------------------------------------------

/** While the leader waits: the keys typed after it so far (canonical chords). */
let pending: string[] | null = null;

function cancelLeader(): void {
  if (pending === null) return;
  pending = null;
  changed();
}

function waitLeader(sofar: string[]): void {
  pending = sofar;
  changed();
}

export interface LeaderWait {
  /** What was typed after the leader so far (labels). */
  typed: string[];
  /** What can follow: the next key's label and the command it runs (or "…" when more follows). */
  next: Array<{ key: string; title: string }>;
}

/** The leader's wait now, or null. */
export function leaderWait(): LeaderWait | null {
  if (pending === null) return null;
  const prefix = ['Leader', ...pending].join(' ');
  const next: LeaderWait['next'] = [];
  const seen = new Set<string>();
  for (const c of COMMANDS) {
    if (!hasCommand(c.id)) continue;
    for (const b of liveBindings(c.id)) {
      if (!b.text.startsWith(prefix + ' ')) continue;
      const rest = b.text.slice(prefix.length + 1).split(' ');
      const key = labelOf(rest[0]);
      const title = rest.length > 1 ? `${groupTitle(rest[0], prefix)}…` : c.title;
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({ key, title });
    }
  }
  return { typed: pending.map((t) => labelOf(t)), next };
}

/** A key that starts longer sequences (`g` before `i`): their common group's name ("Go to"). */
function groupTitle(first: string, prefix: string): string {
  const groups = new Set(
    COMMANDS.filter((c) => (keymap.bindings.get(c.id) ?? []).some((b) => b.text.startsWith(`${prefix} ${first} `))).map((c) => c.group),
  );
  return groups.size === 1 ? [...groups][0] : 'More';
}

export function useLeaderWait(): LeaderWait | null {
  useSyncExternalStore(subscribeKeymap, () => version);
  return leaderWait();
}

// ---- The dispatcher ---------------------------------------------------------------------------------------

/** A field the user types into — not the terminal's textarea, which is where the defaults must fire. */
function focusIn(): { field: boolean; terminal: boolean } {
  const el = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
  if (!el) return { field: false, terminal: false };
  if (el.classList?.contains('xterm-helper-textarea')) return { field: false, terminal: true };
  const field = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
  return { field, terminal: false };
}

/** Try the commands bound to a binding; true when one handled the key. */
function fire(text: string, e: KeyboardEvent, at: { field: boolean; terminal: boolean; modal: boolean; bare: boolean }): boolean {
  const app = inApp();
  for (const id of byBinding.get(text) ?? []) {
    if (losers.get(id)?.has(text)) continue;
    const b = keymap.bindings.get(id)?.find((x) => x.text === text);
    if (b?.appOnly && !app) continue;
    const list = registry.get(id) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i];
      const o = r.opts.current;
      if (o.enabled === false) continue;
      if (at.field && (at.bare || !o.inFields)) continue;
      if (at.terminal && at.bare) continue;
      if (at.modal && !o.overModal) continue;
      if (r.handler.current(e) === false) continue;
      return true;
    }
  }
  return false;
}

function stop(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

let suspended = 0;

/** Pause the dispatcher (Settings → Keyboard recording a key: the key is the recorder's). Returns the resume. */
export function suspendKeys(): () => void {
  suspended++;
  cancelLeader();
  let done = false;
  return () => {
    if (done) return;
    done = true;
    suspended--;
  };
}

/** Whether chords are read for macOS (Mod is ⌘). */
export const keysForMac = (): boolean => mac;

/** One keydown, as the window's capture listener sees it. Exported for tests. */
export function dispatchKey(e: KeyboardEvent): void {
  if (suspended > 0 || e.isComposing || e.defaultPrevented) return;
  // The character it types first (`?`), then its key: a binding names one or the other (chordsOf).
  const chords = chordsOf(e as KeyEventLike, mac);
  if (chords.length === 0) return;
  const focus = focusIn();
  const modal = modalOpen();

  if (pending !== null) {
    if (e.code === 'Escape') {
      cancelLeader();
      return stop(e);
    }
    // The key after the leader is the leader's, never the terminal's or a field's.
    stop(e);
    for (const chord of chords) {
      const text = ['Leader', ...pending, chord].join(' ');
      if (fire(text, e, { field: false, terminal: false, modal, bare: false })) return cancelLeader();
    }
    for (const chord of chords) {
      const seq = [...pending, chord];
      const text = ['Leader', ...seq].join(' ');
      if ([...byBinding.keys()].some((t) => t.startsWith(text + ' '))) return waitLeader(seq);
    }
    return cancelLeader();
  }

  if (keymap.leader && chords.includes(keymap.leader) && !modal && !focus.field) {
    stop(e);
    return waitLeader([]);
  }

  for (const chord of chords) if (fire(chord, e, { ...focus, modal, bare: isBare(chord) })) return stop(e);
}

let mounted = 0;

/** Whether the dispatcher runs on this page (dirigent web's dashboard; not `wd`, whose diff keeps its own keys). */
export function dispatcherMounted(): boolean {
  return mounted > 0;
}

/** Mount the dispatcher (once, DashboardApp) and ask for the layout's labels. */
export function useKeyboardDispatcher(): void {
  useEffect(() => {
    mounted++;
    loadLayoutLabels();
    window.addEventListener('keydown', dispatchKey, true);
    return () => {
      mounted--;
      window.removeEventListener('keydown', dispatchKey, true);
      cancelLeader();
    };
  }, []);
}

/** For tests: forget every registration and the user's keys. */
export function resetKeyboard(): void {
  registry.clear();
  suspended = 0;
  config = DEFAULT_KEYS_CONFIG;
  layout = null;
  rebuild();
}

// ---- The `?` overlay ----------------------------------------------------------------------------------------

export interface ShortcutRow {
  /** Each of its keys, written for people (a leader sequence short: `Leader E`). */
  keys: string[];
  label: string;
}

/**
 * The shortcuts overlay: every command that has a key here, by its group, in the keymap's order. Alt+1…9 is one row.
 * A command without a key is left out (the command palette has it).
 */
export function shortcutGroups(): Array<{ title: string; rows: ShortcutRow[] }> {
  const groups = new Map<string, ShortcutRow[]>();
  const add = (group: string, row: ShortcutRow) => {
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(row);
  };
  let railDone = false;
  for (const c of COMMANDS) {
    if (c.id.startsWith('nav.rail-')) {
      if (railDone) continue;
      railDone = true;
      const first = keyLabel('nav.rail-1');
      const last = keyLabel('nav.rail-9');
      if (first) add(c.group, { keys: [last ? `${first} … ${last}` : first], label: 'Open the rail’s first nine sessions' });
      continue;
    }
    const keys = liveBindings(c.id).map((b) => labelOf(b.text, true));
    if (keys.length) add(c.group, { keys, label: c.title });
  }
  // Not a keymap command: the terminal catches it itself (PtyView, `isDictationShortcut`).
  add('Session', { keys: [dictationShortcutText(mac)], label: 'Dictate into its terminal (Terminal tab)' });
  return [...groups].map(([title, rows]) => ({ title, rows }));
}

/** A title with its command's key after it, `Ask Claude (Ctrl+K)`; the title alone when the command has none. */
export function withKey(text: string, id: string): string {
  const k = keyLabel(id);
  return k ? `${text} (${k})` : text;
}
