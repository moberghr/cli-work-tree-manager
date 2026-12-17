import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, saveConfig } from '../../src/core/platform/config.js';
import { configCommand } from '../../src/commands/config.js';
import { parseRepoSetting } from '../../src/commands/shared/config-repo.js';

/** `dirigent config repo | ignore | root`: the Repos page's per-repo Settings, Ignore and folders to scan, on config.json. */

let home: string;
let repoDir: string;
const out: string[] = [];
const errors: string[] = [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'config-repo-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  repoDir = path.join(home, 'repos', 'api');
  fs.mkdirSync(repoDir, { recursive: true });
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: repoDir }, groups: {}, copyFiles: [] });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (action: string, extra: string[], opts: Record<string, unknown> = {}) =>
  (configCommand.handler as (argv: unknown) => Promise<void>)({ action, _: ['config', ...extra], ...opts });
/** What these tests read of config.json. */
type Raw = {
  devCommands?: unknown;
  setupScripts?: unknown;
  archiveScripts?: unknown;
  reviews: { projects: unknown };
  prWatch: { requiredChecks: unknown };
  ignoredRepos?: unknown;
  scanRoots: string[];
};
const raw = () => JSON.parse(fs.readFileSync(path.join(home, '.dirigent', 'config.json'), 'utf8')) as Raw;

describe('dirigent config repo', () => {
  it('shows its settings; --json gives them', async () => {
    await run('repo', ['api'], { json: true });
    expect(JSON.parse(out.join(''))).toMatchObject({ alias: 'api', path: repoDir, devCommand: null, reviews: null });
  });

  it('--set and --unset write the same keys the Settings panel does', async () => {
    await run('repo', ['api'], { set: ['devCommand=npm run dev', 'reviews=all', 'requiredChecks=["build","test (ubuntu, 22)"]'] });
    expect(process.exitCode).toBeUndefined();
    expect(raw().devCommands).toEqual({ api: 'npm run dev' });
    expect(raw().reviews.projects).toEqual({ api: 'all' });
    expect(raw().prWatch.requiredChecks).toEqual({ api: ['build', 'test (ubuntu, 22)'] });
    await run('repo', ['api'], { unset: ['devCommand'] });
    expect(raw().devCommands).toBeUndefined();
    expect(loadConfig()!.repos.api).toBe(repoDir);
  });

  it('shows and sets setupScript and archiveScript, --unset takes them out', async () => {
    await run('repo', ['api'], { set: ['setupScript=npm ci && npm run build', 'archiveScript=./bye.sh'] });
    expect(process.exitCode).toBeUndefined();
    expect(raw().setupScripts).toEqual({ api: 'npm ci && npm run build' });
    expect(raw().archiveScripts).toEqual({ api: './bye.sh' });
    expect(out.join('\n')).toContain('npm ci && npm run build');
    out.length = 0;
    await run('repo', ['api'], { json: true });
    expect(JSON.parse(out.join(''))).toMatchObject({ setupScript: 'npm ci && npm run build', archiveScript: './bye.sh' });
    await run('repo', ['api'], { unset: ['setupScript', 'archiveScript'] });
    expect(raw().setupScripts).toBeUndefined();
    expect(raw().archiveScripts).toBeUndefined();
  });

  it('a value that does not fit, an unknown key or repo: refused, exit 1', async () => {
    await run('repo', ['api'], { set: ['reviews=sometimes'] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await run('repo', ['api'], { set: ['nope=1'] });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await run('repo', ['web'], {});
    expect(errors.join('\n')).toContain("web isn't one of your repos");
    expect(process.exitCode).toBe(1);
  });

  it('parseRepoSetting: a list is JSON or one entry, never split at commas', () => {
    expect(parseRepoSetting('requiredChecks=build (a, b)')).toEqual({ key: 'requiredChecks', value: ['build (a, b)'] });
    expect(parseRepoSetting('color=blue')).toEqual({ key: 'color', value: 'blue' });
    expect(parseRepoSetting('color')).toHaveProperty('error');
  });
});

describe('dirigent config ignore / root', () => {
  it('ignore and --off', async () => {
    const other = path.join(home, 'repos', 'old');
    await run('ignore', [other]);
    expect(raw().ignoredRepos).toEqual([path.resolve(other)]);
    await run('ignore', [other], { off: true });
    expect(raw().ignoredRepos).toEqual([]);
  });

  it('root adds a folder to scan; one that is not a folder is refused', async () => {
    const folder = path.join(home, 'repos');
    await run('root', [folder]);
    expect(raw().scanRoots).toContain(path.resolve(folder));
    await run('root', [path.join(home, 'missing')]);
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toContain('is not a folder');
  });
});
