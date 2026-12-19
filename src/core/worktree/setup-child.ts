import path from 'node:path';
import crossSpawn from '../platform/spawn.js';
import type { BaseSpec } from '../git/base-spec.js';
import type { WorkConfig } from '../platform/config.js';
import { findSession, loadHistory } from '../sessions/history.js';
import { openBaseCheckout, setupWorktree } from './worktree.js';
import { ownsBranch } from './own-checkout.js';
import { isEmptyBaseSpec } from '../git/base-spec.js';
import { collectingReporter, report, withReporter } from '../platform/report.js';
import { resolveProjectTarget } from './resolve.js';
import { defaultRunner } from '../pr/ship.js';
import { sessionAliases } from '../sessions/session-repos.js';
import { runSetup, scriptsFor, type ScriptRun } from './repo-scripts.js';

/**
 * Creating a worktree runs git synchronously (fetch, pull, worktree add):
 * done inside dirigent web, that held up every request — the dashboard, the
 * terminals' relays, the status hooks — for as long as the network took.
 * So dirigent web runs it as `dirigent tree … --setup-only` in a child process and
 * reads the result back from the history it wrote. The CLI and tests use
 * the in-process `createInProcess`; both answer the same way.
 *
 * Both then start the setup scripts of the worktrees the call made (`created`)
 * in the calling process — never in the child, which is killed after 5 minutes
 * while a setup script may take 15 (repo-scripts.ts).
 */

/**
 * How the setup scripts of the worktrees a call makes run, in the calling process: `background` (the default: started,
 * not waited on — dirigent web, whose agent start waits on the run), `await` (waited on: a CLI whose process ends, `work
 * fork`), `none` (not run: `dirigent move import`, many sessions at once).
 */
export type SetupMode = 'background' | 'await' | 'none';

export interface CreateRequest {
  target: string;
  /** Empty: the repo's own checkout, on the branch it has (`dirigent tree <repo>`). */
  branch?: string;
  base?: BaseSpec;
  issueKey?: string;
  name?: string;
  /** A new session's repos instead of its group's config (a fork of a session folder: the parent's own). */
  repos?: string[];
  /** The Claude account a new session runs on; unset: the configured default. */
  account?: string;
  /** How the setup scripts of the worktrees this call makes run (default `background`); never passed to the child. */
  setup?: SetupMode;
}

export type CreateResult =
  | {
      ok: true;
      branch: string;
      launchDir: string;
      paths: string[];
      warnings?: string[];
      /** The repos whose worktree this call made (none: it opened what was there). */
      created?: string[];
      /** With `setup: 'await'`: the setup run it waited on, when one ran. */
      setupRun?: ScriptRun;
    }
  | { ok: false; error: string };

/** The line `dirigent tree --setup-only` ends with on success: what it warned about (the parent reads only this). */
export const SETUP_WARNINGS = 'work-setup-warnings ';
/** Its sibling line: the repos whose worktree the child made (their setup scripts run in the parent). */
export const SETUP_CREATED = 'work-setup-created ';

