import { useEffect, useRef, useState, type ReactNode } from 'react';
import { PtyView } from '../Terminal/LazyPtyView.js';
import { Button } from '../../ui/index.js';

interface Props {
  /** The dialog's heading ("Log in to work", "Sign in to Jira"). */
  title: string;
  /** The dialog's name for a screen reader, when it says more than the heading. */
  label?: string;
  /** What to do in the terminal. */
  note: ReactNode;
  /** Shown while it starts ("Starting Claude Code…"). */
  starting: string;
  /** The terminal's id in the PTY host (`account-login:work`, `connection-login:jira`): what two panels on the same login share. */
  terminal: string;
  /** Start the login terminal in the PTY host; its id. */
  start: () => Promise<string>;
  /** Stop it. */
  stop: () => Promise<void>;
  /** Closed (Done, ×): its terminal was asked to stop. */
  onClose: () => void;
  /** The terminal's command has ended (its exit, or nothing left to attach to). */
  onEnded?: () => void;
  /** How it ended, when the page knows ("Signed in as …", "The sign-in ended…"): said above the buttons. */
  ended?: ReactNode;
}

/** Whose turn it is at each login terminal, by its id: only the latest panel on one may stop it. */
const turns = new Map<string, number>();

/**
 * A login terminal on the page: a sign-in command started in the PTY host so it shows here, where you type. An
 * account's (AccountLoginPanel) and a connection's (ConnectionLoginPanel) are both this. It is stopped when this
 * closes or goes away (another page, its card filtered out), and when its start answers only after that — never
 * left running with no panel. Not on Esc or a click outside: the terminal needs Esc, and a login half done
 * shouldn't vanish.
 */

export function LoginTerminalPanel({ title, label, terminal, note, starting, start, stop, onClose, onEnded, ended }: Props) {
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Ends this panel's terminal (set by the effect that started it); once only. */
  const end = useRef<(() => void) | null>(null);
  const closed = useRef(false);

  useEffect(() => {
    // This panel's turn at the terminal: a later panel on the same one (reopened, or React's second mount) takes
    // the next, and then this one's stop is not sent — it would stop the newer panel's login.
    const turn = (turns.get(terminal) ?? 0) + 1;
    turns.set(terminal, turn);
    let live = true;
    let settled = false;
    let stopped = false;
    const stopMine = () => {
      if (stopped) return;
      stopped = true;
      // Best effort: a terminal left running is stopped with the host's next restart, never restored.
      if (turns.get(terminal) === turn) stop().catch(() => undefined);
    };
    start().then(
      (x) => {
        settled = true;
        // Closed or gone while it was starting: nobody would see this terminal, so it is stopped now.
        if (live) setId(x);
        else stopMine();
      },
      (e: unknown) => {
        settled = true;
        if (live) setError(e instanceof Error ? e.message : String(e));
      },
    );
    end.current = () => {
      live = false;
      // Still starting: stopped when the start answers (a stop sent now would arrive before there is anything to stop).
      if (settled) stopMine();
    };
    // Unmounted without Done or × (you went to another page, the card was filtered out): its terminal stops too.
    return () => end.current?.();
  }, [start, stop, terminal]);

  const close = () => {
    if (closed.current) return;
    closed.current = true;
    end.current?.();
    onClose();
  };

  return (
    <div className="wd-modal-backdrop" role="dialog" aria-modal="true" aria-label={label ?? title}>
      <div className="wd-modal wd-modal-xl wd-account-login-panel">
        <header className="wd-modal-header">
          <h2>{title}</h2>
          <Button variant="quiet" icon className="wd-modal-close" onClick={close} aria-label="Close">
            ×
          </Button>
        </header>
        <p className="wd-account-note">{note}</p>
        <div className="wd-account-login-term">
          {error ? (
            <p className="wd-modal-error" role="alert">
              Couldn&apos;t start it: {error}
            </p>
          ) : id ? (
            <PtyView sessionId={id} onEnded={onEnded} />
          ) : (
            <p className="wd-account-note">
              <span className="wd-spinner" aria-hidden="true" /> {starting}
            </p>
          )}
        </div>
        {ended && (
          <p className="wd-account-note" role="status">
            {ended}
          </p>
        )}
        <footer className="wd-modal-footer">
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </footer>
      </div>
    </div>
  );
}
