import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';

/**
 * `dirigent time --log` writes to Jira under the `dirigent review submit` rule (security.md §1.7): without `--yes` only what
 * it would write and a token of it; `--yes <token>` writes it, and only while that is still what would go.
 */
const h = vi.hoisted(() => ({ ms: 75 * 60_000, post: vi.fn(async () => 'w1') }));
vi.mock('../../src/core/conversations/work-time-source.js', () => ({
  sessionWorkTime: async () => ({ workedMs: h.ms, prompts: 1, byDay: [{ day: '2026-12-03', ms: h.ms }] }),
}));
vi.mock('../../src/core/jira/jira-worklog.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/jira/jira-worklog.js')>()),
  jiraWorklogPoster: () => h.post,
}));

const { saveConfig } = await import('../../src/core/platform/config.js');
const { saveHistory } = await import('../../src/core/sessions/history.js');
const { loggedDays } = await import('../../src/core/jira/jira-worklog.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { timeCommand } = await import('../../src/commands/time.js');

let out: string[];
let err: string[];
beforeEach(() => {
  out = [];
  err = [];
  h.ms = 75 * 60_000;
  h.post.mockClear();
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void err.push(String(m)));
  const wt = path.join(os.homedir(), 'wt', 'api');
  fs.mkdirSync(wt, { recursive: true });
  const now = new Date().toISOString();
  saveHistory([{ target: 'api', branch: 'feat/w', isGroup: false, paths: [wt], createdAt: now, lastAccessedAt: now, issueKey: 'PAY-7' }]);
  saveConfig({
    worktreesRoot: '/w',
    repos: {},
    groups: {},
    copyFiles: [],
    jiraWorklog: { site: 'acme.atlassian.net', email: 'me@acme.hr', token: 'secret-token' },
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
});

const run = (args: string[]) =>
  yargs(['time', 'api', 'feat/w', '--log', ...args])
    .command(timeCommand)
    .strict()
    .fail(false)
    .parseAsync();
const tokenOf = () => /Token: (\w+)/.exec(out.join('\n'))?.[1];
const id = sessionIdFor({ target: 'api', branch: 'feat/w' });

describe('dirigent time --log', () => {
  it('without --yes: what it would write and its token, nothing written', async () => {
    await run([]);
    const text = out.join('\n');
    expect(text).toContain('In Jira (acme.atlassian.net, as me@acme.hr): 1h 15m on PAY-7 for 2026-12-03');
    expect(text).toContain('Nothing logged');
    expect(text).not.toContain('secret-token');
    expect(tokenOf()).toMatch(/^[0-9a-f]{12}$/);
    expect(h.post).not.toHaveBeenCalled();
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('--yes with the token writes it; then it is logged, so asking again has nothing to add', async () => {
    await run([]);
    const token = tokenOf()!;
    out.length = 0;
    await run(['--yes', token]);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(loggedDays(id)['2026-12-03']).toMatchObject({ issueKey: 'PAY-7', seconds: 75 * 60 });
    await run(['--yes', token]);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(err.join('\n')).toContain('Already logged');
  });

  it('a token of something else (or none) writes nothing and prints the new preview', async () => {
    await run([]);
    const token = tokenOf()!;
    h.ms = 2 * 3600_000; // worked more since the user said yes
    out.length = 0;
    await run(['--yes', token]);
    expect(h.post).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(err.join('\n')).toContain(`changed since token ${token}`);
    expect(tokenOf()).not.toBe(token);
    err.length = 0;
    await run(['--yes', '']);
    expect(h.post).not.toHaveBeenCalled();
    expect(err.join('\n')).toContain('--yes needs the token');
  });
});
