/**
 * What went wrong in this page, sent to dirigent web for its debug log (`POST /api/page-errors`,
 * core/platform/page-errors.ts): a render error the top-level boundary caught (ErrorBoundary.tsx), an uncaught error or
 * promise rejection, a terminal's WebGL context lost or got back. Asked for after the desktop app's window went black
 * during a move of all sessions and left no trace of why. Each report carries the page's route and the app's version.
 *
 * Best effort and quiet: a report that can't be sent is lost, never thrown (that would be one more rejection to
 * report). The same report again within `REPEAT_MS` is not sent (a loop throwing every frame); dirigent web caps what it
 * writes besides.
 */
import type { PageErrorKind, PageErrorWire } from '../../../core/api-types.js';
import { VERSION } from '../version.js';

/** The same kind and message again within this long is not sent again. */
export const REPEAT_MS = 10_000;
/** At most this many reports from one page's life (the server's per-minute cap is the other guard). */
export const MAX_REPORTS = 200;

export interface PageErrorReport {
  kind: PageErrorKind;
  message: string;
  stack?: string;
  sessionId?: string;
}

type Send = (wire: PageErrorWire) => void;

const post: Send = (wire) => {
  try {
    void fetch('/api/page-errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(wire),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* no fetch (a page torn down): lost */
  }
};

/** A reporter: `send` and `now` for tests; the page's own is `reportPageError`. */
export function pageErrorReporter(
  send: Send = post,
  now: () => number = () => Date.now(),
  route: () => string = () => (typeof location !== 'undefined' ? location.hash : ''),
) {
  const lastSent = new Map<string, number>();
  let sent = 0;
  return (r: PageErrorReport): boolean => {
    const key = `${r.kind}\u0000${r.sessionId ?? ''}\u0000${r.message}`;
    const t = now();
    const last = lastSent.get(key);
    if ((last !== undefined && t - last < REPEAT_MS) || sent >= MAX_REPORTS) return false;
    lastSent.set(key, t);
    sent++;
    send({
      kind: r.kind,
      message: r.message.slice(0, 2_000),
      route: route().slice(0, 300),
      version: VERSION,
      ...(r.stack ? { stack: r.stack.slice(0, 8_000) } : {}),
      ...(r.sessionId ? { sessionId: r.sessionId } : {}),
    });
    return true;
  };
}

export const reportPageError = pageErrorReporter();

/** An Error's message and stack; anything else as text. */
export function describeThrown(x: unknown): { message: string; stack?: string } {
  if (x instanceof Error) return { message: `${x.name}: ${x.message}`, ...(x.stack ? { stack: x.stack } : {}) };
  try {
    return { message: typeof x === 'string' ? x : (JSON.stringify(x) ?? String(x)) };
  } catch {
    return { message: String(x) };
  }
}

/**
 * Benign and constant: Chromium and WebKit fire it when a ResizeObserver's callback changes a size it observes (the
 * terminal deck does, on purpose). Not an error of ours.
 */
const BENIGN = /ResizeObserver loop/;

/** Report the window's uncaught errors and unhandled rejections. Returns its removal. */
export function installPageErrorReporting(win: Window = window, report: (r: PageErrorReport) => unknown = reportPageError): () => void {
  const onError = (e: ErrorEvent) => {
    const message = e.message || (e.error instanceof Error ? e.error.message : 'unknown error');
    if (BENIGN.test(message)) return;
    const thrown = e.error !== undefined && e.error !== null ? describeThrown(e.error) : null;
    const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : '';
    report({ kind: 'error', message: `${thrown?.message ?? message}${where}`, ...(thrown?.stack ? { stack: thrown.stack } : {}) });
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    const d = describeThrown(e.reason);
    report({ kind: 'rejection', ...d });
  };
  win.addEventListener('error', onError);
  win.addEventListener('unhandledrejection', onRejection);
  return () => {
    win.removeEventListener('error', onError);
    win.removeEventListener('unhandledrejection', onRejection);
  };
}
