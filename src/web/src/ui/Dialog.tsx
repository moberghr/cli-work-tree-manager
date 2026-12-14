import { useEffect, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useBackdropClose } from '../hooks/use-backdrop-close.js';
import { Button } from './index.js';

/**
 * A dialog over the page: a title, what it says or asks (the body), and its buttons on the right (the footer).
 * The one look every dialog has (ui.css, `.wd-modal…`); a page gives it a size, never its own look.
 *
 * Esc, a click outside it and its × call `onClose` (nothing while `busy`); Enter is the focused button's. On
 * open the focus goes to `initialFocus`, else to a field that took it already (`autoFocus`), else to the
 * footer's main button (primary or danger), else to the dialog; on close it goes back where it was. Its keys
 * stop at it, so neither the dashboard's shortcuts nor a dialog under it act on them.
 */
export type DialogSize = 'md' | 'lg' | 'xl';

export interface DialogProps {
  /** Its heading; the dialog's accessible name unless `label` says otherwise. */
  title: ReactNode;
  /** The accessible name when the title isn't plain text. */
  label?: string;
  /** Its body; none (null): the title says it all. */
  children?: ReactNode;
  /** Its buttons, right-aligned: Cancel first, the main one last. */
  footer?: ReactNode;
  /** No: Esc, a click outside, the ×. */
  onClose: () => void;
  /** Working: Esc, a click outside and the × do nothing (the footer's buttons are the caller's to disable). */
  busy?: boolean;
  /** Width: `md` (480 px) a question or a short form, `lg` (720) a table or a panel, `xl` (960) reading at length. */
  size?: DialogSize;
  /** `alertdialog` for a yes/no question (ask). */
  role?: 'dialog' | 'alertdialog';
  /** Over other dialogs (ask: a question a dialog asks). */
  over?: boolean;
  /** A × in the header (default: yes, but not on an alertdialog, whose Cancel says no). */
  closeButton?: boolean;
  /** Where focus goes on open (Delete: Cancel, so a stray Enter destroys nothing). */
  initialFocus?: RefObject<HTMLElement | null>;
  /** A form: Enter in a field submits it. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  /** The page's own class beside the shared one (what a test finds it by; its own height). */
  className?: string;
  bodyClassName?: string;
  /** The id of what describes it (an alertdialog's question). */
  describedBy?: string;
}

const FOCUS_ON_OPEN = '.wd-modal-footer .wd-btn-primary:not(:disabled), .wd-modal-footer .wd-btn-danger:not(:disabled)';

export function Dialog({
  title,
  label,
  children,
  footer,
  onClose,
  busy,
  size = 'md',
  role = 'dialog',
  over,
  closeButton = role === 'dialog',
  initialFocus,
  onSubmit,
  className,
  bodyClassName,
  describedBy,
}: DialogProps) {
  const ref = useRef<HTMLElement>(null);
  const close = () => {
    if (!busy) onClose();
  };
  const backdrop = useBackdropClose(close);

  // Focus: in a layout effect, so a key pressed right after it opens already lands in it. Back where it was on close.
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const box = ref.current;
    if (box && !box.contains(document.activeElement)) {
      const target = initialFocus?.current ?? box.querySelector<HTMLElement>(FOCUS_ON_OPEN) ?? box;
      target.focus();
    }
    return () => {
      const now = document.activeElement;
      // Only if the focus is still ours to give back (nothing else took it meanwhile).
      if (before?.isConnected && (now === null || now === document.body || !now.isConnected || box?.contains(now))) before.focus();
    };
    // Once, on open: a later change of what to focus must not pull the focus back from where you put it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc calls the close of the latest render (busy may have changed since).
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });

  const name = label ?? (typeof title === 'string' ? title : undefined);
  const box = {
    className: ['wd-modal', size !== 'md' ? `wd-modal-${size}` : '', className ?? ''].filter(Boolean).join(' '),
    role,
    'aria-modal': true,
    'aria-label': name,
    'aria-describedby': describedBy,
    tabIndex: -1,
    onKeyDown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        latest.current();
      }
    },
  };
  const inside = (
    <>
      <header className="wd-modal-header">
        <h2>{title}</h2>
        {closeButton && (
          <Button variant="quiet" icon className="wd-modal-close" onClick={close} disabled={busy} aria-label="Close">
            ×
          </Button>
        )}
      </header>
      {children !== null && children !== undefined && children !== false && (
        <div className={['wd-modal-body', bodyClassName ?? ''].filter(Boolean).join(' ')}>{children}</div>
      )}
      {footer && <footer className="wd-modal-footer">{footer}</footer>}
    </>
  );
  return (
    <div
      className={'wd-modal-backdrop' + (over ? ' wd-modal-backdrop-over' : '')}
      onMouseDown={backdrop.onMouseDown}
      onClick={backdrop.onClick}
    >
      {onSubmit ? (
        <form ref={ref as RefObject<HTMLFormElement>} onSubmit={onSubmit} {...box}>
          {inside}
        </form>
      ) : (
        <div ref={ref as RefObject<HTMLDivElement>} {...box}>
          {inside}
        </div>
      )}
    </div>
  );
}
