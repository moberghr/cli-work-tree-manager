import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { trustedConfigText, trustFoldersIn, trustSessionFolder, type TrustIo } from '../../../../src/core/agents/claude/folder-trust.js';
import { saveConfig, loadConfig } from '../../../../src/core/platform/config.js';

/** Reported: a new worktree, or a session switched to another account, stopped at "do you trust this folder?". */
describe('a folder Dirigent starts a session in is trusted on its account first', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folder-trust-'));
    file = path.join(dir, '.claude.json');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const read = () =>
    JSON.parse(fs.readFileSync(file, 'utf-8')) as { projects: Record<string, Record<string, unknown>>; [k: string]: unknown };

  it('marks the folder, keeping its other state and the rest of the file', () => {
    const wt = path.resolve('/repos/worktrees/feat-x');
    fs.writeFileSync(
      file,
      JSON.stringify({ numStartups: 4, projects: { [wt]: { allowedTools: ['x'] }, '/other': { hasTrustDialogAccepted: true } } }),
    );
    expect(trustFoldersIn(file, [wt])).toEqual([wt]);
    const c = read();
    expect(c.numStartups).toBe(4);
    expect(c.projects[wt]).toEqual({ allowedTools: ['x'], hasTrustDialogAccepted: true });
    expect(c.projects['/other']).toEqual({ hasTrustDialogAccepted: true });
  });

  it('adds an entry for a folder the account has never seen', () => {
    fs.writeFileSync(file, JSON.stringify({ projects: {} }));
    const wt = path.resolve('/repos/bearing');
    trustFoldersIn(file, [wt]);
    expect(read().projects[wt]).toEqual({ hasTrustDialogAccepted: true });
  });

  it('writes nothing when it is trusted already', () => {
    const wt = path.resolve('/repos/bearing');
    const text = JSON.stringify({ projects: { [wt]: { hasTrustDialogAccepted: true } } });
    fs.writeFileSync(file, text);
    const io: TrustIo = { read: () => text, update: () => expect.fail('no write') };
    expect(trustFoldersIn(file, [wt], io)).toEqual([]);
  });

  it('never creates the file, nor replaces one it can’t read: Claude Code’s own state is not guessed', () => {
    const wt = path.resolve('/repos/bearing');
    expect(trustFoldersIn(file, [wt])).toEqual([]);
    expect(fs.existsSync(file)).toBe(false);
    fs.writeFileSync(file, '{ broken');
    expect(trustFoldersIn(file, [wt])).toEqual([]);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{ broken');
  });

  it('decides again on the file as it is under the lock: a folder trusted meanwhile is left as it is', () => {
    expect(trustedConfigText(JSON.stringify({ projects: { '/a': { hasTrustDialogAccepted: true } } }), ['/a'])).toBeNull();
    expect(trustedConfigText('[]', ['/a'])).toBeNull();
    expect(JSON.parse(trustedConfigText('{}', ['/a'])!)).toEqual({ projects: { '/a': { hasTrustDialogAccepted: true } } });
  });

  it('goes to the session’s own account: ~/.claude.json for the default, <dir>/.claude.json for another', () => {
    const home = os.homedir();
    const admin = path.join(dir, 'admin');
    fs.mkdirSync(admin);
    fs.writeFileSync(path.join(admin, '.claude.json'), '{}');
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    saveConfig({ ...loadConfig(), claudeAccounts: { admin } } as Parameters<typeof saveConfig>[0]);
    const wt = path.resolve('/repos/bearing');
    trustSessionFolder({ account: 'admin' }, wt);
    expect(JSON.parse(fs.readFileSync(path.join(admin, '.claude.json'), 'utf-8')).projects[wt]).toEqual({ hasTrustDialogAccepted: true });
    expect(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf-8'))).toEqual({});
    trustSessionFolder({}, wt);
    expect(JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf-8')).projects[wt]).toEqual({ hasTrustDialogAccepted: true });
  });
});
