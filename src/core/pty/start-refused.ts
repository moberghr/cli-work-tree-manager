/**
 * A start that can't succeed until something outside work changes — the session's folder is gone (removed by hand or
 * by `git worktree remove`, on a drive that isn't mounted). Said as such, and `final` on the wire: a Terminal tab
 * stops trying again by itself (`state/terminal-start.ts`), since every try would fail the same way; its Try again
 * stays. Its own module so the server's routes read it without loading the PTY pool. Pure.
 */
export class StartRefusedError extends Error {
  readonly final = true;
}

/** Whether a failed start is final (a `StartRefusedError`, judged by its shape: the class may come from another module load). */
export function isFinalStart(err: unknown): boolean {
  return err instanceof Error && (err as { final?: unknown }).final === true;
}

/** What a start is told when the session's folder isn't on disk. */
export function folderGoneReason(cwd: string): string {
  return `its folder is gone (${cwd}); Clean up can forget the session`;
}

/** What a start is told while the session's setup script runs (repo-scripts.ts); the Terminal tab matches it to wait for the script's end. */
export const SETTING_UP = 'Setting up: the agent starts when the setup script ends.';
