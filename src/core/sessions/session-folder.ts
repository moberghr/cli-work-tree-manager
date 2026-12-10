import fs from 'node:fs';
import path from 'node:path';

/** The folder a session's agent works in: its worktree, or a group's folder (the one above its repos). Null with no path. */
export function sessionFolder(s: { paths: readonly string[]; isGroup?: boolean }): string | null {
  const first = s.paths[0];
  if (!first) return null;
  return s.isGroup ? path.dirname(first) : first;
}

/**
 * Its folder isn't on disk — removed outside work (by hand, `git worktree remove`) or on a drive that isn't there now —
 * so its agent can't start (pty-pool.ts refuses it, start-refused.ts). work records a session only once its folder is
 * made, so a session being created never reads as gone.
 */
export function sessionFolderGone(s: { paths: readonly string[]; isGroup?: boolean }): boolean {
  const dir = sessionFolder(s);
  return dir !== null && !fs.existsSync(dir);
}
