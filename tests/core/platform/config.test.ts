import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { withReporter } from '../../../src/core/platform/report.js';
import { loadConfig, saveConfig, getConfigDir, validatePortRange, type WorkConfig } from '../../../src/core/platform/config.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-test-'));
  // Override homedir so getConfigDir uses our temp dir
  vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('getConfigDir', () => {
  it('creates .work directory if missing', () => {
    const dir = getConfigDir();
    expect(dir).toBe(path.join(tmpDir, '.dirigent'));
    expect(fs.existsSync(dir)).toBe(true);
  });

  it('returns existing .work directory', () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'));
    const dir = getConfigDir();
    expect(fs.existsSync(dir)).toBe(true);
  });
});

describe('loadConfig', () => {
  it('returns null when no config file exists', () => {
    expect(loadConfig()).toBeNull();
  });

  it('loads and parses valid config', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });

    const data: WorkConfig = {
      worktreesRoot: '/tmp/wt',
      repos: { api: '/repos/api' },
      groups: { full: ['api'] },
      copyFiles: ['*.json'],
      statusHooks: [],
    };
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify(data));

    const loaded = loadConfig();
    // notifications is coerced to a real boolean (opt-in, default off).
    expect(loaded).toEqual({ ...data, notifications: false });
  });

  it('prWatch.fixConflicts is on unless set to false (asking Claude to resolve a merge conflict)', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const write = (prWatch: unknown) =>
      fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', prWatch }));
    write({});
    expect(loadConfig()?.prWatch?.fixConflicts).toBe(true);
    write({ fixConflicts: false });
    expect(loadConfig()?.prWatch?.fixConflicts).toBe(false);
  });

  it('loads launchViaHost only as a real boolean, so an absent key keeps the default (host)', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const write = (v: unknown) =>
      fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', launchViaHost: v }));
    write(true);
    expect(loadConfig()?.launchViaHost).toBe(true);
    write(false);
    expect(loadConfig()?.launchViaHost).toBe(false);
    // Not a boolean, or absent: undefined, and `dirigent tree` applies its own
    // default (the host). Coercing these to false used to switch it off.
    write('yes');
    expect(loadConfig()?.launchViaHost).toBeUndefined();
    write(undefined);
    expect(loadConfig()?.launchViaHost).toBeUndefined();
  });

  it('loads claudeStatusLine only as work or own', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const write = (claudeStatusLine: unknown) =>
      fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', claudeStatusLine }));
    write('work');
    expect(loadConfig()?.claudeStatusLine).toBe('work');
    write('own');
    expect(loadConfig()?.claudeStatusLine).toBe('own');
    write('fancy');
    expect(loadConfig()?.claudeStatusLine).toBeUndefined();
  });

  it('loads usage.statusLine: off only for false, on for anything else in a usage object', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const write = (usage: unknown) =>
      fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', usage }));
    write({ statusLine: false });
    expect(loadConfig()?.usage).toEqual({ statusLine: false });
    write({ statusLine: true });
    expect(loadConfig()?.usage).toEqual({ statusLine: true });
    write({ statusLine: 'no' });
    expect(loadConfig()?.usage).toEqual({ statusLine: true });
    write({});
    expect(loadConfig()?.usage).toEqual({ statusLine: true });
    write(undefined);
    expect(loadConfig()?.usage).toBeUndefined();
  });

  it('loads sessionFolders only as a real boolean (the switch is off unless it is true)', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const write = (v: unknown) =>
      fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', sessionFolders: v }));
    write(true);
    expect(loadConfig()?.sessionFolders).toBe(true);
    write(false);
    expect(loadConfig()?.sessionFolders).toBe(false);
    write('true');
    expect(loadConfig()?.sessionFolders).toBeUndefined();
    write(undefined);
    expect(loadConfig()?.sessionFolders).toBeUndefined();
  });

  it('loads the opt-in notifications flag', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', notifications: true }));
    expect(loadConfig()?.notifications).toBe(true);
  });

  it('reads terminalApp (a name) beside terminal (how work’s own terminals look), keeping both', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    const terminal = { theme: 'dracula', fontSize: 14 };
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', terminalApp: 'kitty', terminal }));
    const c = loadConfig() as WorkConfig & { terminal?: unknown };
    expect(c.terminalApp).toBe('kitty');
    expect(c.terminal).toEqual(terminal);
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', terminalApp: 3 }));
    expect(loadConfig()?.terminalApp).toBeUndefined();
  });

  it('coerces notifications to false when absent (opt-in default off)', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt' }));
    expect(loadConfig()?.notifications).toBe(false);
  });

  it('coerces a truthy non-boolean notifications value to false (only true enables)', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', notifications: 'yes' }));
    const loaded = loadConfig();
    expect(loaded?.notifications).toBe(false);
    expect(typeof loaded?.notifications).toBe('boolean');
  });

  it('coerces notifications: 1 to a real boolean false', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', notifications: 1 }));
    expect(loadConfig()?.notifications).toBe(false);
  });

  it('returns null for invalid JSON', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), '{bad json');

    expect(loadConfig()).toBeNull();
  });

  it('fills in missing fields with defaults', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt' }));

    const loaded = loadConfig();
    expect(loaded).toEqual({
      worktreesRoot: '/wt',
      repos: {},
      groups: {},
      copyFiles: [],
      // notifications is coerced to a real boolean (opt-in, default off).
      notifications: false,
      statusHooks: [],
    });
  });

  it('accepts a valid portRange', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', portRange: { start: 4000, end: 4099 } }));
    expect(loadConfig()?.portRange).toEqual({ start: 4000, end: 4099 });
  });

  it('drops an invalid portRange (privileged port) to undefined', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', portRange: { start: 80, end: 4000 } }));
    expect(loadConfig()?.portRange).toBeUndefined();
  });

  it('preserves a valid statusHooks array', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'config.json'),
      JSON.stringify({
        worktreesRoot: '/wt',
        statusHooks: [{ on: 'idle', command: 'beep' }],
      }),
    );
    expect(loadConfig()?.statusHooks).toEqual([{ on: 'idle', command: 'beep' }]);
  });

  it('coerces a non-array statusHooks value to an empty array', () => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', statusHooks: { on: 'idle' } }));
    const loaded = loadConfig();
    expect(loaded?.statusHooks).toEqual([]);
    expect(Array.isArray(loaded?.statusHooks)).toBe(true);
  });
});

