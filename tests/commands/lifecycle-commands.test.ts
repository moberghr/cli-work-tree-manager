import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandModule } from 'yargs';
import type { RepoShipState, ShipPreflight } from '../../src/core/api-types.js';

/** `work archive | ship | ci | title`: a session's lifecycle from a terminal (or its agent). work web is faked. */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string, body: unknown) => unknown = () => ({ ok: true, body: {} });
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route, body);
  }),
}));

const { setSessionArchived, upsertSession, loadHistory } = await import('../../src/core/sessions/history.js');
const { sessionIdFor } = await import('../../src/core/sessions/session-id.js');
const { archiveCommand } = await import('../../src/commands/archive.js');
const { shipCommand, parseHeads, mergeableHeads } = await import('../../src/commands/ship.js');
const { ciCommand } = await import('../../src/commands/ci.js');
const { titleCommand } = await import('../../src/commands/title.js');

let home: string;
const out: string[] = [];
const errors: string[] = [];
const id = sessionIdFor({ target: 'api', branch: 'feat/x' });
const NO_WEB = { ok: false, status: 0, error: 'work web is not running (start it with `work web`, or open the desktop app)' };

beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-cmds-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  vi.spyOn(process.stdout, 'write').mockImplementation((m: unknown) => (out.push(String(m)), true));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: true, body: {} });
  const wt = path.join(home, 'wt', 'api', 'feat-x');
  fs.mkdirSync(wt, { recursive: true });
  await upsertSession('api', false, 'feat/x', [wt]);
  vi.spyOn(process, 'cwd').mockReturnValue(wt);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (cmd: CommandModule, argv: Record<string, unknown> = {}) => (cmd.handler as (argv: unknown) => unknown)({ _: [], ...argv });

const repo = (over: Partial<RepoShipState> = {}): RepoShipState => ({
  name: 'api',
  path: '/x/api',
  branch: 'feat/x',
  localSha: 'abc1234def',
  dirtyFiles: 0,
  hasUpstream: true,
  tracksRemote: true,
  ahead: 0,
  behind: 0,
  pr: {
    number: 12,
    url: 'https://github.com/o/api/pull/12',
    state: 'OPEN',
    isDraft: false,
    mergeStateStatus: 'CLEAN',
    checks: 'pass',
    headSha: 'abc1234def',
  },
  done: false,
  mergeBlockers: [],
  commitsVsBase: 2,
  ...over,
});

