import { getCommentFileStore } from '../comments/comment-file-store.js';
import { report } from '../platform/report.js';
import { ensurePty, peekPty } from '../pty/pty-pool.js';
import {
  hasSetupStarter,
  setPendingStart,
  setSetupStarter,
  setupFailureNote,
  takeFailureNote,
  type PendingStart,
  type ScriptRun,
} from '../worktree/repo-scripts.js';
import { findSessionById } from './history.js';
import { removePastedImages } from './pasted-images.js';

/** What happened to the first prompt of a created worktree. */
export type StartOutcome =
  | 'started' // Claude spawned in the PTY host with it
  | 'queued' // the session was already running: delivered on its next turn
  | 'after-setup'; // its setup script runs: Claude starts with it when the script ends (startAgentsAfterSetup)

/**
 * Default `startSession`: spawn the session's Claude in the PTY host with
 * the prompt as its first message — or, when the worktree already existed
 * and its Claude is running, queue it like a review comment instead of
 * typing into a terminal that may be mid-turn or showing a prompt.
 * `images`: files of images pasted with it (pasted-images.ts), pasted in before the text. Only on a start: a queued
 * note is text, so it goes without them, and they are removed.
 *
 * While a setup run of the session that this process drives is running, nothing is started: the prompt (its images
 * kept for then) waits on the run, and this answers 'after-setup' at once. Claude starts with it when the run ends
 * (startAgentsAfterSetup). A run of another work process (a `dirigent tree` in a terminal) refuses the start instead
 * (ensurePty: noClaudeBecause), which throws.
 *
 * The first start after a failed run — one that arrives after the run ended (a fork that awaited its conversation
 * summary first), by any caller — is told what failed (takeFailureNote), once: not again by a later start, nor when
 * the setup starter already told it, nor when the prompt already says it (`dirigent fork` adds the note itself).
 */
export async function startSessionWithPrompt(sessionId: string, prompt: string, opts: { images?: string[] } = {}): Promise<StartOutcome> {
  if (peekPty(sessionId)) {
    if (opts.images?.length) removePastedImages(opts.images);
    getCommentFileStore(sessionId).post({ side: 'general', status: 'published', author: 'user', body: prompt });
    return 'queued';
  }
  // Only in a process that starts the agents waiting on its setup runs (startAgentsAfterSetup: it has the starter).
  if (hasSetupStarter() && setPendingStart(sessionId, { prompt, ...(opts.images?.length ? { images: opts.images } : {}) }))
    return 'after-setup';
  const note = takeFailureNote(sessionId);
  const first = note && !prompt.includes(note) ? withNote(prompt, note) : prompt;
  if (!(await ensurePty(sessionId, { initialPrompt: first, ...(opts.images?.length ? { pasteImages: opts.images } : {}) })))
    throw new Error('could not start the session');
  return 'started';
}

const withNote = (prompt: string, note: string): string => (prompt.trim() ? `${prompt}\n\n${note}` : note);

/** The first prompt of an agent that waited on a setup run: its own, and after a failed run what failed (setupFailureNote). Pure. */
export function promptAfterSetup(start: PendingStart, run: ScriptRun): string {
  const note = setupFailureNote(run);
  if (!note) return start.prompt;
  return withNote(start.prompt, note);
}

/**
 * Make this process start the agents that wait on its setup runs, each when its run ends (dirigent web, at start —
 * before it settles the runs an earlier process left, `interruptedSetups`: a pending start leaves its row only in a
 * process that has a starter). The start goes through startSessionWithPrompt, so through the PTY host. One that fails
 * is reported, and its prompt is not lost: it waits as a published note (as a 'queued' prompt does), which the agent
 * gets on its next start; its pasted images are removed once the note is kept (a note is text). The starter's promise
 * is its report to repo-scripts (SetupStarter): it resolves once the start is made or its note posted, and the start
 * then leaves the run's row; when even the note can't be posted it rejects, and the start stays there (images too), to
 * be made once more. `changed` is told after each, made or not (dirigent web broadcasts). Returns the undo.
 */
export function startAgentsAfterSetup(changed: (sessionId: string) => void): () => void {
  setSetupStarter(async (id, start, run) => {
    const prompt = promptAfterSetup(start, run);
    try {
      await startSessionWithPrompt(id, prompt, start.images?.length ? { images: start.images } : {});
    } catch (err) {
      const s = findSessionById(id);
      report(
        'error',
        `The agent of ${s ? `${s.target} · ${s.branch}` : id} did not start after its setup script: ${err instanceof Error ? err.message : String(err)}`,
      );
      if (prompt.trim()) getCommentFileStore(id).post({ side: 'general', status: 'published', author: 'user', body: prompt });
      if (start.images?.length) removePastedImages(start.images);
    } finally {
      changed(id);
    }
  });
  return () => setSetupStarter(null);
}
