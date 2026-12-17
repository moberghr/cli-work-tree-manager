import { beforeEach, describe, expect, it } from 'vitest';
import {
  CONNECTION_FRESH_MS,
  HOST_ASK_MS,
  connectionsKey,
  graphConnection,
  hostConnection,
  jiraConnection,
  listConnections,
  resetConnections,
  tempoConnection,
  type ConnectionDeps,
} from '../../../src/core/connections/connections.js';
import { CONNECTION_STATES, isUp, oneLine, stateLabel } from '../../../src/core/connections/connection-types.js';
import { RUN_TIMED_OUT, type CommandRunner, type RunResult } from '../../../src/core/platform/command-runner.js';
import type { GitHost } from '../../../src/core/hosts/types.js';
import type { AcliProbe } from '../../../src/core/jira/acli-state.js';

/** Settings → Connections: each outside service as one card, behind one contract. */
const NOW = Date.parse('2026-12-17T10:00:00Z');
const host = (over: Partial<GitHost['cli']> = {}): GitHost =>
  ({
    id: 'forge',
    name: 'Forge',
    cli: {
      cmd: 'fg',
      label: 'fg',
      checkArgs: ['auth', 'status'],
      missing: 'fg is not installed. Install it (`brew install fg`).',
      failing: 'fg is not signed in. Run `fg auth login`.',
      ...over,
    },
  }) as unknown as GitHost;
const asked: Array<number | undefined> = [];
const answers = (by: Record<string, Partial<RunResult>>): { run: CommandRunner; calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    run: async (cmd, args, _cwd, _env, opts) => {
      asked.push(opts?.timeoutMs);
      calls.push([cmd, ...args].join(' '));
      return { code: 0, stdout: '', stderr: '', ...(by[args.join(' ')] ?? {}) };
    },
  };
};
const signedIn: AcliProbe = { available: true, state: 'connected', siteUrl: 'https://example.atlassian.net', account: 'me@example.com' };
const signedOut: AcliProbe = { available: false, state: 'signed-out', siteUrl: '', detail: 'signed out' };
const deps = (over: Partial<ConnectionDeps> = {}): ConnectionDeps => ({
  jira: async () => ({ probe: signedIn, at: NOW }),
  hosts: () => [],
  run: answers({}).run,
  tempo: () => ({ why: 'no Tempo token' }) as never,
  graph: { app: () => ({ why: 'not set up' }) as never, account: () => null, problem: () => null },
  now: () => NOW,
  ...over,
});

beforeEach(resetConnections);

describe('the words', () => {
  it('every state has a label; connected and set-up are up', () => {
    for (const s of CONNECTION_STATES) expect(stateLabel(s)).toBeTruthy();
    expect(CONNECTION_STATES.filter(isUp)).toEqual(['connected', 'set-up']);
  });
  it("a tool's text is one plain line: no control characters, cut", () => {
    const line = oneLine('\x1b[31mbad\x1b[0m\nsecond');
    expect(line).not.toContain('\x1b');
    expect(line).not.toContain('\n');
    expect(oneLine('x'.repeat(500)).length).toBeLessThanOrEqual(200);
  });
});

describe('Jira', () => {
  it('signed in: who and where; signed out: the command, and a sign-in terminal', () => {
    expect(jiraConnection(signedIn, NOW)).toMatchObject({
      id: 'jira',
      state: 'connected',
      account: 'me@example.com',
      site: 'example.atlassian.net',
      checkedAt: '2026-12-17T10:00:00.000Z',
    });
    expect(jiraConnection(signedIn, NOW).fix).toBeUndefined();
    expect(jiraConnection(signedOut, NOW)).toMatchObject({
      state: 'signed-out',
      fix: { command: 'acli jira auth login --web', login: true },
    });
  });
});

