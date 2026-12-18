import type { AccountsWire, AccountSwitchWire, AccountWire } from '../../../core/api-types.js';
import { differentLogins, identityText, loginWord, sameLoginAs, type AccountIdentity } from '../../../core/sessions/account-identity.js';
import { accountNameProblem } from '../../../core/sessions/account-names.js';
import { usageText } from '../../../core/usage/usage.js';
import type { SessionSummary } from '../api/client.js';
import { agentCan } from './session-display.js';

/**
 * Claude accounts in the dashboard (agents/claude/accounts.ts): which sessions
 * can be moved to another login, how an account reads in the dialog, what a
 * switch's outcome says. Pure.
 */

/** The name a session with no recorded account runs on (the `~/.claude` login). */
export const DEFAULT_ACCOUNT = 'default';

/** Its agent runs on one of several logins (the adapter's `accounts` part, `can.accounts`; no agent on the row: an older server, Claude). */
export const hasAccounts = (s: Pick<SessionSummary, 'agent'>): boolean => agentCan(s, 'accounts');

/** "Claude account…" is offered for a live session of an agent with accounts — with only one account too: its dialog then offers to add another. */
export function canSwitchAccount(s: Pick<SessionSummary, 'agent' | 'archivedAt'>): boolean {
  return !s.archivedAt && hasAccounts(s);
}

/** The account a session runs on now. */
export const currentAccount = (s: Pick<SessionSummary, 'account'>): string => s.account ?? DEFAULT_ACCOUNT;

/** One row of the dialog: whether it can be picked, and what to say beside it. */
export function accountRow(a: AccountWire, current: string): { disabled: boolean; hint: string } {
  if (a.name === current) return { disabled: true, hint: 'current' };
  if (a.loggedIn === false) return { disabled: true, hint: 'not logged in: log in on the Accounts page first' };
  return { disabled: false, hint: '' };
}

/**
 * The login state, in a word. One whose login can't be checked (macOS) but whose identity is known reads "logged in"
 * (`loginWord`): for show only — `accountRow` and every other rule still read `loggedIn` alone.
 */
export const loginText = (a: Pick<AccountWire, 'loggedIn' | 'identity'>): string => loginWord(a.loggedIn, a.identity);

/** Who an account is logged in as, for its row: "ana@example.com · Acme"; '' when not known. */
export const whoText = (a: Pick<AccountWire, 'identity'>): string => identityText(a.identity);

/** The row's note for an account that is the same login as another ("same login as default"): switching between them changes nothing about limits. */
export function sameLoginNote(a: Pick<AccountWire, 'name'>, accounts: readonly Pick<AccountWire, 'name' | 'identity'>[]): string {
  const other = sameLoginAs(a.name, accounts);
  return other ? `same login as ${other}` : '';
}

/** Said where a switch goes from one login to another: Claude Code's question, and that Dirigent answers it. */
export const COPY_NOTE =
  'A different login: Claude Code asks whether to copy the conversation to it, and Dirigent answers "Copy … and continue" for you (the copy carries on; the original stays with the old login).';

/** The dialog's note for a switch from `from` to `to`: `COPY_NOTE` when they are known to be different logins, else ''. */
export function copyNote(from: string, to: string | null, accounts: readonly Pick<AccountWire, 'name' | 'identity'>[]): string {
  const id = (n: string | null) => accounts.find((a) => a.name === n)?.identity;
  return to && to !== from && differentLogins(id(from), id(to)) ? COPY_NOTE : '';
}

/** "Move all sessions here" on `name`: some of the sessions it would move are on a different login (`COPY_NOTE` applies). */
export function moveAllCopies(data: AccountsWire, name: string): boolean {
  const here = data.accounts.find((a) => a.name === name)?.identity;
  return data.accounts.some((a) => a.name !== name && (a.liveSessions?.length ?? 0) > 0 && differentLogins(a.identity, here));
}

/** What a switch's outcome says in the toast. */
export function switchText(
  outcome: AccountSwitchWire['outcome'],
  name: string,
  interrupted = false,
  continued = false,
  stoppedOn?: string,
): string {
  // Its turn had stopped on an API error (the usage limit) before the switch: that turn is carried on.
  if (stoppedOn)
    return outcome === 'switched'
      ? `Moved to ${name}: its turn had stopped on ${stoppedOn}, so it is told to continue`
      : continued
        ? `Its next start uses ${name}, and tells it to continue (its turn had stopped on ${stoppedOn})`
        : `Its next start uses ${name}: its turn had stopped on ${stoppedOn}, tell it to continue`;
  if (outcome === 'switched')
    return continued
      ? `Moved to ${name}: its turn was interrupted, so it is told to continue`
      : interrupted
        ? `Moved to ${name}: its turn was interrupted, tell it to continue`
        : `Moved to ${name}`;
  return `Its next start uses ${name}`;
}

