/**
 * A connection: an outside service Dirigent leans on (Jira, a git host, Tempo, Outlook & Teams), as one state with
 * who it is signed in as, why not, and its fix. Pure: shared with the SPA and the demo
 * (`.claude/references/work/connections.md`).
 */

/**
 * - `connected`: asked, and it answered as you.
 * - `set-up`: configured, but nothing verified it (Tempo: a token is kept; it is checked when you post).
 * - `signed-out`: its tool is there and says you are not signed in.
 * - `not-installed`: its tool isn't on PATH.
 * - `unreachable`: it did not answer in time, or the network refused.
 * - `needs-setup`: something it needs beyond a sign-in is missing (an extension, an app registration).
 * - `failed`: it failed another way; `detail` is its own first line.
 */
export type ConnectionState = 'connected' | 'set-up' | 'signed-out' | 'not-installed' | 'unreachable' | 'needs-setup' | 'failed';

export const CONNECTION_STATES: readonly ConnectionState[] = [
  'connected',
  'set-up',
  'signed-out',
  'not-installed',
  'unreachable',
  'needs-setup',
  'failed',
];

/** What puts a connection right: a command to run yourself, a login terminal Dirigent can open, or a place to go. */
export interface ConnectionFix {
  /** The command, as you would type it. */
  command?: string;
  /** Dirigent can open a login terminal for it (`POST /api/connections/:id/login`). Jira only. */
  login?: true;
  link?: { label: string; href: string };
}

export interface ConnectionWire {
  /** `jira`, a git host's id (`github`, `azure`), `tempo`, `graph`. */
  id: string;
  /** Its name for people ("Jira"). */
  name: string;
  /** What Dirigent uses it for, one line. */
  usedFor: string;
  state: ConnectionState;
  /** Signed in as. */
  account?: string;
  /** Where (a Jira site). */
  site?: string;
  /** One plain line: why not, or a note (an outdated tool). Never a token. */
  detail?: string;
  fix?: ConnectionFix;
  /** When it was asked (ISO). */
  checkedAt: string;
}

/** GET /api/connections, and `dirigent connections --json`. */
export interface ConnectionsWire {
  connections: ConnectionWire[];
  /** Checked in the calling shell, not by a running dirigent web: its PATH and variables may differ from the app's. */
  from?: 'shell';
}

const LABELS: Record<ConnectionState, string> = {
  connected: 'connected',
  'set-up': 'set up',
  'signed-out': 'signed out',
  'not-installed': 'not installed',
  unreachable: 'not reachable',
  'needs-setup': 'needs setup',
  failed: 'failed',
};

/** A state in words ("signed out"). */
export const stateLabel = (state: ConnectionState): string => LABELS[state];

/** It works, as far as anything checked it. */
export const isUp = (state: ConnectionState): boolean => state === 'connected' || state === 'set-up';

/** One plain line of at most `max` characters: no control characters, no line breaks (a tool's own words, shown as text). */
export function oneLine(text: string, max = 200): string {
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.replace(/[\u0000-\u001f\u007f-\u009f]|\u001b\[[0-9;]*[A-Za-z]/g, '').trim())
      .find((l) => l.length > 0) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}
