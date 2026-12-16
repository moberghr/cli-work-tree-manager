import type { PageErrorKind, PageErrorWire } from '../api-types.js';

/**
 * What went wrong in the dashboard page, for the debug log (`POST /api/page-errors`): a render error the top-level
 * error boundary caught, an uncaught error or promise rejection, a terminal's WebGL context lost or got back. Asked
 * for after the desktop app's window went black during a move of all sessions and left no trace of why.
 *
 * The page is not trusted to be well-behaved (a loop that throws every frame): each report is read strictly — anything
 * off its shape refused, every text cut and its control characters (a terminal escape in a message) made plain — and
 * the route keeps at most `PAGE_ERROR_BURST` lines a minute, saying how many it dropped. Stored as plain text in the
 * debug log; never shown as HTML.
 */

export const PAGE_ERROR_KINDS: readonly PageErrorKind[] = ['render', 'error', 'rejection', 'webgl-lost', 'webgl-restored'];
/** The most a report's body may be (the route refuses a larger one before reading it). */
export const PAGE_ERROR_MAX_BYTES = 32 * 1024;
const MAX_MESSAGE = 2_000;
const MAX_STACK = 8_000;
const MAX_ROUTE = 300;
const MAX_VERSION = 100;
const MAX_SESSION = 200;

/** One line: newlines as ` ⏎ `, every other control character (ESC, NUL, …) a space, cut to `max`. */
export function plainLine(text: string, max: number): string {
  const flat = text.replace(/\r\n|\r|\n/g, ' ⏎ ').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}… (cut)` : flat;
}

export function cleanPageError(x: unknown): PageErrorWire | null {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  if (typeof r.kind !== 'string' || !(PAGE_ERROR_KINDS as readonly string[]).includes(r.kind)) return null;
  if (typeof r.message !== 'string' || typeof r.route !== 'string' || typeof r.version !== 'string') return null;
  if (r.stack !== undefined && typeof r.stack !== 'string') return null;
  if (r.sessionId !== undefined && typeof r.sessionId !== 'string') return null;
  return {
    kind: r.kind as PageErrorKind,
    message: plainLine(r.message, MAX_MESSAGE),
    route: plainLine(r.route, MAX_ROUTE),
    version: plainLine(r.version, MAX_VERSION),
    ...(typeof r.stack === 'string' && r.stack ? { stack: plainLine(r.stack, MAX_STACK) } : {}),
    ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: plainLine(r.sessionId, MAX_SESSION) } : {}),
  };
}

/** One line for the debug log. */
export function pageErrorLine(r: PageErrorWire): string {
  return (
    `page-error ${r.kind} (v${r.version}, route ${r.route || '#/'}${r.sessionId ? `, terminal ${r.sessionId}` : ''}): ${r.message}` +
    (r.stack ? ` | stack: ${r.stack}` : '')
  );
}

/** Lines a minute the route writes; past it, reports are counted and said with the next line that goes. */
export const PAGE_ERROR_BURST = 20;
const WINDOW_MS = 60_000;

/** At most `burst` reports per minute (a sliding window); the dropped ones counted. Pure (times passed in). */
export class PageErrorLimiter {
  private times: number[] = [];
  private dropped = 0;

  constructor(private readonly burst = PAGE_ERROR_BURST) {}

  /** May one be written at `now`? `dropped`: how many were refused since the last one written (to say so). */
  take(now: number): { ok: true; dropped: number } | { ok: false } {
    this.times = this.times.filter((t) => now - t < WINDOW_MS);
    if (this.times.length >= this.burst) {
      this.dropped++;
      return { ok: false };
    }
    this.times.push(now);
    const dropped = this.dropped;
    this.dropped = 0;
    return { ok: true, dropped };
  }
}