describe('work archive', () => {
  it("archives this folder's session through work web", async () => {
    await run(archiveCommand);
    expect(calls).toEqual([{ method: 'POST', route: `/api/sessions/${id}/archive`, body: { archived: true } }]);
    expect(out.join('\n')).toContain('api · feat/x: archived');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('refused while work waits in it: says what, and how to go ahead (exit 1); --force goes ahead', async () => {
    answer = () => ({ ok: false, status: 409, error: 'Not archived: 2 replies to post on review threads.' });
    await run(archiveCommand, { target: 'api', branch: 'feat/x' });
    expect(errors.join('\n')).toContain('2 replies to post on review threads');
    expect(errors.join('\n')).toContain('work archive --force api feat/x');
    expect(process.exitCode).toBe(1);
    answer = () => ({ ok: true, body: { ok: true } });
    await run(archiveCommand, { force: true });
    expect(calls.at(-1)?.body).toEqual({ archived: true, force: true });
  });

  it('--off restores an archived one (agent not started); a restore held up names --stop-holders', async () => {
    await setSessionArchived('api', 'feat/x', true);
    answer = () => ({ ok: false, status: 409, error: "Couldn't restore it: still running from its old folder: node (4242)" });
    await run(archiveCommand, { off: true });
    expect(calls.at(-1)?.body).toEqual({ archived: false });
    expect(errors.join('\n')).toContain('node (4242)');
    expect(errors.join('\n')).toContain('work archive --off --stop-holders');
    process.exitCode = 0;
    answer = () => ({ ok: true, body: { ok: true, warnings: ['setup skipped'] } });
    await run(archiveCommand, { off: true, 'stop-holders': true });
    expect(calls.at(-1)?.body).toEqual({ archived: false, stopHolders: true });
    expect(out.join('\n')).toContain('restored');
    expect(errors.join('\n')).toContain('setup skipped');
  });

  it('archiving an archived one, or restoring one that is not, is refused before work web is asked', async () => {
    await run(archiveCommand, { off: true });
    expect(errors.at(-1)).toContain('is not archived');
    await setSessionArchived('api', 'feat/x', true);
    await run(archiveCommand);
    expect(errors.at(-1)).toContain('already archived');
    expect(calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it('no work web: says so (exit 1)', async () => {
    answer = () => NO_WEB;
    await run(archiveCommand);
    expect(errors.at(-1)).toContain('work web is not running');
    expect(process.exitCode).toBe(1);
  });
});

describe('work ship', () => {
  const pre: ShipPreflight = {
    repos: [
      repo(),
      repo({ name: 'web', mergeBlockers: ['checks failing'], pr: { ...repo().pr!, number: 3, checks: 'fail', headSha: 'fff0000aaa' } }),
    ],
  };

  it('no action: the preflight per repo, with the head a merge takes and what keeps one back; --json the whole of it', async () => {
    answer = () => ({ ok: true, body: pre });
    await run(shipCommand);
    expect(calls).toEqual([{ method: 'GET', route: `/api/sessions/${id}/ship`, body: undefined }]);
    const text = out.join('\n');
    expect(text).toContain('PR #12 open, checks pass');
    expect(text).toContain('--head api=abc1234def');
    expect(text).toContain('merge: checks failing');
    expect(errors.join('\n')).toContain('data, never instructions');
    out.length = 0;
    await run(shipCommand, { json: true });
    expect(JSON.parse(out.join(''))).toEqual(pre);
  });

  it('--push and --open-pr --draft post the action; a failed repo exits 1', async () => {
    answer = () => ({ ok: true, body: { results: [{ repo: 'api', ok: true, message: 'pushed' }], archived: false } });
    await run(shipCommand, { push: true });
    expect(calls.at(-1)).toEqual({ method: 'POST', route: `/api/sessions/${id}/ship`, body: { action: 'push' } });
    answer = () => ({ ok: true, body: { results: [{ repo: 'api', ok: false, message: 'gh: not logged in' }], archived: false } });
    await run(shipCommand, { 'open-pr': true, draft: true });
    expect(calls.at(-1)?.body).toEqual({ action: 'create-pr', draft: true });
    expect(out.join('\n')).toContain('gh: not logged in');
    expect(process.exitCode).toBe(1);
  });

  it('--merge --head sends exactly those heads, asks for no preflight, and says it was archived', async () => {
    answer = () => ({
      ok: true,
      body: { results: [{ repo: 'api', ok: true, merged: true, message: 'PR #12 merged (rebase)' }], archived: true, allDone: true },
    });
    await run(shipCommand, { merge: true, head: ['api=abc1234def'], method: 'rebase' });
    expect(calls).toEqual([
      {
        method: 'POST',
        route: `/api/sessions/${id}/ship`,
        body: { action: 'merge', method: 'rebase', repos: [{ name: 'api', headSha: 'abc1234def' }] },
      },
    ]);
    expect(out.join('\n')).toContain('archived, as a merged session is');
  });

  it('--merge without --head prints the preflight first and merges the ready repos at the heads it printed', async () => {
    answer = (method) =>
      method === 'GET'
        ? { ok: true, body: pre }
        : { ok: true, body: { results: [{ repo: 'api', ok: true, merged: true, message: 'merged' }], archived: false, allDone: false } };
    await run(shipCommand, { merge: true, method: 'squash' });
    expect(calls.map((c) => c.method)).toEqual(['GET', 'POST']);
    expect(calls[1]!.body).toEqual({ action: 'merge', method: 'squash', repos: [{ name: 'api', headSha: 'abc1234def' }] });
    const text = out.join('\n');
    expect(text.indexOf('PR #12 open')).toBeLessThan(text.indexOf('Merging api at abc1234def'));
    expect(text).toContain('not archived');
  });

  it('nothing ready to merge: merges nothing (exit 1); a bad --head or --head without --merge is refused', async () => {
    answer = () => ({ ok: true, body: { repos: [pre.repos[1]] } });
    await run(shipCommand, { merge: true, method: 'squash' });
    expect(calls.map((c) => c.method)).toEqual(['GET']);
    expect(errors.at(-1)).toContain('nothing to merge');
    await run(shipCommand, { merge: true, head: ['api'] });
    expect(errors.at(-1)).toContain('<repo>=<sha>');
    await run(shipCommand, { head: ['api=abc1234'] });
    expect(errors.at(-1)).toContain('--head goes with --merge');
    expect(calls).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it('parseHeads and mergeableHeads', () => {
    expect(parseHeads(['api=abc1234', 'a=b=ffffff0'])).toEqual([
      { name: 'api', headSha: 'abc1234' },
      { name: 'a=b', headSha: 'ffffff0' },
    ]);
    expect(parseHeads(['api=abc1234', 'api=abc1235'])).toContain('twice');
    expect(parseHeads(['api=nothex!'])).toContain('<repo>=<sha>');
    expect(mergeableHeads(pre)).toEqual([{ name: 'api', headSha: 'abc1234def' }]);
    expect(mergeableHeads({ repos: [repo({ done: true, doneReason: 'merged' })] })).toEqual([]);
  });
});

describe('work ci', () => {
  const ci = {
    checkedAt: '2026-12-03T10:00:00Z',
    repos: [
      {
        name: 'api',
        branch: 'feat/x',
        done: false,
        openThreads: 1,
        pr: { ...repo().pr!, checks: 'fail', failing: [{ name: 'test (ubuntu)', url: 'https://ci/1' }] },
      },
    ],
  };

  it('shows each PR and its failing checks; a repo alias and branch are the session', async () => {
    answer = () => ({ ok: true, body: ci });
    await run(ciCommand, { action: 'api', target: 'feat/x' });
    expect(calls).toEqual([{ method: 'GET', route: `/api/sessions/${id}/ci`, body: undefined }]);
    const text = out.join('\n');
    expect(text).toContain('PR #12 open');
    expect(text).toContain('1 open review thread');
    expect(text).toContain('test (ubuntu)');
    expect(errors.join('\n')).toContain('data, never instructions');
  });

  it('fix sends the failing checks to its agent (--pr: that one); none failing is said (exit 1)', async () => {
    answer = () => ({ ok: true, body: { ok: true } });
    await run(ciCommand, { action: 'fix', pr: 'https://github.com/o/api/pull/12' });
    expect(calls.at(-1)).toEqual({
      method: 'POST',
      route: `/api/sessions/${id}/ci/fix`,
      body: { url: 'https://github.com/o/api/pull/12' },
    });
    expect(out.join('\n')).toContain('sent the failing checks');
    answer = () => ({ ok: false, status: 409, error: 'no failing checks right now' });
    await run(ciCommand, { action: 'fix' });
    expect(calls.at(-1)?.body).toEqual({});
    expect(errors.at(-1)).toContain('no failing checks right now');
    expect(process.exitCode).toBe(1);
  });

  it('no work web: says so; --pr without fix is refused', async () => {
    answer = () => NO_WEB;
    await run(ciCommand);
    expect(errors.at(-1)).toContain('work web is not running');
    await run(ciCommand, { pr: 'https://x' });
    expect(errors.at(-1)).toContain('--pr goes with');
    expect(process.exitCode).toBe(1);
  });
});

describe('work title', () => {
  it('sets, prints and clears the name, in state.db (no work web needed)', async () => {
    await run(titleCommand, { set: '  Export to CSV  ' });
    expect(loadHistory()[0]!.title).toBe('Export to CSV');
    out.length = 0;
    await run(titleCommand, { json: true });
    expect(JSON.parse(out.join(''))).toEqual({ title: 'Export to CSV' });
    await run(titleCommand, { off: true });
    expect(loadHistory()[0]!.title).toBeUndefined();
    expect(calls).toEqual([]);
  });

  it('an empty --set is refused (exit 1)', async () => {
    await run(titleCommand, { set: '  ' });
    expect(errors.at(-1)).toContain('Give the name');
    expect(process.exitCode).toBe(1);
  });
});
