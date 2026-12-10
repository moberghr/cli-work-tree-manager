import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountTourRoutes, type TourWorld } from '../../../src/server/routes/tour-routes.js';
import { closeDb } from '../../../src/core/platform/db.js';
import type { TourWire } from '../../../src/core/api-types.js';

let home: string;
let app: Hono;
let worlds: Array<TourWorld & { returnTo: string; stopped: boolean }>;
let routes: { stop: () => Promise<void> };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'tour-routes-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  worlds = [];
  app = new Hono();
  routes = mountTourRoutes(app, {
    startWorld: async (returnTo) => {
      const w = {
        url: `http://127.0.0.1:${5000 + worlds.length}/`,
        returnTo,
        stopped: false,
        stop: async () => void (w.stopped = true),
      };
      worlds.push(w);
      return w;
    },
  });
});
afterEach(async () => {
  await routes.stop();
  closeDb();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});
const post = (p: string, body: unknown = {}) =>
  app.request(`http://127.0.0.1:4242${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const tour = async () => (await (await app.request('/api/tour')).json()) as TourWire;

describe('the tour routes', () => {
  it('offer once: Not now is remembered; a bad answer is 400', async () => {
    expect(await tour()).toEqual({ offer: true });
    expect((await post('/api/tour', { answer: 'nope' })).status).toBe(400);
    expect((await post('/api/tour', { answer: 'later' })).status).toBe(200);
    expect(await tour()).toMatchObject({ offer: false, answer: 'later' });
  });

  it('start makes a demo world that comes back to this dashboard; a second start replaces it; stop stops it', async () => {
    const res = await post('/api/tour/start');
    expect(await res.json()).toEqual({ url: 'http://127.0.0.1:5000/?tour=1' });
    expect(worlds[0].returnTo).toBe('http://127.0.0.1:4242/?tour=done');
    expect((await tour()).answer).toBe('taken');
    await post('/api/tour/start');
    expect(worlds.map((w) => w.stopped)).toEqual([true, false]);
    await post('/api/tour/stop');
    expect(worlds[1].stopped).toBe(true);
  });

  it('a world nobody stops goes by itself', async () => {
    vi.useFakeTimers();
    try {
      const a = new Hono();
      const made: TourWorld[] = [];
      let stopped = 0;
      mountTourRoutes(a, {
        maxMs: 1000,
        startWorld: async () => {
          const w = { url: 'http://127.0.0.1:1/', stop: async () => void stopped++ };
          made.push(w);
          return w;
        },
      });
      await a.request('http://127.0.0.1:4242/api/tour/start', { method: 'POST' });
      await vi.advanceTimersByTimeAsync(1001);
      expect(stopped).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a world that fails to start says why', async () => {
    const a = new Hono();
    mountTourRoutes(a, { startWorld: async () => Promise.reject(new Error('no port')) });
    const res = await a.request('http://127.0.0.1:4242/api/tour/start', { method: 'POST' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toContain('no port');
  });
});
