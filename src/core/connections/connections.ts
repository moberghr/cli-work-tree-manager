import os from 'node:os';
import { hostForRepo, knownHosts } from '../hosts/index.js';
import type { GitHost } from '../hosts/types.js';
import { jiraFix, type AcliProbe } from '../jira/acli-state.js';
import { lastAcliProbe, lastAcliProbeAt, probeAcli } from '../jira/jira.js';
import { defaultRunner, RUN_TIMED_OUT, type CommandRunner, type RunResult } from '../platform/command-runner.js';
import { loadConfig } from '../platform/config.js';
import { graphAccess, tempoAccess, type GraphAccess, type TempoAccess } from '../time/time-access.js';
import { oneLine, type ConnectionFix, type ConnectionState, type ConnectionWire, type ConnectionsWire } from './connection-types.js';

/**
 * The outside services Dirigent leans on, each as one connection (connection-types.ts): Jira (acli), each git host
 * a repo of yours is on (through `GitHost.cli`, so nothing here names a host's CLI), Tempo, and Outlook & Teams.
 * Read only: asking changes nothing, and nothing is stored — a git host's answer is kept in memory for a short
 * while, Jira's is the last probe everyone shares (jira.ts). See `.claude/references/work/connections.md`.
 */

/** How long a git host's answer is believed, and Jira's last probe. */
export const CONNECTION_FRESH_MS = 2 * 60_000;
/** How long a git host's CLI is waited for. */
export const HOST_ASK_MS = 8000;

/** The Time tab, where Tempo and Outlook & Teams are set up. */
const TIME_TAB: ConnectionFix = { link: { label: 'Set up on the Time tab', href: '#/time' } };

export interface ConnectionDeps {
  /** Jira's probe: the last one when fresh enough, else a new one. `fresh`: always a new one. */
  jira?: (fresh: boolean) => Promise<{ probe: AcliProbe; at: number }>;
  /** The git hosts a repo of yours is on. */
  hosts?: () => GitHost[];
  run?: CommandRunner;
  tempo?: TempoAccess;
  graph?: Pick<GraphAccess, 'app' | 'account' | 'problem'>;
  now?: () => number;
}

