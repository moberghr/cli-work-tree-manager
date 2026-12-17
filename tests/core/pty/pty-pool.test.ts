import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---- fakes for the pool's collaborators -----------------------------------

// Real folders: a session whose folder is gone is refused before the host is asked.
const WT = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-pool-wt-'));
const sessions: Record<string, { paths: string[]; isGroup?: boolean; port?: number; archivedAt?: string }> = {
  single: { paths: [path.join(WT, 'api', 'feat-x')], port: 4100 },
  archived: { paths: [path.join(WT, 'api', 'old')], archivedAt: '2026-10-01T10:33:03Z' },
  group: { paths: [path.join(WT, 'shop', 'feat-y', 'backend'), path.join(WT, 'shop', 'feat-y', 'frontend')], isGroup: true },
  removed: { paths: [path.join(WT, 'api', 'removed-by-hand')] },
};
for (const p of [...sessions.single.paths, ...sessions.group.paths]) fs.mkdirSync(p, { recursive: true });

const host = {
  spawned: [] as Array<{ id: string; spec: { cwd: string; port?: number } }>,
  killed: [] as string[],
  written: [] as Array<[string, string]>,
  live: new Set<string>(),
  failNextSpawn: false,
  restarted: [] as string[],
  /** The environment each restart carried (a session moved to another account). */
  restartEnv: [] as unknown[],
  /** What the host answers halt / resume (a host from before: `unsupported` for halt). */
  haltAnswer: 'halted' as 'halted' | 'not-running' | 'unsupported',
  resumeAnswer: 'resumed' as 'resumed' | 'not-halted',
  halted: [] as string[],
  resumed: [] as Array<[string, unknown]>,
  /** What the host answers a restart: a host from before the call says `unsupported` (404). */
  restartAnswer: 'restarted' as 'restarted' | 'not-running' | 'unsupported',
  /** The cached client's host moved (restarted on a new port): the first call fails. */
  restartFailsOnce: false,
  /** What `/health` says it supports: [] = a host from before features; null = it couldn't be asked. */
  features: ['agentEnv', 'halt'] as string[] | null,
  /** The release `/health` says it runs: '' = a host from before it said. */
  workVersion: '2.8.0' as string | null,
  /** The list request fails (the host went away mid-way). */
  listFails: false,
  /** Ids whose PTY exited (still listed by the host, in its linger window). */
  exited: new Set<string>(),
  /** What the host says each PTY's stream says (`PtyInfo.signal`): any shape, as off the wire. */
  signals: new Map<string, unknown>(),
  /** How many times a PTY was looked up (`get`), and how many lookups in a row answer nothing (a stale client). */
  gets: 0,
  getsMissing: 0,
  /** Dirigent's typing (a host with `type`): what it answers. */
  answerAnswer: { answered: true } as { answered: true } | { answered: false; why: string },
  typeAnswer: { typed: true } as { typed: true } | { typed: false; why: string },
  /** Its screen as plain text, and the terminals attached to it (a host from before `type`: what decides). */
  screen: null as string | null,
  clients: 0,
};
let hostRunning = false;
const ensureHost = vi.fn(async () => {
  hostRunning = true;
  return { pid: 1, port: 9, token: 't', version: 1 };
});
const findHost = vi.fn(async () => (hostRunning ? { pid: 1, port: 9, token: 't', version: 1 } : null));
/** The patient variant: what the real one returns after waiting. */
const findHostPatient = vi.fn(async () => findHost());
class PtyHostVersionError extends Error {}

