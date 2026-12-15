import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { getConfigDir, getConfigPath } from '../../../src/core/platform/config.js';
import { configSettings } from '../../../src/core/settings/settings-admin.js';
import { mountSettingsRoutes } from '../../../src/server/routes/settings-routes.js';
import { createDemoSettings, mountDemoSettings } from '../../../src/server/demo/demo-settings.js';

let src: string;
beforeAll(() => {
  src = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-routes-'));
  fs.mkdirSync(path.join(src, 'api', '.git'), { recursive: true });
  fs.writeFileSync(path.join(src, 'api', '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/api.git\n');
});
afterAll(() => fs.rmSync(src, { recursive: true, force: true }));
beforeEach(() => {
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(
    getConfigPath(),
    JSON.stringify({ worktreesRoot: path.join(src, 'worktrees'), repos: { api: path.join(src, 'api') }, groups: {} }),
  );
});

describe('the settings routes: dirigent web’s over config.json, the demo’s in memory, the same answers', () => {
  const apps = () => {
    const events: string[] = [];
    const web = new Hono();
    mountSettingsRoutes(web, { broadcast: (e) => events.push(e), source: configSettings });
    const demo = new Hono();
    mountDemoSettings(
      demo,
      (e) => events.push(e),
      createDemoSettings((a) => (a === 'api' ? '/repos/api' : null)),
    );
    return { events, all: [web, demo] };
  };
  const put = (app: Hono, url: string, body: unknown) =>
    app.request(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('a change answers the settings after it and is broadcast; a bad one is 400 with why, an unknown one 404', async () => {
    const { events, all } = apps();
    for (const app of all) {
      const ok = await put(app, '/api/settings', { path: 'prWatch.fixCi', value: false });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as { values: Record<string, unknown> }).values['prWatch.fixCi']).toBe(false);
      const bad = await put(app, '/api/settings', { path: 'time.dayHours', value: 40 });
      expect(bad.status).toBe(400);
      expect(((await bad.json()) as { error: string }).error).toMatch(/A workday \(hours\): from 0.5 to 24/);
      expect((await put(app, '/api/settings', { path: 'nope', value: 1 })).status).toBe(404);
      expect((await put(app, '/api/settings', { value: 1 })).status).toBe(400);
      const repo = await put(app, '/api/repos/api/settings', { key: 'reviews', value: 'off' });
      expect(((await repo.json()) as { reviews: string }).reviews).toBe('off');
      expect((await app.request('/api/repos/web/settings')).status).toBe(404);
    }
    expect(events.filter((e) => e === 'settings-changed')).toHaveLength(4);
    expect(events).toContain('repos-changed');
  });
});

describe('PUT /api/settings/keys, in both servers', () => {
  const put = (app: Hono, body: unknown) =>
    app.request('/api/settings/keys', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const apps = (events: string[]) => {
    const web = new Hono();
    mountSettingsRoutes(web, { broadcast: (e) => events.push(e), source: configSettings });
    const demo = new Hono();
    mountDemoSettings(
      demo,
      (e) => events.push(e),
      createDemoSettings(() => null),
    );
    return [web, demo];
  };

  it('writes the keys whole, answers them checked, broadcasts; null goes back to the defaults', async () => {
    const events: string[] = [];
    for (const app of apps(events)) {
      const ok = await put(app, { keys: { leader: 'Ctrl+Space', bind: { 'session.archive': ['Alt+KeyA'] } } });
      expect(ok.status).toBe(200);
      const got = (await ok.json()) as { keys?: { leader: string; labels: string; bind: Record<string, string[]> } };
      expect(got.keys).toEqual({ leader: 'Ctrl+Space', labels: 'auto', bind: { 'session.archive': ['Alt+KeyA'] } });
      const back = await put(app, { keys: null });
      expect(((await back.json()) as { keys?: unknown }).keys).toBeUndefined();
    }
    expect(events.filter((e) => e === 'settings-changed')).toHaveLength(4);
    const written = JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8')) as Record<string, unknown>;
    expect(written.keys).toBeUndefined();
    expect(written.repos).toBeDefined(); // the rest of config.json kept
  });

  it("refuses keys that don't fit, with why, and writes nothing", async () => {
    for (const app of apps([])) {
      const bad = await put(app, { keys: { leader: 'KeyE', bind: { 'session.archive': ['Hyper+Q'] } } });
      expect(bad.status).toBe(400);
      const err = ((await bad.json()) as { error: string }).error;
      expect(err).toMatch(/leader: "KeyE" needs Ctrl, Mod or Alt/);
      expect(err).toMatch(/session.archive: "Hyper\+Q" is not a key/);
      expect((await put(app, {})).status).toBe(400);
    }
    expect((JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8')) as Record<string, unknown>).keys).toBeUndefined();
  });

  it('GET shows hand-written keys checked, and what was dropped', async () => {
    const cfg = JSON.parse(fs.readFileSync(getConfigPath(), 'utf-8')) as Record<string, unknown>;
    fs.writeFileSync(getConfigPath(), JSON.stringify({ ...cfg, keys: { labels: 'hr', bind: { 'nav.next': ['Alt+KeyJ', 'nonsense'] } } }));
    const web = new Hono();
    mountSettingsRoutes(web, { broadcast: () => {}, source: configSettings });
    const got = (await (await web.request('/api/settings')).json()) as { keys: unknown; keysDropped: string[] };
    expect(got.keys).toEqual({ leader: null, labels: 'hr', bind: { 'nav.next': ['Alt+KeyJ'] } });
    expect(got.keysDropped).toEqual(['nav.next: "nonsense" is not a key']);
  });
});

describe('a setting work needs, in both servers', () => {
  it('the worktrees folder is refused when emptied — by the real one and the demo alike', async () => {
    const web = new Hono();
    mountSettingsRoutes(web, { broadcast: () => {}, source: configSettings });
    const demo = new Hono();
    mountDemoSettings(
      demo,
      () => {},
      createDemoSettings(() => null),
    );
    for (const app of [web, demo]) {
      const res = await app.request('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'worktreesRoot', value: null }),
      });
      expect(res.status).toBe(400);
    }
  });
});

describe('the demo', () => {
  it("has answered the status-line question: its corner card would sit over the pages' own buttons (Clean up's Apply)", () => {
    expect(createDemoSettings(() => null).read().values).toHaveProperty('claudeStatusLine', 'work');
  });
});
