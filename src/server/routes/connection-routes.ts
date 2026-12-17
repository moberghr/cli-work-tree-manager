import type { Hono } from 'hono';
import { connectionsKey, listConnections, type ConnectionDeps } from '../../core/connections/connections.js';
import type { ConnectionsWire } from '../../core/connections/connection-types.js';
import { onAcliState } from '../../core/jira/jira.js';
import { ConnectionLoginError, hasConnectionLogin } from '../../core/pty/connection-login.js';

/**
 * Connections (Settings → Connections, the Issues tab's notice, `dirigent connections`): the outside services
 * Dirigent leans on, each with its state and its fix (core/connections, `.claude/references/work/connections.md`).
 *
 *   GET    /api/connections[?fresh=1]   → ConnectionsWire. Changes nothing (§1.5); `fresh` asks each again now.
 *   POST   /api/connections/:id/login   → { ok, id }: its login terminal in the PTY host. Only for a connection that
 *                                         has one (Jira) and is signed out; 404 no such connection, 409 with why not.
 *   DELETE /api/connections/:id/login   → stop it; the connection is asked again.
 *
 * `connections-changed` is broadcast from here (and from time-routes.ts for Tempo and Outlook & Teams), never from
 * core: when Jira's probe changes state — whoever probed, the Issues tab and the watch included — and when a list
 * differs from the one before.
 */

/** A connection's login terminals (pty-pool.ts `startConnectionLogin` / `stopConnectionLogin`). */
export interface ConnectionLogins {
  /** Start it; its terminal's id. */
  start(connection: string): Promise<string>;
  stop(connection: string): Promise<void>;
}

export function mountConnectionRoutes(
  app: Hono,
  opts: {
    broadcast: (event: string, data: unknown) => void;
    /** The login terminals; absent: none can be opened here (the dev server starts nothing in the real PTY host). */
    logins?: ConnectionLogins;
    /** A test's fakes (Jira's probe, the hosts, Tempo and Outlook as the time routes take them). */
    deps?: ConnectionDeps;
    /** Hear Jira's probe change state (default: jira.ts `onAcliState`). */
    watchJira?: (listener: () => void) => void;
  },
): void {
  const changed = () => opts.broadcast('connections-changed', {});
  (opts.watchJira ?? ((listener) => onAcliState(listener)))(changed);

  let lastKey: string | null = null;
  const list = async (fresh: boolean): Promise<ConnectionsWire> => {
    const wire = await listConnections(opts.deps, { fresh });
    const key = connectionsKey(wire);
    if (lastKey !== null && key !== lastKey) changed();
    lastKey = key;
    return wire;
  };

  app.get('/api/connections', async (c) => c.json<ConnectionsWire>(await list(c.req.query('fresh') === '1')));

  app.post('/api/connections/:id/login', async (c) => {
    const id = c.req.param('id');
    const wire = await list(true);
    const connection = wire.connections.find((x) => x.id === id);
    if (!connection) return c.json({ error: `no connection “${id}”` }, 404);
    if (!hasConnectionLogin(id) || !connection.fix?.login)
      return c.json(
        {
          error:
            connection.state === 'connected'
              ? `${connection.name} is signed in already`
              : `${connection.name} has no sign-in to open here${connection.fix?.command ? `: run \`${connection.fix.command}\`` : ''}`,
        },
        409,
      );
    if (!opts.logins) return c.json({ error: 'sign-in terminals are not available here' }, 409);
    try {
      return c.json({ ok: true, id: await opts.logins.start(id) });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      return c.json({ error }, e instanceof ConnectionLoginError ? 409 : /PTY host/.test(error) ? 409 : 502);
    }
  });

  app.delete('/api/connections/:id/login', async (c) => {
    const id = c.req.param('id');
    if (!hasConnectionLogin(id)) return c.json({ error: `no sign-in for “${id}”` }, 404);
    if (!opts.logins) return c.json({ error: 'sign-in terminals are not available here' }, 409);
    try {
      await opts.logins.stop(id);
    } catch (e) {
      return c.json({ error: e instanceof Error ? e.message : String(e) }, 502);
    }
    // The sign-in may have gone through: asked again now, and the pages told when it did.
    await list(true).catch(() => undefined);
    return c.json({ ok: true });
  });
}
