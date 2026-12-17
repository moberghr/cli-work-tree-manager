import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionsWire } from '../../src/core/connections/connection-types.js';

// dirigent web, answering as told (or not running); and the in-process list for when it isn't.
const web = vi.hoisted(() => ({
  asked: [] as string[],
  answer: { ok: false, status: 0, error: 'dirigent web is not running' } as unknown,
  local: [] as Array<{ fresh?: boolean }>,
}));
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<object>()),
  callWorkWeb: async (_method: string, url: string) => {
    web.asked.push(url);
    return web.answer;
  },
}));
vi.mock('../../src/core/connections/connections.js', async (orig) => ({
  ...(await orig<object>()),
  listConnections: async (_deps: unknown, opts: { fresh?: boolean }) => {
    web.local.push(opts);
    return WIRE;
  },
}));

const { connectionsCommand } = await import('../../src/commands/connections.js');

/** `dirigent connections`: Settings → Connections from a terminal. It only reads. */
const WIRE: ConnectionsWire = {
  connections: [
    {
      id: 'jira',
      name: 'Jira',
      usedFor: 'Your issues.',
      state: 'signed-out',
      detail: 'signed out',
      fix: { command: 'acli jira auth login --web', login: true },
      checkedAt: '2026-12-17T10:00:00.000Z',
    },
    {
      id: 'github',
      name: 'GitHub',
      usedFor: 'Pull requests.',
      state: 'connected',
      account: 'me',
      checkedAt: '2026-12-17T10:00:00.000Z',
    },
  ],
};

let out: string;
let err: string;
const run = async (argv: Record<string, unknown> = {}) => {
  out = '';
  err = '';
  await (connectionsCommand.handler as (a: unknown) => Promise<void>)({ _: [], ...argv });
  return out;
};
beforeEach(() => {
  web.asked = [];
  web.local = [];
  web.answer = { ok: false, status: 0, error: 'dirigent web is not running' };
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void (out += a.join(' ') + '\n'));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void (err += a.join(' ') + '\n'));
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

describe('dirigent connections', () => {
  it('asks a running dirigent web first, so it is the list Settings shows', async () => {
    web.answer = { ok: true, body: WIRE };
    const text = await run();
    expect(web.asked).toEqual(['/api/connections']);
    expect(web.local).toEqual([]);
    expect(text).toContain('Jira: signed out');
    expect(text).toContain('run: acli jira auth login --web');
    expect(text).toContain('GitHub: connected');
    expect(text).not.toContain('not running');
    await run({ fresh: true });
    expect(web.asked.at(-1)).toBe('/api/connections?fresh=1');
  });

  it('with none running: checks here, and says it is this shell’s view', async () => {
    const text = await run({ fresh: true });
    expect(web.local).toEqual([{ fresh: true }]);
    expect(text).toContain('checked as this shell sees it');
    const json = JSON.parse(await run({ json: true })) as ConnectionsWire;
    expect(json.from).toBe('shell');
    expect(json.connections.map((c) => c.id)).toEqual(['jira', 'github']);
  });

  it('--json from dirigent web is its answer as it is', async () => {
    web.answer = { ok: true, body: WIRE };
    expect(JSON.parse(await run({ json: true }))).toEqual(WIRE);
  });

  it('a dirigent web from before this list (404) is treated as none: checked here', async () => {
    web.answer = { ok: false, status: 404, error: 'not found' };
    expect(await run()).toContain('checked as this shell sees it');
    expect(web.local).toHaveLength(1);
    expect(process.exitCode).toBeUndefined();
  });

  it('dirigent web answering with an error is said, not papered over with a local check', async () => {
    web.answer = { ok: false, status: 500, error: 'dirigent web answered 500' };
    await run();
    expect(err).toContain('dirigent web answered 500');
    expect(process.exitCode).toBe(1);
    expect(web.local).toEqual([]);
  });
});
