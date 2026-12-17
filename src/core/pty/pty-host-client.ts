import path from 'node:path';
import { configDirShown } from '../platform/config-dir.js';
import { isAnswerRefusal, type AnswerOutcome, type AnswerSpec } from './answer-keys.js';
import { spawnDetachedWork } from '../platform/process.js';
import { getConfigDir } from '../platform/config.js';
import { isPidAlive } from '../platform/process.js';
import { ensureFile, withFileLock } from '../platform/fs-safe.js';
import type { EnvDelta } from '../platform/env-delta.js';
import type { TypeRefusal } from './prompt-gate.js';
import { PROTOCOL_VERSION, readHostInfo, type HostInfo, type PtyInfo, type SpawnSpec } from './pty-host-protocol.js';

export class PtyHostVersionError extends Error {
  constructor(readonly hostVersion: number) {
    super(
      `A PTY host from an older build (protocol v${hostVersion}, need v${PROTOCOL_VERSION}) ` +
        'is running. Restart it with `dirigent pty-host --restart` — sessions come back via --continue.',
    );
  }
}

/**
 * Ask whoever listens on the discovery file's port whether it's our host:
 * it must answer /health with our token. Returns what it reports (its
 * protocol version and pid), or null if nothing answers / the token is
 * wrong — i.e. the discovery file is stale.
 */
export async function probeHost(info: HostInfo, timeoutMs = 800): Promise<{ version: number; pid: number } | null> {
  const r = await probeHostDetailed(info, timeoutMs);
  return r.kind === 'host' ? { version: r.version, pid: r.pid } : null;
}

export type ProbeResult =
  | { kind: 'host'; version: number; pid: number }
  /** Nothing listens on the port (connection refused): definitely gone. */
  | { kind: 'refused' }
  /** Something answered, but not as our host (wrong token, bad body). */
  | { kind: 'not-ours' }
  /** No answer in time, or the connection dropped (reset, hang-up) — could be a BUSY or hung host
   *  (e.g. restoring many sessions, a ConPTY start that blocks). Never treat this as proof the host is gone. */
  | { kind: 'timeout' };

