import fs from 'node:fs';
import path from 'node:path';
import { ACLI_LOGIN_ARGS } from '../jira/acli-state.js';
import { getConfigDir } from '../platform/config.js';
import { findOnPath } from '../platform/find-on-path.js';
import { whereOnPath } from '../platform/program-path.js';
import type { SpawnSpec } from './pty-host-protocol.js';

/**
 * A connection's login terminal (Jira's Sign in, `.claude/references/work/connections.md`): the service's own login
 * command, started in the PTY host under `connectionLoginId(id)` (account-login-id.ts) so the page can show it. You
 * type in it; no agent does.
 *
 * § The command comes from the table below, keyed by connection id — never from a request. It is started only by
 * `startConnectionLogin` (pty-pool.ts), on your click: a terminal connecting or reconnecting only attaches to one
 * that runs. It is a plain command (`SpawnSpec.plain`): none of Dirigent's hooks on its command line, nothing
 * resumed, no prompt, no environment of an account's. Never written to the host's restore list, never restored.
 */

/** Refused: no such login, or its program isn't there. Said to the page as it is. */
export class ConnectionLoginError extends Error {}

/** The login command of each connection that has one. Jira's alone: the one tool whose failures were measured (acli-state.ts). */
const LOGINS: Readonly<Record<string, { cmd: string; args: readonly string[] }>> = {
  jira: { cmd: 'acli', args: ACLI_LOGIN_ARGS },
};

/** Whether a connection has a login terminal. */
export const hasConnectionLogin = (connection: string): boolean => Object.hasOwn(LOGINS, connection);

/** Where a login terminal runs: a folder of Dirigent's own, never a worktree. */
export const connectionLoginDir = (): string => path.join(getConfigDir(), 'connection-login');

/**
 * The file a command is on this process's PATH, in full: the PTY host has a PATH of its own (the desktop app starts
 * it from launchd), so the bare name could be "signed out" on the card and "not found" in the terminal. Null: not there.
 */
export function fullProgramPath(
  cmd: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const found = platform === 'win32' ? whereOnPath(cmd, env, platform) : findOnPath(cmd, env, platform);
  return found && path.isAbsolute(found) ? found : null;
}

/** The host's spawn spec for a connection's login terminal. Throws a ConnectionLoginError when there is none to start. */
export function connectionLoginSpec(
  connection: string,
  dir: string = connectionLoginDir(),
  where: (cmd: string) => string | null = fullProgramPath,
): SpawnSpec {
  if (!hasConnectionLogin(connection)) throw new ConnectionLoginError(`no sign-in for “${connection}”`);
  const login = LOGINS[connection];
  const cmd = where(login.cmd);
  if (!cmd) throw new ConnectionLoginError(`${login.cmd} is not installed`);
  fs.mkdirSync(dir, { recursive: true });
  return {
    cwd: dir,
    tool: { cmd, baseArgs: [...login.args], resumeFlag: '', promptFileFlag: '', promptFlag: '' },
    fresh: true,
    plain: true,
  };
}
