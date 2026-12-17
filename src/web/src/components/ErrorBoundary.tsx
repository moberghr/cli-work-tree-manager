import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '../ui/index.js';
import { describeThrown, reportPageError } from '../state/page-errors.js';

interface Props {
  children?: ReactNode;
  /** Where a caught error goes (the debug log, page-errors.ts); a test passes its own. */
  report?: typeof reportPageError;
  /** What Reload does (a test passes its own). */
  reload?: () => void;
}

interface State {
  error: { message: string; stack?: string; componentStack?: string } | null;
}

/**
 * The page's top-level error boundary. Without it, an error while rendering unmounted the whole page: the window showed
 * only its background (in the desktop app, a black window) and nothing said why — the app had to be restarted. Now what
 * failed is said, as text (React escapes it, never HTML), with a Reload button, and sent to the debug log.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: describeThrown(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    const d = describeThrown(error);
    const componentStack = info.componentStack ?? undefined;
    this.setState({ error: { ...d, ...(componentStack ? { componentStack } : {}) } });
    const stack = [d.stack, componentStack ? `component stack:${componentStack}` : ''].filter(Boolean).join('\n');
    (this.props.report ?? reportPageError)({ kind: 'render', message: d.message, ...(stack ? { stack } : {}) });
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const reload = this.props.reload ?? (() => window.location.reload());
    return (
      <div className="wd-page-crash" role="alert">
        <h1>This page stopped working</h1>
        <p>
          Something failed while it was drawn. Your sessions and their terminals are not affected: they run in Dirigent, not in this page.
          Reload brings the page back. What failed is written to <code>debug.log</code> in Dirigent&apos;s folder (<code>~/.dirigent</code>,
          or <code>~/.work</code> if you had work).
        </p>
        <pre className="wd-page-crash-message">{error.message}</pre>
        {(error.stack || error.componentStack) && (
          <details>
            <summary>Details</summary>
            <pre className="wd-page-crash-stack">{[error.stack, error.componentStack].filter(Boolean).join('\n\ncomponent stack:')}</pre>
          </details>
        )}
        <Button variant="primary" onClick={reload}>
          Reload
        </Button>
      </div>
    );
  }
}
