import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';

const disposePty = vi.fn(async (_id: string) => {});
vi.mock('../../../src/core/pty/pty-pool.js', () => ({ disposePty: (id: string) => disposePty(id) }));
// The real archive inputs, except — when a test asks — cleanup's verdict and git's removal (no real repo here):
// the worktree "would lose nothing", and its folder is deleted.
const goes = vi.hoisted(() => ({ on: false }));
vi.mock('../../../src/core/archive/session-archive-deps.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/archive/session-archive-deps.js')>();
  const nodeFs = await import('node:fs');
  return {
    ...real,
    defaultArchiveDeps: (o: Parameters<typeof real.defaultArchiveDeps>[0]) => {
      const d = real.defaultArchiveDeps(o);
      if (!goes.on) return d;
      return {
        ...d,
        removable: async () => ({ ok: true, reason: 'merged' }),
        removeWorktree: async (s: WorktreeSession) => {
          for (const p of s.paths) nodeFs.rmSync(p, { recursive: true, force: true });
          return true;
        },
      };
    },
  };
});

import { mountShipRoutes } from '../../../src/server/routes/ship-routes.js';
import { findSession, loadHistory, saveHistory, upsertSession, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/web-state.js';
import type { CommandRunner } from '../../../src/core/pr/ship.js';
import { rememberSent, saveDraft } from '../../../src/core/pr/pr-replies.js';
import { saveConfig } from '../../../src/core/platform/config.js';
import { readArchive } from '../../../src/core/archive/session-archive.js';

const SHA = 'abcdef123456';
let home: string;
let session: WorktreeSession;
let events: string[];
let changed: string[];
let merged: string[];

/** Per repo dir: 'ready' (open green PR at SHA), 'merged', 'untouched'. */
let repoState: Record<string, 'ready' | 'merged' | 'untouched'>;
let mergeFails = false;

const run: CommandRunner = async (cmd, args, cwd) => {
  const a = args.join(' ');
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const state = repoState[cwd] ?? 'ready';
  if (cmd === 'git') {
    if (a === 'rev-parse --abbrev-ref HEAD') return ok('feat/x\n');
    if (a === 'rev-parse HEAD') return ok(SHA + '\n');
    if (a.startsWith('rev-parse --verify')) return state === 'untouched' ? { code: 1, stdout: '', stderr: '' } : ok('x');
    if (a.startsWith('rev-parse --abbrev-ref --symbolic-full-name')) return ok('origin/feat/x\n');
    if (a.startsWith('rev-list --left-right')) return ok('0 0\n');
    if (a === 'rev-parse --abbrev-ref origin/HEAD') return ok('origin/main\n');
    if (a.startsWith('rev-list --count')) return ok(state === 'untouched' ? '0\n' : '2\n');
    return ok();
  }
  if (args[1] === 'view') {
    if (state === 'untouched') return { code: 1, stdout: '', stderr: 'no pull requests found' };
    return ok(
      JSON.stringify({
        number: 5,
        url: 'u',
        state: state === 'merged' ? 'MERGED' : 'OPEN',
        isDraft: false,
        mergeStateStatus: 'CLEAN',
        headRefOid: SHA,
        statusCheckRollup: [],
      }),
    );
  }
  if (args[1] === 'merge') {
    if (mergeFails) return { code: 1, stdout: '', stderr: 'Head branch was modified' };
    merged.push(cwd);
    return ok();
  }
  return ok();
};

function app() {
  const a = new Hono();
  mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: (id) => changed.push(id), run });
  return a;
}
const post = (a: Hono, url: string, body: unknown) =>
  a.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function useSession(s: WorktreeSession) {
  session = s;
  for (const p of s.paths) {
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, '.git'), 'gitdir: elsewhere'); // a worktree, as far as Restore looks
  }
  saveHistory([s]);
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-routes-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
  useSession({ target: 'api', branch: 'feat/x', isGroup: false, paths: [path.join(home, 'wt')], createdAt: 'x', lastAccessedAt: 'x' });
  repoState = {};
  events = [];
  changed = [];
  merged = [];
  mergeFails = false;
  goes.on = false;
  disposePty.mockClear();
});
afterEach(() => {
  goes.on = false;
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const archivedAt = () => loadHistory()[0].archivedAt;

describe('ship routes', () => {
  it('GET returns the preflight', async () => {
    const body = await (await app().request(`/api/sessions/${sessionIdFor(session)}/ship`)).json();
    expect(body.repos[0]).toMatchObject({ name: 'api', pr: { number: 5, headSha: SHA }, mergeBlockers: [], done: false });
  });

  it('merge requires the reviewed repos + SHAs', async () => {
    const id = sessionIdFor(session);
    for (const repos of [
      undefined,
      [],
      [{ name: 'api' }],
      [{ name: 'api', headSha: 'not-a-sha!' }],
      [
        { name: 'api', headSha: SHA },
        { name: 'api', headSha: SHA },
      ],
    ]) {
      expect((await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos })).status).toBe(400);
    }
    expect(merged).toEqual([]);
  });

  it('a successful merge that leaves every repo done archives the session and stops its Claude', async () => {
    const id = sessionIdFor(session);
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'api', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: true, allDone: true, results: [{ ok: true, merged: true }] });
    expect(disposePty).toHaveBeenCalledWith(id);
    expect(archivedAt()).toBeTruthy();
    expect(changed).toEqual([id]);
    expect(readArchive(id)?.archivedBy).toBe('shipped');
  });

  it('a partial group merge does NOT archive — the rest of the group is still open', async () => {
    const wt = path.join(home, 'shop');
    useSession({
      target: 'shop',
      branch: 'feat/x',
      isGroup: true,
      paths: [path.join(wt, 'backend'), path.join(wt, 'frontend')],
      createdAt: 'x',
      lastAccessedAt: 'x',
    });
    const id = sessionIdFor(session);
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'backend', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: false, allDone: false });
    expect(merged).toEqual([path.join(wt, 'backend')]);
    expect(archivedAt()).toBeUndefined();
    expect(disposePty).not.toHaveBeenCalled();
  });

  it('merging the last open repo of a partly merged group archives it', async () => {
    const wt = path.join(home, 'shop');
    useSession({
      target: 'shop',
      branch: 'feat/x',
      isGroup: true,
      paths: [path.join(wt, 'backend'), path.join(wt, 'frontend')],
      createdAt: 'x',
      lastAccessedAt: 'x',
    });
    repoState[path.join(wt, 'backend')] = 'merged';
    const id = sessionIdFor(session);
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'frontend', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: true, allDone: true });
  });

  it('a "merge" that merged nothing never archives (reviewed bug)', async () => {
    repoState[session.paths[0]] = 'untouched';
    const id = sessionIdFor(session);
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'api', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: false });
    expect(archivedAt()).toBeUndefined();
    expect(disposePty).not.toHaveBeenCalled();
  });

  it('a failed merge leaves it alone', async () => {
    mergeFails = true;
    const res = await post(app(), `/api/sessions/${sessionIdFor(session)}/ship`, {
      action: 'merge',
      repos: [{ name: 'api', headSha: SHA }],
    });
    expect(await res.json()).toMatchObject({ archived: false, results: [{ ok: false, message: 'Head branch was modified' }] });
    expect(archivedAt()).toBeUndefined();
  });

  it('validates action and method; unknown session is 404', async () => {
    const id = sessionIdFor(session);
    expect((await post(app(), `/api/sessions/${id}/ship`, { action: 'deploy' })).status).toBe(400);
    expect(
      (await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', method: 'octopus', repos: [{ name: 'api', headSha: SHA }] }))
        .status,
    ).toBe(400);
    expect((await post(app(), '/api/sessions/nope/ship', { action: 'push' })).status).toBe(404);
  });

  it('archive / unarchive; re-entering with dirigent tree un-archives', async () => {
    const id = sessionIdFor(session);
    expect((await post(app(), `/api/sessions/${id}/archive`, { archived: true })).status).toBe(200);
    expect(archivedAt()).toBeTruthy();
    expect(readArchive(id)?.archivedBy).toBe('you');
    expect(disposePty).toHaveBeenCalledWith(id);
    await post(app(), `/api/sessions/${id}/archive`, { archived: false });
    expect(archivedAt()).toBeUndefined();
    await post(app(), `/api/sessions/${id}/archive`, { archived: true });
    await upsertSession('api', false, 'feat/x', session.paths);
    expect(archivedAt()).toBeUndefined();
    expect((await post(app(), `/api/sessions/${id}/archive`, {})).status).toBe(400);
    expect((await post(app(), '/api/sessions/nope/archive', { archived: true })).status).toBe(404);
  });

  it('an archive script that fails: archived anyway, its folder gone, and the warning comes back with the answer (SC11)', async () => {
    const id = sessionIdFor(session);
    const marker = path.join(home, 'archive-ran.txt');
    const probe = path.join(home, 'mark.cjs');
    fs.writeFileSync(probe, `require('fs').appendFileSync(process.argv[2], process.cwd() + '\\n'); process.exit(3);`);
    saveConfig({
      worktreesRoot: path.join(home, 'wts'),
      repos: { api: path.join(home, 'api') },
      groups: {},
      copyFiles: [],
      archiveScripts: { api: `"${process.execPath}" "${probe}" "${marker}"` },
    });
    goes.on = true;
    const where = fs.realpathSync(session.paths[0]);
    const res = await post(app(), `/api/sessions/${id}/archive`, { archived: true });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; warnings?: string[] };
    expect(body.ok).toBe(true);
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings?.[0]).toMatch(/^The archive script of api exited with code 3 — see /);
    // Once, in the worktree, before it went.
    expect(fs.readFileSync(marker, 'utf8').trim().split('\n')).toEqual([where]);
    expect(fs.existsSync(session.paths[0])).toBe(false);
    expect(archivedAt()).toBeTruthy();
    expect(readArchive(id)?.worktreeRemoved).toBe(true);
  });

  it('restore of a worktree git removed only in part (a folder with no git left in it) makes it again, not just un-archives', async () => {
    const id = sessionIdFor(session);
    const create = vi.fn(async () => ({ ok: true as const, branch: session.branch, launchDir: session.paths[0], paths: session.paths }));
    const a = new Hono();
    mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: () => {}, run, create });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(create).not.toHaveBeenCalled(); // still a worktree: un-archived as it is
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(path.join(session.paths[0], '.git'));
    await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(create).toHaveBeenCalledWith({ target: session.target, branch: session.branch }, expect.anything());
  });

  it("a Restore's warnings (a repo not set up) come back with it, to be shown where you clicked", async () => {
    const id = sessionIdFor(session);
    const warned = ['not in your config any more, so not set up: docs'];
    const create = vi.fn(async () => ({
      ok: true as const,
      branch: session.branch,
      launchDir: session.paths[0],
      paths: session.paths,
      warnings: warned,
    }));
    const a = new Hono();
    mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: () => {}, run, create });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(session.paths[0], { recursive: true });
    const res = await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, warnings: warned });
  });

  it("a Restore that can't make the worktree says why, not 'unknown session'", async () => {
    const id = sessionIdFor(session);
    const create = vi.fn(async () => ({ ok: false as const, error: 'a file in it is in use: close it and try again' }));
    const a = new Hono();
    mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: () => {}, run, create });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(session.paths[0], { recursive: true });
    const res = await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Couldn't restore it: a file in it is in use: close it and try again" });
  });

  it('a Restore held up by what still runs from the old folder names it (409), and stops it when asked to', async () => {
    const id = sessionIdFor(session);
    const create = vi.fn(async () => ({ ok: true as const, branch: session.branch, launchDir: session.paths[0], paths: session.paths }));
    const dir = session.paths[0];
    const vite = {
      pid: 35464,
      ppid: 1,
      name: 'node.exe',
      exe: null,
      command: `node ${path.join(dir, 'node_modules', 'vite', 'bin', 'vite.js')} --mode demo`,
    };
    let running = true;
    const holders = vi.fn(async () => ({ stoppable: running ? [vite] : [], others: [] }));
    const stopHolders = vi.fn(async () => {
      running = false;
      return ['node … (PID 35464)'];
    });
    const a = new Hono();
    mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: () => {}, run, create, holders, stopHolders });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(path.join(dir, '.git')); // what git left: a folder with no git in it

    const res = await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { holders: string[]; error: string };
    expect(body.holders).toHaveLength(1);
    expect(body.holders[0]).toContain('vite.js --mode demo (PID 35464)');
    expect(body.error).toContain('still running from its old folder');
    expect(create).not.toHaveBeenCalled();
    expect(stopHolders).not.toHaveBeenCalled(); // never without being asked

    expect((await post(a, `/api/sessions/${id}/archive`, { archived: false, stopHolders: true })).status).toBe(200);
    expect(stopHolders).toHaveBeenCalledWith([dir]);
    expect(create).toHaveBeenCalled();
  });

  it('a failed Restore looks at the processes once (a look takes seconds on Windows)', async () => {
    const id = sessionIdFor(session);
    const create = vi.fn(async () => ({ ok: false as const, error: 'in use' }));
    const holders = vi.fn(async () => ({ stoppable: [], others: [] }));
    const a = new Hono();
    mountShipRoutes(a, { broadcast: (e) => events.push(e), onRepoChanged: () => {}, run, create, holders });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(path.join(session.paths[0], '.git'));
    expect((await post(a, `/api/sessions/${id}/archive`, { archived: false })).status).toBe(500);
    expect(holders).toHaveBeenCalledTimes(1);
  });

  it("a Restore that fails with the folder in use names what has it open (an editor: the user's to close)", async () => {
    const id = sessionIdFor(session);
    const create = vi.fn(async () => ({ ok: false as const, error: 'a file in it is in use: close it and try again' }));
    const code = { pid: 500, ppid: 1, name: 'Code.exe', exe: 'C:\\VS Code\\Code.exe', command: `"Code.exe" "${session.paths[0]}"` };
    const a = new Hono();
    mountShipRoutes(a, {
      broadcast: (e) => events.push(e),
      onRepoChanged: () => {},
      run,
      create,
      holders: async () => ({ stoppable: [], others: [code] }),
    });
    saveHistory([{ ...session, archivedAt: '2026-10-07T14:51:42.489Z' }]);
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'api') }, groups: {}, copyFiles: [] });
    fs.rmSync(path.join(session.paths[0], '.git'));
    const res = await post(a, `/api/sessions/${id}/archive`, { archived: false });
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toMatch(/in use: close it and try again \(open there: code .*\(PID 500\)\)$/);
  });

  it('archive refuses with what is still waiting (409), and goes ahead with force', async () => {
    const id = sessionIdFor(session);
    rememberSent(id, [{ threadId: 'PRRT_abcdef', repo: 'api', prNumber: 5, url: 'u', where: null, reviewer: 'r', excerpt: 'e' }]);
    saveDraft(id, 'PRRT_abcdef', 'Fixed in abc');
    const res = await post(app(), `/api/sessions/${id}/archive`, { archived: true });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ blocked: ['1 reply to post on review threads'] });
    expect(archivedAt()).toBeUndefined();
    expect(disposePty).not.toHaveBeenCalled();
    expect((await post(app(), `/api/sessions/${id}/archive`, { archived: true, force: true })).status).toBe(200);
    expect(archivedAt()).toBeTruthy();
  });

  it('Ship’s merge archives even with a reply draft waiting — the merge decides it, and the draft is kept', async () => {
    const id = sessionIdFor(session);
    rememberSent(id, [{ threadId: 'PRRT_abcdef', repo: 'api', prNumber: 5, url: 'u', where: null, reviewer: 'r', excerpt: 'e' }]);
    saveDraft(id, 'PRRT_abcdef', 'Fixed in abc');
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'api', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: true, allDone: true });
    expect(archivedAt()).toBeTruthy();
    const { listReplies } = await import('../../../src/core/pr/pr-replies.js');
    expect(listReplies(id).find((r) => r.threadId === 'PRRT_abcdef')).toMatchObject({ status: 'draft', draft: 'Fixed in abc' });
  });

  it('a session you asked to keep is not archived by Ship’s merge; the route sets and clears it', async () => {
    const id = sessionIdFor(session);
    expect((await post(app(), `/api/sessions/${id}/keep`, { keep: true })).status).toBe(200);
    expect(findSession(loadHistory(), 'api', 'feat/x')?.keepAfterMerge).toBe(true);
    expect(events).toContain('sessions-changed');
    const res = await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'api', headSha: SHA }] });
    expect(await res.json()).toMatchObject({ archived: false, allDone: true, results: [{ ok: true, merged: true }] });
    expect(archivedAt()).toBeUndefined();
    expect(disposePty).not.toHaveBeenCalled();
    // Back to the usual; anything but a boolean, or an unknown session, is refused.
    await post(app(), `/api/sessions/${id}/keep`, { keep: false });
    expect(findSession(loadHistory(), 'api', 'feat/x')?.keepAfterMerge).toBeUndefined();
    expect((await post(app(), `/api/sessions/${id}/keep`, { keep: 'yes' })).status).toBe(400);
    expect((await post(app(), '/api/sessions/nope/keep', { keep: true })).status).toBe(404);
  });

  it('a Restore counts as entering it; one archived for its merge is kept from then on (reported: archived again by the next sweep)', async () => {
    const id = sessionIdFor(session);
    const row = () => findSession(loadHistory(), 'api', 'feat/x')!;
    // Archived by you: restored, entered now, and still archived by itself once its PR merges.
    await post(app(), `/api/sessions/${id}/archive`, { archived: true });
    expect(row().lastAccessedAt).toBe('x');
    await post(app(), `/api/sessions/${id}/archive`, { archived: false });
    expect(Date.now() - Date.parse(row().lastAccessedAt)).toBeLessThan(60_000);
    expect(row().keepAfterMerge).toBeUndefined();
    // Archived by Ship's merge: restoring it says you still want it.
    await post(app(), `/api/sessions/${id}/ship`, { action: 'merge', repos: [{ name: 'api', headSha: SHA }] });
    expect(readArchive(id)?.archivedBy).toBe('shipped');
    await post(app(), `/api/sessions/${id}/archive`, { archived: false });
    expect(row().archivedAt).toBeUndefined();
    expect(row().keepAfterMerge).toBe(true);
  });

  it('names a session, and an empty name goes back to the automatic one', async () => {
    const id = sessionIdFor(session);
    expect((await post(app(), `/api/sessions/${id}/title`, { title: '  Key rotation ' })).status).toBe(200);
    expect(findSession(loadHistory(), 'api', 'feat/x')?.title).toBe('Key rotation');
    await post(app(), `/api/sessions/${id}/title`, { title: '' });
    expect(findSession(loadHistory(), 'api', 'feat/x')?.title).toBeUndefined();
    expect((await post(app(), `/api/sessions/${id}/title`, { title: 3 })).status).toBe(400);
  });
});
