import { useState } from 'react';
import { formatAge } from '../../../../core/sessions/process-view.js';
import { stopBackgroundCommands, type SessionSummary } from '../../api/client.js';
import { ask } from '../../state/ask.js';
import { Button } from '../../ui/index.js';

/** The chip's words: what has run how long with no turn. Pure. */
export function backgroundChipText(session: Pick<SessionSummary, 'attention' | 'claudes' | 'agents'>, now: number): string | null {
  const c = session.agents ?? session.claudes;
  if (!c?.backgroundLong || c.state !== 'shell') return null;
  const age = c.stateAt ? ` ${formatAge(now - c.stateAt)}` : '';
  const what = session.attention?.background?.what;
  return `Background command running${age}${what ? `: ${what}` : ''}`;
}

/** What Stop asks first. Pure. */
export function backgroundStopQuestion(name: string): string {
  return (
    `Stop the background commands ${name}'s agent started? It is at its prompt, and they have run for a while with no turn. ` +
    'A dev server or watcher it started on purpose stops too.'
  );
}

/**
 * Background commands that have run 30 min or more with its agent at its prompt (`SessionClaudes.backgroundLong`):
 * said in the session's strip, with Stop — never stopped by itself (a dev server or a wait may be on purpose).
 */
export function BackgroundChip({ session }: { session: SessionSummary }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const text = backgroundChipText(session, Date.now());
  if (!text) return note ? <span className="wd-bg-chip wd-bg-chip-note">{note}</span> : null;
  const name = session.title && session.titleIsYours ? session.title : session.branch;
  const stop = async () => {
    if (!(await ask(backgroundStopQuestion(name), { ok: 'Stop them', danger: true }))) return;
    setBusy(true);
    try {
      const r = await stopBackgroundCommands(session.id);
      setNote(
        r.stopped.length
          ? `Stopped ${r.stopped.length} background command${r.stopped.length === 1 ? '' : 's'}`
          : 'Nothing was running any more',
      );
    } catch (err) {
      setNote((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="wd-bg-chip" title={text}>
      <span className="wd-bg-chip-text">{text}</span>
      <Button size="sm" danger className="wd-bg-chip-stop" disabled={busy} onClick={() => void stop()}>
        {busy ? 'Stopping…' : 'Stop…'}
      </Button>
    </span>
  );
}
