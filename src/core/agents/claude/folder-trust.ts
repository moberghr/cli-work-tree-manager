import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, withFileLockSync } from '../../platform/fs-safe.js';
import { accountDir, defaultAccountDir, sessionAccount } from './accounts.js';
import { globalConfigFile, withTrusted } from './setup-copy.js';
import type { WorktreeSession } from '../../sessions/session-types.js';

/**
 * A folder Dirigent starts a session's Claude in is marked trusted in that session's account first (reported: a new
 * worktree, or a session switched to another account, stopped at Claude Code's "Is this a project you created or one
 * you trust?" though work had made the folder itself, from a repo you added).
 *
 * Why not trust the folder your repos are in once: Claude Code's trust walks up only to the git repo's root, and each
 * repo and worktree is a root of its own, so a parent's entry never reaches one (measured on 2.1.323, `bS`/`SS`). The
 * entry has to be the folder's own: `projects[<folder>].hasTrustDialogAccepted` in the account's global config
 * (`~/.claude.json` for the default folder, `<dir>/.claude.json` for another).
 *
 * Only a folder Dirigent starts a session in: its worktree, a repo you added, or a group's root over them; or one it adds to
 * it (a child's coordinator's scratch folders, `--add-dir`: pty-pool.ts). Written only
 * when missing, under the config's lock with the rest of the file as Claude Code left it; never a file that doesn't
 * exist yet (an account never started is set up by Claude Code itself) or can't be read.
 */
export interface TrustIo {
  read(file: string): string | null;
  /** Under the file's lock: read it again, change it, write it. */
  update(file: string, change: (text: string) => string | null): void;
}

export const realTrustIo: TrustIo = {
  read(file) {
    try {
      return fs.readFileSync(file, 'utf-8');
    } catch {
      return null;
    }
  },
  update(file, change) {
    withFileLockSync(file, () => {
      const next = change(fs.readFileSync(file, 'utf-8'));
      if (next !== null) atomicWriteFile(file, next);
    });
  },
};

const isTrusted = (config: unknown, folder: string): boolean => {
  if (!config || typeof config !== 'object') return false;
  const projects = (config as { projects?: unknown }).projects;
  if (!projects || typeof projects !== 'object') return false;
  const entry = (projects as Record<string, unknown>)[folder];
  return !!entry && typeof entry === 'object' && (entry as { hasTrustDialogAccepted?: unknown }).hasTrustDialogAccepted === true;
};

const parse = (text: string | null): unknown => {
  if (text === null) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
};

/** The config's text with these folders trusted, or null when they all are already or it can't be read. Pure. */
export function trustedConfigText(text: string, folders: readonly string[]): string | null {
  const config = parse(text);
  if (config === undefined || typeof config !== 'object' || config === null || Array.isArray(config)) return null;
  const missing = folders.filter((f) => !isTrusted(config, f));
  return missing.length ? `${JSON.stringify(withTrusted(config, missing), null, 2)}\n` : null;
}

/** Mark these folders trusted in this account's global config. Returns the ones it marked (none: all were already). */
export function trustFoldersIn(configFile: string, folders: readonly string[], io: TrustIo = realTrustIo): string[] {
  const keys = [...new Set(folders.map((f) => path.resolve(f)))];
  const config = parse(io.read(configFile));
  // Missing or unreadable: Claude Code's own state is never replaced by a guess.
  if (config === undefined) return [];
  const missing = keys.filter((f) => !isTrusted(config, f));
  if (!missing.length) return [];
  io.update(configFile, (text) => trustedConfigText(text, missing));
  return missing;
}

/** The global config of the account a session runs on. */
export function sessionConfigFile(session: Pick<WorktreeSession, 'account'> | null): string {
  const dir = (session ? accountDir(sessionAccount(session)) : null) ?? defaultAccountDir();
  return globalConfigFile(dir);
}

/** Before Dirigent starts a session's Claude in `cwd`: that folder trusted on the session's account. */
export function trustSessionFolder(session: Pick<WorktreeSession, 'account'> | null, cwd: string, io: TrustIo = realTrustIo): string[] {
  return trustFoldersIn(sessionConfigFile(session), [cwd], io);
}
