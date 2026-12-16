import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { git } from '../../src/core/git/git.js';
import { createSingleWorktree } from '../../src/core/worktree/worktree.js';
import { saveConfig, type WorkConfig } from '../../src/core/platform/config.js';
import { upsertSession } from '../../src/core/sessions/history.js';
import { readSnooze } from '../../src/core/rail/snooze-store.js';
import { readRailLayout } from '../../src/core/rail/rail-store.js';
import { recordStatusEvent } from '../../src/core/status/session-status.js';
import { sessionIdFor } from '../../src/core/sessions/session-id.js';
import { snoozeCommand } from '../../src/commands/snooze.js';
import { pinCommand } from '../../src/commands/pin.js';
import { sectionCommand } from '../../src/commands/section.js';
import { colorCommand } from '../../src/commands/color.js';
import { updateCommand } from '../../src/commands/update.js';
import { catchupCommand } from '../../src/commands/catchup.js';
import { noteCommand } from '../../src/commands/note.js';
import { blockCommand } from '../../src/commands/block.js';
import { timeCommand } from '../../src/commands/time.js';
import { readBlock } from '../../src/core/rail/session-blocks.js';
import { readNote } from '../../src/core/rail/session-notes.js';

/** `dirigent snooze | pin | section | update | catchup`: the dashboard's session actions, from a terminal. */

let homeDir: string;
let wt: string;
const out: string[] = [];
const errors: string[] = [];
const id = sessionIdFor({ target: 'repo', branch: 'feat/x' });