/** An account as a list names it: the one new sessions use marked "(default)" — unless its name already says so. */
export const accountName = (a: { name: string; isDefault: boolean }): string =>
  a.isDefault && a.name !== DEFAULT_ACCOUNT ? `${a.name} (default)` : a.name;

/** What Claude account… says when there is nothing to move to: the accounts couldn't be read (and why), or there is only one. */
export function noSwitchText(loadError: string | null): string {
  return loadError
    ? `Couldn't load the Claude accounts: ${loadError}`
    : 'Only one Claude account is set up: add another (its own login) to move this session to it.';
}

/**
 * The New worktree's "More options" label part, and the rail tooltip's. An account that isn't the default always says
 * so; the default one only when `several` accounts exist (the rail: with one account there is nothing to tell apart).
 * `identity`: its organisation follows in brackets when known ("account default (Acme)").
 */
export function accountLabel(account: string | undefined, several = false, identity?: AccountIdentity): string {
  const name = account || DEFAULT_ACCOUNT;
  if (name === DEFAULT_ACCOUNT && !several) return '';
  return `account ${name}${identity?.organization ? ` (${identity.organization})` : ''}`;
}

/** The accounts as a component is handed them (never fetched there); null / absent: not known (yet). */
export type KnownAccounts = Pick<AccountsWire, 'accounts'> | null | undefined;

/** More than one account: something to move a session to. */
export const hasMultipleAccounts = (w: KnownAccounts): boolean => (w?.accounts.length ?? 0) > 1;

/** Who the account of that name is logged in as, when the accounts are known and say. */
export const identityOf = (w: KnownAccounts, name: string): AccountIdentity | undefined =>
  w?.accounts.find((a) => a.name === name)?.identity;

/** The header's account chip shows for an account that isn't the default and — once several accounts exist — the default one too. */
export const showsAccountChip = (account: string, several: boolean): boolean => account !== DEFAULT_ACCOUNT || several;

/** The chip tooltip's part saying who the account is: "Logged in as ana@example.com (Acme)."; '' when not known. */
export function loggedInAsText(identity: AccountIdentity | undefined): string {
  if (identity?.email) return `Logged in as ${identity.email}${identity.organization ? ` (${identity.organization})` : ''}.`;
  return identity?.organization ? `Logged in to ${identity.organization}.` : '';
}

/** What Claude account… (a menu, the header, ⇧C) does for a session: open the dialog, or say in a toast why not. */
export type AccountAction = { kind: 'open' } | { kind: 'toast'; text: string };

export function accountAction(s: Pick<SessionSummary, 'agent' | 'archivedAt'>): AccountAction {
  if (!canSwitchAccount(s)) return { kind: 'toast', text: 'Only a live session of an agent with accounts can change its account' };
  return { kind: 'open' };
}

// ---- the Accounts page ----

/** One account as the Accounts page shows it. */
export interface AccountPageRow {
  name: string;
  /** Its name, the default marked. */
  label: string;
  dir: string;
  isDefault: boolean;
  /** "logged in", "not logged in", "login unknown". */
  login: string;
  /** Not logged in: its Log in is the thing to do. */
  needsLogin: boolean;
  /** Its last usage reading in a line. */
  usage: string;
  /** Logged in (`ok`), not (`bad`), or the server couldn't tell (`unknown`): the status pill's tone. */
  loginState: 'ok' | 'bad' | 'unknown';
  /** Who is on it, in a few words. */
  sessions: string;
  /** How many live and archived sessions are on it; null: an older server doesn't say. */
  live: number | null;
  archived: number | null;
  /** The sessions on it, live ones first (the tooltip). */
  sessionNames: string[];
  /** Make default is offered (not already the default). */
  canMakeDefault: boolean;
  /** Remove is offered: never the default account (~/.claude), nor while live sessions run on it. */
  canRemove: boolean;
  /** Why Remove isn't offered, when it isn't. */
  removeWhy: string;
}

const plural = (n: number, what: string) => `${n} ${what} session${n === 1 ? '' : 's'}`;

