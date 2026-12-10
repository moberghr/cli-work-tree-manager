import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readAccountIdentity } from '../../../../src/core/agents/claude/account-identity.js';
import { collectingReporter, withReporter } from '../../../../src/core/platform/report.js';

/** Who a Claude account is logged in as, read from its `.claude.json` (account-identity.ts). */

let home: string;
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};
const oauth = (emailAddress: unknown, organizationName: unknown) => ({ numStartups: 3, oauthAccount: { emailAddress, organizationName } });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'account-identity-'));
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe('readAccountIdentity', () => {
  it('the default account: ~/.claude.json, in the home folder — not inside ~/.claude', () => {
    write(path.join(home, '.claude.json'), oauth('ana@example.com', 'Acme'));
    // A file inside the folder is not the default account's.
    write(path.join(home, '.claude', '.claude.json'), oauth('other@example.com', 'Other'));
    expect(readAccountIdentity(path.join(home, '.claude'), home)).toEqual({ email: 'ana@example.com', organization: 'Acme' });
  });

  it("a named account: its folder's own .claude.json (where CLAUDE_CONFIG_DIR puts it)", () => {
    const dir = path.join(home, '.claude-work');
    write(path.join(home, '.claude.json'), oauth('ana@example.com', 'Acme'));
    write(path.join(dir, '.claude.json'), oauth('ana@work.example', 'Work Ltd'));
    expect(readAccountIdentity(dir, home)).toEqual({ email: 'ana@work.example', organization: 'Work Ltd' });
  });

  it('no file: not known', () => {
    expect(readAccountIdentity(path.join(home, '.claude'), home)).toBeUndefined();
    expect(readAccountIdentity(path.join(home, '.claude-new'), home)).toBeUndefined();
  });

  it('a file that is not JSON (caught mid-write) is not known, and nothing is thrown', () => {
    const dir = path.join(home, '.claude-work');
    write(path.join(dir, '.claude.json'), '{"oauthAccount": {"emailAddress": "ana@work.exa');
    expect(readAccountIdentity(dir, home)).toBeUndefined();
    // Not an object at all.
    write(path.join(dir, '.claude.json'), '[]');
    expect(readAccountIdentity(dir, home)).toBeUndefined();
    // The file is a folder: unreadable.
    const odd = path.join(home, '.claude-odd');
    fs.mkdirSync(path.join(odd, '.claude.json'), { recursive: true });
    expect(readAccountIdentity(odd, home)).toBeUndefined();
  });

  it('no oauthAccount (never logged in, or logged out), or one that is not an object: not known', () => {
    const dir = path.join(home, '.claude-work');
    write(path.join(dir, '.claude.json'), { numStartups: 1 });
    expect(readAccountIdentity(dir, home)).toBeUndefined();
    write(path.join(dir, '.claude.json'), { oauthAccount: 'ana@work.example' });
    expect(readAccountIdentity(dir, home)).toBeUndefined();
    write(path.join(dir, '.claude.json'), { oauthAccount: null });
    expect(readAccountIdentity(dir, home)).toBeUndefined();
  });

  it('takes only non-empty strings: one field alone is kept, none is not known', () => {
    const dir = path.join(home, '.claude-work');
    write(path.join(dir, '.claude.json'), oauth('ana@work.example', 42));
    expect(readAccountIdentity(dir, home)).toEqual({ email: 'ana@work.example' });
    write(path.join(dir, '.claude.json'), oauth('  ', ' Work Ltd '));
    expect(readAccountIdentity(dir, home)).toEqual({ organization: 'Work Ltd' });
    write(path.join(dir, '.claude.json'), oauth(null, ''));
    expect(readAccountIdentity(dir, home)).toBeUndefined();
  });

  it('carries nothing else of oauthAccount', () => {
    const dir = path.join(home, '.claude-work');
    write(path.join(dir, '.claude.json'), {
      oauthAccount: { emailAddress: 'ana@work.example', organizationName: 'Work Ltd', accountUuid: 'u-1', displayName: 'Ana' },
    });
    expect(Object.keys(readAccountIdentity(dir, home) ?? {}).sort()).toEqual(['email', 'organization']);
  });

  it('reports nothing, for a good file or a bad one: an email never reaches a log', () => {
    const good = path.join(home, '.claude-work');
    const bad = path.join(home, '.claude-bad');
    write(path.join(good, '.claude.json'), oauth('ana@work.example', 'Work Ltd'));
    write(path.join(bad, '.claude.json'), '{"oauthAccount": {"emailAddress": "ana@work.example"');
    const seen = collectingReporter();
    withReporter(seen, () => {
      readAccountIdentity(good, home);
      readAccountIdentity(bad, home);
      readAccountIdentity(path.join(home, '.claude-none'), home);
    });
    expect(seen.entries).toEqual([]);
  });
});