// Sessions whose setup script runs now (repo-scripts.ts reads its row in state.db).
const settingUp = vi.hoisted(() => new Set<string>());
vi.mock('../../../src/core/worktree/repo-scripts.js', async (orig) => ({
  ...(await orig<object>()),
  isSettingUp: (id: string) => settingUp.has(id),
}));
vi.mock('../../../src/core/sessions/web-state.js', () => ({
  findSession: (id: string) => sessions[id] ?? null,
  sessionIdFor: (x: { target: string; branch: string }) => `${x.target}:${x.branch}`,
}));
const cfg = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
// The real module (agent settings read its path, isAgentId), with the config and its folder ours.
vi.mock('../../../src/core/platform/config.js', async (orig) => ({
  ...(await orig<object>()),
  loadConfig: () => cfg.value,
  getConfigDir: () => os.tmpdir(),
}));
// The cached raw config the per-row readers share (agent settings, Claude's accounts): the same config.
vi.mock('../../../src/core/platform/config-cache.js', () => ({
  configView:
    <T>(derive: (raw: Record<string, unknown> | null) => T) =>
    () =>
      derive(cfg.value),
}));
vi.mock('../../../src/core/platform/ai-launcher.js', () => ({
  getAiTool: (c?: { aiCommand?: string }) => ({ cmd: (c?.aiCommand ?? 'claude').split(' ')[0], baseArgs: [] }),
}));
vi.mock('../../../src/core/pty/pty-host-client.js', () => ({
  ensureHost: (...a: unknown[]) => ensureHost(...(a as [])),
  findHost: (...a: unknown[]) => findHost(...(a as [])),
  findHostPatient: (...a: unknown[]) => findHostPatient(...(a as [])),
  PtyHostVersionError,
  PtyHostClient: class {
    async spawn(id: string, spec: { cwd: string; port?: number }) {
      if (host.failNextSpawn) {
        host.failNextSpawn = false;
        throw new Error('ECONNREFUSED');
      }
      host.spawned.push({ id, spec });
      host.live.add(id);
      return {};
    }
    async get(id: string) {
      host.gets++;
      if (host.getsMissing > 0) {
        host.getsMissing--;
        return null;
      }
      return host.live.has(id) ? { id, exited: host.exited.has(id), clients: host.clients } : null;
    }
    async list() {
      if (host.listFails) throw new Error('fetch failed');
      return [...host.live].map((id) => ({
        id,
        exited: false,
        tool: 'codex',
        startedAt: '2026-11-23T11:00:00.000Z',
        ...(host.signals.has(id) ? { signal: host.signals.get(id) } : {}),
      }));
    }
    async write(id: string, data: string) {
      host.written.push([id, data]);
      return true;
    }
    async features() {
      return host.features;
    }
    async typeIn() {
      return host.features?.includes('type') ? host.typeAnswer : { typed: false, why: 'unsupported' };
    }
    async screen() {
      return host.screen;
    }
    async answer() {
      return host.features?.includes('answer') ? host.answerAnswer : { answered: false, why: 'unsupported' };
    }
    async workVersion() {
      return host.workVersion;
    }
    async halt(id: string) {
      host.halted.push(id);
      return host.haltAnswer;
    }
    async resume(id: string, opts: { agentEnv?: unknown } = {}) {
      host.resumed.push([id, opts.agentEnv]);
      return host.resumeAnswer;
    }
    async restart(id: string, opts: { agentEnv?: unknown } = {}) {
      host.restartEnv.push(opts.agentEnv);
      if (host.restartFailsOnce) {
        host.restartFailsOnce = false;
        throw new Error('fetch failed');
      }
      host.restarted.push(id);
      return host.restartAnswer;
    }
    async kill(id: string) {
      host.killed.push(id);
      host.live.delete(id);
    }
    attachUrl(id: string) {
      return `ws://host/${id}`;
    }
  },
}));

let sessionsFile: string;
vi.mock('../../../src/core/pty/pty-host-protocol.js', () => ({
  hostStartLockPath: () => sessionsFile + '.start.lock',
}));
// The host's restore list (state.db in real life), in memory here.
const restore = vi.hoisted(() => ({ list: {} as Record<string, unknown> }));
vi.mock('../../../src/core/pty/pty-sessions-file.js', () => ({
  dbPtySessions: {
    read: () => restore.list,
    write: (all: Record<string, unknown>) => void (restore.list = all),
  },
  forgetPersistedSession: async (id: string) => void delete restore.list[id],
}));

async function freshPool() {
  vi.resetModules();
  return import('../../../src/core/pty/pty-pool.js');
}

beforeEach(() => {
  host.spawned = [];
  host.killed = [];
  host.written = [];
  host.live = new Set();
  host.failNextSpawn = false;
  host.restarted = [];
  host.restartEnv = [];
  host.haltAnswer = 'halted';
  host.resumeAnswer = 'resumed';
  host.halted = [];
  host.resumed = [];
  host.restartAnswer = 'restarted';
  host.features = ['agentEnv', 'halt'];
  host.workVersion = '2.8.0';
  host.listFails = false;
  host.exited = new Set();
  host.signals = new Map();
  host.gets = 0;
  host.getsMissing = 0;
  host.typeAnswer = { typed: true };
  host.answerAnswer = { answered: true };
  host.screen = null;
  host.clients = 0;
  hostRunning = false;
  ensureHost.mockClear();
  findHost.mockClear();
  findHostPatient.mockClear();
  findHostPatient.mockImplementation(async () => findHost());
  sessionsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pty-pool-')), 'pty-sessions.json');
  restore.list = {};
});
afterEach(async () => {
  (await import('../../../src/core/pty/pty-pool.js')).detachPtyPool();
});

describe('spawnSpecFor', () => {
  it('launches a single repo in its worktree and a group in the group root', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)?.cwd).toBe(sessions.single.paths[0]);
    expect(pool.spawnSpecFor(sessions.single as never)?.port).toBe(4100);
    expect(pool.spawnSpecFor(sessions.group as never)?.cwd).toBe(path.join(WT, 'shop', 'feat-y'));
    expect(pool.spawnSpecFor({ paths: [] } as never)).toBeNull();
  });

  it('runs the agent the session was created with, not whatever the default is now', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.cmd).toBe('claude');
    try {
      cfg.value = { aiCommand: 'opencode' };
      expect(pool.spawnSpecFor({ ...sessions.single, agent: 'claude' } as never)?.tool.cmd).toBe('claude'); // recorded
      expect(pool.spawnSpecFor(sessions.single as never)?.tool.cmd).toBe('opencode'); // from before: the default
    } finally {
      cfg.value = {};
    }
  });
});

