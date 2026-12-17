import { useCallback } from 'react';
import { startAccountLogin, stopAccountLogin } from '../../api/client.js';
import { LoginTerminalPanel } from './LoginTerminalPanel.js';

interface Props {
  /** The account to log in to. */
  name: string;
  /** Closed (Done, ×): its terminal was asked to stop. */
  onClose: () => void;
  /** Test seams; default to POST / DELETE /api/accounts/:name/login. */
  start?: (name: string) => Promise<string>;
  stop?: (name: string) => Promise<void>;
}

/**
 * An account's login terminal (the Accounts page's Add and Log in): Claude Code on that account, started in the PTY host
 * so it shows here, where you type /login and follow it. It starts in its normal permission mode, as every Claude work
 * starts, and is stopped when this closes (work's skills then go into a new account's folder). The panel itself is
 * the shared LoginTerminalPanel.
 */
export function AccountLoginPanel({ name, onClose, start = startAccountLogin, stop = stopAccountLogin }: Props) {
  const begin = useCallback(() => start(name), [name, start]);
  const end = useCallback(() => stop(name), [name, stop]);
  return (
    <LoginTerminalPanel
      title={`Log in to ${name}`}
      label={`Log in to the ${name} account`}
      terminal={`account-login:${name}`}
      note={
        <>
          Claude Code on this account’s folder. Type <code>/login</code> and follow it (a browser window opens to sign in), then press Done.
          A new folder may first ask whether to trust it.
        </>
      }
      starting="Starting Claude Code…"
      start={begin}
      stop={end}
      onClose={onClose}
    />
  );
}
