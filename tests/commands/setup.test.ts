import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const callWeb = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: callWeb,
}));
// The tools check starts processes (git --version, claude --version …): a fixed answer here.
vi.mock('../../src/core/setup/first-run.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/setup/first-run.js')>()),
  checkTools: async () => [
    { id: 'git', label: 'git', needed: true, ok: true, detail: 'git version 2.50' },
    { id: 'gh', label: 'GitHub CLI', needed: false, ok: false, detail: 'Optional: install gh' },
  ],
}));
import { setupCommand } from '../../src/commands/setup.js';
import { loadConfig, saveConfig } from '../../src/core/platform/config.js';

let home: string;
let out: string[];
const run = (argv: Record<string, unknown>) => (setupCommand.handler as (a: unknown) => Promise<void>)({ _: ['setup'], ...argv });
const text = () => out.join('\n');

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-cmd-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  process.exitCode = undefined;
  callWeb.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  process.exitCode = undefined;
});

describe('dirigent setup', () => {
  it('--json: not set up yet, with folders to suggest and the tools check; nothing asked of dirigent web', async () => {
    fs.mkdirSync(path.join(home, 'source', 'repos'), { recursive: true });
    await run({ json: true });
    const s = JSON.parse(text());
    expect(s).toMatchObject({ configured: false, worktreesRoot: null, repos: 0 });
    expect(s.suggested).toEqual({ reposFolder: path.join(home, 'source', 'repos'), worktreesRoot: path.join(home, 'source', 'worktrees') });
    expect(s.tools.map((t: { id: string }) => t.id)).toEqual(['git', 'gh']);
    expect(callWeb).not.toHaveBeenCalled();
  });

  it('shows the state in short, with the command that saves the suggested folders', async () => {
    fs.mkdirSync(path.join(home, 'source', 'repos'), { recursive: true });
    await run({});
    expect(text()).toContain('folders: not set');
    expect(text()).toContain(
      `dirigent setup --worktrees ${path.join(home, 'source', 'worktrees')} --repos ${path.join(home, 'source', 'repos')}`,
    );
    expect(text()).toContain('GitHub CLI');
  });

  it('--worktrees --repos saves the folders here when dirigent web is not running', async () => {
    const repos = path.join(home, 'code');
    fs.mkdirSync(repos);
    callWeb.mockResolvedValue({ ok: false, status: 0, error: 'none' });
    await run({ worktrees: path.join(home, 'wt'), repos, json: true });
    expect(process.exitCode).toBeUndefined();
    expect(loadConfig()?.worktreesRoot).toBe(path.join(home, 'wt'));
    expect(loadConfig()?.scanRoots).toEqual([repos]);
    expect(JSON.parse(text())).toMatchObject({ configured: true, worktreesRoot: path.join(home, 'wt'), reposFolder: repos });
  });

  it('goes through dirigent web when it runs (the dashboard hears of it), and prints its refusal', async () => {
    callWeb.mockResolvedValue({ ok: true, body: { ok: true } });
    saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [] });
    await run({ worktrees: '/w', repos: '/r' });
    expect(callWeb).toHaveBeenCalledWith('POST', '/api/setup', { worktreesRoot: '/w', reposFolder: '/r' });
    expect(text()).toContain('Folders saved');
    out = [];
    callWeb.mockResolvedValue({ ok: false, status: 400, error: "Repos folder: /r doesn't exist" });
    await run({ worktrees: '/w', repos: '/r' });
    expect(process.exitCode).toBe(1);
    expect(text()).toContain("doesn't exist");
  });

  it('a folder that cannot be one is refused, nothing saved', async () => {
    callWeb.mockResolvedValue({ ok: false, status: 0, error: 'none' });
    await run({ worktrees: 'relative', repos: home });
    expect(process.exitCode).toBe(1);
    expect(text()).toContain('full path');
    expect(loadConfig()).toBeNull();
  });

  it('needs both folders', async () => {
    await run({ worktrees: '/w' });
    expect(process.exitCode).toBe(1);
    expect(text()).toContain('Usage: dirigent setup');
    expect(callWeb).not.toHaveBeenCalled();
  });
});
