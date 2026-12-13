import fs from 'node:fs';
import os from 'node:os';
import type { AccountIdentity } from '../../sessions/account-identity.js';
import { globalConfigFile } from './setup-copy.js';

/**
 * Who a Claude account is logged in as: `oauthAccount.emailAddress` and `organizationName` in the account's global
 * config (`globalConfigFile`: `~/.claude.json` for the default folder, `<folder>/.claude.json` for another — where
 * Claude Code keeps it under `CLAUDE_CONFIG_DIR`). Undefined when the file, the key or both fields are missing, or
 * the file can't be read or isn't JSON (Claude Code rewrites it while it runs): never throws.
 * § It reports nothing and logs nothing — an email address must not reach a log.
 */
export function readAccountIdentity(dir: string, home: string = os.homedir()): AccountIdentity | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(globalConfigFile(dir, home), 'utf-8'));
  } catch {
    // No file (never started on it), unreadable, or caught mid-write: not known.
    return undefined;
  }
  const oauth = isObject(parsed) ? parsed.oauthAccount : undefined;
  if (!isObject(oauth)) return undefined;
  const email = text(oauth.emailAddress);
  const organization = text(oauth.organizationName);
  if (!email && !organization) return undefined;
  return { ...(email ? { email } : {}), ...(organization ? { organization } : {}) };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
