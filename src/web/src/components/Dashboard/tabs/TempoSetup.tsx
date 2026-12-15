import { useState } from 'react';
import { connectTempo, disconnectTempo } from '../../../api/client.js';
import { ask } from '../../../state/ask.js';
import { Button, Input } from '../../../ui/index.js';

/** Where a Tempo API token is made, as the tab says it. */
export const TEMPO_TOKEN_WHERE = 'In Tempo: Settings → API Integration → New Token, with "Worklogs — Manage".';

/**
 * Posting's setup on the Time tab (asked for: "we need to be able to onboard this through app"): why posting is off,
 * with **Set up Tempo** — paste a token; your Jira account id is found by itself (asked for only when it can't be);
 * dirigent web tries it on Tempo before keeping it (tempo-connect.ts) — and, set up here, **Disconnect**. The token never
 * comes back to the page.
 */
export function TempoSetup({ posting }: { posting: { ready: boolean; why: string | null; fromApp?: true } | undefined }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [askId, setAskId] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!posting) return null;

  if (posting.ready)
    return posting.fromApp ? (
      <p className="wd-time-note wd-tempo-setup">
        Tempo is set up here.{' '}
        <Button
          variant="link"
          onClick={() =>
            void ask('Disconnect Tempo? Dirigent forgets the token; nothing in Tempo changes.', { ok: 'Disconnect' }).then(async (yes) => {
              if (yes) await disconnectTempo().catch((e: Error) => setError(e.message));
            })
          }
        >
          Disconnect
        </Button>
        {error && <span role="alert"> {error}</span>}
      </p>
    ) : null;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await connectTempo(token.trim(), askId ? accountId.trim() : undefined);
      setOpen(false);
      setToken('');
    } catch (e) {
      setError((e as Error).message);
      if ((e as { needsAccountId?: boolean }).needsAccountId) setAskId(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="wd-tempo-setup">
      <p className="wd-time-note">
        {posting.why}{' '}
        {!open && (
          <Button variant="link" onClick={() => setOpen(true)}>
            Set up Tempo
          </Button>
        )}
      </p>
      {open && (
        <form
          className="wd-tempo-setup-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <p className="wd-time-note">{TEMPO_TOKEN_WHERE}</p>
          <Input
            type="password"
            autoFocus
            autoComplete="off"
            placeholder="Tempo API token"
            aria-label="Tempo API token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          {askId && (
            <Input
              placeholder="Your Jira account id"
              aria-label="Your Jira account id"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            />
          )}
          <Button variant="primary" type="submit" disabled={busy || !token.trim() || (askId && !accountId.trim())}>
            {busy ? 'Checking with Tempo…' : 'Save'}
          </Button>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </Button>
          {error && (
            <p className="wd-time-error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