describe("a child session gets its coordinator's scratch folders as its own", () => {
  it('reported: a child sat at "read outside the working directories?" over a file in its coordinator’s scratch folder', async () => {
    const pool = await freshPool();
    const { setParent } = await import('../../../src/core/sessions/session-children.js');
    const { claudeAgent } = await import('../../../src/core/agents/claude/adapter.js');
    const scratch = path.resolve('/tmp/claude-501/-wt-api-main');
    const was = claudeAgent.tempFolders;
    sessions.parent = { paths: [path.resolve('/wt/api/main')] };
    sessions.kid = { paths: [path.resolve('/wt/api/kid')] };
    Object.assign(sessions.parent, { target: 'parent', branch: 'x' });
    Object.assign(sessions.kid, { target: 'kid', branch: 'y' });
    claudeAgent.tempFolders = (s) => (s.paths[0] === path.resolve('/wt/api/main') ? [scratch] : []);
    const trustWas = claudeAgent.launch.trustFolder;
    const trusted: string[] = [];
    claudeAgent.launch.trustFolder = (_s, folder) => void trusted.push(folder);
    try {
      setParent('kid:y', 'parent');
      const args = pool.spawnSpecFor(sessions.kid as never)!.tool.baseArgs;
      expect(args.slice(-1)).toEqual([`--add-dir=${scratch}`]);
      // Reported: it then sat at "Adding a new directory: … Is this a directory you trust?". Trusted with its own folder.
      expect(trusted).toEqual([path.resolve('/wt/api/kid'), scratch]);
      // A session nobody started gets none.
      trusted.length = 0;
      expect(pool.spawnSpecFor(sessions.single as never)!.tool.baseArgs.some((a) => a.startsWith('--add-dir'))).toBe(false);
      expect(trusted).not.toContain(scratch);
    } finally {
      claudeAgent.launch.trustFolder = trustWas;
      claudeAgent.tempFolders = was;
      delete sessions.parent;
      delete sessions.kid;
    }
  });
});

describe('the folder a session starts in is trusted on its account first', () => {
  it('a worktree its account never opened gets its trust entry before the spawn (no "do you trust this folder?")', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.claude.json');
    fs.writeFileSync(file, JSON.stringify({ projects: {} }));
    try {
      pool.spawnSpecFor(sessions.group as never);
      expect(JSON.parse(fs.readFileSync(file, 'utf-8')).projects[path.join(WT, 'shop', 'feat-y')]).toEqual({
        hasTrustDialogAccepted: true,
      });
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});

describe("work's hooks in the spawn spec", () => {
  it('a Claude session carries `--settings <work’s file>` in the spec itself, so a PTY host from before this build starts it with them', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.work', 'claude-settings.json');
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.baseArgs.slice(0, 2)).toEqual(['--settings', file]);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8'))).toHaveProperty('hooks.Stop');
    expect(pool.assistantSpec().tool.baseArgs.slice(0, 2)).toEqual(['--settings', file]);
  });

  it('the dev server names the file the installed Dirigent wrote and never rewrites it with its own build', async () => {
    const pool = await freshPool();
    const file = path.join(os.homedir(), '.work', 'claude-settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"written":"by the installed Dirigent"}');
    pool.configurePtyPool({ workBin: '/checkout/dist/bin.js', startHost: false });
    expect(pool.spawnSpecFor(sessions.single as never)?.tool.baseArgs.slice(0, 2)).toEqual(['--settings', file]);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"written":"by the installed Dirigent"}');
  });
});

describe("a session's Claude account in the spawn spec", () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
  });

  it('a named account sets CLAUDE_CONFIG_DIR; the default takes it out once accounts exist; no accounts: no change', async () => {
    const pool = await freshPool();
    expect(pool.spawnSpecFor(sessions.single as never)).not.toHaveProperty('agentEnv'); // no accounts: today's behaviour
    cfg.value = { claudeAccounts: { work } };
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'work' } as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'default' } as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null });
    expect(pool.spawnSpecFor(sessions.single as never)?.agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null }); // a row from before
  });

  it('a session on another agent gets no Claude account env', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work }, aiCommand: 'opencode' };
    expect(pool.spawnSpecFor({ ...sessions.single, account: 'work' } as never)).not.toHaveProperty('agentEnv');
  });

  it('the assistant runs on the configured default account', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work }, claudeAccount: 'work' };
    expect(pool.assistantSpec().agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    cfg.value = { claudeAccounts: { work }, claudeAccount: 'default' };
    expect(pool.assistantSpec().agentEnv).toEqual({ CLAUDE_CONFIG_DIR: null });
  });

  it('ensurePty hands the host the account with the spec', async () => {
    const pool = await freshPool();
    cfg.value = { claudeAccounts: { work } };
    sessions.single = { ...sessions.single, account: 'work' } as never;
    try {
      await pool.ensurePty('single');
      expect(host.spawned.at(-1)?.spec).toMatchObject({ agentEnv: { CLAUDE_CONFIG_DIR: work } });
    } finally {
      delete (sessions.single as { account?: string }).account;
    }
  });
});

