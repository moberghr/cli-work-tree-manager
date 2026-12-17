import { describe, expect, it } from 'vitest';
import { ACLI_LOGIN_COMMAND, AcliDownError, acliReason, acliState, jiraFix } from '../../../src/core/jira/acli-state.js';

/** What `acli jira auth status` said, as a connection's state: the words measured on acli 1.3.39. */
const failed = (stderr: string, over: Partial<{ code: unknown; killed: boolean; message: string }> = {}) =>
  acliState({ err: Object.assign(new Error(over.message ?? 'Command failed'), over), stdout: '', stderr });

describe('acliState', () => {
  it('signed in: the site, who, and a note when acli is outdated', () => {
    expect(acliState({ err: null, stdout: 'Site: example.atlassian.net\nEmail: me@example.com\n', stderr: '' })).toEqual({
      available: true,
      state: 'connected',
      siteUrl: 'https://example.atlassian.net',
      account: 'me@example.com',
    });
    const old = acliState({
      err: null,
      stdout: 'Site: example.atlassian.net\n',
      stderr: 'You are using an outdated version 1.3.39-stable. Update to the latest version 1.3.43-stable.\n',
    });
    expect(old).toMatchObject({ state: 'connected', detail: 'acli 1.3.39-stable is outdated (latest 1.3.43-stable)' });
    // No site said: still connected, no link to make.
    expect(acliState({ err: null, stdout: '', stderr: '' })).toMatchObject({ available: true, siteUrl: '' });
  });

  it('signed out, as acli says it (exit 1, "unauthorized: use \'acli jira auth login\'")', () => {
    const p = failed("✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n", { code: 1 });
    expect(p).toEqual({ available: false, state: 'signed-out', siteUrl: '', detail: 'signed out' });
    expect(jiraFix(p.state)).toEqual({ command: ACLI_LOGIN_COMMAND, login: true });
  });

  it('not installed (no such program) and not answering in time are told by how the run ended, not by words', () => {
    expect(failed('', { code: 'ENOENT' })).toMatchObject({ state: 'not-installed', detail: 'acli is not installed' });
    expect(failed('', { message: 'acli not found on PATH' }).state).toBe('not-installed');
    expect(jiraFix('not-installed')?.link?.href).toMatch(/^https:\/\/developer\.atlassian\.com\//);
    expect(failed('', { killed: true })).toMatchObject({ state: 'unreachable', detail: 'acli did not answer in time' });
    expect(failed('', { code: 'ETIMEDOUT' }).state).toBe('unreachable');
  });

  it("the network's refusal is unreachable, with acli's own line", () => {
    const p = failed('✗ Error: dial tcp: lookup example.atlassian.net: no such host\n', { code: 1 });
    expect(p.state).toBe('unreachable');
    expect(p.detail).toBe('dial tcp: lookup example.atlassian.net: no such host');
    expect(acliReason(p)).toBe('not reachable (dial tcp: lookup example.atlassian.net: no such host)');
    expect(jiraFix(p.state)).toEqual({ command: 'acli jira auth status' });
  });

  it("words it doesn't know are failed with acli's first line, never a guess; a terminal's codes never get through", () => {
    const p = failed('✗ Error: something \x1b[31mnew\x1b[0m\nmore\n', { code: 3 });
    expect(p.state).toBe('failed');
    expect(p.detail).not.toContain('\x1b');
    expect(p.detail).toContain('something');
    expect(failed('', { code: 3, message: 'Command failed: acli' }).detail).toBe('Command failed: acli');
    expect(jiraFix('connected')).toBeUndefined();
  });
});

describe('AcliDownError', () => {
  it('says the reason alone (no command in the message); the state and the fix ride beside it', () => {
    const e = new AcliDownError({ state: 'signed-out', detail: 'signed out' });
    expect(e.message).toBe('Jira: signed out');
    expect(e.state).toBe('signed-out');
    expect(e.fix).toEqual({ command: ACLI_LOGIN_COMMAND, login: true });
    expect(new AcliDownError({ state: 'failed' }).message).toBe('Jira: acli failed');
  });
});
