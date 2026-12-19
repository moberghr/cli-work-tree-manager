/**
 * Integration tests for `DELETE /api/sessions/:id/worktree` — the dashboard's
 * "delete session (and worktree if possible)" action. Uses a real git repo +
 * worktree under a temp HOME and `app.request()` so no port is bound.
 */

import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { NO_CWD_LOOKUP } from '../../../src/core/platform/shell-env.js';

// The PTY pool pulls in node-pty; the route only needs its dispose hook.
const { disposePty, ensurePty, peekPty, spawnSpecFor, getWorkBin } = vi.hoisted(() => ({
  disposePty: vi.fn(),
  ensurePty: vi.fn(async () => 'ws://host/attach'),
  peekPty: vi.fn(() => false),
  spawnSpecFor: vi.fn((s: { paths: string[] }) => ({ cwd: s.paths[0] })),
  getWorkBin: vi.fn(() => 'work.js'),
}));
vi.mock('../../../src/core/pty/pty-pool.js', () => ({ disposePty, ensurePty, peekPty, spawnSpecFor, getWorkBin }));

import { mountWorktreeRoutes } from '../../../src/server/routes/worktree-routes.js';
import { git } from '../../../src/core/git/git.js';
import { loadConfig, saveConfig, type WorkConfig } from '../../../src/core/platform/config.js';
import { loadHistory, upsertSession } from '../../../src/core/sessions/history.js';
import { createSingleWorktree } from '../../../src/core/worktree/worktree.js';
import { sessionIdFor } from '../../../src/core/sessions/web-state.js';
import { startAgentsAfterSetup } from '../../../src/core/sessions/session-start.js';
import { isSettingUp } from '../../../src/core/worktree/repo-scripts.js';
import {
  childBrief,
  coordinatorSince,
  MAX_CHILDREN,
  parentOf,
  setCoordinator,
  setParent,
} from '../../../src/core/sessions/session-children.js';

let tmpHome: string;
let repoDir: string;
let wtPath: string;
let app: Hono;
let broadcast: Mock<(event: string, data: unknown) => void>;

const BRANCH = 'feat/x';