describe("a connection's login terminal (Jira's Sign in)", () => {
  // Only the PATH lookup is a stand-in: CI has no acli.
  const whereAcli = (found: string | null) =>
    vi.doMock('../../../src/core/pty/connection-login.js', async (orig) => {
      const real = await orig<typeof import('../../../src/core/pty/connection-login.js')>();
      return { ...real, connectionLoginSpec: (id: string) => real.connectionLoginSpec(id, path.join(WT, 'connection-login'), () => found) };
    });
  afterEach(() => vi.doUnmock('../../../src/core/pty/connection-login.js'));

  it('starts only by startConnectionLogin — the fixed command, plain; a terminal connecting only attaches', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt', 'loginIds'];
    const pool = await freshPool();
    // A terminal asking first (a page that guessed the id): nothing is started for it, and that is final.
    const early = await pool.ensurePty('connection-login:jira').catch((e: unknown) => e);
    expect(early).toBeInstanceOf(Error);
    expect((early as Error).message).toBe(pool.LOGIN_ENDED);
    expect((early as Error).constructor.name).toBe('StartRefusedError');
    expect(host.spawned).toEqual([]);

    expect(await pool.startConnectionLogin('jira')).toBe('connection-login:jira');
    expect(host.spawned).toHaveLength(1);
    expect(host.spawned[0]).toMatchObject({
      id: 'connection-login:jira',
      spec: {
        cwd: path.join(WT, 'connection-login'),
        plain: true,
        fresh: true,
        tool: { cmd: '/opt/bin/acli', baseArgs: ['jira', 'auth', 'login', '--web'] },
      },
    });
    expect(JSON.stringify(host.spawned[0].spec)).not.toMatch(/agentEnv|--settings|dangerously|skip-permissions/i);
    expect(await pool.connectionLoginRuns('jira')).toBe(true);
    // The page's terminal attaches to the running one: no second start.
    expect(await pool.ensurePty('connection-login:jira')).toBe('ws://host/connection-login:jira');
    expect(host.spawned).toHaveLength(1);
  });

  it('once its command ended, a reconnecting terminal never runs the sign-in again', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt', 'loginIds'];
    const pool = await freshPool();
    await pool.startConnectionLogin('jira');
    host.exited.add('connection-login:jira');
    await expect(pool.ensurePty('connection-login:jira')).rejects.toThrow(pool.LOGIN_ENDED);
    host.live.delete('connection-login:jira'); // and once the host forgot it
    await expect(pool.ensurePty('connection-login:jira')).rejects.toThrow(pool.LOGIN_ENDED);
    expect(host.spawned).toHaveLength(1);
    expect(await pool.connectionLoginRuns('jira')).toBe(false);
    await pool.stopConnectionLogin('jira');
  });

  it('a PTY host from before login terminals is never handed one (it would restore it: the sign-in run again); a missing acli is said', async () => {
    whereAcli('/opt/bin/acli');
    host.features = ['agentEnv', 'halt'];
    let pool = await freshPool();
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow(pool.OLD_HOST_LOGINS);
    host.features = null; // it couldn't be asked: not assumed
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow(pool.OLD_HOST_LOGINS);
    expect(host.spawned).toEqual([]);

    whereAcli(null);
    host.features = ['loginIds'];
    pool = await freshPool();
    await expect(pool.startConnectionLogin('jira')).rejects.toThrow('acli is not installed');
    await expect(pool.startConnectionLogin('github')).rejects.toThrow('no sign-in');
    expect(host.spawned).toEqual([]);
  });
});

