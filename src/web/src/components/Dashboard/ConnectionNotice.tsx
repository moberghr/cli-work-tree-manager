import { useCallback, useEffect, useRef, useState } from 'react';
import { isUp, stateLabel, type ConnectionWire } from '../../../../core/connections/connection-types.js';
import { fetchConnections, startConnectionLogin, stopConnectionLogin } from '../../api/client.js';
import { Button } from '../../ui/index.js';
import { LoginTerminalPanel } from './LoginTerminalPanel.js';

/** What a notice shows of a connection (a card has it all; the Issues tab's has what its list said). */
export type NoticeConnection = Pick<ConnectionWire, 'id' | 'name' | 'state'> & Partial<Pick<ConnectionWire, 'detail' | 'fix'>>;

/** How often an open sign-in panel asks whether it went through. */
export const LOGIN_RECHECK_MS = 5000;

interface Api {
  fetchConnections: typeof fetchConnections;
  startConnectionLogin: typeof startConnectionLogin;
  stopConnectionLogin: typeof stopConnectionLogin;
}
const httpApi: Api = { fetchConnections, startConnectionLogin, stopConnectionLogin };

/**
 * What is wrong with a connection, and its fix, in the place it broke (the Issues tab) and on its card (Settings →
 * Connections): the reason, the command to run with Copy, **Sign in** when Dirigent can open its login terminal
 * (Jira), a link when the fix is somewhere else, and **Check again**. Everything here is text: a tool's own words
 * are never shown as HTML.
 */
export function ConnectionNotice({
  connection,
  onChecked,
  showName = true,
  api = httpApi,
}: {
  connection: NoticeConnection;
  /** It was asked again (Check again, a sign-in panel closed): re-read what depends on it. */
  onChecked?: () => void;
  /** Lead with its name ("Jira: signed out"); a card already says it. */
  showName?: boolean;
  api?: Api;
}) {
  const [checking, setChecking] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [copied, setCopied] = useState(false);
  const { fix, state, detail } = connection;
  const reason = detail && detail !== stateLabel(state) ? detail : null;

  const check = () => {
    setChecking(true);
    void api
      .fetchConnections(true)
      .catch(() => undefined)
      .then(() => {
        setChecking(false);
        onChecked?.();
      });
  };
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  return (
    <div className={'wd-connection-notice' + (isUp(state) ? '' : ' wd-connection-notice-down')}>
      <p className="wd-connection-why">
        {showName && <strong>{connection.name}: </strong>}
        {stateLabel(state)}
        {reason && <span className="wd-web-muted"> — {reason}</span>}
      </p>
      <div className="wd-connection-fix">
        {fix?.command && (
          <>
            <code className="wd-connection-command">{fix.command}</code>
            <Button variant="quiet" size="sm" onClick={() => copy(fix.command!)} title="Copy the command">
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </>
        )}
        {fix?.login && (
          <Button variant="primary" size="sm" onClick={() => setSigningIn(true)}>
            Sign in
          </Button>
        )}
        {fix?.link && (
          <a
            className="wd-link-button"
            href={fix.link.href}
            {...(/^https?:/.test(fix.link.href) ? { target: '_blank', rel: 'noreferrer' } : {})}
          >
            {fix.link.label}
          </a>
        )}
        <Button variant="quiet" size="sm" disabled={checking} onClick={check}>
          {checking ? 'Checking…' : 'Check again'}
        </Button>
      </div>
      {signingIn && (
        <ConnectionLoginPanel
          connection={connection}
          api={api}
          onClose={() => {
            setSigningIn(false);
            onChecked?.();
          }}
        />
      )}
    </div>
  );
}

/**
 * A connection's sign-in terminal (Jira: `acli jira auth login --web`), started by the click that opened this. The
 * panel doesn't lean on the terminal's own end: while open it asks the connection again every few seconds, so a
 * command that ended before its terminal attached is still noticed. Signed in: it closes. Ended and still signed
 * out: it says so, with the command to run yourself.
 */
export function ConnectionLoginPanel({
  connection,
  onClose,
  api = httpApi,
  recheckMs = LOGIN_RECHECK_MS,
}: {
  connection: NoticeConnection;
  onClose: () => void;
  api?: Api;
  recheckMs?: number;
}) {
  const [ended, setEnded] = useState<string | null>(null);
  const started = useRef(false);
  const id = connection.id;
  const start = useCallback(async () => {
    const terminal = await api.startConnectionLogin(id);
    started.current = true;
    return terminal;
  }, [api, id]);
  const stop = useCallback(() => api.stopConnectionLogin(id), [api, id]);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const command = connection.fix?.command;

  useEffect(() => {
    let live = true;
    const ask = () => {
      if (!started.current) return;
      void api.fetchConnections(true).then(
        (wire) => {
          if (!live) return;
          const now = wire.connections.find((c) => c.id === id);
          if (now && isUp(now.state)) {
            // Signed in: stop its terminal (it is done) and close; what depends on it re-reads.
            void api.stopConnectionLogin(id).catch(() => undefined);
            closeRef.current();
          }
        },
        () => undefined,
      );
    };
    const t = setInterval(ask, recheckMs);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [api, id, recheckMs]);

  // The terminal says when its command has ended (its exit, or nothing left to attach to): said here with the way on.
  const onEnded = useCallback(
    () =>
      setEnded(
        `The sign-in command ended.${command ? ` Still signed out? Run \`${command}\` in your own terminal, then Check again.` : ''}`,
      ),
    [command],
  );

  return (
    <LoginTerminalPanel
      title={`Sign in to ${connection.name}`}
      note={
        <>
          {command ? <code>{command}</code> : 'Its sign-in command'} runs here: follow it (a browser window opens to sign in). This closes
          by itself once {connection.name} answers as signed in.
        </>
      }
      starting="Starting the sign-in…"
      start={start}
      stop={stop}
      onClose={onClose}
      onEnded={onEnded}
      ended={ended}
    />
  );
}
