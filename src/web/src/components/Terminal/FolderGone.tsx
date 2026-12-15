import type { SessionSummary } from '../../api/client.js';
import { Button } from '../../ui/index.js';

/**
 * Whether a session's Terminal tab shows `FolderGone` in place of its terminal: its folder is gone and its agent
 * doesn't run (one still running in a removed folder keeps its terminal). Nothing is started for it either — the
 * terminal deck leaves it out (TerminalDeck.tsx). Pure.
 */
export function showsFolderGone(s: Pick<SessionSummary, 'folderGone' | 'ptyStatus'>): boolean {
  return !!s.folderGone && s.ptyStatus !== 'running';
}

/**
 * A session's folder is gone (removed outside work, a drive not mounted): why its Claude can't start, and the way out —
 * forget the session (`onForget`: the Delete session dialog, which asks first). Reported: the tab said "Couldn't start
 * Claude: cwd does not exist" and tried again and again. Put the folder back and the terminal comes back with the
 * session list's next refresh.
 */
export function FolderGone({ session, onForget }: { session: SessionSummary; onForget: () => void }) {
  return (
    <div className="wd-folder-gone" role="status">
      <p className="wd-folder-gone-title">Its folder is gone, so Claude can&apos;t start here.</p>
      {session.paths.map((p) => (
        <p key={p}>
          <code>{p}</code>
        </p>
      ))}
      <p>
        It was removed outside Dirigent, or is on a drive that isn&apos;t there now. Put it back and the terminal returns, or forget the
        session: the branch is kept.
      </p>
      <p>
        <Button onClick={onForget}>Forget session…</Button>
      </p>
    </div>
  );
}
