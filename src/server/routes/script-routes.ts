import type { Hono } from 'hono';
import type { SetupStateWire } from '../../core/api-types.js';
import { logSwallowed } from '../../core/platform/best-effort.js';
import { loadConfig } from '../../core/platform/config.js';
import { findSession } from '../../core/sessions/web-state.js';
import { runSetup, scriptsFor, setupLogTail, setupState, stopSetup, type ScriptRun } from '../../core/worktree/repo-scripts.js';

/** A setup run of the session is running (read as setupState does: one whose process is gone reads failed). */
const running = (id: string): boolean => setupState(id)?.state === 'running';

/**
 * A session's setup script (see repo-scripts.ts):
 *
 *   GET  /api/sessions/:id/setup       is one configured, and the run as recorded (no side effects)
 *   GET  /api/sessions/:id/setup/log   tail of its output, text/plain
 *   POST /api/sessions/:id/setup/run   run every setup script of the session again (not awaited)
 *   POST /api/sessions/:id/setup/stop  the user's Stop: the run ends failed
 *
 * The mutating ones broadcast `setup-changed` when the state changes. A run's end is broadcast by dirigent web's
 * onSetupEnded listener (web-server.ts), whoever started the run: not here, so not twice.
 */
export function wireRun(run: ScriptRun | null): SetupStateWire['run'] {
  if (!run) return null;
  return {
    state: run.state,
    ...(run.pid !== undefined ? { pid: run.pid } : {}),
    startedAt: run.startedAt,
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.interrupted ? { interrupted: true } : {}),
    ...(run.stopped ? { stopped: true } : {}),
    repos: run.repos,
    waiting: !!run.pendingStart,
  };
}

export function mountScriptRoutes(app: Hono, opts: { broadcast: (event: string, data: unknown) => void }): void {
  app.get('/api/sessions/:id/setup', (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const body: SetupStateWire = {
      configured: scriptsFor('setup', session, loadConfig()).length > 0,
      run: wireRun(setupState(id)),
    };
    return c.json(body);
  });

  app.get('/api/sessions/:id/setup/log', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    return c.text(setupLogTail(id) || '(no output yet)');
  });

  app.post('/api/sessions/:id/setup/run', (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const config = loadConfig();
    if (!scriptsFor('setup', session, config).length) return c.json({ error: 'no repo of this session has a setup script' }, 400);
    // A run still running — not a stopped one whose script is exiting (isSettingUp holds the agent then): Run again
    // right after Stop claims a new run, whose script starts once the stopped one has exited.
    if (running(id)) return c.json({ error: 'its setup script is already running' }, 409);
    const done = runSetup(session, config);
    opts.broadcast('setup-changed', { sessionId: id });
    void done.catch((err: unknown) => logSwallowed(`setup run ${id}`, err));
    return c.json({ ok: true, run: wireRun(setupState(id)) });
  });

  app.post('/api/sessions/:id/setup/stop', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const stopped = running(id);
    stopSetup(id);
    opts.broadcast('setup-changed', { sessionId: id });
    return c.json({ ok: true, stopped });
  });
}
