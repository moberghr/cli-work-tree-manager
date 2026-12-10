import { useCallback, useEffect, useState } from 'react';
import type { SetupStateWire } from '../../../../core/api-types.js';
import { fetchSetupState, setupAction } from '../../api/panes.js';
import { useSse } from '../../api/events.js';

/** How often the elapsed time and the state are re-read while a run is open on the page. */
const POLL_MS = 5_000;

/** The session's setup run as its header knows it, and Stop / Run again. */
export interface SetupHandle {
  sessionId: string;
  state: SetupStateWire | null;
  busy: 'run' | 'stop' | null;
  error: string | null;
  /** The last read of the state failed while one was shown before: what shows may be out of date. */
  stale?: boolean;
  act: (a: 'run' | 'stop') => void;
}

type Run = NonNullable<SetupStateWire['run']>;

/** One failing repo, said short: its exit code, or why it has none. */
export function repoFailure(r: Run['repos'][number], run: Pick<Run, 'interrupted' | 'stopped'>): string | null {
  if (r.timedOut) return `${r.alias}: timed out`;
  if (r.exitCode === 0) return null;
  if (r.exitCode === null) return `${r.alias}: ${run.interrupted ? 'interrupted' : run.stopped ? 'stopped' : 'did not finish'}`;
  return `${r.alias}: exit ${r.exitCode}`;
}

/** What a failed run says: the repos that failed, or (none recorded) why it ended. */
export function failureText(run: Run): string {
  const bad = run.repos.map((r) => repoFailure(r, run)).filter((t): t is string => t !== null);
  if (bad.length) return bad.join(', ');
  return run.interrupted ? 'interrupted' : run.stopped ? 'stopped' : 'failed';
}

/** "2m 5s" for a run that has gone on this long. */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** The setup run of a session's repos: its state, kept fresh by `setup-changed`, and Stop / Run again. */
export function useSetupState(sessionId: string): SetupHandle {
  const [state, setState] = useState<SetupStateWire | null>(null);
  const [busy, setBusy] = useState<'run' | 'stop' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(() => {
    fetchSetupState(sessionId).then(
      (s) => {
        setLoadFailed(false);
        setState((prev) => (prev && JSON.stringify(prev) === JSON.stringify(s) ? prev : s));
      },
      () => setLoadFailed(true),
    );
  }, [sessionId]);
  useEffect(() => {
    setState(null);
    setError(null);
    setLoadFailed(false);
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useSse('/events', {
    events: {
      'setup-changed': (d) => {
        if ((d as { sessionId?: string } | null)?.sessionId === sessionId) load();
      },
    },
  });

  const act = useCallback(
    (a: 'run' | 'stop') => {
      setBusy(a);
      setError(null);
      setupAction(sessionId, a)
        .catch((err: Error) => setError(err.message))
        .finally(() => {
          setBusy(null);
          load();
        });
    },
    [sessionId, load],
  );
  return { sessionId, state, busy, error, stale: loadFailed && state !== null, act };
}

/**
 * The setup script's run in the session's status line: running (with how long, and Stop), done, or failed
 * (naming the repo that failed), each with its log, and Run again once it is not running. Nothing when no repo
 * of the session has a setup script and none ran. Built from the dev chip's pieces.
 */
export function SetupChip({ setup, now = Date.now() }: { setup: SetupHandle; now?: number }) {
  const { sessionId, state, busy, error, stale, act } = setup;
  if (!state) return null;
  const run = state.run;
  if (!state.configured && !run && !error) return null;
  const running = run?.state === 'running';
  const logHref = `/api/sessions/${encodeURIComponent(sessionId)}/setup/log`;
  const failed = run?.state === 'failed';
  return (
    <span
      className="wd-dev-chip"
      data-setup={run?.state ?? 'none'}
      data-stale={stale ? 'true' : undefined}
      title={stale ? 'state unavailable' : undefined}
    >
      {running && (
        <span className="wd-dev-port" title="The agent starts when the setup script ends">
          <span className="wd-dev-dot" aria-hidden="true">
            ○
          </span>{' '}
          Setting up · {elapsedText(now - Date.parse(run.startedAt))}
        </span>
      )}
      {run?.state === 'done' && <span className="wd-dev-port">Set up</span>}
      {failed && (
        <span className="wd-dev-port" title={`Setup failed: ${failureText(run)}. See the log.`}>
          Setup failed · {failureText(run)}
        </span>
      )}
      {run && (
        <a className="wd-dev-log" href={logHref} target="_blank" rel="noopener noreferrer">
          Log
        </a>
      )}
      {running ? (
        <button type="button" className="wd-dev-btn" disabled={busy !== null} onClick={() => act('stop')} title="Stop the setup script">
          {busy === 'stop' ? 'Stopping…' : '■ Stop'}
        </button>
      ) : (
        state.configured && (
          <button
            type="button"
            className="wd-dev-btn"
            disabled={busy !== null}
            onClick={() => act('run')}
            title="Run the setup scripts again"
          >
            {busy === 'run' ? 'Starting…' : 'Run again'}
          </button>
        )
      )}
      {error && (
        <span className="wd-dev-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
