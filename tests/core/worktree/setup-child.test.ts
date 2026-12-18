import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { git } from '../../../src/core/git/git.js';
import { saveConfig, type WorkConfig } from '../../../src/core/platform/config.js';
import { findSession, loadHistory, removeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { isSettingUp, setupState } from '../../../src/core/worktree/repo-scripts.js';
import {
  SETUP_CREATED,
  SETUP_UNKNOWN_WARNING,
  SETUP_WARNINGS,
  baseArgs,
  childArgs,
  createInChild,
  createInProcess,
  invalidRequest,
  oneAtATime,
  setupCreatedKnown,
  type CreateResult,
} from '../../../src/core/worktree/setup-child.js';

async function waitFor(ok: () => boolean, ms = 15_000): Promise<void> {
  const until = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > until) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'bin.ts');

describe('the child run, as argv (pure)', () => {
  it('target, branch, --setup-only, each base, the Jira key and the name', () => {
    expect(baseArgs({ default: 'dev', perRepo: { web: 'feat/x' } })).toEqual(['--base=dev', '--base=web=feat/x']);
    expect(childArgs({ target: 'api', branch: 'feat/a', base: { perRepo: {} }, issueKey: 'PAY-1', name: ' Retry ' })).toEqual([
      'tree',
      'api',
      'feat/a',
      '--setup-only',
      '--issue-key=PAY-1',
      '--name=Retry',
    ]);
    expect(childArgs({ target: 'api' })).toEqual(['tree', 'api', '--setup-only']); // the repo's own checkout
    // A new session's own repos (a fork of a session folder).
    expect(childArgs({ target: 'shop', branch: 'feat/a', repos: ['api', 'web'] })).toEqual([
      'tree',
      'shop',
      'feat/a',
      '--setup-only',
      '--repos=api,web',
    ]);
  });

  it('a Claude account goes as --account=<name>, a name that would read as a flag is refused', () => {
    expect(childArgs({ target: 'api', branch: 'feat/a', account: 'work' })).toEqual([
      'tree',
      'api',
      'feat/a',
      '--setup-only',
      '--account=work',
    ]);
    expect(childArgs({ target: 'api', branch: 'feat/a' })).not.toContain('--account=undefined');
    expect(invalidRequest({ target: 'api', branch: 'b', account: '--fresh' })).toMatch(/not a Claude account/);
    expect(invalidRequest({ target: 'api', branch: 'b', account: 'work' })).toBeNull();
  });

  it("what the child's command line would misread as a flag is refused before anything runs", () => {
    expect(invalidRequest({ target: 'api', branch: '--fresh' })).toMatch(/not a valid branch name/);
    expect(invalidRequest({ target: '-x' })).toMatch(/not a project/);
    expect(invalidRequest({ target: 'api', branch: 'b', base: { default: '--x', perRepo: {} } })).toMatch(/not a valid base/);
    expect(invalidRequest({ target: 'api', branch: 'feat/a', name: '--fresh' })).toBeNull(); // a name is a value (--name=…)
    expect(invalidRequest({ target: 'api', branch: 'b', repos: ['api', '--x'] })).toMatch(/not a repo/);
    expect(invalidRequest({ target: 'api', branch: 'b', repos: ['a,b'] })).toMatch(/not a repo/);
    expect(invalidRequest({ target: 'api', branch: 'b', repos: ['api', 'web'] })).toBeNull();
  });
});

describe('oneAtATime', () => {
  it('creations in one project run one after another; the same one asked twice gets one answer; other projects go at once', async () => {
    const order: string[] = [];
    const gates = new Map<string, () => void>();
    const fake = vi.fn((req: { target: string; branch?: string }) => {
      order.push(`start ${req.target}/${req.branch}`);
      return new Promise<CreateResult>((resolve) =>
        gates.set(`${req.target}/${req.branch}`, () => resolve({ ok: true, branch: req.branch ?? '', launchDir: '', paths: [] })),
      );
    });
    const create = oneAtATime(fake);
    const cfg = {} as WorkConfig;
    const a1 = create({ target: 'api', branch: 'a' }, cfg);
    const a1again = create({ target: 'api', branch: 'a' }, cfg);
    const a2 = create({ target: 'api', branch: 'b' }, cfg);
    const w = create({ target: 'web', branch: 'c' }, cfg);
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['start api/a', 'start web/c']); // api/b waits for api/a
    expect(a1again).toBe(a1);
    gates.get('api/a')!();
    await a1;
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['start api/a', 'start web/c', 'start api/b']);
    gates.get('api/b')!();
    gates.get('web/c')!();
    await Promise.all([a2, w]);
    expect(fake).toHaveBeenCalledTimes(3);
  });
});