/** The strings of the last line starting with `prefix` (a JSON array); null without one, or with a broken one. Pure. */
function stringsAfterOrNull(stdout: string, prefix: string): string[] | null {
  const line = stdout
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.startsWith(prefix));
  if (!line) return null;
  try {
    const v: unknown = JSON.parse(line.slice(prefix.length));
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

/** The same, none without one, or with a broken one. Pure. */
const stringsAfter = (stdout: string, prefix: string): string[] => stringsAfterOrNull(stdout, prefix) ?? [];

/** The warnings a `--setup-only` child printed (its last such line); none when there is none. Pure. */
export function setupWarningsOf(stdout: string): string[] {
  return stringsAfter(stdout, SETUP_WARNINGS);
}

/** The repos whose worktree a `--setup-only` child made (its last such line); a child that printed none made none. Pure. */
export function setupCreatedOf(stdout: string): string[] {
  return stringsAfter(stdout, SETUP_CREATED);
}

/** The same, but null when the child printed no such line (or a broken one): it can't be told what it made. Pure. */
export function setupCreatedKnown(stdout: string): string[] | null {
  return stringsAfterOrNull(stdout, SETUP_CREATED);
}

/** The create result's warning when it can't be told whether a worktree was made: no setup script runs then. */
export const SETUP_UNKNOWN_WARNING =
  'Could not tell whether a worktree was made: the setup script was not run. Run it from the session (Run again) or `dirigent script --run`.';
/** `onOutput` gets what the setup prints as it goes (the child's stdout), for the dialog's progress (setup-progress.ts). */
export type CreateWorktree = (req: CreateRequest, config: WorkConfig, onOutput?: (chunk: string) => void) => Promise<CreateResult>;

/**
 * A request the child's command line could misread: a project or branch
 * starting with `-` would be taken for a flag (`--fresh` as a branch opened
 * the base checkout instead). Git refuses such branch names anyway. Pure.
 */
export function invalidRequest(req: CreateRequest): string | null {
  if (req.target.startsWith('-')) return `not a project: ${req.target}`;
  if (req.branch?.startsWith('-')) return `${req.branch} is not a valid branch name (it can't start with "-")`;
  for (const [alias, b] of Object.entries(req.base?.perRepo ?? {}))
    if (alias.startsWith('-') || b.startsWith('-')) return `not a valid base: ${alias}=${b}`;
  if (req.base?.default?.startsWith('-')) return `not a valid base: ${req.base.default}`;
  if (req.account?.startsWith('-')) return `not a Claude account: ${req.account}`;
  for (const alias of req.repos ?? []) if (!alias || alias.startsWith('-') || alias.includes(',')) return `not a repo: ${alias}`;
  return null;
}

/** `--base` flags for a base spec (`--base=dev`, `--base=backend=dev`). Pure. */
export function baseArgs(spec: BaseSpec | undefined): string[] {
  if (!spec) return [];
  const out: string[] = [];
  if (spec.default) out.push(`--base=${spec.default}`);
  for (const [alias, b] of Object.entries(spec.perRepo)) out.push(`--base=${alias}=${b}`);
  return out;
}

/**
 * The argv of the child `dirigent tree` run (after node and the bin). Values go
 * as `--flag=value`: a name like `--fresh` given as `--name --fresh` would
 * be read as a flag of its own (and the name lost). Pure.
 */
export function childArgs(req: CreateRequest): string[] {
  return [
    'tree',
    req.target,
    ...(req.branch ? [req.branch] : []),
    '--setup-only',
    ...baseArgs(req.base),
    ...(req.issueKey ? [`--issue-key=${req.issueKey}`] : []),
    ...(req.name?.trim() ? [`--name=${req.name.trim()}`] : []),
    ...(req.repos?.length ? [`--repos=${req.repos.join(',')}`] : []),
    ...(req.account ? [`--account=${req.account}`] : []),
  ];
}

/**
 * One creation at a time per project: they fetch, pull and add worktrees in
 * the same repos (git's own locks would turn two at once into a failure),
 * and a double-clicked create of the same branch gets the first one's answer.
 */
export function oneAtATime(create: CreateWorktree, queue: KeyedQueue = keyedQueue()): CreateWorktree {
  const same = new Map<string, Promise<CreateResult>>();
  return (req, config, onOutput) => {
    const key = `${req.target}\0${req.branch ?? ''}`;
    const running = same.get(key);
    if (running) return running;
    const job = queue(req.target, () => create(req, config, onOutput));
    same.set(key, job);
    void job
      .catch(() => undefined)
      .then(() => {
        if (same.get(key) === job) same.delete(key);
      });
    return job;
  };
}

/** Runs jobs one after another per key (a project, or a repo), any number of keys at once. */
export type KeyedQueue = <T>(key: string, job: () => Promise<T>) => Promise<T>;

export function keyedQueue(): KeyedQueue {
  const queues = new Map<string, Promise<unknown>>();
  return <T>(key: string, job: () => Promise<T>): Promise<T> => {
    const before = queues.get(key) ?? Promise.resolve();
    const run = before.then(job);
    const tail = run.catch(() => undefined);
    queues.set(key, tail);
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key);
    });
    return run;
  };
}

/** What a child `dirigent` run gave back. */
export interface ChildRun {
  stdout: string;
  stderr: string;
  code: number | null;
  /** Killed after its time ran out. */
  timedOut: boolean;
  /** It couldn't be started at all. */
  spawnError?: string;
}

/**
 * Run `node <work> <args…>` in a child process (no window, no colours),
 * killed after `timeoutMs` (5 min). This process's node flags go with it:
 * under tsx (dev) they are what loads a .ts entry (but not a debugger's,
 * whose port is taken).
 */
