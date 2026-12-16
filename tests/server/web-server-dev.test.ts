import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The agent start of the setup-run sweep goes to a fake PTY host (no real agent is ever started here): only while
// `fake` is on; off, the real functions.
const pty = vi.hoisted(() => ({
  fake: false,
  ensurePty: vi.fn(async (..._a: unknown[]): Promise<string | null> => 'ws://host/attach'),
}));
vi.mock('../../src/core/pty/pty-pool.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/pty/pty-pool.js')>();
  return {
    ...real,
    ensurePty: (...a: Parameters<typeof real.ensurePty>) => (pty.fake ? pty.ensurePty(...a) : real.ensurePty(...a)),
    peekPty: (id: string) => (pty.fake ? false : real.peekPty(id)),
  };
});

import { startWebServer, type WebServerHandle } from '../../src/server/web-server.js';
import type { ActivityWire, UpdateWire } from '../../src/core/api-types.js';
import { saveHistory, type WorktreeSession } from '../../src/core/sessions/history.js';
import { sessionIdFor } from '../../src/core/sessions/session-id.js';
import { withDb } from '../../src/core/platform/db.js';

/**
 * The dev server (`dirigent web --dev`) beside the real dirigent web, on the same
 * data: it shows everything, but none of the jobs that act run in it — they
 * would run twice. What a server has scheduled is what its Activity panel
 * lists.
 */

const hasBuild = fs.existsSync(path.resolve(__dirname, '../../dist/web/index.html'));
let home: string;
let server: WebServerHandle | null = null;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'web-dev-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(async () => {
  await server?.stop();
  server = null;
  pty.fake = false;
  pty.ensurePty.mockClear();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const scheduled = async (s: WebServerHandle) =>
  ((await (await fetch(`${s.url}api/activity`)).json()) as ActivityWire).schedules.map((x) => x.kind).sort();

/** A setup run an earlier work process left `running` (it went away mid-run), with the agent start that waited on it. */
const LEFT_ID = 'left-by-a-gone-work';
const leftRun = () => ({
  state: 'running',
  owner: 99999999,
  pid: 99999999,
  startedAt: new Date().toISOString(),
  repos: [],
  pendingStart: { prompt: 'fix it' },
});
const putRow = (id: string, run: unknown) =>
  withDb((d) => d.prepare('INSERT OR REPLACE INTO script_runs (session_id, data) VALUES (?, ?)').run(id, JSON.stringify(run)));
const rowOf = (id: string): Record<string, unknown> | undefined =>
  withDb((d) => {
    const r = d.prepare('SELECT data FROM script_runs WHERE session_id = ?').get(id) as { data: string } | undefined;
    return r ? (JSON.parse(r.data) as Record<string, unknown>) : undefined;
  });
const startsOf = (id: string) => pty.ensurePty.mock.calls.filter((c) => c[0] === id);
async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe.skipIf(!hasBuild)('dirigent web --dev (startWebServer dev)', () => {
  it('says it is the dev server, and schedules only the look-only PR check', async () => {
    server = await startWebServer({ dev: true });
    expect(await (await fetch(`${server.url}api/context`)).json()).toMatchObject({ mode: 'dashboard', dev: true });
    expect(await scheduled(server)).toEqual(['pr-watch']);
  }, 60_000);

  it("never offers the installed app's update, nor asks the app for one (its Restart would close the installed app)", async () => {
    // The installed app has downloaded 2.9.0 and is running (its pid: this one, alive).
    fs.mkdirSync(path.join(home, '.work'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.work', 'desktop-update.json'),
      JSON.stringify({ appVersion: '2.0.2', state: 'ready', target: '2.9.0', pid: process.pid }),
    );
    server = await startWebServer({ dev: true });
    const w = (await (await fetch(`${server.url}api/updates`)).json()) as UpdateWire;
    expect(w).toMatchObject({ desktop: null, available: null });
    for (const route of ['check', 'restart'])
      expect((await fetch(`${server.url}api/updates/${route}`, { method: 'POST' })).status).toBe(409);
    expect(fs.existsSync(path.join(home, '.work', 'desktop-request.json'))).toBe(false);
  }, 60_000);

  it('a block set from its dashboard runs no sweep there (gh, notifications, notes are the real one’s)', async () => {
    const s: WorktreeSession = {
      target: 'api',
      branch: 'feat/x',
      isGroup: false,
      paths: [home],
      createdAt: 'x',
      lastAccessedAt: new Date().toISOString(),
    };
    saveHistory([s]);
    server = await startWebServer({ dev: true });
    const r = await fetch(`${server.url}api/sessions/${sessionIdFor(s)}/blocks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'pr', url: 'https://github.com/o/r/pull/1' }),
    });
    expect(r.status).toBe(200);
    await new Promise((res) => setTimeout(res, 300));
    const act = (await (await fetch(`${server.url}api/activity`)).json()) as ActivityWire;
    expect([...act.running, ...act.recent].map((x) => x.kind)).not.toContain('blocks');
  }, 60_000);

  it('the real one settles at start the setup runs an earlier work left: failed, interrupted, the agent that waited started once with the note', async () => {
    pty.fake = true;
    putRow(LEFT_ID, leftRun());
    server = await startWebServer({});
    // Its start is requested during start-up; its row is settled, and the start leaves it once made.
    await until(() => startsOf(LEFT_ID).length > 0 && !('handed' in (rowOf(LEFT_ID) ?? {})));
    expect(rowOf(LEFT_ID)).toMatchObject({ state: 'failed', interrupted: true });
    expect(rowOf(LEFT_ID)).not.toHaveProperty('pendingStart');
    expect(startsOf(LEFT_ID)).toHaveLength(1);
    const prompt = (startsOf(LEFT_ID)[0][1] as { initialPrompt: string }).initialPrompt;
    expect(prompt).toMatch(/^fix it\n\nNote from Dirigent: this worktree's setup script failed \(Dirigent stopped while it ran\)/);
    await new Promise((r) => setTimeout(r, 200));
    expect(startsOf(LEFT_ID)).toHaveLength(1);
  }, 60_000);

  it('the dev server leaves those runs to the real one: the row untouched, no agent started', async () => {
    pty.fake = true;
    const left = leftRun();
    putRow(LEFT_ID, left);
    server = await startWebServer({ dev: true });
    await new Promise((r) => setTimeout(r, 300));
    expect(rowOf(LEFT_ID)).toEqual(left);
    expect(startsOf(LEFT_ID)).toHaveLength(0);
  }, 60_000);

  it('the real one schedules the rest (what the dev server leaves to it)', async () => {
    server = await startWebServer({});
    const kinds = await scheduled(server);
    for (const k of ['pr-watch', 'idle-sleep', 'archive', 'conversations', 'blocks', 'updates']) expect(kinds).toContain(k);
    expect(await (await fetch(`${server.url}api/context`)).json()).not.toHaveProperty('dev');
  }, 60_000);
});