beforeEach(async () => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'work-wr-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(tmpHome);
  vi.spyOn(console, 'log').mockImplementation(() => {});

  repoDir = path.join(tmpHome, 'repo');
  fs.mkdirSync(repoDir);
  git(['init', '-b', 'main'], repoDir);
  git(['config', 'user.email', 't@t.t'], repoDir);
  git(['config', 'user.name', 'Test'], repoDir);
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# v1\n');
  git(['add', '.'], repoDir);
  git(['commit', '-m', 'init', '--no-gpg-sign'], repoDir);

  const config: WorkConfig = {
    worktreesRoot: path.join(tmpHome, 'worktrees'),
    repos: { repo: repoDir },
    groups: {},
    copyFiles: [],
  };
  saveConfig(config);
  wtPath = path.join(config.worktreesRoot, 'repo', 'feat-x');
  expect(createSingleWorktree(repoDir, wtPath, BRANCH, config)).toBe(true);
  await upsertSession('repo', false, BRANCH, [wtPath]);

  broadcast = vi.fn<(event: string, data: unknown) => void>();
  app = new Hono();
  mountWorktreeRoutes(app, { broadcast });
  disposePty.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

function sessionId(): string {
  return sessionIdFor({ target: 'repo', branch: BRANCH });
}

async function del(body: Record<string, unknown>) {
  const res = await app.request(`/api/sessions/${sessionId()}/worktree`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

describe('POST /api/worktrees with a first prompt', () => {
  const create = (a: Hono, body: Record<string, unknown>) =>
    a.request('/api/worktrees', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const newId = () => sessionIdFor({ target: 'repo', branch: 'feat/new' });
  beforeEach(() => {
    ensurePty.mockClear();
    peekPty.mockReset().mockReturnValue(false);
  });

  it('starts Claude in the PTY host with the prompt as its first message', async () => {
    const res = await create(app, { target: 'repo', branch: 'feat/new', prompt: '  Work on ABC-1: export  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sessionId: newId(), started: 'started' });
    expect(ensurePty).toHaveBeenCalledWith(newId(), { initialPrompt: 'Work on ABC-1: export' });
  });

  it('images pasted with the prompt: kept, then handed to the host as files, in order, to paste before the prompt', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const keep = async () => {
      const r = await app.request('/api/pasted-images', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
      expect(r.status).toBe(200);
      return ((await r.json()) as { id: string }).id;
    };
    const [a, b] = [await keep(), await keep()];
    const res = await create(app, { target: 'repo', branch: 'feat/new', prompt: '[Image #1] [Image #2] fix these', images: [a, b] });
    expect(res.status).toBe(200);
    const files = (ensurePty.mock.calls[0] as unknown as [string, { pasteImages: string[] }])[1].pasteImages;
    expect(files.map((f) => path.basename(f))).toEqual([`${a}.png`, `${b}.png`]);
    expect(ensurePty).toHaveBeenCalledWith(newId(), { initialPrompt: '[Image #1] [Image #2] fix these', pasteImages: files });
    expect(files.every((f) => fs.existsSync(f))).toBe(true); // the host removes them once pasted
  });

  it('a pasted image that is gone refuses before anything is made; what is not an image is refused when kept', async () => {
    const gone = await create(app, { target: 'repo', branch: 'feat/new', prompt: 'x', images: ['00000000-0000-4000-8000-000000000001'] });
    expect(gone.status).toBe(400);
    expect(ensurePty).not.toHaveBeenCalled();
    const notImage = await app.request('/api/pasted-images', { method: 'POST', body: 'hello' });
    expect(notImage.status).toBe(400);
  });

  it('a kept image can be taken back (DELETE)', async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { id } = (await (await app.request('/api/pasted-images', { method: 'POST', body: png })).json()) as { id: string };
    expect((await app.request(`/api/pasted-images/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await create(app, { target: 'repo', branch: 'feat/new', prompt: 'x', images: [id] })).status).toBe(400);
  });

  it('no branch: the repo’s own checkout, on the branch it has (as `dirigent tree <repo>`), started with the prompt', async () => {
    const res = await create(app, { target: 'repo', branch: '', prompt: 'look around', name: 'Main checkout' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessionId: string; paths: string[]; started?: string };
    const id = sessionIdFor({ target: 'repo', branch: 'main' });
    expect(body).toMatchObject({ sessionId: id, paths: [repoDir], started: 'started' });
    expect(loadHistory().find((s) => s.branch === 'main')).toMatchObject({ paths: [repoDir], title: 'Main checkout' });
    expect(ensurePty).toHaveBeenCalledWith(id, { initialPrompt: 'look around' });
  });

  it('no branch but a base, or an unknown project: refused with why', async () => {
    expect(await (await create(app, { target: 'repo', base: 'dev' })).json()).toMatchObject({
      error: expect.stringContaining('a base needs a branch'),
    });
    expect(await (await create(app, { target: 'nope' })).json()).toMatchObject({ error: 'Project or group not found: nope' });
  });

  it('a name given at creation is the session’s title; the branch stays its identity', async () => {
    const res = await create(app, { target: 'repo', branch: 'feat/new', name: '  PDF generation speed ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sessionId: newId() });
    expect(loadHistory().find((s) => s.branch === 'feat/new')).toMatchObject({ title: 'PDF generation speed' });
    // Coming back to it without a name keeps the one it has.
    await create(app, { target: 'repo', branch: 'feat/new' });
    expect(loadHistory().find((s) => s.branch === 'feat/new')?.title).toBe('PDF generation speed');
  });

  it('without a prompt it only creates the worktree (as before)', async () => {
    const res = await create(app, { target: 'repo', branch: 'feat/new' });
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.started).toBeUndefined();
    expect(ensurePty).not.toHaveBeenCalled();
  });

  it('an already-running session gets the prompt queued for its next turn, never typed in', async () => {
    peekPty.mockReturnValue(true);
    const res = await create(app, { target: 'repo', branch: 'feat/new', prompt: 'also do X' });
    expect(await res.json()).toMatchObject({ started: 'queued' });
    expect(ensurePty).not.toHaveBeenCalled();
    const { getCommentFileStore } = await import('../../../src/core/comments/comment-file-store.js');
    expect(getCommentFileStore(newId()).snapshot()).toMatchObject([
      { side: 'general', status: 'published', author: 'user', body: 'also do X' },
    ]);
  });

  it('what setting it up warned about comes back with the new worktree', async () => {
    const warned = new Hono();
    mountWorktreeRoutes(warned, {
      broadcast,
      create: async () => ({
        ok: true,
        branch: 'feat/w',
        launchDir: '/wt/x',
        paths: ['/wt/x'],
        warnings: ['not in your config any more, so not set up: docs'],
      }),
    });
    const res = await create(warned, { target: 'repo', branch: 'feat/w' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { warnings?: string[] }).warnings).toEqual(['not in your config any more, so not set up: docs']);
  });

  it('what a creation is doing can be asked for under its opId while it runs, and is gone when it ends', async () => {
    const slow = new Hono();
    let finish!: () => void;
    mountWorktreeRoutes(slow, {
      broadcast,
      create: (_req, _config, onOutput) =>
        new Promise((resolve) => {
          onOutput?.('[repo] (repo):\n  Pulling latest changes\n');
          finish = () => resolve({ ok: true, branch: 'feat/p', launchDir: '/wt/p', paths: ['/wt/p'] });
        }),
    });
    const progress = async (op: string) => (await slow.request(`/api/worktrees/progress?op=${op}`)).json();
    const made = create(slow, { target: 'repo', branch: 'feat/p', opId: 'op-1' });
    await vi.waitFor(async () => expect(await progress('op-1')).toMatchObject({ text: 'Creating worktree for repo' }));
    expect(await progress('op-1')).toMatchObject({
      log: [
        { kind: 'step', text: 'repo' },
        { kind: 'info', text: 'Pulling latest changes' },
      ],
    });
    expect(await progress('someone-else')).toEqual({});
    finish();
    expect((await made).status).toBe(200);
    expect(await progress('op-1')).toEqual({});
  });

  it('a Claude account is passed to the creation (trimmed; empty means the configured default); an unknown one is refused with why', async () => {
    const asked: Array<{ account?: string }> = [];
    const spy = new Hono();
    mountWorktreeRoutes(spy, {
      broadcast,
      create: async (req) => {
        asked.push(req);
        return { ok: true, branch: 'feat/a', launchDir: '/wt/x', paths: ['/wt/x'] };
      },
    });
    await create(spy, { target: 'repo', branch: 'feat/a', account: ' work ' });
    await create(spy, { target: 'repo', branch: 'feat/a', account: '  ' });
    await create(spy, { target: 'repo', branch: 'feat/a' });
    expect(asked.map((r) => r.account)).toEqual(['work', undefined, undefined]);

    // Through the real creation: recorded on the new session, or refused before anything is made.
    saveConfig({ ...(loadConfig() as WorkConfig), claudeAccounts: { work: path.join(tmpHome, '.claude-work') } });
    expect((await create(app, { target: 'repo', branch: 'feat/new', account: 'work' })).status).toBe(200);
    expect(loadHistory().find((s) => s.branch === 'feat/new')?.account).toBe('work');
    const bad = await create(app, { target: 'repo', branch: 'feat/bad', account: 'nope' });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/Unknown Claude Code account: nope/);
    expect(loadHistory().find((s) => s.branch === 'feat/bad')).toBeUndefined();
  });

  it("while the new worktree's setup script runs: answered at once (after-setup), and its agent starts with the prompt when the script ends, told what failed (SC5)", async () => {
    // A setup script that runs until the test lets it go, then fails.
    const release = path.join(tmpHome, 'release-setup');
    const probe = path.join(tmpHome, 'wait.cjs');
    fs.writeFileSync(
      probe,
      `const fs = require('fs'); const [file, code] = process.argv.slice(2);
setInterval(() => { if (fs.existsSync(file)) process.exit(Number(code)); }, 20);
setTimeout(() => process.exit(9), 30000);`,
    );
    saveConfig({ ...(loadConfig() as WorkConfig), setupScripts: { repo: `"${process.execPath}" "${probe}" "${release}" 4` } });
    const off = startAgentsAfterSetup(() => {});
    try {
      const res = await create(app, { target: 'repo', branch: 'feat/new', prompt: 'go' });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ sessionId: newId(), started: 'after-setup', setup: 'running' });
      expect(isSettingUp(newId())).toBe(true); // the answer did not wait on it
      expect(ensurePty).not.toHaveBeenCalled();

      fs.writeFileSync(release, '');
      await vi.waitFor(() => expect(ensurePty).toHaveBeenCalledTimes(1), { timeout: 10_000 });
      const [id, spec] = ensurePty.mock.calls[0] as unknown as [string, { initialPrompt: string }];
      expect(id).toBe(newId());
      expect(spec.initialPrompt).toMatch(/^go\n\nNote from Dirigent: this worktree's setup script failed \(repo: exited with code 4\)/);
    } finally {
      fs.writeFileSync(release, '');
      await vi.waitFor(() => expect(isSettingUp(newId())).toBe(false), { timeout: 10_000 });
      off();
    }
  });

  it('a start that fails still reports the created worktree', async () => {
    const failing = new Hono();
    mountWorktreeRoutes(failing, {
      broadcast,
      startSession: async () => {
        throw new Error('claude not found');
      },
    });
    const res = await create(failing, { target: 'repo', branch: 'feat/new', prompt: 'go' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessionId: string; startError: string; paths: string[] };
    expect(body.startError).toBe('claude not found');
    expect(fs.existsSync(body.paths[0])).toBe(true);
  });
});

describe('POST /api/worktrees for a coordinating session (dirigent child spawn)', () => {
  const create = (body: Record<string, unknown>) =>
    app.request('/api/worktrees', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const kidId = () => sessionIdFor({ target: 'repo', branch: 'feat/kid' });
  beforeEach(() => {
    ensurePty.mockClear();
    peekPty.mockReset().mockReturnValue(false);
  });

  it('without the grant: refused, nothing made', async () => {
    const res = await create({ target: 'repo', branch: 'feat/kid', prompt: 'do it', parentId: sessionId() });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain('dirigent coordinate --on');
    expect(loadHistory().some((s) => s.branch === 'feat/kid')).toBe(false);
  });

  it('with it: a new session, linked to its coordinator, started with its task wrapped in how to report back', async () => {
    setCoordinator(sessionId(), true);
    const res = await create({ target: 'repo', branch: 'feat/kid', prompt: 'Add the export', parentId: sessionId() });
    expect(res.status).toBe(200);
    expect(parentOf(kidId())?.parentId).toBe(sessionId());
    const first = (ensurePty.mock.calls.at(-1) as unknown as [string, { initialPrompt: string }])[1].initialPrompt;
    expect(first).toBe(childBrief('repo · feat/x', 'Add the export'));
    expect(first).toContain('dirigent report');
  });

  it('never takes over a session that exists, and needs a branch and a task', async () => {
    setCoordinator(sessionId(), true);
    const other = await create({
      target: 'repo',
      branch: BRANCH,
      prompt: 'x',
      parentId: sessionIdFor({ target: 'repo', branch: 'feat/none' }),
    });
    expect(other.status).toBe(400); // an unknown coordinator
    await upsertSession('repo', false, 'feat/yours', [path.join(tmpHome, 'yours')]);
    expect((await create({ target: 'repo', branch: 'feat/yours', prompt: 'x', parentId: sessionId() })).status).toBe(409);
    expect(parentOf(sessionIdFor({ target: 'repo', branch: 'feat/yours' }))).toBeNull();
    expect((await create({ target: 'repo', branch: 'feat/kid', parentId: sessionId() })).status).toBe(400);
  });

  it('only on a new branch: never one the repo has (its own folder on main, where it would commit on yours)', async () => {
    setCoordinator(sessionId(), true);
    const res = await create({ target: 'repo', branch: 'main', prompt: 'x', parentId: sessionId() });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain('new branch');
    expect(parentOf(sessionIdFor({ target: 'repo', branch: 'main' }))).toBeNull();
  });

  it('spawns asked together still keep to the cap: one at a time per coordinator', async () => {
    setCoordinator(sessionId(), true);
    for (let i = 0; i < MAX_CHILDREN - 1; i++) {
      setParent(sessionIdFor({ target: 'repo', branch: `k${i}` }), sessionId());
      await upsertSession('repo', false, `k${i}`, [path.join(tmpHome, `k${i}`)]);
    }
    const both = await Promise.all(
      ['feat/a', 'feat/b'].map((b) => create({ target: 'repo', branch: b, prompt: 'x', parentId: sessionId() })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
  });

  it("asked for: with the setting, a repo's own checkout coordinates without the grant; one taken back (--off) doesn't", async () => {
    const own = sessionIdFor({ target: 'repo', branch: 'main' });
    await upsertSession('repo', false, 'main', [repoDir]);
    saveConfig({ ...loadConfig()!, coordinateOwnCheckout: true });
    const res = await create({ target: 'repo', branch: 'feat/kid', prompt: 'x', parentId: own });
    expect(res.status).toBe(200);
    // Not a worktree: the setting doesn't cover it.
    expect((await create({ target: 'repo', branch: 'feat/kid2', prompt: 'x', parentId: sessionId() })).status).toBe(403);
    setCoordinator(own, false);
    expect((await create({ target: 'repo', branch: 'feat/kid3', prompt: 'x', parentId: own })).status).toBe(403);
  });

  it("asked for: the New session dialog's Coordinate is the grant, given before its agent starts; never for a child", async () => {
    const res = await create({ target: 'repo', branch: 'feat/boss', prompt: 'split it', coordinate: true });
    expect(res.status).toBe(200);
    expect(coordinatorSince(sessionIdFor({ target: 'repo', branch: 'feat/boss' }))).not.toBeNull();
    setCoordinator(sessionId(), true);
    const kid = await create({ target: 'repo', branch: 'feat/kid', prompt: 'x', parentId: sessionId(), coordinate: true });
    expect(kid.status).toBe(400);
    expect(coordinatorSince(kidId())).toBeNull();
  });

  it('at most MAX_CHILDREN live children', async () => {
    setCoordinator(sessionId(), true);
    for (let i = 0; i < MAX_CHILDREN; i++) setParent(sessionIdFor({ target: 'repo', branch: `k${i}` }), sessionId());
    for (let i = 0; i < MAX_CHILDREN; i++) await upsertSession('repo', false, `k${i}`, [path.join(tmpHome, `k${i}`)]);
    const res = await create({ target: 'repo', branch: 'feat/kid', prompt: 'x', parentId: sessionId() });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain('dirigent child finish');
  });
});

describe('DELETE /api/sessions/:id/worktree', () => {
  it('removes a clean worktree and forgets the session', async () => {
    const r = await del({});
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, worktreeRemoved: true });
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(loadHistory()).toHaveLength(0);
    expect(disposePty).toHaveBeenCalledWith(sessionId());
    expect(broadcast).toHaveBeenCalledWith('sessions-changed', expect.anything());
  });

  it('two deletes at once (the row while the bulk bar deletes it): one teardown, both told it went', async () => {
    const [a, b] = await Promise.all([del({}), del({})]);
    expect(a).toEqual({ status: 200, json: { ok: true, worktreeRemoved: true } });
    expect(b).toEqual(a);
    expect(disposePty).toHaveBeenCalledTimes(1);
    expect(fs.existsSync(wtPath)).toBe(false);
    // Afterwards it is unknown, as before.
    expect((await del({})).status).toBe(404);
  });

  it("another kind of delete while one runs (session only during a full one) is refused, not answered with the other's outcome", async () => {
    const [full, onlyForget] = await Promise.all([del({}), del({ sessionOnly: true })]);
    expect(full.status).toBe(200);
    expect(onlyForget).toMatchObject({ status: 409, json: { error: expect.stringContaining('already running') } });
  });

  it('refuses a dirty worktree without force, keeping the session AND its running Claude', async () => {
    fs.writeFileSync(path.join(wtPath, 'wip.txt'), 'dirty\n');
    const r = await del({});
    expect(r.status).toBe(409);
    expect(fs.existsSync(wtPath)).toBe(true);
    expect(loadHistory()).toHaveLength(1);
    // A refused delete must not have stopped the agent working in there.
    expect(disposePty).not.toHaveBeenCalled();
  });

  it('refuses a clean worktree whose Claude is working (or waits on you), unless forced — its Claude left alone', async () => {
    const { recordStatusEvent } = await import('../../../src/core/status/session-status.js');
    await recordStatusEvent(sessionId(), { kind: 'prompt', prompt: 'go' });
    const r = await del({});
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'Not deleted: its Claude is working.', blocked: ['its Claude is working'] });
    expect(disposePty).not.toHaveBeenCalled();
    expect(fs.existsSync(wtPath)).toBe(true);
    expect((await del({ force: true })).status).toBe(200);
  });

  it('force removes a dirty worktree', async () => {
    fs.writeFileSync(path.join(wtPath, 'wip.txt'), 'dirty\n');
    const r = await del({ force: true });
    expect(r.status).toBe(200);
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(loadHistory()).toHaveLength(0);
  });

  it('removes the worktree at the session’s folder when another branch is checked out in it now', async () => {
    git(['switch', '-c', 'feat/later'], wtPath);
    const r = await del({ force: true });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, worktreeRemoved: true });
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(loadHistory()).toHaveLength(0);
  });

  it('sessionOnly forgets the session but leaves the worktree on disk', async () => {
    const r = await del({ sessionOnly: true });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, worktreeRemoved: false });
    expect(fs.existsSync(wtPath)).toBe(true);
    expect(loadHistory()).toHaveLength(0);
  });

  it('forgets a session whose worktree is already gone from disk', async () => {
    git(['worktree', 'remove', wtPath, '--force'], repoDir);
    const r = await del({});
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, worktreeRemoved: false });
    expect(loadHistory()).toHaveLength(0);
  });

  describe('with an archive script (SC12)', () => {
    /** A probe: `mark <file> <code>` appends its cwd and exits; `sleep <pidFile>` runs until stopped; `alive <file> <pid>`
     *  appends whether that pid is still there; `linger <pidFile>` sleeps, and takes 1.2 s to exit on SIGTERM. */
    const PROBE = `const fs = require('fs'); const [mode, file, code] = process.argv.slice(2);
if (mode === 'mark') { fs.appendFileSync(file, process.cwd() + '\\n'); process.exit(Number(code)); }
if (mode === 'alive') { let a = 'gone'; try { process.kill(Number(code), 0); a = 'alive'; } catch {} fs.appendFileSync(file, a + '\\n'); process.exit(0); }
if (mode === 'linger') process.on('SIGTERM', () => setTimeout(() => process.exit(0), 1200));
fs.writeFileSync(file, String(process.pid)); setInterval(() => {}, 1000); setTimeout(() => process.exit(9), 30000);`;
    let marker: string;
    let probe: string;
    const pids: number[] = [];
    beforeEach(() => {
      marker = path.join(tmpHome, 'archive-ran.txt');
      probe = path.join(tmpHome, 'probe.cjs');
      fs.writeFileSync(probe, PROBE);
      saveConfig({ ...loadConfig()!, archiveScripts: { repo: `"${process.execPath}" "${probe}" mark "${marker}" 5` } });
    });
    afterEach(async () => {
      const { killTree } = await import('../../functional/fixtures/processes.js');
      for (const p of pids.splice(0)) killTree(p);
    });
    const ranIn = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split('\n') : []);

    it('runs once, in the worktree, before it goes; a failure is a warning in the answer and the delete goes on', async () => {
      const where = fs.realpathSync(wtPath);
      const r = await del({});
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ ok: true, worktreeRemoved: true });
      // The session's log goes with it: the warning carries the end of the script's part of it, not its path.
      expect((r.json.warnings as string[])[0]).toMatch(
        /^The archive script of repo exited with code 5\. Its last output:\n==> repo: exit 5 \(\d+s\)$/,
      );
      expect(ranIn()).toEqual([where]);
      expect(fs.existsSync(wtPath)).toBe(false);
      expect(loadHistory()).toHaveLength(0);
    });

    it('none when the folder stays: forgetting the session only, or a delete refused for uncommitted work', async () => {
      fs.writeFileSync(path.join(wtPath, 'wip.txt'), 'dirty\n');
      expect((await del({})).status).toBe(409);
      expect((await del({ sessionOnly: true })).status).toBe(200);
      expect(ranIn()).toEqual([]);
      expect(fs.existsSync(wtPath)).toBe(true);
    });

    it('a setup script still running is stopped first, and the agent start that waited on it is dropped', async () => {
      const { runSetup, setPendingStart, setSetupStarter } = await import('../../../src/core/worktree/repo-scripts.js');
      const pidFile = path.join(tmpHome, 'setup.pid');
      const config = { ...loadConfig()!, setupScripts: { repo: `"${process.execPath}" "${probe}" sleep "${pidFile}"` } };
      saveConfig(config);
      const starter = vi.fn();
      setSetupStarter(starter);
      try {
        const done = runSetup(loadHistory()[0], config);
        await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '').toBe(true), { timeout: 10_000 });
        pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
        expect(isSettingUp(sessionId())).toBe(true);
        expect(setPendingStart(sessionId(), { prompt: 'go' })).toBe(true);

        expect((await del({})).status).toBe(200);
        expect(isSettingUp(sessionId())).toBe(false);
        expect((await done).state).toBe('failed');
        expect(starter).not.toHaveBeenCalled();
        expect(ranIn()).toHaveLength(1); // and the archive script, once
      } finally {
        setSetupStarter(null);
      }
    });

    it.skipIf(process.platform === 'win32')(
      'waits for that setup script to have exited before the archive script runs and the worktree goes',
      async () => {
        const { runSetup, setupState } = await import('../../../src/core/worktree/repo-scripts.js');
        const pidFile = path.join(tmpHome, 'linger.pid');
        const seen = path.join(tmpHome, 'setup-seen.txt');
        const config = { ...loadConfig()!, setupScripts: { repo: `"${process.execPath}" "${probe}" linger "${pidFile}"` } };
        saveConfig(config);
        const done = runSetup(loadHistory()[0], config);
        await vi.waitFor(() => expect(fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8') !== '').toBe(true), { timeout: 10_000 });
        pids.push(Number(fs.readFileSync(pidFile, 'utf8')));
        const setupPid = setupState(sessionId())!.pid!; // the script work started: 1.2 s to exit on SIGTERM
        pids.push(setupPid);
        // Its archive script says whether that setup script is still there when it runs.
        saveConfig({ ...config, archiveScripts: { repo: `"${process.execPath}" "${probe}" alive "${seen}" ${setupPid}` } });
        expect((await del({})).status).toBe(200);
        expect(fs.readFileSync(seen, 'utf8').trim()).toBe('gone');
        expect((await done).state).toBe('failed');
        expect(fs.existsSync(wtPath)).toBe(false);
      },
      20_000,
    );
  });

  it('opens the worktree in the configured editor — a .cmd shim on Windows — with the path as one argument', async () => {
    // A fake editor that records what it was given. On Windows it is a .cmd
    // shim like the real `code.cmd`, which node's spawn refuses (EINVAL).
    const bin = path.join(tmpHome, 'bin');
    fs.mkdirSync(bin);
    const record = path.join(tmpHome, 'editor-args.txt');
    const script = path.join(bin, 'record.cjs');
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(record)}, process.argv.slice(2).join('|'))`);
    const editor = process.platform === 'win32' ? path.join(bin, 'fake-editor.cmd') : path.join(bin, 'fake-editor');
    fs.writeFileSync(
      editor,
      process.platform === 'win32'
        ? `@"${process.execPath}" "${script}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
      { mode: 0o755 },
    );
    saveConfig({ ...loadConfig()!, editor });

    const res = await app.request(`/api/sessions/${sessionId()}/open-editor`, { method: 'POST' });
    expect(res.status).toBe(200);
    await expect.poll(() => (fs.existsSync(record) ? fs.readFileSync(record, 'utf-8') : null), { timeout: 10_000 }).toBe(wtPath);
  });

  it.runIf(process.platform === 'win32')(
    "the editor keeps cmd.exe's usual lookup: no NoDefaultCurrentDirectoryInExePath for its own terminals and tasks (N4)",
    async () => {
      const bin = path.join(tmpHome, 'bin-env-editor');
      fs.mkdirSync(bin);
      const record = path.join(bin, 'env.txt');
      const script = path.join(bin, 'record.cjs');
      fs.writeFileSync(
        script,
        `require('fs').writeFileSync(${JSON.stringify(record)}, String(process.env[${JSON.stringify(NO_CWD_LOOKUP)}] ?? 'unset'))`,
      );
      const editor = path.join(bin, 'code.cmd');
      fs.writeFileSync(editor, `@"${process.execPath}" "${script}" %*\r\n`);
      saveConfig({ ...loadConfig()!, editor });
      const saved = Object.keys(process.env).filter((k) => k.toLowerCase() === NO_CWD_LOOKUP.toLowerCase());
      const values = saved.map((k) => process.env[k]);
      for (const k of saved) delete process.env[k];
      try {
        expect((await app.request(`/api/sessions/${sessionId()}/open-editor`, { method: 'POST' })).status).toBe(200);
        await expect.poll(() => (fs.existsSync(record) ? fs.readFileSync(record, 'utf-8') : null), { timeout: 10_000 }).toBe('unset');
      } finally {
        saved.forEach((k, i) => (process.env[k] = values[i]));
      }
    },
  );

  /** A fake editor named `name` that records its arguments ('|'-joined); a .cmd shim on Windows, like code.cmd. */
  function fakeEditor(name: string): string {
    const bin = path.join(tmpHome, 'bin-' + name);
    fs.mkdirSync(bin);
    const record = path.join(bin, 'args.txt');
    const script = path.join(bin, 'record.cjs');
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(record)}, process.argv.slice(2).join('|'))`);
    const editor = process.platform === 'win32' ? path.join(bin, name + '.cmd') : path.join(bin, name);
    fs.writeFileSync(
      editor,
      process.platform === 'win32'
        ? `@"${process.execPath}" "${script}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`,
      { mode: 0o755 },
    );
    saveConfig({ ...loadConfig()!, editor });
    return record;
  }
  const openFile = (body: unknown) =>
    app.request(`/api/sessions/${sessionId()}/open-editor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const recorded = (record: string) =>
    expect.poll(() => (fs.existsSync(record) ? fs.readFileSync(record, 'utf-8') : null), { timeout: 10_000 });

  it("opens one of the Code tab's files in VS Code, in the worktree's window, at the line", async () => {
    const record = fakeEditor('code');
    const res = await openFile({ repo: 'feat-x', path: 'README.md', line: 3 });
    expect(res.status).toBe(200);
    const file = fs.realpathSync.native(path.join(wtPath, 'README.md'));
    await recorded(record).toBe([wtPath, '--goto', `${file}:3`].join('|'));
  });

  it('another editor gets the file alone', async () => {
    const record = fakeEditor('my-editor');
    expect((await openFile({ repo: 'feat-x', path: 'README.md', line: 3 })).status).toBe(200);
    await recorded(record).toBe(fs.realpathSync.native(path.join(wtPath, 'README.md')));
  });

  it("a group: the group's folder (every repo) as the window, a file of any repo in it at its line", async () => {
    const groupDir = path.join(tmpHome, 'worktrees', 'grp', 'feat-x');
    const repos = ['backend', 'frontend'].map((name) => {
      const dir = path.join(groupDir, name);
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      git(['init', '-b', 'main'], dir);
      fs.writeFileSync(path.join(dir, 'src', `${name}.ts`), `export const ${name} = 1;\n`);
      git(['add', '.'], dir);
      return dir;
    });
    fs.writeFileSync(path.join(groupDir, 'CLAUDE.md'), '# grp\n');
    await upsertSession('grp', true, BRANCH, repos);
    const id = sessionIdFor({ target: 'grp', branch: BRANCH });
    const open = (body: unknown) =>
      app.request(`/api/sessions/${id}/open-editor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const real = (...p: string[]) => fs.realpathSync.native(path.join(groupDir, ...p));

    for (const [repo, rel, line] of [
      ['backend', 'src/backend.ts', 7],
      ['frontend', 'src/frontend.ts', 2],
      ['', 'CLAUDE.md', 1], // the group folder's own note
    ] as const) {
      const record = fakeEditor('code');
      expect((await open({ repo, path: rel, line })).status).toBe(200);
      await recorded(record).toBe([groupDir, '--goto', `${real(repo, rel)}:${line}`].join('|'));
      fs.rmSync(path.dirname(record), { recursive: true, force: true });
    }

    // A file asked for under the wrong repo, or a repo's file as the group folder's: refused.
    const record = fakeEditor('code');
    expect((await open({ repo: 'frontend', path: 'src/backend.ts' })).status).toBe(404);
    expect((await open({ repo: '', path: 'backend/src/backend.ts' })).status).toBe(404);
    // No file (the session's `o`): the group's folder, as before.
    expect((await open({})).status).toBe(200);
    await recorded(record).toBe(groupDir);
  });

  it("refuses a file the Code tab wouldn't show, and starts nothing", async () => {
    const record = fakeEditor('code');
    fs.writeFileSync(path.join(wtPath, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(wtPath, '.env'), 'SECRET=1\n');
    expect((await openFile({ repo: 'feat-x', path: '.env' })).status).toBe(404);
    expect((await openFile({ repo: 'feat-x', path: '../../../repo/README.md' })).status).toBe(404);
    expect((await openFile({ repo: 'nope', path: 'README.md' })).status).toBe(404);
    expect((await openFile({ repo: 'feat-x', path: '' })).status).toBe(400);
    expect((await openFile({ repo: 'feat-x', path: 'README.md', line: -1 })).status).toBe(400);
    expect(fs.existsSync(record)).toBe(false);
  });

  it('reports an editor that is not installed instead of pretending it opened', async () => {
    saveConfig({ ...loadConfig()!, editor: 'definitely-not-an-editor-xyz' });
    const res = await app.request(`/api/sessions/${sessionId()}/open-editor`, { method: 'POST' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/could not start/);
  });

  it("Open in terminal answers that the terminal didn't start, never ok, when it isn't there", async () => {
    saveConfig({ ...loadConfig()!, terminalApp: 'kitty' });
    const empty = fs.mkdtempSync(path.join(tmpHome, 'no-term-'));
    const oldPath = process.env.PATH;
    process.env.PATH = empty; // no kitty anywhere: nothing starts
    try {
      const res = await app.request(`/api/sessions/${sessionId()}/open-terminal`, { method: 'POST' });
      expect(res.status).toBe(500);
      expect(((await res.json()) as { error: string }).error).toMatch(/^kitty didn't start: /);
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('Open in terminal names the terminals it knows when config names one it does not', async () => {
    saveConfig({ ...loadConfig()!, terminalApp: 'definitely-not-a-terminal' });
    const res = await app.request(`/api/sessions/${sessionId()}/open-terminal`, { method: 'POST' });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/doesn't know how to start definitely-not-a-terminal.*kitty/);
  });

  it('404s for an unknown session', async () => {
    const res = await app.request('/api/sessions/nope/worktree', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/pr-start', () => {
  it('answers the PR to start on, or why not, as the lookup said', async () => {
    const pr = { alias: 'repo', number: 12, title: 'Add export', url: 'u', branch: 'feat/export', base: 'main', author: 'ana' };
    const resolvePr = vi.fn(async (ref: string) =>
      ref === '#12' ? { ok: true as const, pr } : { ok: false as const, error: 'PR #13 comes from a fork' },
    );
    const a = new Hono();
    mountWorktreeRoutes(a, { broadcast: vi.fn(), resolvePr });
    const ok = await a.request('/api/pr-start?ref=%2312&target=repo');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ pr });
    expect(resolvePr).toHaveBeenCalledWith('#12', 'repo');
    const no = await a.request('/api/pr-start?ref=%2313');
    expect(no.status).toBe(400);
    expect(await no.json()).toEqual({ error: 'PR #13 comes from a fork' });
    expect(resolvePr).toHaveBeenLastCalledWith('#13', undefined);
  });
});
