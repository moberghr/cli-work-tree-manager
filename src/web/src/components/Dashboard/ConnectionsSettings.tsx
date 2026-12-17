import { useCallback, useEffect, useState } from 'react';
import { isUp, stateLabel, type ConnectionState, type ConnectionWire } from '../../../../core/connections/connection-types.js';
import { fetchConnections } from '../../api/client.js';
import { useSse } from '../../api/events.js';
import { Badge, Button, type BadgeTone } from '../../ui/index.js';
import { ConnectionNotice } from './ConnectionNotice.js';

const TONE: Record<ConnectionState, BadgeTone> = {
  connected: 'ok',
  'set-up': 'neutral',
  'signed-out': 'warn',
  'not-installed': 'neutral',
  unreachable: 'warn',
  'needs-setup': 'neutral',
  failed: 'danger',
};

/** "2 minutes ago", for when a connection was last asked. */
export function checkedAgo(checkedAt: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(checkedAt)) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** The connections a filter keeps: by name, or all of them when it names the section. */
export function matchingConnections(connections: readonly ConnectionWire[], filter: string): ConnectionWire[] {
  const f = filter.trim().toLowerCase();
  if (!f || 'connections'.includes(f)) return [...connections];
  return connections.filter((c) => c.name.toLowerCase().includes(f) || c.id.includes(f));
}

/**
 * Settings → Connections, the page's first section: a card for each outside service Dirigent leans on (Jira, each git
 * host a repo of yours is on, Tempo, Outlook & Teams) — its state, who it is signed in as and where, what it is used
 * for, when it was asked, and its fix (ConnectionNotice). Read from `GET /api/connections`; re-read when the server
 * says one changed (`connections-changed`).
 */
export function ConnectionsSettings({
  filter = '',
  load = fetchConnections,
  now = Date.now,
  onShown,
}: {
  filter?: string;
  /** How many cards the filter keeps (the page's "No setting matches" counts them). */
  onShown?: (count: number) => void;
  load?: typeof fetchConnections;
  now?: () => number;
}) {
  const [connections, setConnections] = useState<ConnectionWire[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const read = useCallback(
    (fresh = false) =>
      load(fresh).then(
        (w) => {
          setConnections(w.connections);
          setError(null);
        },
        (e: Error) => setError(e.message),
      ),
    [load],
  );
  useEffect(() => void read(), [read]);
  useSse('/events', { events: { 'connections-changed': () => void read() } });

  const shown = connections ? matchingConnections(connections, filter) : [];
  const count = shown.length;
  useEffect(() => onShown?.(count), [onShown, count]);
  // Nothing of it matches the filter (or nothing is read yet to match): the section stands aside.
  if (count === 0 && (connections || filter.trim())) return null;
  return (
    <section className="wd-settings-section wd-connections" aria-label="Connections">
      <div className="wd-connections-head">
        <h2>Connections</h2>
        <Button
          variant="link"
          className="wd-connections-check"
          disabled={checking}
          onClick={() => {
            setChecking(true);
            void read(true).then(() => setChecking(false));
          }}
        >
          {checking ? 'Checking…' : 'Check all again'}
        </Button>
      </div>
      {error && !connections && <p className="wd-web-muted">Couldn&apos;t ask: {error}</p>}
      {!connections && !error && <p className="wd-web-muted">Checking…</p>}
      {shown.map((c) => (
        <div key={c.id} className="wd-connection" data-connection={c.id}>
          <div className="wd-connection-head">
            <span className="wd-connection-name">{c.name}</span>
            <Badge kind="status" tone={TONE[c.state]}>
              {stateLabel(c.state)}
            </Badge>
            {(c.account || c.site) && <span className="wd-connection-who">{[c.account, c.site].filter(Boolean).join(' at ')}</span>}
            <span className="wd-connection-checked wd-web-muted">checked {checkedAgo(c.checkedAt, now())}</span>
          </div>
          <p className="wd-connection-used wd-web-muted">{c.usedFor}</p>
          {isUp(c.state) && !c.fix ? (
            c.detail && <p className="wd-connection-detail wd-web-muted">{c.detail}</p>
          ) : (
            <ConnectionNotice connection={c} showName={false} onChecked={() => void read()} />
          )}
        </div>
      ))}
    </section>
  );
}
