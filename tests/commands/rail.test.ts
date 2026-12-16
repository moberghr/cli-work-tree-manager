import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `dirigent rail`, `dirigent order`, `dirigent section --add|--rename|--remove|--move`: the rail, through dirigent web's routes when it runs. */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string, body: unknown) => unknown = () => ({
  ok: false,
  status: 0,
  error: 'dirigent web is not running',
});
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route, body);
  }),
}));

const { saveConfig } = await import('../../src/core/platform/config.js');
const { upsertSession } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { readRailLayout, placeSession } = await import('../../src/core/rail/rail-store.js');
const { readSessionOrder } = await import('../../src/core/rail/session-order-store.js');
const { railCommand } = await import('../../src/commands/rail.js');
const { orderCommand, otherSession } = await import('../../src/commands/order.js');
const { sectionCommand } = await import('../../src/commands/section.js');
const { pinCommand } = await import('../../src/commands/pin.js');
const { colorCommand } = await import('../../src/commands/color.js');

let home: string;
const out: string[] = [];
const errors: string[] = [];
const A = sessionIdFor({ target: 'api', branch: 'feat/a' });
const B = sessionIdFor({ target: 'api', branch: 'feat/b' });
const C = sessionIdFor({ target: 'web', branch: 'feat/c' });

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-cmd-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [] });
  for (const [t, b] of [
    ['api', 'feat/a'],
    ['api', 'feat/b'],
    ['web', 'feat/c'],
  ])
    await upsertSession(t, false, b, [path.join(home, 'wt', t, b)]);
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const h = (cmd: { handler: unknown }, argv: Record<string, unknown> = {}) =>
  (cmd.handler as (a: unknown) => Promise<void>)({ _: [], ...argv });

describe('dirigent rail', () => {
  it('the view, sections and sessions in the Mine groups; --json', async () => {
    placeSession(B, { pinned: true, color: 'green' });
    await h(railCommand, { json: true });
    const j = JSON.parse(out.join('')) as { view: string; groups: Array<{ key: string; sessionIds: string[] }> };
    expect(j.view).toBe('mine');
    expect(j.groups[0]).toEqual({ key: 'pinned', title: 'Pinned', sessionIds: [B] });
    expect(j.groups[1].sessionIds.sort()).toEqual([A, C].sort());
    out.length = 0;
    await h(railCommand);
    expect(out.join('\n')).toContain('api · feat/b  green');
  });

  it('--view picks the view a window opens in: the route when dirigent web runs, else state.db', async () => {
    await h(railCommand, { view: 'project' });
    expect(calls[0]).toMatchObject({ method: 'PUT', route: '/api/rail/view', body: { view: 'project' } });
    expect(readRailLayout().view).toBe('project');
    answer = () => ({ ok: true, body: { sections: [], places: {}, view: 'state' } });
    await h(railCommand, { view: 'state' });
    expect(readRailLayout().view).toBe('project'); // the route did it, not us
  });
});

describe('dirigent order', () => {
  it('moves a session as a drag does', async () => {
    await h(orderCommand, { target: 'web', branch: 'feat/c', top: true });
    expect(readSessionOrder()[0]).toBe(C);
    await h(orderCommand, { target: 'web', branch: 'feat/c', after: 'api:feat/b' });
    const o = readSessionOrder();
    expect(o.indexOf(C)).toBe(o.indexOf(B) + 1);
    expect(calls.at(-1)).toMatchObject({ method: 'PUT', route: '/api/session-order' });
  });
  it('refuses another session that is not there, or no move', async () => {
    await h(orderCommand, { target: 'web', branch: 'feat/c', before: 'api:nope' });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('No live session api · nope');
    process.exitCode = undefined;
    await h(orderCommand, { target: 'web', branch: 'feat/c' });
    expect(process.exitCode).toBe(1);
  });
  it('otherSession reads alias:branch', () => {
    expect(otherSession('api:feat/a', [{ id: A, target: 'api', branch: 'feat/a' }])).toBe(A);
    expect(otherSession('api', [])).toEqual({ error: 'expected <alias>:<branch>, got api' });
  });
});