describe('ensurePty', () => {
  it('returns null for an unknown session without starting a host', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('nope')).toBeNull();
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it("an account's login terminal: the agent's CLI fresh on that account, in work's own folder; stopped on ask; an unknown account refused", async () => {
    const pool = await freshPool();
    const work = path.resolve('/acc/work');
    cfg.value = { claudeAccounts: { work } };
    expect(await pool.startAccountLogin('work')).toBe('account-login:work');
    const spawned = host.spawned.at(-1)!;
    expect(spawned.id).toBe('account-login:work');
    expect(spawned.spec).toMatchObject({
      cwd: path.join(os.tmpdir(), 'account-login'),
      fresh: true,
      agentEnv: { CLAUDE_CONFIG_DIR: work },
    });
    expect(JSON.stringify(spawned.spec)).not.toMatch(/dangerously|skip-permissions/i);
    await pool.stopAccountLogin('work');
    expect(host.killed).toContain('account-login:work');
    await expect(pool.startAccountLogin('nope')).rejects.toThrow('no account');
  });

  it('starts the host on demand, spawns, and reports the session live', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('single')).toBe('ws://host/single');
    expect(ensureHost).toHaveBeenCalledTimes(1);
    expect(host.spawned[0]).toMatchObject({ id: 'single', spec: { cwd: sessions.single.paths[0] } });
    expect(pool.peekPty('single')).toBe(true);
  });

  it("the dev server (startHost: false) uses the running host and never starts one from its checkout's build", async () => {
    const pool = await freshPool();
    pool.configurePtyPool({ workBin: '/checkout/dist/bin.js', startHost: false });
    // None running: nothing started, and it says why (not "unknown session").
    await expect(pool.ensurePty('single')).rejects.toThrow(/No PTY host is running, and the dev server doesn't start one/);
    expect(ensureHost).not.toHaveBeenCalled();
    hostRunning = true;
    expect(await pool.ensurePty('single')).toBe('ws://host/single'); // the running one is used
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('the dashboard assistant spawns in its own folder, written first — not a worktree', async () => {
    const pool = await freshPool();
    expect(await pool.ensurePty('assistant')).toBe('ws://host/assistant');
    const spec = host.spawned.find((s) => s.id === 'assistant')!.spec as { cwd: string; unsafe?: boolean };
    const { assistantDir } = await import('../../../src/core/agents/assistant.js');
    expect(spec.cwd).toBe(assistantDir());
    expect(spec.unsafe).toBeFalsy(); // normal permission mode, always
    expect(fs.existsSync(path.join(spec.cwd, '.claude', 'settings.json'))).toBe(true);
  });

  it('passes a first prompt to the spawn (a session started from a ticket)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single', { initialPrompt: 'Work on ABC-1' });
    expect(host.spawned[0].spec).toMatchObject({ cwd: sessions.single.paths[0], initialPrompt: 'Work on ABC-1' });
  });

  it('starts the agent at the grid of the tab it is started for; with none, the host picks (its last grid)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single', { grid: { cols: 133, rows: 41 } });
    expect(host.spawned[0].spec).toMatchObject({ cols: 133, rows: 41 });
    await pool.ensurePty('group');
    expect(host.spawned[1].spec).not.toHaveProperty('cols');
    expect(host.spawned[1].spec).not.toHaveProperty('rows');
  });

  it("never starts an archived session's Claude, or one being archived (a Terminal tab still open on it reconnects)", async () => {
    const pool = await freshPool();
    await expect(pool.ensurePty('archived')).rejects.toThrow(/archived\. Restore it/);
    const { whileArchiving } = await import('../../../src/core/archive/archiving.js');
    let during: unknown;
    await whileArchiving('single', async () => {
      during = await pool.ensurePty('single').catch((e: Error) => e.message);
    });
    expect(during).toBe('This session is being archived.');
    expect(host.spawned).toEqual([]);
    expect(await pool.ensurePty('single')).toBe('ws://host/single'); // after: as before
  });

  it("never starts a session's agent while its setup script runs; one already running is still attached to (a repo added to it)", async () => {
    const pool = await freshPool();
    settingUp.add('single');
    try {
      await expect(pool.ensurePty('single', { initialPrompt: 'go' })).rejects.toThrow(
        'Setting up: the agent starts when the setup script ends.',
      );
      expect(host.spawned).toEqual([]);
      expect(ensureHost).not.toHaveBeenCalled(); // not even a host for it
      // Its agent runs already: attached to, nothing started, its prompt not sent.
      hostRunning = true;
      host.live.add('single');
      expect(await pool.ensurePty('single', { initialPrompt: 'go' })).toBe('ws://host/single');
      expect(host.spawned).toEqual([]);
    } finally {
      settingUp.delete('single');
    }
    expect(await pool.ensurePty('single', { initialPrompt: 'go' })).toBe('ws://host/single'); // after: as before
    expect(host.spawned).toHaveLength(1);
  });

  it('a session whose folder is gone is refused plainly and for good, the host never asked (reported: "cwd does not exist", tried again and again)', async () => {
    const pool = await freshPool();
    const err = await pool.ensurePty('removed').catch((e: unknown) => e);
    expect((err as Error).message).toBe(`its folder is gone (${sessions.removed.paths[0]}); Clean up can forget the session`);
    const { isFinalStart } = await import('../../../src/core/pty/start-refused.js');
    expect(isFinalStart(err)).toBe(true);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
    // Put back (a drive mounted again, the worktree made again): it starts.
    fs.mkdirSync(sessions.removed.paths[0], { recursive: true });
    try {
      expect(await pool.ensurePty('removed')).toBe('ws://host/removed');
    } finally {
      fs.rmSync(sessions.removed.paths[0], { recursive: true, force: true });
    }
  });

  it('retries once with a fresh host connection when the cached one is stale', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.failNextSpawn = true;
    expect(await pool.ensurePty('group')).toBe('ws://host/group');
    expect(ensureHost).toHaveBeenCalledTimes(2);
  });
});