/** Who is on an account in a few words ("2 live sessions · 1 archived session"); unknown from an older server. */
export function sessionsText(a: Pick<AccountWire, 'liveSessions' | 'archivedSessions'>): string {
  if (!a.liveSessions && !a.archivedSessions) return '';
  const live = a.liveSessions?.length ?? 0;
  const archived = a.archivedSessions?.length ?? 0;
  if (!live && !archived) return 'no sessions';
  return [live ? plural(live, 'live') : '', archived ? plural(archived, 'archived') : ''].filter(Boolean).join(' · ');
}

/** The page's rows: the default account (the one new sessions use) first, then the rest by name. */
export function accountPageRows(w: AccountsWire, now: number): AccountPageRow[] {
  const ordered = [...w.accounts].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
  return ordered.map((a) => {
    const live = a.liveSessions?.length ?? 0;
    const removeWhy =
      a.name === DEFAULT_ACCOUNT ? 'the account at ~/.claude is always there' : live ? `${plural(live, 'live')} run on it` : '';
    return {
      name: a.name,
      label: accountName(a),
      dir: a.dir,
      isDefault: a.isDefault,
      login: loginText(a) === 'unknown' ? 'login unknown' : loginText(a),
      needsLogin: a.loggedIn === false,
      loginState: a.loggedIn === null ? 'unknown' : a.loggedIn ? 'ok' : 'bad',
      usage: a.usage === undefined ? '' : usageText(a.usage, now),
      sessions: sessionsText(a),
      live: a.liveSessions ? a.liveSessions.length : null,
      archived: a.archivedSessions ? a.archivedSessions.length : null,
      sessionNames: [...(a.liveSessions ?? []), ...(a.archivedSessions ?? []).map((x) => `${x} (archived)`)],
      canMakeDefault: !a.isDefault,
      canRemove: !removeWhy,
      removeWhy,
    };
  });
}

/** Why the Add form's name can't be one (as the server would refuse it), or null. Empty: not said yet. */
export function addAccountProblem(name: string, w: Pick<AccountsWire, 'accounts'> | null): string | null {
  const n = name.trim();
  if (!n) return null;
  return accountNameProblem(
    n,
    (w?.accounts ?? []).map((a) => a.name),
  );
}

/** The folder a new account gets when none is given (the placeholder). */
export const defaultAccountFolder = (name: string): string => `~/.claude-${name.trim() || '<name>'}`;

/** A refused removal, as the page asks about it: archived sessions can be forced past (their Restore starts on the default account), live ones never. */
export function removeRefusal(e: { message: string; sessions: string[]; kind?: 'live' | 'archived' }): { text: string; canForce: boolean } {
  const names = e.sessions.length ? `: ${e.sessions.join(', ')}` : '';
  if (e.kind === 'archived')
    return { text: `${e.message}${names}. Remove it anyway? Their Restore then starts on the default account.`, canForce: true };
  return { text: `${e.message}${names}.`, canForce: false };
}

/**
 * How many live sessions a "Move all sessions here" on `name` would move: the ones on every other account. 0: the
 * button isn't offered (and never on an account that isn't logged in). Pure.
 */
export function sessionsElsewhere(data: AccountsWire, name: string): number {
  const here = data.accounts.find((a) => a.name === name);
  if (!here || here.loggedIn === false) return 0;
  return data.accounts.filter((a) => a.name !== name).reduce((n, a) => n + (a.liveSessions?.length ?? 0), 0);
}

/**
 * The accounts a "Copy setup from…" on `name` can copy from: every other one, in the page's order (found on the
 * first real use: it was always the default account, so once the new account was made the default, the only button
 * copied it back onto the old one, and the direction that was wanted wasn't offered). Pure.
 */
export function setupSources(data: AccountsWire, name: string): string[] {
  return data.accounts.some((a) => a.name === name) ? data.accounts.map((a) => a.name).filter((n) => n !== name) : [];
}

/** A setup item as one line: "adds mcp atlassian — needs its own sign-in". Pure. */
export function setupItemLine(i: { kind: string; name: string; does: string; note?: string; ok?: boolean; error?: string }): string {
  const what = `${i.does} ${i.kind} ${i.name}`;
  if (i.ok === false) return `✗ ${what}: ${i.error ?? 'it failed'}`;
  return `${i.ok ? '✓ ' : ''}${what}${i.note ? ` — ${i.note}` : ''}`;
}
