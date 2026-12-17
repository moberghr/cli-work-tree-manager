/**
 * The PTY-host id of an account's login terminal (the Accounts page's Log in): the agent's own CLI on that account,
 * started in the host so the dashboard can show it, never restored by a host restart. Pure and import-free: the PTY
 * registry, the pool and the dashboard all name it the same way.
 */

export const ACCOUNT_LOGIN_PREFIX = 'account-login:';

/** The login terminal's id for an account. */
export const accountLoginId = (name: string): string => `${ACCOUNT_LOGIN_PREFIX}${name}`;

/** The account a login terminal's id is for; null for any other id (a session's, the assistant's). */
export function accountOfLoginId(id: string): string | null {
  return id.startsWith(ACCOUNT_LOGIN_PREFIX) && id.length > ACCOUNT_LOGIN_PREFIX.length ? id.slice(ACCOUNT_LOGIN_PREFIX.length) : null;
}

/** It is an account's login terminal (no session, never restored). */
export const isAccountLoginId = (id: string): boolean => accountOfLoginId(id) !== null;

/**
 * The PTY-host id of a connection's login terminal (Jira's Sign in, core/pty/connection-login.ts): a service's own
 * login command, started by your click alone.
 */
export const CONNECTION_LOGIN_PREFIX = 'connection-login:';

/** The login terminal's id for a connection (`jira`). */
export const connectionLoginId = (connection: string): string => `${CONNECTION_LOGIN_PREFIX}${connection}`;

/** The connection a login terminal's id is for; null for any other id. */
export function connectionOfLoginId(id: string): string | null {
  return id.startsWith(CONNECTION_LOGIN_PREFIX) && id.length > CONNECTION_LOGIN_PREFIX.length
    ? id.slice(CONNECTION_LOGIN_PREFIX.length)
    : null;
}

/**
 * It is a login terminal, an account's or a connection's: no session, yours to type in, there while its panel is
 * open. Never written to the restore list, never restored, never restarted with the agents.
 */
export const isLoginId = (id: string): boolean => isAccountLoginId(id) || connectionOfLoginId(id) !== null;