describe('ensurePty for a terminal reconnecting with its screen kept (attachOnly)', () => {
  it('attaches to what runs, and never starts a host or an agent', async () => {
    hostRunning = true;
    host.live.add('single');
    const pool = await freshPool();
    expect(await pool.ensurePty('single', { attachOnly: true, grid: { cols: 80, rows: 24 } })).toBe('ws://host/single');
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('no host running: NOT_RUNNING, and none is started', async () => {
    const pool = await freshPool();
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('its PTY absent or exited: NOT_RUNNING, nothing started', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    host.live.add('single');
    host.exited.add('single');
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(ensureHost).not.toHaveBeenCalled();
    expect(host.spawned).toEqual([]);
  });

  it('a client that finds nothing (stale: the host moved) is asked once more, fresh — and only once', async () => {
    hostRunning = true;
    host.live.add('single');
    const pool = await freshPool();
    host.getsMissing = 1;
    expect(await pool.ensurePty('single', { attachOnly: true })).toBe('ws://host/single');
    expect(host.gets).toBe(2);
    host.gets = 0;
    host.getsMissing = 5;
    await expect(pool.ensurePty('single', { attachOnly: true })).rejects.toThrow(pool.NOT_RUNNING);
    expect(host.gets).toBe(2);
    expect(host.spawned).toEqual([]);
  });
});

describe('writeToPty / disposePty / detach', () => {
  it('never writes to (or spawns) a session with no live PTY', async () => {
    const pool = await freshPool();
    expect(await pool.writeToPty('single', 'hi')).toBe(false);
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('writes to a live PTY and kills it on dispose', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    expect(await pool.writeToPty('single', 'hi')).toBe(true);
    expect(host.written).toEqual([['single', 'hi']]);
    await pool.disposePty('single');
    expect(host.killed).toEqual(['single']);
    expect(pool.peekPty('single')).toBe(false);
  });

  it('disposePty with no cached client finds the host (waiting out a busy one) and kills', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await pool.disposePty('single');
    expect(findHostPatient).toHaveBeenCalled();
    expect(host.killed).toEqual(['single']);
  });

  it('disposePty reports a host that stays busy instead of silently skipping the kill', async () => {
    const pool = await freshPool();
    findHostPatient.mockRejectedValueOnce(new Error('The PTY host is running but not answering (busy?).'));
    await expect(pool.disposePty('single')).rejects.toThrow(/busy/);
    expect(host.killed).toEqual([]);
  });

  it('disposePty leaves a host from another build alone', async () => {
    const pool = await freshPool();
    findHostPatient.mockRejectedValueOnce(new PtyHostVersionError('old'));
    await pool.disposePty('single');
    expect(host.killed).toEqual([]);
  });

  it('detaching (dirigent web shutdown) kills nothing', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    pool.detachPtyPool();
    expect(host.killed).toEqual([]);
  });
});

describe('restartPty', () => {
  it('restarts in place in the host; one from before the call is stopped and started again', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.spawned = [];
    await pool.restartPty('single');
    expect(host.restarted).toEqual(['single']);
    expect(host.killed).toEqual([]);
    host.restartAnswer = 'unsupported';
    await pool.restartPty('single');
    expect(host.killed).toEqual(['single']);
    expect(host.spawned.map((s) => s.id)).toEqual(['single']);
  });

  it('a host that moved since the last look is found again, once (as ensurePty does)', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.restartFailsOnce = true;
    await pool.restartPty('single');
    expect(host.restarted).toEqual(['single']);
  });

  it('says so when its agent is not running, or there is no host', async () => {
    const pool = await freshPool();
    await expect(pool.restartPty('single')).rejects.toThrow(/PTY host is not running/);
    await pool.ensurePty('single');
    host.restartAnswer = 'not-running';
    await expect(pool.restartPty('single')).rejects.toThrow(/not running in the PTY host/);
  });
});

