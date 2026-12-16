import { hasCommand, keyLabels, runCommand, useKeyCommand, useKeymap } from '../../state/keyboard.js';
import { paletteCommands, type PaletteCommand } from '../../state/palette-commands.js';
import { sessionColor } from '../../../../core/rail/rail-layout.js';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SessionSummary } from '../../api/client.js';
import { displayStatus } from '../../state/session-display.js';
import { switcherLabel, switcherResults } from '../../state/quick-switch.js';
import { StatusIcon } from './StatusIcon.js';
import { ColorMark } from './ColorMark.js';
import { modalOpen } from '../../state/modal-open.js';
import type { RailLayout } from '../../../../core/rail/rail-layout.js';
import { Input } from '../../ui/index.js';

/**
 * The command palette. Ctrl+P: type a few letters of a session's name, branch or repo and press Enter to open it —
 * from anywhere, a terminal included. Nothing typed, it lists the sessions you used last, the one you were on before
 * first. `>` first (or Ctrl+Shift+P,
 * which opens it so): the commands that do something now (state/palette-commands.ts), each with its keys; Enter runs
 * it as its key would. ↑/↓ move, Esc closes.
 */
export function QuickSwitcher({
  sessions,
  onOpen,
  onClose,
  layout,
  initial = '',
  current = null,
  back = null,
}: {
  sessions: SessionSummary[];
  onOpen: (id: string) => void;
  onClose: (picked: boolean) => void;
  /** The rail's places: each session's color, a square before its name. */
  layout?: Pick<RailLayout, 'places'>;
  /** What it opens with typed (`>`: the commands). */
  initial?: string;
  /** The open session (its commands are listed only then). */
  current?: { archived: boolean } | null;
  /** The session you were on before (Alt+O's): first when nothing is typed. */
  back?: string | null;
}) {
  const [query, setQuery] = useState(initial);
  const [active, setActive] = useState(0);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const commandMode = query.startsWith('>');
  useKeymap(); // re-rendered when a command registers or a key is rebound: the list below is read afresh
  const results = useMemo(() => (commandMode ? [] : switcherResults(sessions, query, back)), [commandMode, sessions, query, back]);
  const commands = commandMode ? paletteCommands(query.slice(1), { session: current, has: hasCommand, keys: keyLabels }) : [];
  const count = commandMode ? commands.length : results.length;
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setActive(0), [query]);
  const open = (s: SessionSummary | undefined) => {
    if (!s) return;
    onClose(true);
    onOpen(s.id);
  };
  const run = (c: PaletteCommand | undefined) => {
    if (!c) return;
    // Focus goes back first (the terminal), then the command runs: a dialog it opens takes the focus from there.
    onClose(false);
    setTimeout(() => runCommand(c.id), 0);
  };
  const pick = () => (commandMode ? run(commands[active]) : open(results[active]));
  return (
    <div className="wd-switcher-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose(false)}>
      <div className="wd-switcher" role="dialog" aria-modal="true" aria-label={commandMode ? 'Run a command' : 'Go to a session'}>
        <Input
          bare
          ref={inputRef}
          className="wd-switcher-input"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active < count ? `${listId}-${active}` : undefined}
          placeholder="Go to a session: name, branch, repo, Jira key… (> for commands)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, count - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              pick();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose(false);
            } else if (e.key === 'Tab') {
              // The only thing to type in: Tab stays here, not on the page behind.
              e.preventDefault();
            }
          }}
        />
        <ul id={listId} className="wd-switcher-list" role="listbox">
          {commandMode && commands.length === 0 && (
            <li className="wd-switcher-empty">
              {query.slice(1).trim() ? `No command matches “${query.slice(1).trim()}”.` : 'No command applies here.'}
            </li>
          )}
          {!commandMode && results.length === 0 && <li className="wd-switcher-empty">No session matches “{query.trim()}”.</li>}
          {commandMode &&
            commands.map((c, i) => (
              <li
                key={c.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={'wd-switcher-item' + (i === active ? ' wd-switcher-item-active' : '')}
                onMouseDown={(e) => {
                  e.preventDefault();
                  run(c);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className="wd-switcher-name">{c.title}</span>
                <span className="wd-switcher-sub">
                  {c.group}
                  {c.keys.map((k) => (
                    <kbd key={k} className="wd-switcher-key">
                      {k}
                    </kbd>
                  ))}
                </span>
              </li>
            ))}
          {!commandMode &&
            results.map((s, i) => (
              <li
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={'wd-switcher-item' + (i === active ? ' wd-switcher-item-active' : '')}
                onMouseDown={(e) => {
                  e.preventDefault();
                  open(s);
                }}
                onMouseEnter={() => setActive(i)}
              >
                <StatusIcon kind={displayStatus(s)} />
                <ColorMark color={sessionColor(layout, s)} />
                <span className="wd-switcher-name">{switcherLabel(s)}</span>
                <span className="wd-switcher-sub">
                  {s.target}
                  {switcherLabel(s) !== s.branch ? ` · ${s.branch}` : ''}
                  {s.archivedAt ? ' · archived' : ''}
                </span>
              </li>
            ))}
        </ul>
        <p className="wd-switcher-hint">
          <kbd>↑</kbd> <kbd>↓</kbd> to move · <kbd>Enter</kbd> to {commandMode ? 'run' : 'open'} · <kbd>Esc</kbd> to close
        </p>
      </div>
    </div>
  );
}

/**
 * Its keys open and close it — `palette.sessions` (Ctrl+P by default; leader then `/` with a leader) on the sessions,
 * `palette.commands` (Ctrl+Shift+P) on the commands — from anywhere, a terminal included (the dispatcher's capture
 * phase; there Ctrl+P stands in for the shell's, which ↑ also does), and never the desktop app's print dialog. The
 * other key while it is open switches it to that list. Not over another dialog (New worktree, Delete, Ship) or a
 * menu: a pick would navigate out from under a confirmation in progress. Closed without a pick, focus goes back
 * where it was (the terminal).
 */
export function useQuickSwitcher(): { open: boolean; initial: string; openCount: number; close: (picked: boolean) => void } {
  const [state, setState] = useState<{ open: boolean; initial: string; openCount: number }>({ open: false, initial: '', openCount: 0 });
  const openRef = useRef<string | null>(null);
  const focusBefore = useRef<HTMLElement | null>(null);
  const close = useCallback((picked: boolean) => {
    openRef.current = null;
    setState((s) => ({ ...s, open: false }));
    const before = focusBefore.current;
    focusBefore.current = null;
    if (!picked && before?.isConnected) setTimeout(() => before.focus(), 0);
  }, []);
  const toggle = (initial: string) => {
    if (openRef.current === initial) return close(false);
    if (openRef.current === null) {
      if (modalOpen()) return;
      focusBefore.current = document.activeElement as HTMLElement | null;
    }
    openRef.current = initial;
    setState((s) => ({ open: true, initial, openCount: s.openCount + 1 }));
  };
  // From anywhere, a terminal or a field too; over another dialog or a menu it doesn't open (the key is still
  // taken: never the print dialog), but over itself it closes or switches.
  useKeyCommand('palette.sessions', () => toggle(''), { inFields: true, overModal: true });
  useKeyCommand('palette.commands', () => toggle('>'), { inFields: true, overModal: true });
  return { ...state, close };
}
