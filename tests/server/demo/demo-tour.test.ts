import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startDemoServer } from '../../../src/server/demo/demo-server.js';
import { DemoScenario } from '../../../src/server/demo/scenario.js';
import { TOUR_SESSIONS, tourStops } from '../../../src/web/src/state/tour.js';

/**
 * The guided tour's demo world (guided-tour.md): dirigent web starts this same server in its own process for the tour.
 * Everything the tour shows must be there, and nothing done in it may reach the user's files.
 */

let webRoot: string;
let server: Awaited<ReturnType<typeof startDemoServer>>;
beforeEach(async () => {
  webRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-tour-web-'));
  fs.writeFileSync(path.join(webRoot, 'index.html'), '<!doctype html><div id="root"></div>');
  server = await startDemoServer({ webRoot, tour: { returnTo: 'http://127.0.0.1:4242/?tour=done' } });
});
afterEach(async () => {
  await server.stop();
  fs.rmSync(webRoot, { recursive: true, force: true });
});
const url = (p: string) => server.url + p.replace(/^\//, '');
const post = (p: string, body: unknown = {}) =>
  fetch(url(p), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** Every file under a folder, with its size and time: what "nothing written" is checked against. */
function snapshot(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const f = path.join(e.parentPath, e.name);
      const st = fs.statSync(f);
      return `${path.relative(dir, f)} ${st.size} ${st.mtimeMs}`;
    })
    .sort();
}

describe('the tour on the demo world', () => {
  it('its page knows it is a tour and where to go back to; it never offers the tour itself', async () => {
    expect(await (await fetch(url('/api/context'))).json()).toMatchObject({
      demo: true,
      tour: { returnTo: 'http://127.0.0.1:4242/?tour=done' },
    });
    expect(await (await fetch(url('/api/tour'))).json()).toEqual({ offer: false });
    // Started from the demo itself, the tour runs right here.
    expect(await (await post('/api/tour/start')).json()).toEqual({ url: `${server.url}?tour=1` });
  });

  it('the sessions its stops show are in the demo world, as the stops say', () => {
    const scenario = new DemoScenario({ speed: 0 });
    const list = scenario.list();
    const byId = (id: string) => list.find((s) => s.id === id);
    expect(byId(TOUR_SESSIONS.asks)?.attention?.state).toBe('needs_input');
    expect(byId(TOUR_SESSIONS.review)?.attention?.state).toBe('idle');
    expect(scenario.sessions.get(TOUR_SESSIONS.pr)?.repos.some((r) => r.pr?.number)).toBe(true);
    for (const s of tourStops(false)) if (s.route?.startsWith('#/s/')) expect(byId(s.route.split('/')[2])).toBeDefined();
  });

  it('what you do in it — answer an agent, comment, ship — writes nothing to your home', async () => {
    const home = os.homedir(); // this test file's own temp HOME (tests/setup/isolate-home.ts)
    const before = snapshot(home);
    expect(
      (
        await post(`/api/sessions/${TOUR_SESSIONS.asks}/answer`, {
          answer: 'allow',
          request: { tool: 'Bash', detail: 'npm test -- invoices' },
        })
      ).ok,
    ).toBe(true);
    expect((await post(`/api/sessions/${TOUR_SESSIONS.review}/comments`, { side: 'general', body: 'Looks good' })).ok).toBe(true);
    await post(`/api/sessions/${TOUR_SESSIONS.pr}/ship`, { action: 'push' });
    await post('/api/settings', { path: 'claudeStatusLine', value: 'own' });
    await post('/api/tour', { answer: 'done' });
    expect(snapshot(home)).toEqual(before);
    expect(fs.existsSync(path.join(home, '.work', 'state.db'))).toBe(false);
  });
});
