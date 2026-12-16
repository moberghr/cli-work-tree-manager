import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { mountPageErrorRoutes } from '../../../src/server/routes/page-error-routes.js';
import { PAGE_ERROR_BURST } from '../../../src/core/platform/page-errors.js';
import { refuseReason, type RequestFacts } from '../../../src/server/local-origin.js';

/** `POST /api/page-errors`: what went wrong in the dashboard page, into the debug log. */

const report = { kind: 'error', message: 'boom', route: '#/s/abc/term', version: '3.0.2', stack: 'at f (main.js:1:2)' };

function setup() {
  const log = vi.fn((_line: string) => {});
  const app = new Hono();
  mountPageErrorRoutes(app, { log, now: () => 1000 });
  const post = (body: string) => app.request('/api/page-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  return { log, post };
}

describe('the page-errors route', () => {
  it('writes one plain line with the route and the version', async () => {
    const { log, post } = setup();
    expect((await post(JSON.stringify(report))).status).toBe(204);
    expect(log).toHaveBeenCalledWith('page-error error (v3.0.2, route #/s/abc/term): boom | stack: at f (main.js:1:2)');
  });

  it('refuses a report off its shape, or not JSON, and writes nothing', async () => {
    const { log, post } = setup();
    expect((await post(JSON.stringify({ ...report, kind: 'nope' }))).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('refuses a body over the size limit before reading it', async () => {
    const { log, post } = setup();
    expect((await post(JSON.stringify({ ...report, message: 'x'.repeat(40_000) }))).status).toBe(413);
    expect(log).not.toHaveBeenCalled();
  });

  it('writes at most PAGE_ERROR_BURST a minute (a page throwing every frame does not fill the log)', async () => {
    const { log, post } = setup();
    for (let i = 0; i < PAGE_ERROR_BURST + 5; i++) await post(JSON.stringify(report));
    expect(log).toHaveBeenCalledTimes(PAGE_ERROR_BURST);
    expect((await post(JSON.stringify(report))).status).toBe(429);
  });

  it('a POST from another site is refused by refuseReason, as every route (§1.5)', () => {
    const facts: RequestFacts = { method: 'POST', host: '127.0.0.1:4000', origin: 'https://evil.example', secFetchSite: 'cross-site' };
    expect(refuseReason(facts, 4000)).not.toBeNull();
  });
});