/** The hosts a repo of yours is on, in the registry's order: none without repos (Welcome's list always has GitHub; this has not). */
export function hostsInUse(): GitHost[] {
  const used = new Set(Object.values(loadConfig()?.repos ?? {}).map((p) => hostForRepo(p).host.id));
  return knownHosts().filter((h) => used.has(h.id));
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Jira's card from a probe. Pure. */
export function jiraConnection(probe: AcliProbe, at: number): ConnectionWire {
  const fix = jiraFix(probe.state);
  return {
    id: 'jira',
    name: 'Jira',
    usedFor: 'Your issues, starting a session from one, the Jira watch, and time logged to tickets.',
    state: probe.state,
    ...(probe.account ? { account: probe.account } : {}),
    ...(probe.siteUrl ? { site: probe.siteUrl.replace(/^https:\/\//, '') } : {}),
    ...(probe.detail ? { detail: probe.detail } : {}),
    ...(fix ? { fix } : {}),
    checkedAt: iso(at),
  };
}

const notFound = (r: RunResult) => r.code === 127 || /not (found|recognized)|ENOENT/i.test(r.stderr);

/** The command a host's own line names (between backticks), to offer as the one to copy. */
const commandIn = (line: string): string | undefined => /`([^`]+)`/.exec(line)?.[1] ?? /\(([a-z][\w-]* [^)]+)\)/.exec(line)?.[1];

/**
 * A git host's card: its CLI asked as Welcome asks it (`cli.requires`, then `cli.checkArgs`). There is no
 * "signed out" here and no login terminal: a failed check can as well mean offline, one bad host among several, or
 * a token variable in the way, and nothing here can tell — so the card shows the CLI's own first line and the
 * host's own advice, with its command to copy.
 */
export async function hostConnection(host: GitHost, run: CommandRunner, now: number): Promise<ConnectionWire> {
  // The deadline is the runner's: it ends the command at it (a race here would give up on the answer and leave the
  // command running, one more with every check).
  const ask = (args: string[]): Promise<RunResult> =>
    run(host.cli.cmd, args, os.tmpdir(), undefined, { timeoutMs: HOST_ASK_MS }).catch((): RunResult => ({
      code: 127,
      stdout: '',
      stderr: '',
    }));
  const card = (state: ConnectionState, more: { detail?: string; fix?: ConnectionFix } = {}): ConnectionWire => ({
    id: host.id,
    name: host.name,
    usedFor: 'Pull requests, CI and review comments of your repos there.',
    state,
    ...(more.detail ? { detail: more.detail } : {}),
    ...(more.fix ? { fix: more.fix } : {}),
    checkedAt: iso(now),
  });
  const advice = (line: string): { detail: string; fix?: ConnectionFix } => {
    const command = commandIn(line);
    return { detail: line, ...(command ? { fix: { command } } : {}) };
  };
  const down = (r: RunResult, failing: string, missingStep: boolean): ConnectionWire => {
    if (notFound(r)) return card('not-installed', advice(host.cli.missing));
    if (r.code === RUN_TIMED_OUT) return card('unreachable', { detail: `${host.cli.label} did not answer in time` });
    if (missingStep) return card('needs-setup', advice(failing));
    const own = oneLine(r.stderr || r.stdout);
    const a = advice(failing);
    return card('failed', { ...a, detail: own ? `${own} — ${a.detail}` : a.detail });
  };
  for (const pre of host.cli.requires ?? []) {
    const r = await ask(pre.args);
    if (r.code !== 0) return down(r, pre.failing, true);
  }
  const r = await ask(host.cli.checkArgs);
  if (r.code !== 0) return down(r, host.cli.failing, false);
  return card('connected');
}

/** Tempo's card. A token and an account id are "set up", never "connected": nothing verifies them until you post. Pure. */
export function tempoConnection(access: ReturnType<TempoAccess>, now: number): ConnectionWire {
  const base = { id: 'tempo', name: 'Tempo', usedFor: 'Posting your hours as worklogs from the Time tab.', checkedAt: iso(now) };
  if ('why' in access) return { ...base, state: 'needs-setup', detail: access.why, fix: TIME_TAB };
  return {
    ...base,
    state: 'set-up',
    account: access.accountId,
    detail: `${access.fromApp ? 'Token kept by Dirigent' : 'Token from the environment'}; checked when you post.`,
  };
}

/** Outlook & Teams' card (Microsoft Graph). Pure over what graph.ts says. */
export function graphConnection(graph: Pick<GraphAccess, 'app' | 'account' | 'problem'>, now: number): ConnectionWire {
  const base = {
    id: 'graph',
    name: 'Outlook & Teams',
    usedFor: 'Your meetings and chats as evidence for the Time tab (read only).',
    checkedAt: iso(now),
  };
  const app = graph.app();
  if ('why' in app) return { ...base, state: 'needs-setup', detail: app.why };
  const account = graph.account();
  const problem = graph.problem();
  if (problem) return { ...base, state: 'failed', ...(account ? { account } : {}), detail: problem, fix: TIME_TAB };
  if (!account) return { ...base, state: 'signed-out', fix: TIME_TAB };
  return { ...base, state: 'connected', account };
}

/** A git host's last answer, by host id. */
const hostAnswers = new Map<string, { at: number; card: ConnectionWire }>();

/** Forget what was kept (a test's). */
export function resetConnections(): void {
  hostAnswers.clear();
}

const realJira = async (fresh: boolean): Promise<{ probe: AcliProbe; at: number }> => {
  const probe = fresh ? await probeAcli() : await lastAcliProbe(CONNECTION_FRESH_MS);
  return { probe, at: lastAcliProbeAt() ?? Date.now() };
};

/**
 * Every connection, asked at once. One that throws is its own card's state (`failed`, its message), never the
 * list's. `fresh`: ask each again now (Check again, a login terminal closed).
 */
export async function listConnections(deps: ConnectionDeps = {}, opts: { fresh?: boolean } = {}): Promise<ConnectionsWire> {
  const now = deps.now ?? Date.now;
  const run = deps.run ?? defaultRunner;
  const fresh = opts.fresh === true;
  const guarded = (id: string, name: string, usedFor: string, make: () => Promise<ConnectionWire> | ConnectionWire) =>
    Promise.resolve()
      .then(make)
      .catch((err: unknown): ConnectionWire => ({
        id,
        name,
        usedFor,
        state: 'failed',
        detail: oneLine(err instanceof Error ? err.message : String(err)),
        checkedAt: iso(now()),
      }));
  const hostCard = async (host: GitHost): Promise<ConnectionWire> => {
    const kept = hostAnswers.get(host.id);
    if (!fresh && kept && now() - kept.at <= CONNECTION_FRESH_MS) return kept.card;
    const card = await hostConnection(host, run, now());
    hostAnswers.set(host.id, { at: now(), card });
    return card;
  };
  const hosts = (deps.hosts ?? hostsInUse)();
  const connections = await Promise.all([
    guarded('jira', 'Jira', 'Your issues.', async () => {
      const { probe, at } = await (deps.jira ?? realJira)(fresh);
      return jiraConnection(probe, at);
    }),
    ...hosts.map((h) => guarded(h.id, h.name, 'Pull requests.', () => hostCard(h))),
    guarded('tempo', 'Tempo', 'Posting your hours.', () => tempoConnection((deps.tempo ?? tempoAccess)(), now())),
    guarded('graph', 'Outlook & Teams', 'Your meetings and chats.', () => graphConnection(deps.graph ?? graphAccess, now())),
  ]);
  return { connections };
}

/** What differs between two lists, as one text: the states, accounts and details (not when each was checked). */
export const connectionsKey = (wire: ConnectionsWire): string =>
  JSON.stringify(wire.connections.map((c) => [c.id, c.state, c.account ?? '', c.site ?? '', c.detail ?? '']));
