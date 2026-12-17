import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** `dirigent settings`: the Settings page's settings, changed through dirigent web's route when it runs, else on config.json. */

const calls: Array<{ method: string; route: string; body: unknown }> = [];
let answer: (method: string, route: string, body: unknown) => unknown = () => ({
  ok: false,
  status: 0,
  error: 'dirigent web is not running',
});
vi.mock('../../src/core/platform/web-discovery.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/web-discovery.js')>()),
  callWorkWeb: vi.fn(async (method: string, route: string, body?: unknown) => {
    calls.push({ method, route, body });
    return answer(method, route, body);
  }),
}));

const { saveConfig } = await import('../../src/core/platform/config.js');
const { settingsCommand, parseSetting, oneLine } = await import('../../src/commands/settings.js');

let home: string;
const out: string[] = [];
const errors: string[] = [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-cmd-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  calls.length = 0;
  answer = () => ({ ok: false, status: 0, error: 'dirigent web is not running' });
  saveConfig({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [] });
  process.exitCode = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const run = (argv: Record<string, unknown> = {}) =>
  (settingsCommand.handler as (a: unknown) => Promise<void>)({ _: ['settings'], ...argv });
const raw = () => JSON.parse(fs.readFileSync(path.join(home, '.dirigent', 'config.json'), 'utf8')) as Record<string, unknown>;

describe('parseSetting', () => {
  it('reads a value as its kind takes it', () => {
    expect(parseSetting('notifications=on')).toMatchObject({ value: true });
    expect(parseSetting('notifications=no')).toMatchObject({ value: false });
    expect(parseSetting('notifications=maybe')).toEqual({ error: 'notifications: on or off, got maybe' });
    expect(parseSetting('copyFiles=a,b.json')).toMatchObject({ value: ['a,b.json'] }); // never split at commas
    expect(parseSetting('copyFiles=["a","b"]')).toMatchObject({ value: ['a', 'b'] });
    expect(parseSetting('terminal.fontSize=14')).toMatchObject({ value: '14' });
    expect(parseSetting('nope=1')).toEqual({ error: 'no setting nope (dirigent settings lists them)' });
    expect(parseSetting('notifications')).toMatchObject({ error: expect.stringContaining('path=value') });
  });
  it("a help's first sentence", () => {
    expect(oneLine('Where new worktrees are made (a full path; ~ is home). Existing ones stay.')).toBe(
      'Where new worktrees are made (a full path; ~ is home).',
    );
  });
});

describe('dirigent settings', () => {
  it('lists every setting with value, default and description; --json too, with what each browser keeps', async () => {
    await run({ json: true });
    const j = JSON.parse(out.join('')) as { settings: Array<Record<string, unknown>>; perBrowser: string[] };
    expect(j.settings.find((s) => s.path === 'editor')).toMatchObject({ value: 'code', default: 'code', set: false, kind: 'text' });
    expect(j.settings.find((s) => s.path === 'worktreesRoot')).toMatchObject({ value: path.join(home, 'wt'), set: true });
    expect(j.settings.find((s) => s.path === 'theme')).toHaveProperty('options');
    expect(j.perBrowser.join(' ')).toContain('rail-collapsed');
    out.length = 0;
    await run();
    expect(out.join('\n')).toContain('terminal.fontSize');
  });

  it('without dirigent web: --set / --unset write config.json, checked as the page checks', async () => {
    await run({ set: ['notifications=on', 'terminal.fontSize=15'] });
    expect(raw()).toMatchObject({ notifications: true, terminal: { fontSize: 15 } });
    expect(calls.map((c) => c.route)).toEqual(['/api/settings', '/api/settings']);
    await run({ unset: ['notifications'] });
    expect(raw()).not.toHaveProperty('notifications');
    await run({ set: ['terminal.fontSize=999'] });
    expect(process.exitCode).toBe(1);
    expect(errors.join('\n')).toMatch(/terminal\.fontSize: .*from \d+ to \d+/);
    process.exitCode = undefined;
    await run({ unset: ['worktreesRoot'] }); // work needs it
    expect(process.exitCode).toBe(1);
  });

  it('with dirigent web: through PUT /api/settings (open pages are told), its refusal printed', async () => {
    answer = (_m, _r, body) => ({ ok: true, body: { values: { notifications: (body as { value: unknown }).value }, configPath: 'x' } });
    await run({ set: ['notifications=on'] });
    expect(calls).toEqual([{ method: 'PUT', route: '/api/settings', body: { path: 'notifications', value: true } }]);
    expect(raw()).not.toHaveProperty('notifications'); // the route wrote it, not us
    answer = () => ({ ok: false, status: 400, error: 'Desktop notifications: on or off' });
    await run({ set: ['notifications=off'] });
    expect(process.exitCode).toBe(1);
    // A dirigent web that didn't answer in time is not done again here.
    process.exitCode = undefined;
    answer = () => ({ ok: false, status: -1, error: 'did not answer in time' });
    await run({ set: ['notifications=on'] });
    expect(process.exitCode).toBe(1);
    expect(raw()).not.toHaveProperty('notifications');
  });
});
