/**
 * Who an account is logged in as, and what follows from knowing it: the login word shown for it, and whether two
 * accounts are the same login. Pure and import-free, like account-names.ts: `dirigent account list` and the dashboard say
 * the same thing by the same rule.
 */

/** The login of an account as the agent's own files name it (Claude: `oauthAccount` in its `.claude.json`). */
export interface AccountIdentity {
  email?: string;
  organization?: string;
}

/** The login state in words. */
export type LoginWord = 'logged in' | 'not logged in' | 'unknown';

/**
 * The login state to SHOW. `loggedIn` is what was checked (null: can't tell — macOS keeps Claude's credentials in the
 * keychain); an account whose identity is known then reads "logged in". That is read from a file, not a credential
 * check: it is for display only, and never decides whether an account can be switched to (that stays `loggedIn`).
 */
export function loginWord(loggedIn: boolean | null, identity?: AccountIdentity | null): LoginWord {
  if (loggedIn === false) return 'not logged in';
  if (loggedIn === true) return 'logged in';
  return hasIdentity(identity) ? 'logged in' : 'unknown';
}

const hasIdentity = (identity?: AccountIdentity | null): boolean => !!(identity?.email || identity?.organization);

/** "ana@example.com · Acme", either part alone, or '' when nothing is known. */
export function identityText(identity?: AccountIdentity | null): string {
  return [identity?.email, identity?.organization].filter(Boolean).join(' · ');
}

const key = (text: string | undefined): string => (text ?? '').trim().toLowerCase();

/**
 * The first other account with the same login as `name`: the same email (case-blind) and the same organisation (none
 * on both counts as the same). Null when there is none, or when `name`'s email isn't known. Switching between two
 * such accounts changes nothing about limits.
 */
export function sameLoginAs(name: string, accounts: readonly { name: string; identity?: AccountIdentity | null }[]): string | null {
  const mine = accounts.find((a) => a.name === name)?.identity;
  const email = key(mine?.email);
  if (!email) return null;
  const organization = key(mine?.organization);
  const other = accounts.find((a) => a.name !== name && key(a.identity?.email) === email && key(a.identity?.organization) === organization);
  return other?.name ?? null;
}