describe('dirigent section: the sections themselves', () => {
  it('add, rename, move, remove (its sessions back with the rest)', async () => {
    await h(sectionCommand, { add: 'Today' });
    await h(sectionCommand, { add: 'Later' });
    expect(readRailLayout().sections.map((s) => s.name)).toEqual(['Today', 'Later']);
    expect(calls[0]).toMatchObject({ method: 'POST', route: '/api/rail/sections', body: { op: 'add', name: 'Today' } });
    await h(sectionCommand, { add: 'today' });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await h(sectionCommand, { rename: 'later', as: 'This week' });
    await h(sectionCommand, { move: 'This week', up: true });
    expect(readRailLayout().sections.map((s) => s.name)).toEqual(['This week', 'Today']);
    const today = readRailLayout().sections.find((s) => s.name === 'Today')!;
    placeSession(A, { section: today.id });
    await h(sectionCommand, { remove: 'Today' });
    expect(readRailLayout().sections.map((s) => s.name)).toEqual(['This week']);
    await h(sectionCommand, { remove: 'Nope' });
    expect(process.exitCode).toBe(1);
  });
  it('a refusal from dirigent web is printed, nothing done here', async () => {
    answer = () => ({ ok: false, status: 409, error: 'at most 30 sections' });
    await h(sectionCommand, { add: 'X' });
    expect(errors.join('\n')).toContain('at most 30 sections');
    expect(readRailLayout().sections).toEqual([]);
  });
});

describe('dirigent pin, color and section --to: through dirigent web when it runs, so open windows show it at once', () => {
  const a = { target: 'api', branch: 'feat/a' };

  it('dirigent web running: each is its route (PUT /api/sessions/:id/rail), nothing written here', async () => {
    answer = () => ({ ok: true, status: 200, body: { sections: [{ id: 's1', name: 'Today' }], places: {} } });
    await h(pinCommand, a);
    await h(colorCommand, { ...a, set: 'green' });
    await h(sectionCommand, { ...a, none: true });
    expect(calls.map((c) => [c.method, c.route, c.body])).toEqual([
      ['PUT', `/api/sessions/${A}/rail`, { pinned: true }],
      ['PUT', `/api/sessions/${A}/rail`, { color: 'green' }],
      ['PUT', `/api/sessions/${A}/rail`, { section: null }],
    ]);
    expect(readRailLayout().places[A]).toBeUndefined();
  });

  it('section --to a new section: the section made through dirigent web, then the session moved into it', async () => {
    answer = (method) =>
      method === 'POST'
        ? { ok: true, status: 200, body: { sections: [{ id: 'new', name: 'Today' }], places: {} } }
        : { ok: true, status: 200, body: { sections: [], places: {} } };
    await h(sectionCommand, { ...a, to: 'Today' });
    expect(calls.map((c) => [c.method, c.route])).toEqual([
      ['POST', '/api/rail/sections'],
      ['PUT', `/api/sessions/${A}/rail`],
    ]);
    expect(calls[1].body).toEqual({ pinned: false, section: 'new' });
    expect(out.join('\n')).toContain('Moved api · feat/a to “Today”.');
  });

  it('dirigent web not running: the same change made here', async () => {
    await h(pinCommand, a);
    await h(colorCommand, { ...a, set: 'blue' });
    await h(sectionCommand, { ...a, to: 'Later' });
    const layout = readRailLayout();
    const sec = layout.sections.find((x) => x.name === 'Later');
    expect(layout.places[A]).toMatchObject({ color: 'blue', section: sec?.id });
    expect(layout.places[A]?.pinned).toBeFalsy();
  });

  it('a refusal from dirigent web is printed and exits 1', async () => {
    answer = () => ({ ok: false, status: 409, error: 'no such section' });
    await h(pinCommand, a);
    expect(errors.join('\n')).toContain('no such section');
    expect(process.exitCode).toBe(1);
  });
});