describe('a git host', () => {
  it('connected when its check passes; what it needs beyond itself is asked first', async () => {
    const a = answers({});
    const h = host({ requires: [{ args: ['extension', 'show'], failing: 'The extension is missing. Run `fg extension add x`.' }] });
    expect(await hostConnection(h, a.run, NOW)).toMatchObject({ id: 'forge', name: 'Forge', state: 'connected' });
    expect(a.calls).toEqual(['fg extension show', 'fg auth status']);
    const missing = answers({ 'extension show': { code: 1 } });
    expect(await hostConnection(h, missing.run, NOW)).toMatchObject({
      state: 'needs-setup',
      fix: { command: 'fg extension add x' },
    });
    expect(missing.calls).toEqual(['fg extension show']);
  });

  it("not installed, not answering, and failing — never 'signed out', never a sign-in terminal: a failed check can mean other things", async () => {
    expect(await hostConnection(host(), answers({ 'auth status': { code: 127 } }).run, NOW)).toMatchObject({
      state: 'not-installed',
      fix: { command: 'brew install fg' },
    });
    const thrown: CommandRunner = async () => {
      throw new Error('spawn fg ENOENT');
    };
    expect((await hostConnection(host(), thrown, NOW)).state).toBe('not-installed');
    // The deadline is handed to the runner, which ends the command at it: nothing is left running behind the answer.
    asked.length = 0;
    expect((await hostConnection(host(), answers({ 'auth status': { code: RUN_TIMED_OUT } }).run, NOW)).state).toBe('unreachable');
    expect(asked).toEqual([HOST_ASK_MS]);
    const failing = await hostConnection(
      host(),
      answers({ 'auth status': { code: 1, stderr: 'token for other.host is invalid\n' } }).run,
      NOW,
    );
    expect(failing.state).toBe('failed');
    expect(failing.detail).toBe('token for other.host is invalid — fg is not signed in. Run `fg auth login`.');
    expect(failing.fix).toEqual({ command: 'fg auth login' });
    expect(failing.fix).not.toHaveProperty('login');
  });
});

describe('Tempo and Outlook & Teams', () => {
  it('Tempo with a token is set up, never "connected": nothing checks the token until you post', () => {
    expect(tempoConnection({ why: 'no Tempo token' } as never, NOW)).toMatchObject({
      state: 'needs-setup',
      detail: 'no Tempo token',
      fix: { link: { href: '#/time' } },
    });
    const up = tempoConnection({ token: 'SECRET', accountId: 'acc-1', fromApp: true } as never, NOW);
    expect(up).toMatchObject({ state: 'set-up', account: 'acc-1' });
    expect(JSON.stringify(up)).not.toContain('SECRET');
  });

  it('Outlook & Teams: not set up, signed out, a problem, connected', () => {
    const g = (app: unknown, account: string | null, problem: string | null) =>
      graphConnection({ app: () => app as never, account: () => account, problem: () => problem }, NOW);
    expect(g({ why: 'no app registered' }, null, null)).toMatchObject({ state: 'needs-setup', detail: 'no app registered' });
    expect(g({}, null, null).state).toBe('signed-out');
    expect(g({}, 'me@example.com', 'the sign-in expired')).toMatchObject({ state: 'failed', detail: 'the sign-in expired' });
    expect(g({}, 'me@example.com', null)).toMatchObject({ state: 'connected', account: 'me@example.com' });
  });
});

describe('listConnections', () => {
  it('Jira, the hosts in use, Tempo, Outlook & Teams — in that order; no host card without a repo on it', async () => {
    const none = await listConnections(deps());
    expect(none.connections.map((c) => c.id)).toEqual(['jira', 'tempo', 'graph']);
    const one = await listConnections(deps({ hosts: () => [host()] }));
    expect(one.connections.map((c) => c.id)).toEqual(['jira', 'forge', 'tempo', 'graph']);
  });

  it("one that throws is its own card's failure, never the list's", async () => {
    const r = await listConnections(
      deps({
        jira: async () => {
          throw new Error('boom');
        },
        tempo: () => {
          throw new Error('bad config');
        },
      }),
    );
    expect(r.connections.find((c) => c.id === 'jira')).toMatchObject({ state: 'failed', detail: 'boom' });
    expect(r.connections.find((c) => c.id === 'tempo')).toMatchObject({ state: 'failed', detail: 'bad config' });
    expect(r.connections.find((c) => c.id === 'graph')?.state).toBe('needs-setup');
  });

  it("a host's answer is kept a short while; fresh, or older than that, asks again", async () => {
    const a = answers({});
    let now = NOW;
    const d = deps({ hosts: () => [host()], run: a.run, now: () => now });
    await listConnections(d);
    await listConnections(d);
    expect(a.calls).toHaveLength(1);
    await listConnections(d, { fresh: true });
    expect(a.calls).toHaveLength(2);
    now += CONNECTION_FRESH_MS + 1;
    await listConnections(d);
    expect(a.calls).toHaveLength(3);
  });

  it('Jira is asked for a new probe only when fresh', async () => {
    const asked: boolean[] = [];
    const d = deps({
      jira: async (fresh) => {
        asked.push(fresh);
        return { probe: signedOut, at: NOW };
      },
    });
    await listConnections(d);
    await listConnections(d, { fresh: true });
    expect(asked).toEqual([false, true]);
  });

  it('the key differs when a state does, not when only the time of asking does', async () => {
    const a = await listConnections(deps());
    const later = await listConnections(deps({ now: () => NOW + 60_000 }));
    const out = await listConnections(deps({ jira: async () => ({ probe: signedOut, at: NOW }) }));
    expect(connectionsKey(a)).toBe(connectionsKey(later));
    expect(connectionsKey(a)).not.toBe(connectionsKey(out));
  });
});