export async function probeHostDetailed(info: HostInfo, timeoutMs = 800): Promise<ProbeResult> {
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/health`, {
      headers: { 'x-work-token': info.token },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { kind: 'not-ours' };
    const body = (await res.json()) as { version?: number; pid?: number };
    if (typeof body.version !== 'number' || typeof body.pid !== 'number') return { kind: 'not-ours' };
    return { kind: 'host', version: body.version, pid: body.pid };
  } catch (err) {
    const e = err as { name?: string; cause?: { code?: string } };
    // Only a refused connection proves nothing listens. Anything else — a reset, a dropped socket — is no answer,
    // not proof it's gone: a hung host keeps its port, and once requests pile up unanswered Windows resets new
    // connections. Read as "refused", that started a second host beside the hung one (two Claudes per conversation).
    if (e.cause?.code === 'ECONNREFUSED') return { kind: 'refused' };
    return { kind: 'timeout' };
  }
}

/** A host is there but didn't answer in time (event loop busy: a ConPTY
 *  spawn, restoring many sessions). It is RUNNING — never start another. */
export class PtyHostBusyError extends Error {
  constructor() {
    super('The PTY host is running but not answering (busy?). Try again in a moment.');
    this.name = 'PtyHostBusyError';
  }
}

/**
 * The running host, or null when there is none. Throws PtyHostVersionError
 * on a mismatch, and PtyHostBusyError when a host holds the port but
 * doesn't answer even a patient second probe — treating that as "no host"
 * would start a second one, which restores every session again (two
 * Claudes per conversation).
 */
export async function findHost(timeoutsMs: number[] = [800, 5000]): Promise<HostInfo | null> {
  const info = readHostInfo();
  if (!info) return null;
  let probe: ProbeResult = { kind: 'timeout' };
  for (const t of timeoutsMs) {
    probe = await probeHostDetailed(info, t);
    if (probe.kind !== 'timeout') break;
  }
  if (probe.kind === 'timeout') {
    // No answer: a host whose process is alive is busy — but a dead one
    // (crashed, killed) left a stale file, and whatever now holds that port
    // is not our host. Calling THAT busy would make the host unstartable.
    if (!isPidAlive(info.pid)) return null;
    throw new PtyHostBusyError();
  }
  if (probe.kind !== 'host' || probe.pid !== info.pid) return null;
  if (probe.version !== PROTOCOL_VERSION) throw new PtyHostVersionError(probe.version);
  return info;
}

/**
 * findHost that waits out a busy host: retries until it answers or
 * `timeoutMs` passes, then throws PtyHostBusyError. For callers that must
 * reach the host (stopping a session before its worktree is deleted).
 */
export async function findHostPatient(timeoutMs = 20_000): Promise<HostInfo | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await findHost();
    } catch (err) {
      if (!(err instanceof PtyHostBusyError) || Date.now() >= deadline) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

/** findHost for "should I start one?": a busy host counts as running. */
async function findHostOrBusy(): Promise<HostInfo | 'busy' | null> {
  try {
    return await findHost();
  } catch (err) {
    if (err instanceof PtyHostBusyError) return 'busy';
    throw err;
  }
}

/** Serializes host spawning across `dirigent` processes (see ensureHost). */
export function hostSpawnLockPath(): string {
  return path.join(getConfigDir(), 'pty-host.spawn.lock');
}

let inFlight: Promise<HostInfo> | null = null;

/**
 * Return the running host, spawning a detached one if none is. `workBin` is
 * the path to the `dirigent` binary (dist/bin.js) — passed in rather than
 * derived because core can't reach the commands layer's resolver (§2.1).
 *
 * Exactly one host may start: two hosts would each restore every saved
 * session — two Claudes on one conversation. So spawning is single-flight
 * within this process (concurrent callers share one attempt) and serialized
 * across processes by a file lock held from "is one running?" until the new
 * host answers; a caller that waited on the lock re-checks and finds it.
 */
// A cold host start loads the whole `dirigent` bundle; on a busy machine (right
// after login with autostart, or a loaded test run) that can pass 8 s.
export function ensureHost(workBin: string, timeoutMs = 20_000): Promise<HostInfo> {
  if (!inFlight) {
    inFlight = ensureHostLocked(workBin, timeoutMs).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function ensureHostLocked(workBin: string, timeoutMs: number): Promise<HostInfo> {
  const existing = await findHostOrBusy();
  if (existing === 'busy') return waitForHost(timeoutMs); // it's there; wait for it to answer
  if (existing) return existing;
  const lock = hostSpawnLockPath();
  ensureFile(lock, '');
  try {
    return await withFileLock(lock, async () => {
      // Another process may have started it while we waited for the lock.
      const started = await findHostOrBusy();
      if (started === 'busy') return waitForHost(timeoutMs);
      if (started) return started;
      spawnHost(workBin);
      return waitForHost(timeoutMs);
    });
  } catch (err) {
    // Couldn't get the lock in time (another process is mid-spawn and slow):
    // don't spawn a second one — wait for theirs.
    if ((err as { code?: string }).code === 'ELOCKED') return waitForHost(timeoutMs);
    throw err;
  }
}

function spawnHost(workBin: string): void {
  spawnDetachedWork(workBin, ['pty-host'], path.join(getConfigDir(), 'pty-host.log'));
}

async function waitForHost(timeoutMs: number): Promise<HostInfo> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await findHost().catch(() => null);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`PTY host did not start (see ${configDirShown()}/pty-host.log)`);
}

export class PtyHostClient {
  constructor(readonly info: HostInfo) {}

  /** What the host said it supports (`/health`'s `features`), asked once per host (a client is one host). */
  private featureList: readonly string[] | null = null;
  /** The work release it runs (`/health`'s `dirigent`); '' for a host from before it said. */
  private hostWork: string | null = null;

  /**
   * The host's features (HOST_FEATURES): [] for a host from before they were answered. Null when it couldn't be asked
   * (not answering in time): unknown, asked again next time.
   */
  async features(): Promise<readonly string[] | null> {
    if (this.featureList) return this.featureList;
    try {
      const res = await fetch(`http://127.0.0.1:${this.info.port}/health`, {
        headers: { 'x-work-token': this.info.token },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { features?: unknown; work?: unknown };
      const list = Array.isArray(body.features) ? body.features.filter((f): f is string => typeof f === 'string') : [];
      this.featureList = list;
      this.hostWork = typeof body.work === 'string' ? body.work : '';
      return list;
    } catch {
      return null;
    }
  }

  /** The work release the host runs: '' for one from before it said (older than 2.9.3), null when it couldn't be asked. */
  async workVersion(): Promise<string | null> {
    if (this.hostWork === null) await this.features();
    return this.hostWork;
  }

  private async call<T>(method: string, p: string, body?: unknown): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${this.info.port}${p}`, {
      method,
      headers: {
        'x-work-token': this.info.token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(json.error ?? `PTY host ${method} ${p}: ${res.status}`);
    return json;
  }

  list(): Promise<PtyInfo[]> {
    return this.call('GET', '/ptys');
  }

  get(id: string): Promise<PtyInfo | null> {
    return this.call<PtyInfo>('GET', `/ptys/${encodeURIComponent(id)}`).catch(() => null);
  }

  spawn(id: string, spec: SpawnSpec): Promise<PtyInfo> {
    return this.call('POST', `/ptys/${encodeURIComponent(id)}`, spec);
  }

  /** The session's visible screen as text; null when it has none — or the
   *  host predates this call (404 either way: nothing to answer by key). */
  async screen(id: string): Promise<string | null> {
    try {
      const r = await this.call<{ text?: unknown }>('GET', `/ptys/${encodeURIComponent(id)}/screen`);
      return typeof r.text === 'string' ? r.text : null;
    } catch {
      return null;
    }
  }

  async write(id: string, data: string): Promise<boolean> {
    try {
      await this.call('POST', `/ptys/${encodeURIComponent(id)}/write`, { data });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Dirigent's own typing (`POST /ptys/:id/type`, prompt-gate.ts): typed, or why not. `unsupported`: a host from before
   * it (no `type` feature): nothing was typed. A call that failed (no answer in time): `gone` — never tried again here,
   * since the host may have typed it.
   */
  async typeIn(id: string, text: string): Promise<{ typed: true } | { typed: false; why: TypeRefusal | 'unsupported' }> {
    if (!(await this.features())?.includes('type')) return { typed: false, why: 'unsupported' };
    const r = await this.call<{ typed?: unknown; why?: unknown }>('POST', `/ptys/${encodeURIComponent(id)}/type`, { text }).catch(
      () => null,
    );
    if (r?.typed === true) return { typed: true };
    const why = r?.why;
    return { typed: false, why: why === 'typing' || why === 'draft' || why === 'unreadable' || why === 'dirigent' ? why : 'gone' };
  }

  /** Answer its permission prompt / question menu behind its prompt gate (answer-keys.ts); `unsupported`: a host from before. */
  async answer(id: string, spec: AnswerSpec): Promise<AnswerOutcome | { answered: false; why: 'unsupported' }> {
    if (!(await this.features())?.includes('answer')) return { answered: false, why: 'unsupported' };
    const r = await this.call<{ answered?: unknown; why?: unknown }>('POST', `/ptys/${encodeURIComponent(id)}/answer`, spec).catch(
      () => null,
    );
    if (r?.answered === true) return { answered: true };
    // A failed call may have typed: never tried again.
    return { answered: false, why: isAnswerRefusal(r?.why) ? r.why : 'gone' };
  }

  /**
   * Its agent restarted in place, the attached terminals kept (registry.restart).
   * `unsupported`: a host from before the call (404) — stop and start it instead. With `agentEnv` (a session moved to
   * another account) a host that restarted it without taking the environment (one from before it) is `unsupported` too:
   * what runs now is on the old account, and the caller starts it again.
   */
  async restart(id: string, opts: { agentEnv?: EnvDelta } = {}): Promise<'restarted' | 'not-running' | 'unsupported'> {
    const res = await fetch(`http://127.0.0.1:${this.info.port}/ptys/${encodeURIComponent(id)}/restart`, {
      method: 'POST',
      headers: { 'x-work-token': this.info.token, ...(opts.agentEnv ? { 'content-type': 'application/json' } : {}) },
      ...(opts.agentEnv ? { body: JSON.stringify({ agentEnv: opts.agentEnv }) } : {}),
      // Waits for the old process to exit (up to 3 s) before the new one starts.
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      if (!opts.agentEnv) return 'restarted';
      const json = (await res.json().catch(() => null)) as { agentEnvApplied?: unknown } | null;
      return json?.agentEnvApplied === true ? 'restarted' : 'unsupported';
    }
    if (res.status === 409) return 'not-running';
    if (res.status === 404) return 'unsupported';
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error ?? `PTY host restart ${id}: ${res.status}`);
  }

  /**
   * Stop its agent and keep the session (entry, terminals) until `resume`. `unsupported`: a host from before the call (404):
   * nothing was stopped — the caller stops it the old way.
   */
  async halt(id: string): Promise<'halted' | 'not-running' | 'unsupported'> {
    const res = await fetch(`http://127.0.0.1:${this.info.port}/ptys/${encodeURIComponent(id)}/halt`, {
      method: 'POST',
      headers: { 'x-work-token': this.info.token },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return 'halted';
    if (res.status === 409) return 'not-running';
    if (res.status === 404) return 'unsupported';
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error ?? `PTY host halt ${id}: ${res.status}`);
  }

  /** Start a halted agent again in place (`--continue`), on `agentEnv` when given. `not-halted`: it isn't halted (resumed already, or gone). */
  async resume(id: string, opts: { agentEnv?: EnvDelta } = {}): Promise<'resumed' | 'not-halted'> {
    const res = await fetch(`http://127.0.0.1:${this.info.port}/ptys/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      headers: { 'x-work-token': this.info.token, 'content-type': 'application/json' },
      body: JSON.stringify(opts.agentEnv ? { agentEnv: opts.agentEnv } : {}),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return 'resumed';
    if (res.status === 409) return 'not-halted';
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error ?? `PTY host resume ${id}: ${res.status}`);
  }

  async kill(id: string): Promise<void> {
    await this.call('DELETE', `/ptys/${encodeURIComponent(id)}`);
  }

  attachUrl(id: string): string {
    return `ws://127.0.0.1:${this.info.port}/ptys/${encodeURIComponent(id)}/attach?token=${this.info.token}`;
  }

  /**
   * The address a dashboard page attaches this terminal at, with a one-time ticket for its origin
   * (terminal-tickets.ts) — never the token. Null from a host without tickets, or one that refused.
   */
  async ticketUrl(id: string, origin: string): Promise<string | null> {
    if (!(await this.features())?.includes('tickets')) return null;
    const got = await this.call<{ ticket?: unknown }>('POST', '/tickets', { id, origin }).catch(() => null);
    const ticket = typeof got?.ticket === 'string' ? got.ticket : null;
    return ticket ? `ws://127.0.0.1:${this.info.port}/ptys/${encodeURIComponent(id)}/attach?ticket=${ticket}` : null;
  }
}