describe('oneAtATime and the progress channel', () => {
  it("hands the output listener on to the creation (the dialog's progress comes through it)", async () => {
    const seen: string[] = [];
    const fake = vi.fn(async (_req: { target: string }, _cfg: WorkConfig, onOutput?: (c: string) => void) => {
      onOutput?.('[api] (api):\n');
      return { ok: true, branch: 'b', launchDir: '', paths: [] } as CreateResult;
    });
    await oneAtATime(fake)({ target: 'api', branch: 'b' }, {} as WorkConfig, (c) => seen.push(c));
    expect(seen).toEqual(['[api] (api):\n']);
  });
});

describe('createInChild (a real `dirigent tree --setup-only`, under tsx)', () => {
  let project: string;
  let config: WorkConfig;
  beforeAll(() => {
    project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-child-')));
    const repo = path.join(project, 'api');
    fs.mkdirSync(repo);
    git(['init', '-b', 'main'], repo);
    git(['config', 'user.email', 't@t.t'], repo);
    git(['config', 'user.name', 'T'], repo);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
    git(['add', '.'], repo);
    git(['commit', '-m', 'init', '--no-gpg-sign'], repo);
    const web = path.join(project, 'web');
    fs.mkdirSync(web);
    git(['init', '-b', 'main'], web);
    git(['config', 'user.email', 't@t.t'], web);
    git(['config', 'user.name', 'T'], web);
    fs.writeFileSync(path.join(web, 'w.txt'), 'w');
    git(['add', '.'], web);
    git(['commit', '-m', 'init', '--no-gpg-sign'], web);
    config = { worktreesRoot: path.join(project, 'wt'), repos: { api: repo, web }, groups: {}, copyFiles: [] };
    saveConfig(config); // the child reads it from the same (test) HOME
  });
  afterAll(() => fs.rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const create = createInChild(BIN, { execArgv: ['--import', 'tsx'], timeoutMs: 120_000 });
  /** A setup script any shell runs (cmd.exe too): appends its repo's alias to setup-ran.txt in its folder. */
  const appendScript = () => {
    const probe = path.join(project, 'setup-probe.cjs');
    fs.writeFileSync(probe, "require('fs').appendFileSync('setup-ran.txt', process.env.WORK_REPO + '\\n');\n");
    return `"${process.execPath}" "${probe}"`;
  };

  it("makes the worktree and its session, answering as in-process creation does — and the server's loop keeps turning meanwhile", async () => {
    let ticks = 0;
    const tick = setInterval(() => ticks++, 20);
    // A name that looks like a flag is still the name (passed as --name=…).
    const r = await create({ target: 'api', branch: 'feat/a', name: '--fresh' }, config);
    clearInterval(tick);
    expect(r).toMatchObject({ ok: true, branch: 'feat/a', paths: [path.join(config.worktreesRoot, 'api', 'feat-a')] });
    expect(fs.existsSync(path.join(config.worktreesRoot, 'api', 'feat-a', 'a.txt'))).toBe(true);
    expect(findSession(loadHistory(), 'api', 'feat/a')?.title).toBe('--fresh');
    // What the child warned about comes back with it (this repo has no upstream to pull its main from).
    expect(r.ok && r.warnings?.join(' ')).toMatch(/Could not pull 'main'/);
    expect(ticks).toBeGreaterThan(5); // nothing here waited on git
  }, 150_000);

  it('the branch the repo’s own folder is on opens that folder, as no branch does (reported: "main" was refused as already checked out)', async () => {
    const own = config.repos.web;
    // Through the child (dirigent web), and in process (the CLI): the same answer, no worktree made.
    const viaChild = await create({ target: 'web', branch: 'main' }, config);
    expect(viaChild).toMatchObject({ ok: true, branch: 'main', launchDir: own, paths: [own] });
    expect(await createInProcess({ target: 'web', branch: 'main' }, config)).toMatchObject({ ok: true, launchDir: own, paths: [own] });
    expect(fs.existsSync(path.join(config.worktreesRoot, 'web', 'main'))).toBe(false);
    expect(findSession(loadHistory(), 'web', 'main')?.paths).toEqual([own]);
    // With a base it is a fork, which a branch that exists can't be: refused as before, not opened.
    const forked = await createInProcess({ target: 'web', branch: 'main', base: { default: 'main', perRepo: {} } }, config);
    expect(forked.ok).toBe(false);
    // The tests after this one make their own session on that folder.
    await removeSession('web', 'main');
  }, 150_000);

  it("a new session's own repos (--repos): made as a session folder holding them", async () => {
    const r = await create({ target: 'api', branch: 'feat/r', repos: ['api', 'web'] }, config);
    const folder = path.join(config.worktreesRoot, 'api', 'feat-r');
    expect(r).toMatchObject({ ok: true, launchDir: folder, paths: [path.join(folder, 'api'), path.join(folder, 'web')] });
    expect(findSession(loadHistory(), 'api', 'feat/r')).toMatchObject({ isGroup: true, repos: ['api', 'web'] });
    // In process (the CLI, tests) the same warnings come back as from the child.
    const here = await createInProcess({ target: 'web', branch: 'feat/ip' }, config);
    expect(here.ok && here.warnings?.join(' ')).toMatch(/Could not pull 'main'/);
    const unknown = await createInProcess({ target: 'api', branch: 'feat/s', repos: ['api', 'nope'] }, config);
    expect(unknown).toEqual({ ok: false, error: expect.stringContaining('not in your config: nope') });
  }, 150_000);

  it('a new session records the account it is made on (--account), a default one when none is asked, and an unknown one is refused', async () => {
    const accountsConfig = { ...config, claudeAccounts: { work: path.join(project, 'acc-work') } };
    saveConfig(accountsConfig);
    try {
      const made = await create({ target: 'api', branch: 'feat/acc', account: 'work' }, accountsConfig);
      expect(made).toMatchObject({ ok: true });
      expect(findSession(loadHistory(), 'api', 'feat/acc')?.account).toBe('work');
      await create({ target: 'web', branch: 'feat/acc2' }, accountsConfig);
      expect(findSession(loadHistory(), 'web', 'feat/acc2')?.account).toBe('default');
      // Coming back to it asking for another: it keeps its own.
      await create({ target: 'api', branch: 'feat/acc', account: 'default' }, accountsConfig);
      expect(findSession(loadHistory(), 'api', 'feat/acc')?.account).toBe('work');
      // The base checkout is a session too.
      expect(await createInProcess({ target: 'web', account: 'work' }, accountsConfig)).toMatchObject({ ok: true });
      expect(loadHistory().find((s) => s.target === 'web' && s.paths[0] === config.repos.web)?.account).toBe('work');
      // Unknown: refused by the child with why, in process too — and no worktree made.
      const bad = await create({ target: 'api', branch: 'feat/nope', account: 'nope' }, accountsConfig);
      expect(!bad.ok && bad.error).toMatch(/Unknown Claude Code account: nope/);
      expect(await createInProcess({ target: 'api', branch: 'feat/nope', account: 'nope' }, accountsConfig)).toEqual({
        ok: false,
        error: expect.stringContaining('Unknown Claude Code account: nope'),
      });
      expect(findSession(loadHistory(), 'api', 'feat/nope')).toBeUndefined();
      expect(fs.existsSync(path.join(config.worktreesRoot, 'api', 'feat-nope'))).toBe(false);
    } finally {
      saveConfig(config);
    }
  }, 150_000);

  it('runs the setup scripts of the worktrees the call made in THIS process (never the child), as its setup mode says; coming back runs none', async () => {
    // Appends: a second run anywhere (the child too) would add a line.
    const append = appendScript();
    const withScripts: WorkConfig = { ...config, setupScripts: { api: append, web: append } };
    saveConfig(withScripts);
    try {
      // Through the child (dirigent web), waited on: the child made api's worktree and said so; the script ran here.
      const r = await create({ target: 'api', branch: 'feat/setup', setup: 'await' }, withScripts);
      const wt = path.join(config.worktreesRoot, 'api', 'feat-setup');
      expect(r).toMatchObject({ ok: true, created: ['api'], setupRun: { state: 'done', owner: process.pid } });
      expect(fs.readFileSync(path.join(wt, 'setup-ran.txt'), 'utf8')).toBe('api\n');
      const id = sessionIdFor({ target: 'api', branch: 'feat/setup' });
      const first = setupState(id);
      expect(first).toMatchObject({ state: 'done', owner: process.pid, repos: [{ alias: 'api', exitCode: 0 }] });
      // Opened again: nothing made, nothing run.
      const back = await create({ target: 'api', branch: 'feat/setup', setup: 'await' }, withScripts);
      expect(back).toMatchObject({ ok: true, created: [] });
      expect(back.ok && back.setupRun).toBeUndefined();
      expect(setupState(id)?.startedAt).toBe(first?.startedAt);
      expect(fs.readFileSync(path.join(wt, 'setup-ran.txt'), 'utf8')).toBe('api\n');

      // In process, the default (background): not waited on, but claimed before it returns — a start asked for now waits.
      const bg = await createInProcess({ target: 'web', branch: 'feat/setup-bg' }, withScripts);
      expect(bg).toMatchObject({ ok: true, created: ['web'] });
      expect(bg.ok && bg.setupRun).toBeUndefined();
      const bgId = sessionIdFor({ target: 'web', branch: 'feat/setup-bg' });
      expect(isSettingUp(bgId)).toBe(true);
      await waitFor(() => !isSettingUp(bgId));
      expect(setupState(bgId)).toMatchObject({ state: 'done', owner: process.pid });
      expect(fs.readFileSync(path.join(bg.ok ? bg.paths[0] : '', 'setup-ran.txt'), 'utf8')).toBe('web\n');

      // `none` (dirigent move import): made, nothing run or recorded.
      const none = await createInProcess({ target: 'web', branch: 'feat/setup-none', setup: 'none' }, withScripts);
      expect(none).toMatchObject({ ok: true, created: ['web'] });
      expect(setupState(sessionIdFor({ target: 'web', branch: 'feat/setup-none' }))).toBeNull();
      expect(fs.existsSync(path.join(none.ok ? none.paths[0] : '', 'setup-ran.txt'))).toBe(false);
    } finally {
      saveConfig(config);
    }
  }, 150_000);

  it('a child that said nothing of what it made runs no setup script and the create result says so; one that said `[]` is the normal nothing-new', async () => {
    const withScripts: WorkConfig = { ...config, setupScripts: { api: appendScript() } };
    saveConfig(withScripts);
    try {
      // The worktree and its session, made here with nothing run.
      expect(await createInProcess({ target: 'api', branch: 'feat/unknown', setup: 'none' }, withScripts)).toMatchObject({
        ok: true,
        created: ['api'],
      });
      const wt = path.join(config.worktreesRoot, 'api', 'feat-unknown');
      const id = sessionIdFor({ target: 'api', branch: 'feat/unknown' });
      // A "work" that succeeds but prints no `work-setup-created` line: whether it made the worktree can't be told.
      const silent = path.join(project, 'silent.mjs');
      fs.writeFileSync(silent, `console.log('Worktree path: x');\nconsole.log('${SETUP_WARNINGS}[]');\n`);
      const r = await createInChild(silent, { execArgv: [] })({ target: 'api', branch: 'feat/unknown', setup: 'await' }, withScripts);
      expect(r).toMatchObject({ ok: true, warnings: [SETUP_UNKNOWN_WARNING] });
      expect(r.ok && r.created).toBeUndefined();
      expect(r.ok && r.setupRun).toBeUndefined();
      expect(setupState(id)).toBeNull();
      expect(fs.existsSync(path.join(wt, 'setup-ran.txt'))).toBe(false);
      // `[]`: it made nothing new — nothing runs, nothing is said.
      const none = path.join(project, 'none.mjs');
      fs.writeFileSync(none, `console.log('${SETUP_CREATED}[]');\n`);
      const n = await createInChild(none, { execArgv: [] })({ target: 'api', branch: 'feat/unknown', setup: 'await' }, withScripts);
      expect(n).toMatchObject({ ok: true, created: [] });
      expect(n.ok && n.warnings).toBeUndefined();
      expect(setupState(id)).toBeNull();
      expect(fs.existsSync(path.join(wt, 'setup-ran.txt'))).toBe(false);
    } finally {
      saveConfig(config);
    }
  }, 150_000);

  it("the repo's own checkout with no branch; a failure says why (the child's own error)", async () => {
    expect(await create({ target: 'api' }, config)).toMatchObject({ ok: true, branch: 'main', paths: [config.repos.api] });
    const bad = await create({ target: 'nope', branch: 'feat/b' }, config);
    expect(bad).toMatchObject({ ok: false });
    expect(!bad.ok && bad.error).toMatch(/nope/);
    expect(await createInProcess({ target: 'nope', branch: 'feat/b' }, config)).toMatchObject({ ok: false });
    // A branch that would be read as a flag: refused, no run, no base checkout opened instead.
    expect(await create({ target: 'api', branch: '--fresh' }, config)).toEqual({
      ok: false,
      error: expect.stringContaining('not a valid branch name'),
    });
  }, 150_000);
});

describe('setupWarningsOf (what a --setup-only child warned about)', () => {
  it('its last warnings line; none without one or with a broken one', async () => {
    const { setupWarningsOf, SETUP_WARNINGS } = await import('../../../src/core/worktree/setup-child.js');
    expect(setupWarningsOf(`noise\n${SETUP_WARNINGS}["a"]\n${SETUP_WARNINGS}["b","c"]\n`)).toEqual(['b', 'c']);
    expect(setupWarningsOf('Worktree path: x\n')).toEqual([]);
    expect(setupWarningsOf(`${SETUP_WARNINGS}{not json`)).toEqual([]);
    expect(setupWarningsOf(`${SETUP_WARNINGS}[1,"x"]`)).toEqual(['x']);
  });

  it('its sibling line names the worktrees it made; a child that printed none made none', async () => {
    const { setupCreatedOf, SETUP_CREATED, SETUP_WARNINGS } = await import('../../../src/core/worktree/setup-child.js');
    expect(setupCreatedOf(`Worktree path: x\n${SETUP_WARNINGS}["w"]\n${SETUP_CREATED}["api","web"]\n`)).toEqual(['api', 'web']);
    expect(setupCreatedOf(`${SETUP_WARNINGS}["w"]\n`)).toEqual([]);
    expect(setupCreatedOf(`${SETUP_CREATED}[]`)).toEqual([]);
    expect(setupCreatedOf(`${SETUP_CREATED}not json`)).toEqual([]);
  });

  it('setupCreatedKnown tells a child that said nothing of it (null: unknown) from one that made none ([])', () => {
    expect(setupCreatedKnown(`Worktree path: x\n${SETUP_WARNINGS}["w"]\n`)).toBeNull();
    expect(setupCreatedKnown(`${SETUP_CREATED}not json`)).toBeNull();
    expect(setupCreatedKnown(`${SETUP_CREATED}{"api":1}`)).toBeNull();
    expect(setupCreatedKnown(`${SETUP_CREATED}[]`)).toEqual([]);
    expect(setupCreatedKnown(`${SETUP_WARNINGS}[]\n${SETUP_CREATED}["api","web"]\n`)).toEqual(['api', 'web']);
  });
});

describe('after a child that took too long', () => {
  it("prunes what git left half-registered in the repos it was asked for (a fork's own, with no row yet)", async () => {
    const { createInChild } = await import('../../../src/core/worktree/setup-child.js');
    const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-child-timeout-')));
    try {
      const web = path.join(project, 'web');
      fs.mkdirSync(web);
      git(['init', '-q', '-b', 'main'], web);
      fs.writeFileSync(path.join(web, 'w.txt'), 'w');
      git(['add', '.'], web);
      git(['-c', 'user.email=t@t.t', '-c', 'user.name=T', 'commit', '-q', '-m', 'init', '--no-gpg-sign'], web);
      // A half-made worktree: registered, its folder gone.
      const half = path.join(project, 'wt', 'docs', 'feat-f', 'web');
      git(['worktree', 'add', '-q', '-b', 'feat/f', half], web);
      fs.rmSync(half, { recursive: true, force: true });
      expect(git(['worktree', 'list'], web).stdout).toContain('feat-f');
      const config: WorkConfig = { worktreesRoot: path.join(project, 'wt'), repos: { web }, groups: {}, copyFiles: [] };
      // A "work" that never answers.
      const slow = path.join(project, 'slow.mjs');
      fs.writeFileSync(slow, 'setTimeout(() => {}, 60_000);\n');
      const r = await createInChild(slow, { execArgv: [], timeoutMs: 300 })({ target: 'docs', branch: 'feat/f', repos: ['web'] }, config);
      expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/took too long/) });
      expect(git(['worktree', 'list'], web).stdout).not.toContain('feat-f');
    } finally {
      fs.rmSync(project, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 60_000);
});