describe('haltPty / resumePtyOnAccount', () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
    delete (sessions.single as { account?: string }).account;
  });

  it('halt keeps the session in the host; resume starts it in place with the environment of the account the session records now', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    expect(await pool.haltPty('single')).toBe('halted');
    expect(host.killed).toEqual([]);
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.resumed).toEqual([['single', { CLAUDE_CONFIG_DIR: work }]]);
    // The old account again (a switch that failed): the variable is taken out, not left as it was.
    (sessions.single as { account?: string }).account = 'default';
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.resumed.at(-1)).toEqual(['single', { CLAUDE_CONFIG_DIR: null }]);
  });

  it('an older host (halt is a 404): stopped the old way, and resume starts it fresh from the new spec', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.haltAnswer = 'unsupported';
    expect(await pool.haltPty('single')).toBe('stopped');
    expect(host.killed).toEqual(['single']);
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.spawned = [];
    await pool.resumePtyOnAccount('single', 'stopped');
    expect(host.resumed).toEqual([]);
    expect((host.spawned[0].spec as { agentEnv?: unknown }).agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
  });

  it('nothing running is gone; an unknown session is refused', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    host.haltAnswer = 'not-running';
    expect(await pool.haltPty('single')).toBe('gone');
    await expect(pool.resumePtyOnAccount('nope', 'halted')).rejects.toThrow(/unknown session/);
  });

  it("started again meanwhile (the host's own resume after HALT_RESUME_MS, a host restart): restarted in place on the new account, and said", async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    await pool.haltPty('single');
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.resumeAnswer = 'not-halted';
    expect(await pool.resumePtyOnAccount('single', 'halted')).toBe(pool.RESTARTED_AFTER_AUTO_RESUME);
    expect(host.restarted).toEqual(['single']);
    expect(host.restartEnv).toEqual([{ CLAUDE_CONFIG_DIR: work }]);
    expect(host.killed).toEqual([]);
  });

  it('not running by then: started fresh on the new spec; a host that could not restart in place: stopped and started', async () => {
    const pool = await freshPool();
    await pool.ensurePty('single');
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    host.resumeAnswer = 'not-halted';
    host.restartAnswer = 'not-running';
    host.spawned = [];
    expect(await pool.resumePtyOnAccount('single', 'halted')).toBe(pool.RESTARTED_AFTER_AUTO_RESUME);
    expect(host.killed).toEqual([]);
    expect((host.spawned[0].spec as { agentEnv?: unknown }).agentEnv).toEqual({ CLAUDE_CONFIG_DIR: work });
    host.restartAnswer = 'unsupported';
    host.spawned = [];
    await pool.resumePtyOnAccount('single', 'halted');
    expect(host.killed).toEqual(['single']);
    expect(host.spawned).toHaveLength(1);
  });
});

describe('a PTY host from before accounts (review W4)', () => {
  const work = path.resolve('/acc/work');
  afterEach(() => {
    cfg.value = {};
    delete (sessions.single as { account?: string }).account;
  });

  it("a session on a named account is not started there (it would run on the host's account), with the way out", async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.features = [];
    cfg.value = { claudeAccounts: { work } };
    (sessions.single as { account?: string }).account = 'work';
    await expect(pool.ensurePty('single')).rejects.toThrow(pool.OLD_HOST_ACCOUNTS);
    expect(pool.OLD_HOST_ACCOUNTS).toContain('dirigent pty-host --restart');
    expect(host.spawned).toEqual([]);
    // A default session (the variable only taken out) still starts; one already running there is only attached to.
    await pool.ensurePty('group');
    expect(host.spawned.map((x) => x.id)).toEqual(['group']);
    host.live.add('single');
    await pool.ensurePty('single');
    expect(host.spawned.map((x) => x.id)).toEqual(['group', 'single']);
  });

  it('a switch asks first (refused on such a host, allowed when it says it takes agentEnv or cannot be asked)', async () => {
    const pool = await freshPool();
    expect(await pool.accountSwitchRefusal()).toBeNull(); // no host
    hostRunning = true;
    host.features = [];
    expect(await pool.accountSwitchRefusal()).toBe(pool.OLD_HOST_ACCOUNTS);
    host.features = ['agentEnv', 'halt'];
    expect(await pool.accountSwitchRefusal()).toBeNull();
    host.features = null;
    expect(await pool.accountSwitchRefusal()).toBeNull();
  });

  it('a resume carrying an environment is refused there, nothing sent', async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.features = [];
    await expect(pool.resumePty('single', { agentEnv: { CLAUDE_CONFIG_DIR: work } })).rejects.toThrow(pool.OLD_HOST_ACCOUNTS);
    expect(host.resumed).toEqual([]);
  });
});

describe('the heartbeat knows the host\'s release (the banner\'s "older than this work")', () => {
  it('read with each beat; forgotten when the host fails to answer or goes away, so a new host says its own', async () => {
    const pool = await freshPool();
    hostRunning = true;
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBe('2.8.0');
    host.listFails = true;
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBeNull();
    host.listFails = false;
    host.workVersion = '2.9.3';
    await pool.syncPtyPool();
    expect(pool.hostBeat().hostVersion).toBe('2.9.3');
    // Gone: its next answer fails, and then there's none to find.
    hostRunning = false;
    host.listFails = true;
    await pool.syncPtyPool();
    await pool.syncPtyPool();
    expect(pool.hostBeat()).toMatchObject({ known: false, hostVersion: null });
  });
});

