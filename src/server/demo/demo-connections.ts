import type { ConnectionsWire } from '../../core/connections/connection-types.js';

/**
 * The demo's connections (Settings → Connections): a made-up world where everything is connected, so nothing offers a
 * sign-in — and the demo signs in to nothing (its login routes refuse).
 */
export function demoConnections(nowMs: number): ConnectionsWire {
  const checkedAt = new Date(nowMs).toISOString();
  return {
    connections: [
      {
        id: 'jira',
        name: 'Jira',
        usedFor: 'Your issues, starting a session from one, the Jira watch, and time logged to tickets.',
        state: 'connected',
        account: 'you@acme.example',
        site: 'acme.atlassian.net',
        checkedAt,
      },
      {
        id: 'github',
        name: 'GitHub',
        usedFor: 'Pull requests, CI and review comments of your repos there.',
        state: 'connected',
        checkedAt,
      },
      {
        id: 'tempo',
        name: 'Tempo',
        usedFor: 'Posting your hours as worklogs from the Time tab.',
        state: 'set-up',
        account: 'demo-account',
        detail: 'Token kept by Dirigent; checked when you post.',
        checkedAt,
      },
      {
        id: 'graph',
        name: 'Outlook & Teams',
        usedFor: 'Your meetings and chats as evidence for the Time tab (read only).',
        state: 'connected',
        account: 'you@acme.example',
        checkedAt,
      },
    ],
  };
}

/** What the demo answers a sign-in with. */
export const DEMO_NO_LOGIN = 'the demo signs in to nothing';
