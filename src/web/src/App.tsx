import { useEffect, useState } from 'react';
import { fetchContext, type AppContext } from './api/client.js';
import { DashboardApp } from './apps/DashboardApp.js';
import { ReviewApp } from './apps/ReviewApp.js';
import { FileApp } from './apps/FileApp.js';
import { SessionReviewApp } from './apps/SessionReviewApp.js';
import { parseSessionReviewPage } from './state/session-review-page.js';
import { DiffModeProvider } from './state/DiffModeProvider.js';
import { ThemeProvider } from './state/ThemeProvider.js';
import { AskHost } from './components/AskHost.js';

/**
 * Top-level router. Its modes:
 *
 *   /diff/<hash>     — read-only diff view of a scope registered by `wd`.
 *                       Same SPA, same ReviewApp, just routed through
 *                       `/api/scopes/<hash>/...` instead of `/api/diff`.
 *   /review/<hash>   — same but with the comment composer enabled
 *                       (mounts ReviewProvider against the scope's
 *                       comment endpoints).
 *   /session-review/<id> — a session's own review (its Review tab) on a
 *                       page of its own, for a browser window beside the app.
 *   /                — falls back to `/api/context`. Dashboard or
 *                       standalone review depending on which server
 *                       is responding.
 *
 * Path-based routing is browser-bookmarkable; the server-side SPA
 * fallback in `spa-handler.ts` serves index.html for any non-/api path,
 * so deep links work directly.
 */
/** Wraps the router in the cross-cutting providers every view shares.
 *  ThemeProvider gives the theme menu its controls over the page's
 *  appearance store (state/appearance.ts); DiffModeProvider supplies
 *  the split/unified preference to the whole tree. AskHost shows every
 *  "are you sure?" (state/ask.ts) — never window.confirm. */
export function App() {
  return (
    <ThemeProvider>
      <DiffModeProvider>
        <AppRoutes />
        <AskHost />
      </DiffModeProvider>
    </ThemeProvider>
  );
}

function AppRoutes() {
  const [context, setContext] = useState<AppContext | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Parse the URL path once. /diff/abc123 and /review/abc123 take
  // precedence over the server-reported mode — same SPA serves both.
  // /file[/<hash>] is the standalone whole-file view (its own self-loading
  // component, no context needed).
  const urlFile = parseFileFromPath(window.location.pathname);
  const urlSessionReview = parseSessionReviewPage(window.location.pathname);
  const urlScope = urlFile ? null : parseScopeFromPath(window.location.pathname);

  useEffect(() => {
    // The file view loads its own content from the query string — skip the
    // context round-trip entirely.
    if (urlFile || urlSessionReview) return;
    // Scope URLs short-circuit the context fetch — we synthesize a
    // ReviewContext below. Avoids an extra round-trip and means
    // /diff/<hash> still works if /api/context is misbehaving.
    if (urlScope) {
      setContext({
        mode: 'review',
        scopeLabel: urlScope.hash,
        repos: [],
        readOnly: urlScope.kind === 'diff',
      });
      return;
    }
    let cancelled = false;
    fetchContext().then(
      (ctx) => {
        if (!cancelled) setContext(ctx);
      },
      (err: Error) => {
        if (!cancelled) setError(err.message);
      },
    );
    return () => {
      cancelled = true;
    };
    // Once, at load: the URL it reads is the one the page was opened at.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (urlFile) {
    return <FileApp hash={urlFile.hash} />;
  }
  if (urlSessionReview) {
    return <SessionReviewApp sessionId={urlSessionReview} />;
  }
  if (error) {
    return <div className="wd-web-error">{error}</div>;
  }
  if (!context) {
    return <div className="wd-web-empty">Connecting…</div>;
  }
  if (urlScope) {
    return <ReviewApp context={context as never} scopeHash={urlScope.hash} />;
  }
  if (context.mode === 'review') {
    return <ReviewApp context={context} />;
  }
  return <DashboardApp dev={context.dev === true} demo={context.demo === true} tour={context.tour} />;
}

/** Detect `/diff/<hash>` or `/review/<hash>`. Returns `null` for any
 *  other path. */
function parseScopeFromPath(pathname: string): { kind: 'diff' | 'review'; hash: string } | null {
  const m = pathname.match(/^\/(diff|review)\/([a-zA-Z0-9_-]+)\/?$/);
  if (!m) return null;
  return { kind: m[1] as 'diff' | 'review', hash: m[2] };
}

/** Detect `/file/<hash>` (scope-mounted) or `/file` (standalone). The
 *  repo/path live in the query string, parsed by FileApp itself. */
function parseFileFromPath(pathname: string): { hash?: string } | null {
  const m = pathname.match(/^\/file(?:\/([a-zA-Z0-9_-]+))?\/?$/);
  if (!m) return null;
  return { hash: m[1] };
}