describe('keys loadConfig does not model', () => {
  it("kept as written through a load and a save: the Settings page's theme and terminal, even a value no list knows, and anything else", () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    const file = path.join(tmpDir, '.dirigent', 'config.json');
    const written = {
      theme: 'solarized',
      terminal: { theme: 'midnight', fontSize: 15, colors: { background: '#101014', cursor: 'red', nope: '#fff' } },
      fromANewerWork: { on: true },
    };
    fs.writeFileSync(file, JSON.stringify({ worktreesRoot: '/w', repos: {}, ...written }));
    saveConfig(loadConfig()!);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toMatchObject(written);
  });

  it('a key it models is still checked: a bad value goes', () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    const file = path.join(tmpDir, '.dirigent', 'config.json');
    fs.writeFileSync(file, JSON.stringify({ worktreesRoot: '/w', repos: {}, launchViaHost: 'yes', notifications: 'on' }));
    expect(loadConfig()).toMatchObject({ launchViaHost: undefined, notifications: false });
    saveConfig(loadConfig()!);
    const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
    expect(saved.launchViaHost).toBeUndefined();
    expect(saved.notifications).toBe(false);
  });

  it('a file that is not an object adds nothing', () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, '.dirigent', 'config.json'), JSON.stringify(['a']));
    expect(Object.keys(loadConfig()!)).not.toContain('0');
  });
});

describe("the Time tab's settings (time)", () => {
  it('kept when loaded (reported: they were dropped, so a gap ticket never applied); a bad value is left to its default', () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.dirigent', 'config.json'),
      JSON.stringify({
        worktreesRoot: '/w',
        repos: {},
        time: {
          gapTicket: 'APP-434',
          timeOffTicket: 'not a key',
          dayHours: 8,
          multiplier: -1,
          holidays: ['2026-12-25', 'xmas'],
          projects: ['APP', 'app'],
          tempo: { accountId: ' acc-1 ', tokenEnv: 5 },
          graph: { clientId: 'cid' },
        },
      }),
    );
    expect(loadConfig()?.time).toEqual({
      gapTicket: 'APP-434',
      dayHours: 8,
      holidays: ['2026-12-25'],
      projects: ['APP'],
      tempo: { accountId: 'acc-1' },
      graph: { clientId: 'cid' },
    });
  });

  it('what the timesheet tool had: effort, vacation days, how far back, hints (a real key and words that mean it; else dropped)', () => {
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.dirigent', 'config.json'),
      JSON.stringify({
        worktreesRoot: '/w',
        repos: {},
        time: {
          effort: true,
          vacation: ['2026-07-17', 'summer'],
          catchUpDays: 500,
          hints: {
            'OPS-2222': { summary: ' Payments reconciliation ', matches: ['vendor', 'ab'], placeholder: false },
            'APP-9001': { matches: ['fix-beta'], placeholder: true },
            'not-a-key': { matches: ['x-y-z'] },
            'APP-1': { matches: [] },
          },
        },
      }),
    );
    expect(loadConfig()?.time).toEqual({
      effort: true,
      vacation: ['2026-07-17'],
      catchUpDays: 92,
      hints: {
        'OPS-2222': { summary: 'Payments reconciliation', matches: ['vendor'] },
        'APP-9001': { matches: ['fix-beta'], placeholder: true },
      },
    });
  });
});

