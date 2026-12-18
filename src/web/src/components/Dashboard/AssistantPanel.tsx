import { useLayoutEffect, useRef } from 'react';
import { PtyView } from '../Terminal/LazyPtyView.js';
import { keyLabel, useKeymap } from '../../state/keyboard.js';

/** The assistant's session id (core/assistant.ts ASSISTANT_ID). */
export const ASSISTANT_SESSION = 'assistant';

interface Props {
  open: boolean;
  onClose: () => void;
  /** What it sees — "the Sessions tab", "api · feat/x (diff)". */
  seeing: string;
}

/**
 * The Ctrl+K assistant: a real agent session (in the PTY host, like any
 * worktree's) that knows what the dashboard shows — each prompt carries it —
 * and reads everything through the `work … --json` commands. Its permission
 * prompts show here; nothing changes without one.
 *
 * Mounted from the first open and only hidden after, so reopening is instant
 * and the conversation stays on screen. Opened, the keyboard is in its
 * terminal (its PtyView is `active` only while open, which takes focus when
 * shown); closed, it goes back where it was — a hidden terminal must not keep
 * your keys.
 */
export function AssistantPanel({ open, onClose, seeing }: Props) {
  useKeymap(); // the key that opens and closes it, as bound (none: no hint)
  const askKey = keyLabel('ask');
  const ref = useRef<HTMLElement>(null);
  const before = useRef<HTMLElement | null>(null);
  // A layout effect: it runs before the terminal's own (passive) effect takes the focus, so `before` is still yours.
  useLayoutEffect(() => {
    if (open) {
      const at = document.activeElement as HTMLElement | null;
      before.current = at && at !== document.body && !ref.current?.contains(at) ? at : null;
      return;
    }
    const back = before.current;
    before.current = null;
    const now = document.activeElement;
    // Only if the focus is still ours to give back (in the panel, or nowhere).
    const inPanel = !!now && !!ref.current?.contains(now);
    if (back?.isConnected && (now === null || now === document.body || inPanel)) back.focus();
    else if (inPanel) (now as HTMLElement).blur();
  }, [open]);
  return (
    <aside ref={ref} className={'wd-assistant' + (open ? ' wd-assistant-open' : '')} aria-label="Assistant" aria-hidden={!open}>
      <header className="wd-assistant-header">
        <span className="wd-assistant-title">Assistant</span>
        <span className="wd-assistant-seeing" title="Each message you send includes this">
          sees: {seeing}
        </span>
        {askKey && (
          <span className="wd-assistant-keys">
            <kbd>{askKey}</kbd>
          </span>
        )}
        <button type="button" className="wd-assistant-close" onClick={onClose} aria-label="Close the assistant">
          ×
        </button>
      </header>
      <div className="wd-assistant-body">
        <PtyView sessionId={ASSISTANT_SESSION} active={open} />
      </div>
    </aside>
  );
}
