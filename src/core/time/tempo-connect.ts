import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from '../platform/config.js';
import { atomicWriteFile, ensureFile, withFileLockSync } from '../platform/fs-safe.js';
import type { TempoApi } from './tempo.js';

/**
 * Setting Tempo up from the app (asked for: "why can't we set that token in the app? … we need to be able to onboard
 * this through app" — posting needed `TEMPO_API_TOKEN` in dirigent web's environment, which the desktop app, started by
 * the system, never had). Paste the token in the Time tab: your Jira account id is found by itself (`acli`, as the
 * Jira watch finds it) unless config names one, the two are tried against Tempo (your day read once), and only then
 * kept — the token in `~/.work/tempo-token.json`, readable by you alone (0600, as the Outlook sign-in's tokens in
 * graph-token.json), never in config.json, never sent to the page; the account id in config (`time.tempo.accountId`).
 * An environment variable (`TEMPO_API_TOKEN`, or the one `time.tempo.tokenEnv` names) still wins over it.
 */
const tokenPath = () => path.join(getConfigDir(), 'tempo-token.json');

/** The token kept from the app, or null. */
export function readStoredTempoToken(): string | null {
  try {
    const v = JSON.parse(fs.readFileSync(tokenPath(), 'utf8')) as { token?: unknown };
    return typeof v.token === 'string' && v.token.trim() ? v.token.trim() : null;
  } catch {
    return null;
  }
}

/** Kept for you alone: the file is made 0600 before anything is in it, and the atomic write keeps the mode it finds. */
export function storeTempoToken(token: string): void {
  const file = tokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  ensureFile(file, '{}');
  fs.chmodSync(file, 0o600);
  withFileLockSync(file, () => atomicWriteFile(file, JSON.stringify({ token })));
}

export function forgetTempoToken(): void {
  fs.rmSync(tokenPath(), { force: true });
}

/** A pasted token as it may be kept, or why not. Pure. */
export function cleanTempoToken(raw: unknown): { token: string } | { error: string } {
  const token = typeof raw === 'string' ? raw.trim() : '';
  if (!token) return { error: 'Paste a Tempo API token.' };
  if (token.length > 2000 || /\s/.test(token)) return { error: "That doesn't look like a Tempo API token (one line, no spaces)." };
  return { token };
}

export interface TempoConnectDeps {
  /** Config's account id, or JIRA_ACCOUNT_ID. */
  configured: () => string | null;
  /** Yours as Jira says (acli). */
  detect: () => Promise<string | null>;
  client: (token: string) => TempoApi;
  store: (token: string) => void;
  /** Keep the account id in config. */
  saveAccountId: (id: string) => Promise<void>;
  today: () => string;
}

/**
 * Connect Tempo with a pasted token: the account id (given, configured, or found), the pair tried on Tempo, then both
 * kept. Nothing is kept when any step fails; the error says which and what to do.
 */
export async function connectTempo(
  rawToken: unknown,
  rawAccountId: unknown,
  deps: TempoConnectDeps,
): Promise<{ ok: true; accountId: string } | { ok: false; error: string; needsAccountId?: true }> {
  const cleaned = cleanTempoToken(rawToken);
  if ('error' in cleaned) return { ok: false, error: cleaned.error };
  const given = typeof rawAccountId === 'string' && rawAccountId.trim() ? rawAccountId.trim() : null;
  if (given && !/^[\w:-]{6,128}$/.test(given)) return { ok: false, error: "That doesn't look like a Jira account id." };
  const configured = deps.configured();
  const accountId = given ?? configured ?? (await deps.detect().catch(() => null));
  if (!accountId)
    return {
      ok: false,
      needsAccountId: true,
      error:
        "Dirigent couldn't find your Jira account id (acli isn't signed in to Jira). Paste it: it is the last part of your Jira profile's address (…/jira/people/<id>).",
    };
  try {
    await deps.client(cleaned.token).list(accountId, deps.today());
  } catch (err) {
    const m = (err as Error).message;
    const why = /\b401\b/.test(m)
      ? 'Tempo refused the token (it may have expired or been revoked).'
      : /\b403\b/.test(m)
        ? 'Tempo refused it: the token needs "Worklogs — Manage", for this account.'
        : `Tempo didn't answer: ${m}`;
    return { ok: false, error: why };
  }
  // The account id first: should keeping it fail, no token is left behind that posting couldn't use.
  try {
    if (accountId !== configured) await deps.saveAccountId(accountId);
    deps.store(cleaned.token);
  } catch (err) {
    return { ok: false, error: `Couldn't keep it: ${(err as Error).message}` };
  }
  return { ok: true, accountId };
}
