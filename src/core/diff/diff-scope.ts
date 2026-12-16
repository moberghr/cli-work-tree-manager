import fs from 'node:fs';
import path from 'node:path';
import { git } from '../git/git.js';
import { loadHistory, type WorktreeSession } from '../sessions/history.js';
import type { RepoSpec } from './repo-spec.js';
import { report } from '../platform/report.js';

export interface DiffScope {
  isGroup: boolean;
  session: WorktreeSession | null;
  /** Repos to diff (1 for single, N for group). */
  repos: { name: string; root: string }[];
  /** Name of the repo whose subtree the user is in (initial active tab). */
  activeRepoName: string | null;
}

export interface ResolvedBase {
  base: string;
  source: 'arg' | 'session' | 'auto-detected' | 'default';
}

function normPath(p: string): string {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

/**
 * Like {@link normPath} but resolves to the OS-canonical real path.
 * `git rev-parse --show-toplevel` returns the realpath (e.g. macOS `/var` →
 * `/private/var`, and on Windows the long-form name), so comparing it to a
 * stored session path must canonicalize both sides the same way.
 *
 * Uses `realpathSync.native`: the plain `realpathSync` does NOT expand Windows
 * 8.3 short names (`SAMDEV~1` → `SamDev`), so a session path under a
 * short-name parent would never match git's long-form toplevel. `.native`
 * resolves both 8.3 and symlinks. Falls back to {@link normPath} for paths
 * that don't exist (e.g. unit-test fixtures).
 */
function realNorm(p: string): string {
  try {
    return normPath(fs.realpathSync.native(p));
  } catch {
    return normPath(p);
  }
}

/**
 * Resolve what scope to diff based on cwd. Handles single-repo worktrees,
 * group worktrees (cwd at group root or anywhere inside a sub-repo), and
 * "random" git repos not managed by `dirigent`.
 */
export function resolveScope(cwd: string): DiffScope | null {
  const normCwd = normPath(cwd);
  const sessions = loadHistory();

  // cwd's own git worktree root. Used to reject session-path matches that are
  // really a *parent* repo: linked worktrees often live physically inside
  // another repo (e.g. `<repo>/.claude/worktrees/<branch>`), so a naive prefix
  // match collapses every nested worktree onto the parent's scope — they'd
  // share one daemon and show each other's diff.
  const top = git(['rev-parse', '--show-toplevel'], cwd);
  const toplevel = top.exitCode === 0 && top.stdout ? top.stdout : null;
  const realTop = toplevel ? realNorm(toplevel) : null;

  // 1. cwd is at or inside one of a session's repo paths.
  for (const s of sessions) {
    for (const p of s.paths) {
      const np = normPath(p);
      if (normCwd === np || normCwd.startsWith(np + '/')) {
        // Only honour the match if this session path is cwd's actual worktree
        // root. When cwd is in a nested worktree, its toplevel is deeper than
        // `np` — skip so we resolve the real (nested) worktree below.
        if (realTop && realNorm(p) !== realTop) continue;
        if (s.isGroup) {
          return {
            isGroup: true,
            session: s,
            repos: s.paths.map((rp) => ({ name: path.basename(rp), root: rp })),
            activeRepoName: path.basename(p),
          };
        }
        return {
          isGroup: false,
          session: s,
          repos: [{ name: path.basename(p), root: p }],
          activeRepoName: path.basename(p),
        };
      }
    }
  }

  // 2. cwd is at the group root (parent of all of a group's repo paths).
  for (const s of sessions) {
    if (!s.isGroup || s.paths.length === 0) continue;
    const parents = s.paths.map((p) => normPath(path.dirname(p)));
    const groupRoot = parents[0];
    if (!parents.every((par) => par === groupRoot)) continue;
    if (normCwd === groupRoot || normCwd.startsWith(groupRoot + '/')) {
      return {
        isGroup: true,
        session: s,
        repos: s.paths.map((rp) => ({ name: path.basename(rp), root: rp })),
        activeRepoName: null,
      };
    }
  }

  // 3. Fall back to git rev-parse for repos not managed by `dirigent`.
  if (!toplevel) return null;
  return {
    isGroup: false,
    session: null,
    repos: [{ name: path.basename(toplevel), root: toplevel }],
    activeRepoName: path.basename(toplevel),
  };
}

/**
 * Find any plausible parent branch — same candidate list as
 * `detectParentBranch`, but DOESN'T require the parent to have commits
 * past HEAD. Returns the candidate with the most-recent merge-base (or
 * null only if no candidates exist at all).
 *
 * Used by the static renderer and the diff server's `?base=branch`
 * route to decide whether to offer the "Since branch" tab. `detectParentBranch`
 * skips parents where merge-base == HEAD (correct for the CLI's "show
 * me what I added past parent" semantic — empty diff), but the toggle
 * should still appear in that case so the user can confirm "no, there's
 * nothing committed yet".
 */
export function findAnyParentBranch(cwd: string): string | null {
  return runSync(findParent(false), cwd);
}

/** Walk candidate base branches and pick the one with the most recent merge-base. */
export function detectParentBranch(cwd: string): string | null {
  return runSync(findParent(true), cwd);
}

const PARENT_CANDIDATES = ['main', 'master', 'dev', 'develop'].flatMap((name) => [name, `origin/${name}`]);

/**
 * The git a lookup asks, one command at a time: it yields a command's arguments and is handed back its answer
 * (stdout trimmed). One implementation, run synchronously for the CLI and the diff routes (`runSync`) or off the
 * event loop for the session's history (`runAsync`).
 */
type GitSteps<T> = Generator<string[], T, { exitCode: number; stdout: string }>;

function runSync<T>(steps: GitSteps<T>, cwd: string): T {
  let next = steps.next();
  while (!next.done) {
    const r = git(next.value, cwd);
    next = steps.next({ exitCode: r.exitCode, stdout: r.stdout });
  }
  return next.value;
}

async function runAsync<T>(steps: GitSteps<T>, run: (args: string[]) => Promise<{ exitCode: number; stdout: string }>): Promise<T> {
  let next = steps.next();
  while (!next.done) next = steps.next(await run(next.value));
  return next.value;
}

function* findParent(requireAheadOfParent: boolean): GitSteps<string | null> {
  const currentResult = yield ['rev-parse', '--abbrev-ref', 'HEAD'];
  const currentBranch = currentResult.exitCode === 0 ? currentResult.stdout : '';

  let best: { ref: string; sha: string; time: number } | null = null;
  let fresh: boolean | undefined;

  for (const ref of PARENT_CANDIDATES) {
    if (ref === currentBranch) continue;
    const exists = yield ['rev-parse', '--verify', '--quiet', ref];
    if (exists.exitCode !== 0 || !exists.stdout) continue;

    const mb = yield ['merge-base', ref, 'HEAD'];
    if (mb.exitCode !== 0 || !mb.stdout) continue;

    // Skip parents where the merge-base IS HEAD only when the caller
    // asked us to (CLI "show me what I added" semantics): a `dev` that
    // already contains this branch's commits isn't where it came from. When
    // called for the toggle UI, we want to surface the parent even though
    // the diff will be empty. A branch with no commits of its own yet is
    // the exception: there every parent it was made from contains HEAD, and
    // skipping them picked an older mainline — a branch just made from dev
    // showed all of dev's commits since main.
    if (requireAheadOfParent) {
      const headSha = (yield ['rev-parse', 'HEAD']).stdout;
      if (mb.stdout === headSha) {
        fresh ??= yield* stillAtCreation(currentBranch, headSha);
        if (!fresh) continue;
      }
    }

    const timeResult = yield ['show', '-s', '--format=%ct', mb.stdout];
    if (timeResult.exitCode !== 0) continue;
    const time = Number(timeResult.stdout);
    if (!Number.isFinite(time)) continue;

    // A tie in time (commits made in the same second): the later of the two, the one the other is an ancestor of.
    const later =
      !!best && time === best.time && mb.stdout !== best.sha && (yield ['merge-base', '--is-ancestor', best.sha, mb.stdout]).exitCode === 0;
    if (!best || time > best.time || later) {
      best = { ref, sha: mb.stdout, time };
    }
  }

  return best?.ref ?? null;
}

/**
 * The branch has no commits of its own: it was made here from HEAD or a
 * mainline (its reflog's oldest entry, "branch: Created from dev") and HEAD is
 * still that commit. One made from its own `origin/<branch>` (a PR, someone's
 * branch) or at a commit (Restore) carries commits that are its own, though
 * they weren't made here. No reflog (expired, a detached HEAD) says no.
 */
function* stillAtCreation(branch: string, headSha: string): GitSteps<boolean> {
  if (!branch || branch === 'HEAD') return false;
  const log = yield ['reflog', 'show', '--format=%H %gs', `refs/heads/${branch}`, '--'];
  if (log.exitCode !== 0 || !log.stdout) return false;
  const lines = log.stdout.split('\n').filter(Boolean);
  const m = /^(\S+) branch: Created from (\S+)$/.exec(lines[lines.length - 1] ?? '');
  if (!m || m[1] !== headSha) return false;
  const from = m[2].replace(/^refs\/(heads|remotes)\//, '');
  return from === 'HEAD' || PARENT_CANDIDATES.includes(from);
}

/**
 * A recorded base, as fresh as this clone has it: the branch or its
 * `origin/` copy, whichever shares the later commit with HEAD (the local one
 * is pulled only when a worktree is made from it, so it falls behind a branch
 * that merged origin's since). Null when neither exists (deleted since).
 */
function* recordedBase(name: string): GitSteps<{ ref: string; mb: string } | null> {
  const refs = name.startsWith('origin/') ? [name] : [name, `origin/${name}`];
  let best: { ref: string; mb: string } | null = null;
  for (const ref of refs) {
    if ((yield ['rev-parse', '--verify', '--quiet', ref]).exitCode !== 0) continue;
    const mb = yield ['merge-base', ref, 'HEAD'];
    if (mb.exitCode !== 0 || !mb.stdout) continue;
    if (!best || (mb.stdout !== best.mb && (yield ['merge-base', '--is-ancestor', best.mb, mb.stdout]).exitCode === 0)) {
      best = { ref, mb: mb.stdout };
    }
  }
  return best;
}

export function resolveBase(scope: DiffScope, argv: { base?: string; branch?: boolean }): ResolvedBase {
  if (argv.base) return { base: argv.base, source: 'arg' };

  if (argv.branch) {
    if (scope.session?.baseBranch) {
      return { base: scope.session.baseBranch, source: 'session' };
    }
    const primaryRoot = scope.repos.find((r) => r.name === scope.activeRepoName)?.root ?? scope.repos[0].root;
    const detected = detectParentBranch(primaryRoot);
    if (detected) return { base: detected, source: 'auto-detected' };

    report('error', 'Could not determine a parent branch for this worktree.');
    report('detail', 'Pass one explicitly: diff <ref>');
    process.exit(1);
  }

  return { base: 'HEAD', source: 'default' };
}

/**
 * Compute per-repo merge-base when comparing against a non-HEAD ref.
 *
 * `perRepoBase` (keyed by repo root) overrides `base` for individual repos —
 * used by group worktrees forked with different bases per repo
 * (`dirigent tree --base backend=dev --base frontend=feat/x`). A repo without an
 * override falls back to the shared `base`.
 */
export function buildRepoSpecs(scope: DiffScope, base: string, perRepoBase?: Record<string, string>): RepoSpec[] {
  return scope.repos.map((r) => {
    const repoBase = perRepoBase?.[r.root] ?? base;
    let diffArg = repoBase;
    if (repoBase !== 'HEAD') {
      const mb = git(['merge-base', repoBase, 'HEAD'], r.root);
      if (mb.exitCode === 0 && mb.stdout) diffArg = mb.stdout;
    }
    return { name: r.name, root: r.root, diffArg };
  });
}

export interface ResolvedRepoDiff {
  /** The git ref the diff was computed against. `HEAD` for uncommitted,
   *  the resolved parent (e.g. `origin/main`) for branch mode. */
  resolvedBase: string;
  /** The actual argument passed to `git diff` — typically the merge-base
   *  sha for branch mode, or `HEAD` for uncommitted. */
  diffArg: string;
}

/**
 * Resolve the diff target for a single repo. Centralises the
 * "find-parent → merge-base → fall back to HEAD" dance that previously
 * lived in three places (scope-routes, web-server, the static renderer).
 *
 * For `base === 'uncommitted'` this is trivially `HEAD`. For
 * `base === 'branch'` it prefers an explicit `sessionBaseBranch` (the
 * value the user recorded with `dirigent tree --base`), falling back to
 * `findAnyParentBranch` (so the toggle stays available even when the
 * branch has no commits past parent yet — diff just renders empty).
 */
export function resolveRepoDiff(root: string, base: 'uncommitted' | 'branch', sessionBaseBranch?: string | null): ResolvedRepoDiff {
  return runSync(repoDiffSteps(base, sessionBaseBranch), root);
}

/** resolveRepoDiff off the event loop (`run`: git in the repo, stdout trimmed): the session history's route. */
export function resolveRepoDiffAsync(
  base: 'uncommitted' | 'branch',
  sessionBaseBranch: string | null | undefined,
  run: (args: string[]) => Promise<{ exitCode: number; stdout: string }>,
): Promise<ResolvedRepoDiff> {
  return runAsync(repoDiffSteps(base, sessionBaseBranch), run);
}

function* repoDiffSteps(base: 'uncommitted' | 'branch', sessionBaseBranch?: string | null): GitSteps<ResolvedRepoDiff> {
  if (base === 'uncommitted') {
    return { resolvedBase: 'HEAD', diffArg: 'HEAD' };
  }
  // Prefer a parent we're actually *ahead of* (`detectParentBranch` skips
  // candidates whose merge-base is HEAD, e.g. a `dev` that already contains
  // this branch — unless the branch has no commits yet, when the one it was
  // made from is right). `findAnyParentBranch` would pick the most-recent merge-base
  // even when it's HEAD — yielding a useless 0-commit "since branch" diff.
  // Fall back to it only so the toggle still resolves to *something*.
  // A recorded base wins, at its freshest; one that's gone (merged and deleted) leaves it to detection.
  // A recorded base the branch has moved past yields to the mainline: when the mainline's merge-base is a
  // descendant of the recorded one, the branch took in a mainline that already holds everything it shares
  // with the recorded base (that base's work reached main; its origin copy deleted, the local one stale).
  // Reported: feat/more-ui made from kb-answer-quality, whose work then reached main; Since branch kept diffing
  // from the old fork point, 713 of main's commits too — 2,482 files for a 77-file change.
  const recorded = sessionBaseBranch ? yield* recordedBase(sessionBaseBranch) : null;
  if (recorded) {
    const mainline = yield* findParent(true);
    if (mainline) {
      const mb = yield ['merge-base', mainline, 'HEAD'];
      if (mb.exitCode === 0 && mb.stdout && mb.stdout !== recorded.mb) {
        const behind = yield ['merge-base', '--is-ancestor', recorded.mb, mb.stdout];
        if (behind.exitCode === 0) return { resolvedBase: mainline, diffArg: mb.stdout };
      }
    }
    return { resolvedBase: recorded.ref, diffArg: recorded.mb };
  }
  const parent = (yield* findParent(true)) ?? (yield* findParent(false));
  if (!parent) return { resolvedBase: 'HEAD', diffArg: 'HEAD' };
  let diffArg = 'HEAD';
  const mb = yield ['merge-base', parent, 'HEAD'];
  if (mb.exitCode === 0 && mb.stdout) diffArg = mb.stdout;
  return { resolvedBase: parent, diffArg };
}

/**
 * Look up the recorded fork point for a worktree path from session history.
 * Prefers the per-repo base (`baseBranches`) for that exact path, falling
 * back to the session's representative `baseBranch`. Returns undefined when
 * the path isn't a known worktree — callers then auto-detect.
 *
 * Used by the scope diff route, which only carries repo paths (no session),
 * so a `wd` forked with `--base feat/x` still diffs against `feat/x` even
 * though auto-detection wouldn't find a non-mainline parent.
 */
export function sessionBaseForPath(root: string): string | undefined {
  const norm = normPath(root);
  for (const s of loadHistory()) {
    for (const p of s.paths) {
      if (normPath(p) === norm) {
        return s.baseBranches?.[p] ?? s.baseBranch;
      }
    }
  }
  return undefined;
}