describe('validatePortRange', () => {
  it('accepts an in-bounds integer range', () => {
    expect(validatePortRange({ start: 3000, end: 3099 })).toEqual({ start: 3000, end: 3099 });
  });

  it('accepts the boundary values 1024 and 65535', () => {
    expect(validatePortRange({ start: 1024, end: 65535 })).toEqual({ start: 1024, end: 65535 });
  });

  it('rejects privileged ports below 1024', () => {
    expect(validatePortRange({ start: 1023, end: 2000 })).toBeUndefined();
  });

  it('rejects ports above 65535', () => {
    expect(validatePortRange({ start: 3000, end: 70000 })).toBeUndefined();
  });

  it('rejects a reversed range (start > end)', () => {
    expect(validatePortRange({ start: 4000, end: 3000 })).toBeUndefined();
  });

  it('rejects non-integer ports', () => {
    expect(validatePortRange({ start: 3000.5, end: 3099 })).toBeUndefined();
  });

  it('rejects non-number / missing fields and non-objects', () => {
    expect(validatePortRange({ start: '3000', end: 3099 })).toBeUndefined();
    expect(validatePortRange({ start: 3000 })).toBeUndefined();
    expect(validatePortRange(null)).toBeUndefined();
    expect(validatePortRange(undefined)).toBeUndefined();
    expect(validatePortRange(42)).toBeUndefined();
  });
});

describe('saveConfig', () => {
  it('writes config as formatted JSON', () => {
    const data: WorkConfig = {
      worktreesRoot: '/tmp/wt',
      repos: { api: '/repos/api' },
      groups: {},
      copyFiles: [],
    };

    saveConfig(data);

    const configPath = path.join(tmpDir, '.dirigent', 'config.json');
    expect(fs.existsSync(configPath)).toBe(true);

    const raw = fs.readFileSync(configPath, 'utf-8');
    expect(JSON.parse(raw)).toEqual(data);
    // Verify it's pretty-printed
    expect(raw).toContain('\n');
  });

  it('overwrites existing config', () => {
    const first: WorkConfig = {
      worktreesRoot: '/first',
      repos: {},
      groups: {},
      copyFiles: [],
    };
    const second: WorkConfig = {
      worktreesRoot: '/second',
      repos: { x: '/x' },
      groups: {},
      copyFiles: [],
    };

    saveConfig(first);
    saveConfig(second);

    const loaded = loadConfig();
    expect(loaded?.worktreesRoot).toBe('/second');
    expect(loaded?.repos).toEqual({ x: '/x' });
  });
});

describe('claudeAccounts / claudeAccount', () => {
  const load = (cfg: Record<string, unknown>) => {
    const configDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ worktreesRoot: '/wt', ...cfg }));
    return loadConfig();
  };

  // What makes an entry an account is Claude's (agents/claude/accounts.ts, tested there): config passes them through.
  it('keeps them as written: string folders only, no rules applied, nothing said', () => {
    const warnings: string[] = [];
    const config = withReporter(
      (level, text) => {
        if (level === 'warn') warnings.push(text);
      },
      () => load({ claudeAccounts: { work: '~/.claude-work', 'Bad Name': 'relative', num: 5 }, claudeAccount: 'gone' }),
    );
    expect(config?.claudeAccounts).toEqual({ work: '~/.claude-work', 'Bad Name': 'relative' });
    expect(config?.claudeAccount).toBe('gone');
    expect(warnings).toEqual([]);
  });

  it('leaves both unset when absent or not of their type', () => {
    const bare = load({});
    expect(bare?.claudeAccounts).toBeUndefined();
    expect(bare?.claudeAccount).toBeUndefined();
    const odd = load({ claudeAccounts: ['x'], claudeAccount: 3 });
    expect(odd?.claudeAccounts).toBeUndefined();
    expect(odd?.claudeAccount).toBeUndefined();
  });
});