export function runWorkChild(
  workBin: string,
  args: string[],
  opts: { node?: string; execArgv?: string[]; timeoutMs?: number; onStdout?: (chunk: string) => void } = {},
): Promise<ChildRun> {
  return new Promise((resolve) => {
    const child = crossSpawn(
      opts.node ?? process.execPath,
      [...(opts.execArgv ?? process.execArgv).filter((f) => !/^--inspect/.test(f)), workBin, ...args],
      { windowsHide: true, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } },
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => {
      const text = d.toString();
      stdout += text;
      opts.onStdout?.(text);
    });
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill();
      },
      opts.timeoutMs ?? 5 * 60_000,
    );
    let settled = false;
    const done = (r: ChildRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    child.on('error', (err) => done({ stdout, stderr, code: null, timedOut, spawnError: err.message }));
    child.on('close', (code) => done({ stdout, stderr, code, timedOut }));
  });
}

/** What a child printed, in one line, its colours stripped. Pure. */
export function childText(text: string): string {
  return text
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
}

const ANSI = /\x1b\[[0-9;]*m/g;

const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();

/** What the run left in the history: the session it created or opened. */
function resultFromHistory(req: CreateRequest, config: WorkConfig): CreateResult {
  const history = loadHistory();
  if (req.branch) {
    const s = findSession(history, req.target, req.branch);
    if (!s) return { ok: false, error: 'the worktree was set up, but its session is not in the history' };
    return { ok: true, branch: s.branch, launchDir: s.isGroup && s.paths[0] ? path.dirname(s.paths[0]) : s.paths[0], paths: s.paths };
  }
  const repo = config.repos[req.target];
  const s = repo
    ? history
        .filter((x) => !x.archivedAt && x.target === req.target && x.paths.some((p) => norm(p) === norm(repo)))
        .sort((a, b) => b.lastAccessedAt.localeCompare(a.lastAccessedAt))[0]
    : undefined;
  if (!s) return { ok: false, error: `opened ${req.target}, but its session is not in the history` };
  return { ok: true, branch: s.branch, launchDir: repo, paths: [repo] };
}

/** Out of process (dirigent web): `node <work> tree … --setup-only`, then the history. */
export function createInChild(workBin: string, opts: { node?: string; execArgv?: string[]; timeoutMs?: number } = {}): CreateWorktree {
  return async (req, config, onOutput) => {
    const invalid = invalidRequest(req);
    if (invalid) return { ok: false, error: invalid };
    const r = await runWorkChild(workBin, childArgs(req), { ...opts, ...(onOutput ? { onStdout: onOutput } : {}) });
    if (r.spawnError) return { ok: false, error: `could not run work: ${r.spawnError}` };
    if (r.timedOut) {
      // Killed from outside, its own rollback never ran: drop what a
      // half-made `git worktree add` registered, so a retry can make it.
      await pruneWorktrees(req.target, req.branch, config, req.repos);
      return { ok: false, error: 'setting it up took too long (stopped; run it again, or `dirigent tree` it from a terminal to see why)' };
    }
    if (r.code === 0) {
      const made = resultFromHistory(req, config);
      if (!made.ok) return made;
      const warnings = setupWarningsOf(r.stdout);
      // null: it printed no `work-setup-created` line, so what it made is unknown (startSetup warns, runs nothing).
      const created = setupCreatedKnown(r.stdout);
      // Here, in this process: the child is gone (and was on a 5-minute clock).
      const setup = await startSetup(req, config, created);
      if (setup.warning) warnings.push(setup.warning);
      return {
        ...made,
        ...(warnings.length ? { warnings } : {}),
        ...(created ? { created } : {}),
        ...(setup.run ? { setupRun: setup.run } : {}),
      };
    }
    // Its errors, as the CLI printed them (the reporter sends errors to stderr).
    const why = childText(r.stderr || r.stdout);
    return { ok: false, error: why || (r.code === null ? 'setting it up took too long' : `dirigent tree exited ${r.code}`) };
  };
}

/**
 * `git worktree prune` in each repo of the session (best effort): its own
 * repos when it has a row (sessionAliases: one added to it, or a fork's list),
 * else the project's.
 */
export async function pruneWorktrees(
  target: string,
  branch: string | undefined,
  config: WorkConfig,
  /** The repos the run was asked for (a fork of a session folder: its own), when it has no row yet. */
  repos?: string[],
): Promise<void> {
  const known = branch ? findSession(loadHistory(), target, branch) : undefined;
  const aliases = known ? sessionAliases(known, config) : repos?.length ? repos : (resolveProjectTarget(target, config)?.repoAliases ?? []);
  for (const alias of aliases) {
    const repo = config.repos[alias];
    if (repo) await defaultRunner('git', ['-C', repo, 'worktree', 'prune'], repo).catch(() => undefined);
  }
}

/** In process (the CLI, tests): the same core calls `dirigent tree` makes. */
export const createInProcess: CreateWorktree = async (req, config) => {
  const invalid = invalidRequest(req);
  if (invalid) return { ok: false, error: invalid };
  // No branch, or the one the repo's own folder is on (it can't be checked out twice): that folder.
  if (!req.branch || ((!req.base || isEmptyBaseSpec(req.base)) && ownsBranch(req.target, req.branch, config))) {
    const opened = await openBaseCheckout(req.target, config, { issueKey: req.issueKey, name: req.name, account: req.account });
    return opened.ok
      ? { ok: true, branch: opened.branch, launchDir: opened.repoPath, paths: [opened.repoPath], created: [] }
      : { ok: false, error: opened.error };
  }
  // Keep what core reports, so a failure says why.
  const reports = collectingReporter();
  const made = await withReporter(reports, () =>
    setupWorktree(req.target, req.branch!, config, req.base, req.issueKey, {
      name: req.name,
      ...(req.account ? { account: req.account } : {}),
      ...(req.repos?.length ? { repos: req.repos } : {}),
    }),
  );
  const warnings = reports.entries.filter((e) => e.level === 'warn' && e.text.trim()).map((e) => e.text.trim());
  if (!made)
    return {
      ok: false,
      error:
        reports
          .errors()
          .map((e) => e.trim())
          .join(' ') || 'setup failed (target not found?)',
    };
  const setup = await startSetup(req, config, made.created);
  if (setup.warning) warnings.push(setup.warning);
  return {
    ok: true,
    branch: req.branch,
    launchDir: made.launchDir,
    paths: made.paths,
    ...(warnings.length ? { warnings } : {}),
    created: made.created,
    ...(setup.run ? { setupRun: setup.run } : {}),
  };
};

/** Some repo this request may have made a worktree of has a setup script (`created`, else the session's or project's repos). */
function mayHaveSetup(req: CreateRequest, config: WorkConfig, created: string[] | null): boolean {
  const aliases = created ?? (req.repos?.length ? req.repos : (resolveProjectTarget(req.target, config)?.repoAliases ?? []));
  return aliases.some((a) => !!config.setupScripts?.[a]?.trim());
}

/**
 * Start the setup scripts of the worktrees this call made (`created`), in this process, as `req.setup` says
 * (SetupMode). Nothing starts when it made none, none of their repos has a setup script, or the mode is `none`. The
 * run is claimed (recorded `running`) before this returns, so an agent start asked for right after waits on it.
 * `background` never leaves its rejection unhandled: it is reported. Returns the run only when it waited on it.
 * When it can't be told what to run — `created` unknown (null: the child said nothing of it), or the session not
 * found — nothing runs and, if a setup script could apply, it says so (`warning`, for the create result's warnings).
 */
async function startSetup(
  req: CreateRequest,
  config: WorkConfig,
  created: string[] | null,
): Promise<{ run?: ScriptRun; warning?: string }> {
  const mode = req.setup ?? 'background';
  if (mode === 'none' || !req.branch || (created !== null && !created.length)) return {};
  const session = findSession(loadHistory(), req.target, req.branch);
  if (!session) return mayHaveSetup(req, config, created) ? { warning: SETUP_UNKNOWN_WARNING } : {};
  // A repo's own checkout (the branch it is on) has no script (scriptsFor), so no warning either.
  if (created === null) return scriptsFor('setup', session, config).length ? { warning: SETUP_UNKNOWN_WARNING } : {};
  if (!scriptsFor('setup', session, config, created).length) return {};
  const failed = (err: unknown) =>
    report('warn', `The setup script of ${req.target} · ${req.branch} could not run: ${err instanceof Error ? err.message : String(err)}`);
  let run: Promise<ScriptRun>;
  try {
    run = runSetup(session, config, { only: created });
  } catch (err) {
    failed(err);
    return {};
  }
  if (mode === 'background') {
    void run.catch(failed);
    return {};
  }
  try {
    return { run: await run };
  } catch (err) {
    failed(err);
    return {};
  }
}
