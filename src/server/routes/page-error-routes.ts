import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cleanPageError, PAGE_ERROR_MAX_BYTES, PageErrorLimiter, pageErrorLine } from '../../core/platform/page-errors.js';

/**
 * `POST /api/page-errors`: what went wrong in the dashboard page (core/platform/page-errors.ts) into the debug log — a
 * render error its error boundary caught, an uncaught error or rejection, a terminal's WebGL context lost or got back.
 * A POST (it writes), behind `refuseReason` like every route (§1.5): another site's page can't write to your log. The
 * body is capped before it is read, each report read strictly, at most `PAGE_ERROR_BURST` lines a minute.
 */
export function mountPageErrorRoutes(app: Hono, opts: { log: (line: string) => void; now?: () => number }): void {
  const limiter = new PageErrorLimiter();
  const now = opts.now ?? Date.now;
  app.post(
    '/api/page-errors',
    bodyLimit({ maxSize: PAGE_ERROR_MAX_BYTES, onError: (c) => c.json({ error: 'too large' }, 413) }),
    async (c) => {
      const report = cleanPageError(await c.req.json().catch(() => null));
      if (!report) return c.json({ error: 'not a page-error report' }, 400);
      const take = limiter.take(now());
      if (!take.ok) return c.json({ error: 'too many page errors: some are not written' }, 429);
      if (take.dropped) opts.log(`page-error: ${take.dropped} more report${take.dropped === 1 ? '' : 's'} not written (too many a minute)`);
      opts.log(pageErrorLine(report));
      return c.body(null, 204);
    },
  );
}
