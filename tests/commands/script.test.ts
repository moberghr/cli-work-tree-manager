import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandModule } from 'yargs';

/** `dirigent script`: a session's setup script through dirigent web (faked). */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (route: string, body: unknown) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(route, body);
  }),
}));

const { upsertSession } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { saveConfig } = await import('../../src/core/platform/config.js');
const { scriptCommand } = await import('../../src/commands/script.js');
const { setupLogFile } = await import('../../src/core/worktree/repo-scripts.js');

let home: string;
let wt: string;
const out: string[] = [];
const errors: string[] = [];
const id = sessionIdFor({ target: 'api', branch: 'feat/x' });
const run = (argv: Record<string, unknown> = {}) => (scriptCommand as CommandModule).handler({ _: [], ...argv } as never);
const failed = {
  configured: true,
  run: {
    state: 'failed',
    startedAt: 's',
    endedAt: 'e',
    repos: [{ alias: 'api', command: 'x', exitCode: 3 }],
    waiting: false,
  },
};

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'script-cmd-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  vi.spyOn(process.stdout, 'write').mockImplementation((m: unknown) => (out.push(String(m)), true));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: true, body: {} });
  wt = path.join(home, 'wt', 'api', 'feat-x');
  fs.mkdirSync(wt, { recursive: true });
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: { api: path.join(home, 'repos', 'api') }, groups: {}, copyFiles: [] });
  await upsertSession('api', false, 'feat/x', [wt]);
  vi.spyOn(process, 'cwd').mockReturnValue(wt);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('dirigent script', () => {
  it('no flag: the state line; --json the state', async () => {
    answer = () => ({ ok: true, body: failed });
    await run();
    expect(calls).toEqual([{ method: 'GET', route: `/api/sessions/${id}/setup`, body: undefined }]);
    expect(out.join('\n')).toMatch(/failed.*api exit 3/);
    out.length = 0;
    await run({ json: true });
    expect(JSON.parse(out.join(''))).toEqual(failed);
  });

  it('says so when no script is configured', async () => {
    answer = () => ({ ok: true, body: { configured: false, run: null } });
    await run();
    expect(out.join('\n')).toContain('no setup script');
  });

  it('--log prints the log tail', async () => {
    fs.mkdirSync(path.dirname(setupLogFile(id)), { recursive: true });
    fs.writeFileSync(setupLogFile(id), 'npm ci done\n');
    await run({ log: true });
    expect(out.join('')).toContain('npm ci done');
  });

  it('--run and --stop go to their routes', async () => {
    answer = () => ({ ok: true, body: { ok: true, stopped: true } });
    await run({ run: true });
    expect(calls[0]).toMatchObject({ method: 'POST', route: `/api/sessions/${id}/setup/run` });
    calls.length = 0;
    await run({ stop: true });
    expect(calls[0]).toMatchObject({ method: 'POST', route: `/api/sessions/${id}/setup/stop` });
    expect(out.join('\n')).toContain('setup script stopped');
  });

  it('--run in a terminal follows to the end: exit code 1 when it failed', async () => {
    const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    try {
      answer = (_r, body) => (body === undefined ? { ok: true, body: failed } : { ok: true, body: { ok: true } });
      await run({ run: true });
      expect(process.exitCode).toBe(1);
    } finally {
      if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });

  it('a refusal is said on stderr with exit 1', async () => {
    answer = () => ({ ok: false, status: 409, error: 'its setup script is already running' });
    await run({ run: true });
    expect(errors.join('\n')).toContain('already running');
    expect(process.exitCode).toBe(1);
  });
});