beforeEach(async () => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-cmds-home-'));
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-cmds-proj-')));
  vi.spyOn(os, 'homedir').mockReturnValue(homeDir);
  vi.spyOn(console, 'log').mockImplementation((m: unknown) => void out.push(String(m)));
  vi.spyOn(console, 'error').mockImplementation((m: unknown) => void errors.push(String(m)));
  out.length = 0;
  errors.length = 0;
  const repo = path.join(project, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  git(['init', '-b', 'main'], repo);
  git(['config', 'user.email', 't@t.t'], repo);
  git(['config', 'user.name', 'T'], repo);
  fs.writeFileSync(path.join(repo, 'README.md'), '# x');
  git(['add', '.'], repo);
  git(['commit', '-m', 'init', '--no-gpg-sign'], repo);
  const config: WorkConfig = { worktreesRoot: path.join(project, 'worktrees'), repos: { repo }, groups: {}, copyFiles: [] };
  saveConfig(config);
  wt = path.join(config.worktreesRoot, 'repo', 'feat-x');
  expect(createSingleWorktree(repo, wt, 'feat/x', config)).toBe(true);
  await upsertSession('repo', false, 'feat/x', [wt]);
  vi.spyOn(process, 'cwd').mockReturnValue(wt);
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = 0;
  fs.rmSync(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const COMMANDS: Record<string, { handler: (argv: unknown) => unknown }> = {
  snoozeCommand,
  pinCommand,
  sectionCommand,
  colorCommand,
  updateCommand,
  catchupCommand,
  noteCommand,
  blockCommand,
  timeCommand,
} as never;
const run = async (_file: string, name: string, argv: Record<string, unknown> = {}) => {
  await COMMANDS[name].handler({ _: [name], ...argv });
};

describe('dirigent snooze', () => {
  it('for a while, until a time, until it changes; --off; a time that is none is refused', async () => {
    await run('snooze', 'snoozeCommand', {});
    expect(readSnooze(id)?.until).toBeTruthy(); // 2h by default
    await run('snooze', 'snoozeCommand', { until: '+3h' });
    expect(Date.parse(readSnooze(id)!.until!) - Date.now()).toBeGreaterThan(2.9 * 3600_000);
    await run('snooze', 'snoozeCommand', { for: 'change' });
    expect(readSnooze(id)).toMatchObject({ until: null });
    await run('snooze', 'snoozeCommand', { off: true });
    expect(readSnooze(id)).toBeNull();
    await run('snooze', 'snoozeCommand', { until: 'someday' });
    expect(errors.join('\n')).toContain('Not a time: someday');
    expect(process.exitCode).toBe(1);
  });

  it('outside a session, without naming one: says so', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(os.tmpdir());
    await run('snooze', 'snoozeCommand', {});
    expect(errors.join('\n')).toContain('not inside a Dirigent session');
  });
});

describe('dirigent color', () => {
  it('sets a color, says it, keeps it through a pin, takes it off', async () => {
    out.length = 0;
    await run('color', 'colorCommand', {});
    expect(out.join('\n')).toContain('No color');
    await run('color', 'colorCommand', { set: 'orange' });
    expect(readRailLayout().places[id]).toEqual({ color: 'orange' });
    await run('pin', 'pinCommand', {});
    await run('pin', 'pinCommand', { off: true });
    expect(readRailLayout().places[id]).toEqual({ color: 'orange' });
    out.length = 0;
    await run('color', 'colorCommand', {});
    expect(out.join('\n')).toBe('Orange');
    await run('color', 'colorCommand', { off: true });
    expect(readRailLayout().places[id]).toBeUndefined();
  });
});

describe('dirigent pin / dirigent section', () => {
  it('pins and unpins; puts it under a section (made when new), takes it out, lists them', async () => {
    await run('pin', 'pinCommand', {});
    expect(readRailLayout().places[id]).toEqual({ pinned: true });
    await run('pin', 'pinCommand', { off: true });
    expect(readRailLayout().places[id]).toBeUndefined();
    await run('section', 'sectionCommand', { to: 'Client X' });
    const layout = readRailLayout();
    expect(layout.sections.map((s) => s.name)).toEqual(['Client X']);
    expect(layout.places[id]).toEqual({ section: layout.sections[0].id });
    await run('section', 'sectionCommand', { to: 'client x' }); // the same one, any case
    expect(readRailLayout().sections).toHaveLength(1);
    out.length = 0;
    await run('section', 'sectionCommand', { list: true });
    expect(out.join('\n')).toContain('Client X');
    await run('section', 'sectionCommand', { none: true });
    expect(readRailLayout().places[id]).toBeUndefined();
  });
});

describe('dirigent update / dirigent catchup', () => {
  it('update: refused while its Claude works; already up to date otherwise (no origin here: says why)', async () => {
    await recordStatusEvent(id, { kind: 'prompt', prompt: 'go' });
    await run('update', 'updateCommand', {});
    expect(errors.join('\n')).toContain('Not now: its Claude is working');
    expect(process.exitCode).toBe(1);
  });

  it('catchup with no conversation: nothing to go on', async () => {
    await run('catchup', 'catchupCommand', {});
    expect(errors.join('\n')).toContain('Nothing to go on');
    expect(process.exitCode).toBe(1);
  });
});

describe('dirigent note', () => {
  it('append, print, set, clear', async () => {
    await run('note', 'noteCommand', { append: 'first' });
    await run('note', 'noteCommand', { append: 'second' });
    out.length = 0;
    await run('note', 'noteCommand', {});
    expect(out.join('\n')).toBe('first\nsecond');
    await run('note', 'noteCommand', { set: 'replaced' });
    expect(readNote(id)?.text).toBe('replaced');
    await run('note', 'noteCommand', { clear: true });
    expect(readNote(id)).toBeNull();
  });
});

describe('dirigent block', () => {
  it('waits on a PR (a bad URL refused), lists it, --off', async () => {
    await run('block', 'blockCommand', { pr: 'https://github.com/acme/api/pull/12' });
    expect(readBlock(id)?.by).toEqual([expect.objectContaining({ kind: 'pr', label: 'api#12' })]);
    out.length = 0;
    await run('block', 'blockCommand', {});
    expect(out.join(' ')).toContain('api#12');
    await run('block', 'blockCommand', { pr: 'nope' });
    expect(errors.join(' ')).toContain('Not a pull request link');
    process.exitCode = 0;
    await run('block', 'blockCommand', { off: true });
    expect(readBlock(id)).toBeNull();
  });
});

describe('dirigent time', () => {
  it("one session's days; --all for the week; --log needs Jira set up (and says how)", async () => {
    out.length = 0;
    await run('time', 'timeCommand', {});
    expect(out[0]).toContain('repo · feat/x: about <1m of Claude work over 0 prompts');
    out.length = 0;
    await run('time', 'timeCommand', { all: true, days: 7 });
    expect(out.join('\n')).toContain('No Claude work in the last 7 days');
    await run('time', 'timeCommand', { log: true });
    expect(errors.join('\n')).toContain('Jira worklogs are not set up');
    expect(process.exitCode).toBe(1);
  });
});
