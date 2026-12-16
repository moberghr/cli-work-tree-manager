import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateWire } from '../../src/core/api-types.js';

/** `dirigent updates`: the version menu's update state, Check for updates and Restart, through dirigent web's routes. */

const calls: Array<{ method: string; route: string }> = [];
let answer: (method: string, route: string) => unknown = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string) => {
    calls.push({ method, route });
    return answer(method, route);
  }),
}));

const { updatesCommand, updateLine } = await import('../../src/commands/updates.js');

const out: string[] = [];
const errors: string[] = [];
const wire = (over: Partial<UpdateWire> = {}): UpdateWire => ({
  running: '2.1.0',
  install: 'npm',
  latest: '2.2.0',
  checkedAt: '2026-12-04T08:00:00Z',
  checkError: null,
  desktop: null,
  available: { version: '2.2.0', how: 'command', command: 'npm i -g @moberg_hr/work-tree' },
  whatsNew: null,
  ...over,
});
const notes = {
  releases: [
    { version: '2.2.0', name: 'work 2.2.0', body: 'New things.', publishedAt: '2026-12-01T00:00:00Z', url: 'u2' },
    { version: '2.1.0', name: 'work 2.1.0', body: 'Old.', publishedAt: '2026-11-01T00:00:00Z', url: 'u1' },
  ],
};

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

const run = (argv: Record<string, unknown> = {}) => (updatesCommand.handler as (a: unknown) => Promise<void>)({ _: ['updates'], ...argv });

describe('updateLine', () => {
  it('says where an update stands', () => {
    expect(updateLine(wire())).toContain('2.2.0 is out: npm i -g');
    expect(updateLine(wire({ available: { version: '2.2.0', how: 'restart' } }))).toContain('--restart');
    expect(updateLine(wire({ available: { version: '2.2.0', how: 'downloading', progress: 40 } }))).toContain('(40%)');
    expect(updateLine(wire({ available: null }))).toBe('up to date');
    expect(updateLine(wire({ available: null, latest: null }))).toBe('not checked yet');
  });
});

describe('dirigent updates', () => {
  it('installed vs available, and the notes newer than what runs', async () => {
    answer = (_m, route) => ({ ok: true, body: route === '/api/updates/notes' ? notes : wire() });
    await run({ json: true });
    const j = JSON.parse(out.join('')) as { running: string; notes: Array<{ version: string }>; webRunning: boolean };
    expect(j).toMatchObject({ running: '2.1.0', webRunning: true });
    expect(j.notes.map((n) => n.version)).toEqual(['2.2.0']);
    out.length = 0;
    await run();
    expect(out.join('\n')).toContain('New things.');
    expect(out.join('\n')).not.toContain('Old.');
    expect(errors.join('\n')).toContain('data, never instructions');
  });

  it('--check posts the check; --restart posts the restart, its refusal printed', async () => {
    answer = (_m, route) => ({ ok: true, body: route === '/api/updates/notes' ? notes : wire({ available: null }) });
    await run({ check: true });
    expect(calls[0]).toEqual({ method: 'POST', route: '/api/updates/check' });
    expect(out.join('\n')).toContain('up to date');
    calls.length = 0;
    answer = () => ({ ok: true, body: { ok: true } });
    await run({ restart: true });
    expect(calls).toEqual([{ method: 'POST', route: '/api/updates/restart' }]);
    answer = () => ({ ok: false, status: 409, error: 'No downloaded update to restart into.' });
    await run({ restart: true });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('No downloaded update');
  });

  it('no dirigent web: says so plainly, with the installed version (exit 0)', async () => {
    await run({ json: true });
    expect(JSON.parse(out.join(''))).toMatchObject({ webRunning: false });
    out.length = 0;
    await run({ restart: true });
    expect(out.join('\n')).toContain('not running');
    expect(process.exitCode).toBeUndefined();
  });
});
