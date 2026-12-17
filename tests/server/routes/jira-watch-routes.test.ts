import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const jira = vi.hoisted(() => ({
  /** Why acli can't be asked, as its probe said (an AcliDownError); null: an error of another kind. */
  down: null as null | { state: 'signed-out' | 'not-installed'; detail: string },
  available: true,
  issues: [] as Array<{ key: string; summary: string; status: string; issuetype: string; priority: string; url: string }>,
}));
vi.mock('../../../src/core/jira/jira.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/jira/jira.js')>()),
  fetchJiraPane: async () => ({ available: jira.available, issues: jira.available ? jira.issues : [] }),
  fetchMyIssues: async () => jira.issues,
  fetchMyIssuesOrThrow: async () => {
    if (!jira.available && jira.down) throw new AcliDownError(jira.down);
    if (!jira.available) throw new Error('acli is not available');
    return jira.issues;
  },
}));

const { AcliDownError } = await import('../../../src/core/jira/acli-state.js');
const { mountJiraWatchRoutes, aboutRepo, watchTargets } = await import('../../../src/server/routes/jira-watch-routes.js');
const { readDecision, saveDecision } = await import('../../../src/core/jira/jira-watch.js');

let home: string;
let app: Hono;
let events: string[];
let watch: { stop: () => void };
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'jira-routes-'));
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  jira.available = true;
  jira.down = null;
  jira.issues = [{ key: 'APP-1', summary: 'Old one', status: 'New', issuetype: 'Task', priority: 'Low', url: 'u1' }];
  events = [];
  app = new Hono();
  watch = mountJiraWatchRoutes(app, { broadcast: (e) => void events.push(e), lean: true });
});
afterEach(() => {
  watch.stop();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const req = (method: string, url: string, body?: unknown) =>
  app.request(url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

describe('Jira watch routes', () => {
  it('off by default; on records what is assigned now (and lists no baseline); off again', async () => {
    expect(await (await req('GET', '/api/jira/watch')).json()).toMatchObject({ settings: { enabled: false }, decisions: [] });
    expect((await req('PUT', '/api/jira/watch', { enabled: true })).status).toBe(200);
    expect(events).toContain('jira-watch-changed');
    expect(readDecision('APP-1')).toMatchObject({ action: 'baseline' });
    const state = await (await req('GET', '/api/jira/watch')).json();
    expect(state).toMatchObject({ settings: { enabled: true }, decisions: [] });
    expect((await req('PUT', '/api/jira/watch', { enabled: false })).status).toBe(200);
    expect(await (await req('GET', '/api/jira/watch')).json()).toMatchObject({ settings: { enabled: false, since: null } });
  });

  it('the same routes under the page’s name now (/api/issues/watch…), one state behind both', async () => {
    expect((await req('PUT', '/api/issues/watch', { enabled: true })).status).toBe(200);
    expect(await (await req('GET', '/api/jira/watch')).json()).toMatchObject({ settings: { enabled: true } });
    expect(await (await req('GET', '/api/issues/watch')).json()).toMatchObject({ settings: { enabled: true }, decisions: [] });
    saveDecision({ key: 'APP-2', summary: 'x', url: 'u', at: new Date().toISOString(), action: 'suggested', reason: 'r' });
    expect((await req('POST', '/api/issues/watch/APP-2/start', { target: 'not-a-project' })).status).toBe(400);
    expect((await req('POST', '/api/issues/watch/APP-2/dismiss')).status).toBe(200);
    expect(readDecision('APP-2')).toMatchObject({ action: 'dismissed' });
    expect((await req('POST', '/api/issues/watch/APP-404/dismiss')).status).toBe(404);
  });

  it('turning it on takes all your issues as there (not the 50 the Jira tab lists): an older one is never "new"', async () => {
    jira.issues = Array.from({ length: 80 }, (_, i) => ({
      key: `APP-${i + 1}`,
      summary: `Issue ${i + 1}`,
      status: 'New',
      issuetype: 'Task',
      priority: 'Low',
      url: `u${i + 1}`,
    }));
    const res = await app.request('/api/jira/watch', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(res.status).toBe(200);
    expect(readDecision('APP-80')).toMatchObject({ action: 'baseline' });
  });

  it("won't turn on without acli: it couldn't tell new issues from your backlog", async () => {
    jira.available = false;
    const res = await req('PUT', '/api/jira/watch', { enabled: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('acli') });
    expect((await req('PUT', '/api/jira/watch', { enabled: 'yes' })).status).toBe(400);
  });

  it('says which way Jira is down, with its fix beside the reason for the page to offer', async () => {
    jira.available = false;
    jira.down = { state: 'signed-out', detail: 'signed out' };
    const res = await req('PUT', '/api/jira/watch', { enabled: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Jira is signed out: can't tell new issues from the ones you have",
      state: 'signed-out',
      fix: { command: 'acli jira auth login --web', login: true },
    });
    jira.down = { state: 'not-installed', detail: 'acli is not installed' };
    expect(await (await req('PUT', '/api/jira/watch', { enabled: true })).json()).toMatchObject({
      error: "Jira is acli is not installed: can't tell new issues from the ones you have",
      state: 'not-installed',
    });
  });

  it('dismiss marks a suggestion done with; start refuses a project that is not yours', async () => {
    saveDecision({
      key: 'APP-2',
      summary: 's',
      url: 'u',
      at: new Date().toISOString(),
      action: 'suggested',
      target: 'x',
      reason: 'unsure',
    });
    expect((await req('POST', '/api/jira/watch/APP-2/dismiss')).status).toBe(200);
    expect(readDecision('APP-2')).toMatchObject({ action: 'dismissed' });
    expect((await req('POST', '/api/jira/watch/APP-2/start', { target: 'not-a-project' })).status).toBe(400);
    expect((await req('POST', '/api/jira/watch/APP-404/dismiss')).status).toBe(404);
  });
});

describe('what the model is told about your projects', () => {
  it("each repo with its README's first real line (or package description); groups with their repos", () => {
    const a = path.join(home, 'a');
    const b = path.join(home, 'b');
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(a, 'README.md'), '# a\n\n![badge](x)\n\nThe **payments** backend for Acme merchants.\n');
    fs.writeFileSync(path.join(b, 'package.json'), JSON.stringify({ description: 'Merchant admin frontend' }));
    expect(aboutRepo(a)).toBe('The payments backend for Acme merchants.');
    expect(aboutRepo(b)).toBe('Merchant admin frontend');
    expect(
      watchTargets({
        worktreesRoot: home,
        repos: { backend: a, frontend: b },
        groups: { acme: ['backend', 'frontend'] },
        copyFiles: [],
      }),
    ).toEqual([
      { name: 'acme', kind: 'group', members: ['backend', 'frontend'] },
      { name: 'backend', kind: 'repo', members: ['a'], about: 'The payments backend for Acme merchants.' },
      { name: 'frontend', kind: 'repo', members: ['b'], about: 'Merchant admin frontend' },
    ]);
  });
});
