import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mountConnectionRoutes, type ConnectionLogins } from '../../../src/server/routes/connection-routes.js';
import { resetConnections, type ConnectionDeps } from '../../../src/core/connections/connections.js';
import { ConnectionLoginError } from '../../../src/core/pty/connection-login.js';
import type { ConnectionsWire } from '../../../src/core/connections/connection-types.js';
import type { AcliProbe } from '../../../src/core/jira/acli-state.js';
import type { GitHost } from '../../../src/core/hosts/types.js';
import { refuseReason } from '../../../src/server/local-origin.js';

/** `/api/connections`: the list, and the one thing it starts — Jira's sign-in terminal, on your click. */
const signedOut: AcliProbe = { available: false, state: 'signed-out', siteUrl: '', detail: 'signed out' };
const signedIn: AcliProbe = { available: true, state: 'connected', siteUrl: 'https://example.atlassian.net' };
const forge = {
  id: 'forge',
  name: 'Forge',
  cli: { cmd: 'fg', label: 'fg', checkArgs: ['auth', 'status'], missing: 'Install fg.', failing: 'Run `fg auth login`.' },
} as unknown as GitHost;

let app: Hono;
let events: string[];
let probe: AcliProbe;
let asked: boolean[];
let hostCode: number;
let logins: ConnectionLogins & { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
let jiraChanged: () => void;

const mount = (over: { logins?: ConnectionLogins | null } = {}) => {
  app = new Hono();
  const deps: ConnectionDeps = {
    jira: async (fresh) => {
      asked.push(fresh);
      return { probe, at: 0 };
    },
    hosts: () => [forge],
    run: async () => ({ code: hostCode, stdout: '', stderr: hostCode ? 'bad token\n' : '' }),
    tempo: () => ({ why: 'no Tempo token' }) as never,
    graph: { app: () => ({ why: 'not set up' }) as never, account: () => null, problem: () => null },
  };
  mountConnectionRoutes(app, {
    broadcast: (e) => void events.push(e),
    ...(over.logins === null ? {} : { logins: over.logins ?? logins }),
    deps,
    watchJira: (listener) => {
      jiraChanged = listener;
    },
  });
};
const req = (method: string, url: string) => app.request(url, { method, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  resetConnections();
  events = [];
  asked = [];
  probe = signedOut;
  hostCode = 0;
  logins = { start: vi.fn(async (id: string) => `connection-login:${id}`), stop: vi.fn(async () => undefined) };
  mount();
});

describe('GET /api/connections', () => {
  it('the list; fresh only when asked for', async () => {
    const wire = (await (await req('GET', '/api/connections')).json()) as ConnectionsWire;
    expect(wire.connections.map((c) => [c.id, c.state])).toEqual([
      ['jira', 'signed-out'],
      ['forge', 'connected'],
      ['tempo', 'needs-setup'],
      ['graph', 'needs-setup'],
    ]);
    expect(wire.connections[0].fix).toEqual({ command: 'acli jira auth login --web', login: true });
    await req('GET', '/api/connections?fresh=1');
    expect(asked).toEqual([false, true]);
  });

  it('starts nothing and sends no CORS header: a GET another site can make the browser open changes nothing', async () => {
    const res = await req('GET', '/api/connections?fresh=1');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(logins.start).not.toHaveBeenCalled();
    expect(logins.stop).not.toHaveBeenCalled();
  });

  it('says `connections-changed` when a list differs from the one before, and when Jira’s probe changes state — not otherwise', async () => {
    await req('GET', '/api/connections');
    await req('GET', '/api/connections');
    expect(events).toEqual([]);
    probe = signedIn;
    await req('GET', '/api/connections');
    expect(events).toEqual(['connections-changed']);
    jiraChanged(); // the Issues tab or the watch probed, and it changed
    expect(events).toEqual(['connections-changed', 'connections-changed']);
  });
});

describe('POST /api/connections/:id/login', () => {
  it('Jira, signed out: starts its terminal and answers its id', async () => {
    const res = await req('POST', '/api/connections/jira/login');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, id: 'connection-login:jira' });
    expect(logins.start).toHaveBeenCalledWith('jira');
    expect(asked.at(-1)).toBe(true); // judged on a fresh look, not a kept one
  });

  it('refused, starting nothing: signed in already, a connection with no sign-in here (a git host, Tempo), one that is not there', async () => {
    probe = signedIn;
    const already = await req('POST', '/api/connections/jira/login');
    expect(already.status).toBe(409);
    expect(await already.json()).toEqual({ error: 'Jira is signed in already' });

    hostCode = 1;
    const host = await req('POST', '/api/connections/forge/login');
    expect(host.status).toBe(409);
    expect(await host.json()).toEqual({ error: 'Forge has no sign-in to open here: run `fg auth login`' });
    expect((await req('POST', '/api/connections/tempo/login')).status).toBe(409);
    expect((await req('POST', '/api/connections/nope/login')).status).toBe(404);
    expect((await req('POST', '/api/connections/constructor/login')).status).toBe(404);
    expect(logins.start).not.toHaveBeenCalled();
  });

  it('says why it could not start: acli gone, a PTY host from before sign-in terminals, none available here', async () => {
    logins.start.mockRejectedValueOnce(new ConnectionLoginError('acli is not installed'));
    const gone = await req('POST', '/api/connections/jira/login');
    expect(gone.status).toBe(409);
    expect(await gone.json()).toEqual({ error: 'acli is not installed' });

    logins.start.mockRejectedValueOnce(
      new Error('this PTY host is from before sign-in terminals: restart it (`dirigent pty-host --restart`)'),
    );
    const old = await req('POST', '/api/connections/jira/login');
    expect(old.status).toBe(409);
    expect(((await old.json()) as { error: string }).error).toContain('dirigent pty-host --restart');

    logins.start.mockRejectedValueOnce(new Error('socket hang up'));
    expect((await req('POST', '/api/connections/jira/login')).status).toBe(502);

    mount({ logins: null }); // the dev server: nothing is started in the real host
    const none = await req('POST', '/api/connections/jira/login');
    expect(none.status).toBe(409);
    expect(await none.json()).toEqual({ error: 'sign-in terminals are not available here' });
  });

  it('is a POST behind the local-origin check: another site, or another localhost port, cannot start a sign-in', () => {
    const from = (origin: string, site: string) =>
      refuseReason(
        { method: 'POST', host: '127.0.0.1:4000', origin, secFetchSite: site, secFetchMode: 'cors', secFetchDest: 'empty' } as never,
        4000,
      );
    expect(from('https://evil.example', 'cross-site')).toBeTruthy();
    expect(from('http://127.0.0.1:5173', 'same-site')).toBeTruthy();
  });
});

describe('DELETE /api/connections/:id/login', () => {
  it('stops it and looks again, telling the pages when the sign-in went through', async () => {
    await req('GET', '/api/connections');
    probe = signedIn;
    const res = await req('DELETE', '/api/connections/jira/login');
    expect(res.status).toBe(200);
    expect(logins.stop).toHaveBeenCalledWith('jira');
    expect(asked.at(-1)).toBe(true);
    expect(events).toEqual(['connections-changed']);
  });

  it('only for a connection that has one', async () => {
    expect((await req('DELETE', '/api/connections/forge/login')).status).toBe(404);
    expect(logins.stop).not.toHaveBeenCalled();
  });
});
