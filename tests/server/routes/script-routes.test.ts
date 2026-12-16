import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Hono } from 'hono';
import { mountScriptRoutes } from '../../../src/server/routes/script-routes.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { saveConfig } from '../../../src/core/platform/config.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { onSetupEnded, setupLogFile, setupState, stopSetup } from '../../../src/core/worktree/repo-scripts.js';
import type { SetupStateWire } from '../../../src/core/api-types.js';

/** GET/POST /api/sessions/:id/setup…: the setup run, its log, Run again and Stop. Real scripts, in a temp folder. */

let home: string;
let wt: string;
let id: string;
let events: Array<{ event: string; data: unknown }>;

function configure(script: string | null) {
  saveConfig({
    worktreesRoot: path.join(home, 'wt'),
    repos: { api: path.join(home, 'repos', 'api') },
    groups: {},
    copyFiles: [],
    ...(script ? { setupScripts: { api: script } } : {}),
  });
}

beforeEach(() => {
  home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'script-routes-')));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
  wt = path.join(home, 'wt', 'api', 'feat-x');
  fs.mkdirSync(wt, { recursive: true });
  const session: WorktreeSession = { target: 'api', branch: 'feat/x', isGroup: false, paths: [wt], createdAt: 'x', lastAccessedAt: 'x' };
  saveHistory([session]);
  id = sessionIdFor(session);
  events = [];
  configure('echo setting-up');
});
afterEach(async () => {
  stopSetup(id);
  await vi.waitFor(() => expect(setupState(id)?.state).not.toBe('running'));
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

function app() {
  const a = new Hono();
  mountScriptRoutes(a, { broadcast: (event, data) => events.push({ event, data }) });
  return a;
}
const get = (a: Hono, p: string) => a.request(`/api/sessions/${id}/setup${p}`);
const post = (a: Hono, p: string) => a.request(`/api/sessions/${id}/setup${p}`, { method: 'POST' });

describe('script routes', () => {
  it('GET shows whether a script is configured and the run, and starts nothing', async () => {
    const a = app();
    const body = (await (await get(a, '')).json()) as SetupStateWire;
    expect(body).toEqual({ configured: true, run: null });
    expect(events).toEqual([]);
    configure(null);
    expect(((await (await get(a, '')).json()) as SetupStateWire).configured).toBe(false);
  });

  it('an unknown session is 404 on all four', async () => {
    const a = app();
    for (const r of [
      await a.request('/api/sessions/nope/setup'),
      await a.request('/api/sessions/nope/setup/log'),
      await a.request('/api/sessions/nope/setup/run', { method: 'POST' }),
      await a.request('/api/sessions/nope/setup/stop', { method: 'POST' }),
    ]) {
      expect(r.status).toBe(404);
    }
  });

  it('run is POST only, 400 with no script configured', async () => {
    const a = app();
    expect((await a.request(`/api/sessions/${id}/setup/run`)).status).toBe(404);
    configure(null);
    const r = await post(a, '/run');
    expect(r.status).toBe(400);
    expect(events).toEqual([]);
  });

  it('run starts the script and broadcasts setup-changed; its end is told by onSetupEnded (dirigent web broadcasts it), not again by the route; the log has its output', async () => {
    const ended: string[] = [];
    const off = onSetupEnded((sid) => void ended.push(sid));
    onTestFinished(off);
    const a = app();
    const r = await post(a, '/run');
    expect(r.status).toBe(200);
    expect(events[0]).toEqual({ event: 'setup-changed', data: { sessionId: id } });
    await vi.waitFor(() => expect(ended).toEqual([id]));
    await new Promise((res) => setTimeout(res, 100));
    expect(events).toHaveLength(1);
    const st = (await (await get(a, '')).json()) as SetupStateWire;
    expect(st.run?.state).toBe('done');
    expect(st.run).not.toHaveProperty('pendingStart');
    expect(st.run?.waiting).toBe(false);
    const log = await get(a, '/log');
    expect(log.headers.get('content-type')).toContain('text/plain');
    expect(await log.text()).toContain('setting-up');
    expect(fs.existsSync(setupLogFile(id))).toBe(true);
  });

  it("a session on the repo's own checkout has no setup script: not configured, and run is 400", async () => {
    const repo = path.join(home, 'repos', 'api');
    fs.mkdirSync(repo, { recursive: true });
    const own: WorktreeSession = { target: 'api', branch: 'main', isGroup: false, paths: [repo], createdAt: 'x', lastAccessedAt: 'x' };
    saveHistory([own]);
    const ownId = sessionIdFor(own);
    const a = app();
    expect(((await (await a.request(`/api/sessions/${ownId}/setup`)).json()) as SetupStateWire).configured).toBe(false);
    expect((await a.request(`/api/sessions/${ownId}/setup/run`, { method: 'POST' })).status).toBe(400);
    expect(setupState(ownId)).toBeNull();
    expect(events).toEqual([]);
  });

  it('run while one runs is 409; stop ends it failed and broadcasts', async () => {
    // A node sleep, not `sleep`: cmd.exe (Windows CI) has none.
    const sleeper = path.join(home, 'sleep.cjs');
    fs.writeFileSync(sleeper, 'setTimeout(() => {}, 60000);');
    configure(`"${process.execPath}" "${sleeper}"`);
    const a = app();
    expect((await post(a, '/run')).status).toBe(200);
    expect((await post(a, '/run')).status).toBe(409);
    const s = await post(a, '/stop');
    expect(await s.json()).toEqual({ ok: true, stopped: true });
    expect(events.at(-1)?.event).toBe('setup-changed');
    await vi.waitFor(() => expect(setupState(id)?.state).toBe('failed'));
    expect(((await (await post(a, '/stop')).json()) as { stopped: boolean }).stopped).toBe(false);
  });

  it('Run again right after Stop starts a new run (not 409), though the stopped script may still be exiting', async () => {
    const sleeper = path.join(home, 'sleep.cjs');
    fs.writeFileSync(sleeper, 'setTimeout(() => {}, 60000);');
    configure(`"${process.execPath}" "${sleeper}"`);
    const a = app();
    expect((await post(a, '/run')).status).toBe(200);
    expect(await (await post(a, '/stop')).json()).toEqual({ ok: true, stopped: true });
    const again = await post(a, '/run');
    expect(again.status).toBe(200);
    expect(((await again.json()) as { run: { state: string } }).run.state).toBe('running');
  });
});
