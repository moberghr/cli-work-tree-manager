import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConnectionLoginError, connectionLoginSpec, fullProgramPath, hasConnectionLogin } from '../../../src/core/pty/connection-login.js';
import { connectionLoginId, connectionOfLoginId, isAccountLoginId, isLoginId } from '../../../src/core/pty/account-login-id.js';
import { HOST_FEATURES } from '../../../src/core/pty/pty-host-protocol.js';

/** A connection's login terminal (Jira's Sign in): its id, and the one command the host may start for it. */
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connection-login-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

describe('its id', () => {
  it('names the connection, and is a login id — as an account login is — never a session', () => {
    expect(connectionLoginId('jira')).toBe('connection-login:jira');
    expect(connectionOfLoginId('connection-login:jira')).toBe('jira');
    expect(connectionOfLoginId('connection-login:')).toBeNull();
    expect(connectionOfLoginId('account-login:work')).toBeNull();
    expect(isLoginId('connection-login:jira')).toBe(true);
    expect(isLoginId('account-login:work')).toBe(true);
    expect(isLoginId('assistant')).toBe(false);
    expect(isAccountLoginId('connection-login:jira')).toBe(false);
  });
  it('the host says it knows them (`loginIds`): an older one is never handed one', () => {
    expect(HOST_FEATURES).toContain('loginIds');
  });
});

describe('its spec', () => {
  it('Jira: acli by its full path with the fixed arguments, plain and fresh, in a folder of Dirigent’s own', () => {
    const cwd = path.join(dir, 'login');
    const spec = connectionLoginSpec('jira', cwd, (cmd) => path.join(dir, 'bin', cmd));
    expect(spec).toEqual({
      cwd,
      tool: {
        cmd: path.join(dir, 'bin', 'acli'),
        baseArgs: ['jira', 'auth', 'login', '--web'],
        resumeFlag: '',
        promptFileFlag: '',
        promptFlag: '',
      },
      fresh: true,
      plain: true,
    });
    expect(fs.existsSync(cwd)).toBe(true);
    // Nothing of an agent's: no environment, no prompt, no permission flag.
    expect(JSON.stringify(spec)).not.toMatch(/agentEnv|settings|dangerously|skip-permissions/i);
  });

  it('only connections in the table have one: a git host has none, and nothing a request names is ever run', () => {
    expect(hasConnectionLogin('jira')).toBe(true);
    for (const id of ['github', 'azure', 'tempo', 'graph', 'constructor', '__proto__', 'jira --web', '../jira'])
      expect(hasConnectionLogin(id)).toBe(false);
    expect(() => connectionLoginSpec('github', dir, () => '/bin/x')).toThrow(ConnectionLoginError);
    expect(() => connectionLoginSpec('constructor', dir, () => '/bin/x')).toThrow(ConnectionLoginError);
  });

  it('acli not there: refused, saying so', () => {
    expect(() => connectionLoginSpec('jira', dir, () => null)).toThrow('acli is not installed');
  });

  it('the program’s path is the full one on this PATH, or nothing', () => {
    if (process.platform === 'win32') return;
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'acli'), '#!/bin/sh\n', { mode: 0o755 });
    expect(fullProgramPath('acli', { PATH: bin })).toBe(path.join(bin, 'acli'));
    expect(fullProgramPath('acli', { PATH: path.join(dir, 'empty') })).toBeNull();
  });
});