describe("an agent's stream signal from the host (PtyInfo.signal)", () => {
  it('is shape-checked as it is copied: a malformed one is dropped, a good one read', async () => {
    const pool = await freshPool();
    hostRunning = true;
    host.live.add('single');
    host.signals.set('single', { program: { id: '', state: 'blocked', kind: 'nonsense', since: 'x' }, progress: 'up' });
    await pool.syncPtyPool();
    const kept = pool.outputStatus('single');
    expect(kept?.summary).toBe('Waiting for you — codex says so in its terminal');
    host.signals.set('single', { program: 'blocked' });
    await pool.syncPtyPool();
    expect(pool.outputStatus('single')?.state).not.toBe('needs_input'); // nothing it says decides: the output guess does
  });
});

describe('resumePersistedSessions', () => {
  it('does nothing without a saved session list', async () => {
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(0);
    expect(ensureHost).not.toHaveBeenCalled();
  });

  it('starts the host (which restores) when sessions were live last time', async () => {
    restore.list = { a: {}, b: {} };
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(2);
    expect(ensureHost).toHaveBeenCalledTimes(1);
  });

  it('leaves an already-running host alone', async () => {
    restore.list = { a: {} };
    hostRunning = true;
    const pool = await freshPool();
    expect(await pool.resumePersistedSessions()).toBe(0);
    expect(ensureHost).not.toHaveBeenCalled();
  });
});

describe('stopSessionPty (CLI removal)', () => {
  it('with a host running: kills the session there', async () => {
    hostRunning = true;
    const pool = await freshPool();
    await pool.stopSessionPty('api', 'feat/x');
    expect(host.killed).toHaveLength(1);
  });

  it('with no host: drops it from the saved list so a later host start does not restore it (reviewed race)', async () => {
    const pool = await freshPool();
    const id = 'api:feat/x'; // the mocked sessionIdFor
    restore.list = { [id]: { cwd: '/x' }, other: { cwd: '/y' } };
    await pool.stopSessionPty('api', 'feat/x');
    expect(restore.list).toEqual({ other: { cwd: '/y' } });
    expect(ensureHost).not.toHaveBeenCalled(); // never starts a host
  });
});

describe('typeInPty: Dirigent typing into a session’s prompt (prompt-gate.ts)', () => {
  const RULE = '─'.repeat(20);
  const box = (inside: string) => ['', RULE, inside, RULE, '  ? for shortcuts'].join('\n');

  it('a host with the check: its answer, nothing typed by the pool itself', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt', 'type'];
    await pool.ensurePty('single');
    host.typeAnswer = { typed: false, why: 'draft' };
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'draft' });
    host.typeAnswer = { typed: true };
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: true });
    expect(host.written).toEqual([]);
    expect(await pool.typeInPty('nope', 'NOTE')).toEqual({ typed: false, why: 'gone' });
  });

  it('a host from before it: typed only with nobody attached and a provably empty prompt, else held (old-host)', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt'];
    await pool.ensurePty('single');
    host.screen = box('❯ ');
    host.clients = 1; // someone has it open: they may be typing
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.clients = 0;
    host.screen = box('❯ Try "how do I log an error?"'); // a dim placeholder can't be told from a draft in plain text
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.screen = box('❯ half a message');
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    host.screen = null; // its screen can't be read
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: false, why: 'old-host' });
    expect(host.written).toEqual([]);
    host.screen = box('❯ ');
    expect(await pool.typeInPty('single', 'NOTE')).toEqual({ typed: true });
    expect(host.written).toEqual([
      ['single', 'NOTE'],
      ['single', '\r'],
    ]);
  });
});

describe('answerInPty: a permission prompt answered from the dashboard (answer-keys.ts)', () => {
  const DIALOG = [' Bash command', '   npm test', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'].join('\n');
  const spec = { request: { tool: 'Bash', detail: 'npm test' }, keys: ['\r'] };

  it('a host with the gate: its answer, nothing written by the pool itself', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt', 'type', 'answer'];
    await pool.ensurePty('single');
    host.answerAnswer = { answered: false, why: 'typing' };
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'typing' });
    host.answerAnswer = { answered: true };
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: true });
    expect(host.written).toEqual([]);
    expect(await pool.answerInPty('nope', spec)).toEqual({ answered: false, why: 'gone' });
  });

  it('a host from before it: only with no terminal attached (nobody typing there), checked on its screen', async () => {
    const pool = await freshPool();
    host.features = ['agentEnv', 'halt'];
    await pool.ensurePty('single');
    host.screen = DIALOG;
    host.clients = 1;
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'old-host' });
    host.clients = 0;
    host.screen = '❯ ';
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: false, why: 'no-dialog' });
    expect(host.written).toEqual([]);
    host.screen = DIALOG;
    expect(await pool.answerInPty('single', spec)).toEqual({ answered: true });
    expect(host.written).toEqual([['single', '\r']]);
  });
});
