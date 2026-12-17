import { loadConfig } from '../platform/config.js';
import {
  finishDeviceLogin,
  graphAccount,
  graphApp,
  graphProblem,
  signOutGraph,
  startDeviceLogin,
  type DeviceLogin,
  type GraphApp,
} from './graph.js';
import { readStoredTempoToken } from './tempo-connect.js';
import { tempoClient, tempoSetup, type TempoApi } from './tempo.js';

/**
 * How the Time tab reaches Tempo and Microsoft Graph now, or why it can't: read from config, the environment and
 * what the app keeps. Here in core so the Time routes, the Connections cards (core/connections) and
 * `dirigent connections` ask the same thing; the routes take a test's fakes in their place.
 */

/** How to reach Tempo now, or why not: the token from the environment or the app's, never sent to the browser. */
export type TempoAccess = () => { api: TempoApi; accountId: string; fromApp?: boolean } | { why: string };

export const tempoAccess: TempoAccess = () => {
  const s = tempoSetup(loadConfig()?.time?.tempo, process.env, readStoredTempoToken());
  return s.ready ? { api: tempoClient(s.token), accountId: s.accountId, fromApp: s.fromApp } : { why: s.why };
};

/** Microsoft Graph sign-in (graph.ts). */
export interface GraphAccess {
  app: () => GraphApp | { why: string };
  start: (app: GraphApp) => Promise<DeviceLogin>;
  /** Waits for the code; `cancelled` says when to give up and keep nothing (disconnected, or connecting again). */
  finish: (app: GraphApp, login: DeviceLogin, cancelled: () => boolean) => Promise<string>;
  account: () => string | null;
  /** Signed in, but it stopped working (a refused refresh, another app): why. */
  problem: () => string | null;
  signOut: () => void;
}

export const graphAccess: GraphAccess = {
  app: () => graphApp(loadConfig()?.time?.graph, process.env),
  start: (a) => startDeviceLogin(a),
  finish: (a, l, cancelled) => finishDeviceLogin(a, l, { cancelled }),
  account: graphAccount,
  problem: () => graphProblem(graphApp(loadConfig()?.time?.graph, process.env)),
  signOut: signOutGraph,
};
