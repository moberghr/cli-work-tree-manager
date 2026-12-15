import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { buildRepoSpecs, resolveBase, resolveRepoDiff, resolveScope } from '../../../src/core/diff/diff-scope.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';

let tmpDir: string;
let repoDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-ds-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
  // Make a real git repo so the rev-parse fallback path can run.
  repoDir = path.join(tmpDir, 'extern-repo');
  fs.mkdirSync(repoDir);
  // Force the initial branch to `main` so the suite is deterministic
  // regardless of the machine's `init.defaultBranch`. Tests that need `main`
  // therefore rely on it existing from init — they must NOT re-create it.
  execSync('git init -q -b main', { cwd: repoDir });
  execSync('git config user.email t@t.t', { cwd: repoDir });
  execSync('git config user.name t', { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'a.txt'), 'x');
  execSync('git add . && git commit -q -m init', { cwd: repoDir });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function session(over: Partial<WorktreeSession> = {}): WorktreeSession {
  return {
    target: 'repo',
    isGroup: false,
    branch: 'feat/x',
    paths: ['C:/work/repo'],
    createdAt: '2026-01-01T00:00:00Z',
    lastAccessedAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

describe('resolveScope', () => {
  it('matches a single-repo worktree exactly', () => {
    saveHistory([session({ paths: ['C:/work/repo'] })]);
    const scope = resolveScope('C:/work/repo');
    expect(scope).not.toBeNull();
    expect(scope!.isGroup).toBe(false);
    expect(scope!.repos[0].name).toBe('repo');
    expect(scope!.activeRepoName).toBe('repo');
  });

  it('matches a subdirectory of a worktree', () => {
    saveHistory([session({ paths: ['C:/work/repo'] })]);
    const scope = resolveScope('C:/work/repo/src/sub');
    expect(scope?.repos[0].name).toBe('repo');
    expect(scope?.activeRepoName).toBe('repo');
  });

  it('inside a sub-repo of a group: returns the group with that sub as active', () => {
    saveHistory([
      session({
        isGroup: true,
        paths: ['C:/work/group/api', 'C:/work/group/web'],
      }),
    ]);
    const scope = resolveScope('C:/work/group/api/src');
    expect(scope!.isGroup).toBe(true);
    expect(scope!.repos.map((r) => r.name).sort()).toEqual(['api', 'web']);
    expect(scope!.activeRepoName).toBe('api');
  });

  it('at the group root: returns the group with no active sub-repo', () => {
    saveHistory([
      session({
        isGroup: true,
        paths: ['C:/work/group/api', 'C:/work/group/web'],
      }),
    ]);
    const scope = resolveScope('C:/work/group');
    expect(scope!.isGroup).toBe(true);
    expect(scope!.activeRepoName).toBeNull();
  });

  it('resolves a nested worktree to its own root, not the parent session', () => {
    // A linked worktree living physically inside a session repo
    // (<repo>/.claude/worktrees/<branch>) must NOT collapse onto the parent's
    // scope — otherwise two branches share one daemon. Regression test.
    execSync('git worktree add -q -b feat-nested .claude/worktrees/nested', {
      cwd: repoDir,
    });
    const nested = path.join(repoDir, '.claude', 'worktrees', 'nested');
    // The parent repo is a known session; the nested worktree is not.
    saveHistory([session({ paths: [repoDir] })]);

    const scope = resolveScope(nested);
    expect(scope).not.toBeNull();
    expect(scope!.session).toBeNull(); // parent match rejected
    // Root is the nested worktree itself, so its scope hash differs.
    expect(path.basename(scope!.repos[0].root)).toBe('nested');
  });

  it('still matches the parent session from a subdirectory of that same worktree', () => {
    // Guard against over-correction: a plain subdir (same worktree, same
    // toplevel) must still resolve to the session.
    const sub = path.join(repoDir, 'src');
    fs.mkdirSync(sub);
    saveHistory([session({ paths: [repoDir] })]);
    const scope = resolveScope(sub);
    expect(scope!.session).not.toBeNull();
    expect(path.basename(scope!.repos[0].root)).toBe(path.basename(repoDir));
  });

  it('falls back to git rev-parse for unknown cwds inside a real repo', () => {
    saveHistory([]);
    const scope = resolveScope(repoDir);
    expect(scope).not.toBeNull();
    expect(scope!.isGroup).toBe(false);
    expect(scope!.repos[0].name).toBe(path.basename(repoDir));
  });

  it('returns null when cwd is not a git repo and not a known session', () => {
    saveHistory([]);
    const orphan = fs.mkdtempSync(path.join(tmpDir, 'orphan-'));
    expect(resolveScope(orphan)).toBeNull();
  });
});

describe('resolveBase', () => {
  it('returns the explicit base when one is passed', () => {
    saveHistory([]);
    const scope = resolveScope(repoDir)!;
    expect(resolveBase(scope, { base: 'origin/main' })).toEqual({
      base: 'origin/main',
      source: 'arg',
    });
  });

  it("uses the session's baseBranch when --branch is set", () => {
    const s = session({
      paths: [repoDir],
      baseBranch: 'develop',
    });
    saveHistory([s]);
    const scope = resolveScope(repoDir)!;
    expect(resolveBase(scope, { branch: true })).toEqual({
      base: 'develop',
      source: 'session',
    });
  });

  it('defaults to HEAD when neither base nor --branch is given', () => {
    saveHistory([]);
    const scope = resolveScope(repoDir)!;
    expect(resolveBase(scope, {})).toEqual({ base: 'HEAD', source: 'default' });
  });
});

describe('resolveRepoDiff (branch parent selection)', () => {
  it('prefers a parent we are ahead of over a fully-merged branch', () => {
    // main@init → feat adds a commit (ahead of main). `dev` is then created
    // pointing AT feat's HEAD, so dev's merge-base with HEAD IS HEAD (0 ahead).
    // "Since branch" must resolve to `main` (real divergence), not `dev`
    // (which would yield a useless empty diff). `main` already exists from init.
    execSync('git checkout -q -b feat', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'b.txt'), 'y');
    execSync('git add . && git commit -q -m feat-work', { cwd: repoDir });
    execSync('git branch dev', { cwd: repoDir }); // dev == feat HEAD

    const r = resolveRepoDiff(repoDir, 'branch');
    expect(r.resolvedBase).toBe('main');
    // diffArg is the merge-base with main, not HEAD — so the diff is non-empty.
    expect(r.diffArg).not.toBe('HEAD');
  });

  it('a branch just made from dev, with no commits of its own, is on dev — not on main with all of dev since', () => {
    execSync('git checkout -q -b dev', { cwd: repoDir });
    for (const n of ['1', '2', '3']) {
      fs.writeFileSync(path.join(repoDir, `dev${n}.txt`), n);
      execSync(`git add . && git commit -q -m dev${n}`, { cwd: repoDir });
    }
    execSync('git checkout -q -b fix/fresh', { cwd: repoDir });

    const head = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    expect(resolveRepoDiff(repoDir, 'branch')).toEqual({ resolvedBase: 'dev', diffArg: head }); // nothing yet

    fs.writeFileSync(path.join(repoDir, 'fix.txt'), 'f');
    execSync('git add . && git commit -q -m fix', { cwd: repoDir });
    expect(resolveRepoDiff(repoDir, 'branch')).toEqual({ resolvedBase: 'dev', diffArg: head }); // its one commit
  });

  it("a branch tracking its own origin copy (a PR) isn't fresh: merged into dev, it is still on main", () => {
    execSync('git checkout -q -b theirs', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'pr.txt'), 'p');
    execSync('git add . && git commit -q -m pr-work', { cwd: repoDir });
    execSync('git remote add origin https://example.invalid/r.git', { cwd: repoDir });
    execSync('git update-ref refs/remotes/origin/feat/pr HEAD', { cwd: repoDir });
    execSync('git branch dev', { cwd: repoDir }); // merged into dev
    execSync('git checkout -q -b feat/pr --track origin/feat/pr', { cwd: repoDir }); // "Created from origin/feat/pr"
    expect(resolveRepoDiff(repoDir, 'branch').resolvedBase).toBe('main');
  });

  it("a recorded base that fell behind its origin copy: origin's, so what the branch merged from it isn't its own", () => {
    const init = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    execSync('git checkout -q -b upstream', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'up.txt'), 'u');
    execSync('git add . && git commit -q -m upstream-work', { cwd: repoDir });
    const up = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    execSync('git update-ref refs/remotes/origin/main HEAD', { cwd: repoDir }); // local main stays at init
    execSync(`git checkout -q -b feat ${init}`, { cwd: repoDir });
    execSync('git merge -q --ff-only origin/main', { cwd: repoDir }); // the branch took main's news from origin
    fs.writeFileSync(path.join(repoDir, 'f.txt'), 'f');
    execSync('git add . && git commit -q -m feat-work', { cwd: repoDir });
    expect(resolveRepoDiff(repoDir, 'branch', 'main')).toEqual({ resolvedBase: 'origin/main', diffArg: up });
  });

  it('a recorded base that is gone (merged and deleted) leaves it to detection', () => {
    execSync('git checkout -q -b feat', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'f.txt'), 'f');
    execSync('git add . && git commit -q -m feat-work', { cwd: repoDir });
    expect(resolveRepoDiff(repoDir, 'branch', 'feat/old-and-gone').resolvedBase).toBe('main');
  });

  // Reported (grunnur feat/more-ui): made from kb-answer-quality, whose work up to the fork point then reached
  // main; the branch took in main. Since branch kept diffing from the old fork point: 2,482 files, not 77.
  it('a recorded base the branch moved past (merged into main, main taken in since): the mainline', () => {
    execSync('git checkout -q -b kb', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'kb.txt'), 'k');
    execSync('git add . && git commit -q -m kb-work', { cwd: repoDir });
    execSync('git checkout -q -b feat', { cwd: repoDir }); // made from kb
    execSync('git checkout -q main', { cwd: repoDir });
    execSync('git merge -q --no-ff --no-edit kb', { cwd: repoDir }); // kb merged into main (then deleted on origin)
    for (const n of ['1', '2']) {
      fs.writeFileSync(path.join(repoDir, `main${n}.txt`), n);
      execSync(`git add . && git commit -q -m main${n}`, { cwd: repoDir });
    }
    const main = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    execSync('git checkout -q feat', { cwd: repoDir });
    execSync('git merge -q --no-edit main', { cwd: repoDir }); // took main in
    fs.writeFileSync(path.join(repoDir, 'f.txt'), 'f');
    execSync('git add . && git commit -q -m feat-work', { cwd: repoDir });
    expect(resolveRepoDiff(repoDir, 'branch', 'kb')).toEqual({ resolvedBase: 'main', diffArg: main });
  });

  it('a stacked branch keeps its recorded base while that base is not in main, even after taking main in', () => {
    execSync('git checkout -q -b feat/y', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'y.txt'), 'y');
    execSync('git add . && git commit -q -m y-work', { cwd: repoDir });
    const y = execSync('git rev-parse HEAD', { cwd: repoDir }).toString().trim();
    execSync('git checkout -q -b feat/x', { cwd: repoDir });
    execSync('git checkout -q main', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'm.txt'), 'm');
    execSync('git add . && git commit -q -m main-news', { cwd: repoDir });
    execSync('git checkout -q feat/x', { cwd: repoDir });
    execSync('git merge -q --no-edit main', { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, 'x.txt'), 'x');
    execSync('git add . && git commit -q -m x-work', { cwd: repoDir });
    expect(resolveRepoDiff(repoDir, 'branch', 'feat/y')).toEqual({ resolvedBase: 'feat/y', diffArg: y });
  });

  it('honours an explicit session base branch over detection', () => {
    // `main` already exists from init.
    expect(resolveRepoDiff(repoDir, 'branch', 'main').resolvedBase).toBe('main');
  });

  it('uncommitted always resolves to HEAD', () => {
    expect(resolveRepoDiff(repoDir, 'uncommitted')).toEqual({
      resolvedBase: 'HEAD',
      diffArg: 'HEAD',
    });
  });
});

describe('buildRepoSpecs', () => {
  it('passes HEAD straight through (no merge-base lookup)', () => {
    saveHistory([]);
    const scope = resolveScope(repoDir)!;
    const specs = buildRepoSpecs(scope, 'HEAD');
    expect(specs).toHaveLength(1);
    expect(specs[0].diffArg).toBe('HEAD');
    // git rev-parse normalises to forward slashes on Windows — compare
    // via path.basename rather than the raw string.
    expect(path.basename(specs[0].root)).toBe(path.basename(repoDir));
  });
});
