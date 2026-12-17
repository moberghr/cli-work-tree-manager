/**
 * Per-scope diff checkpoints.
 *
 * A "checkpoint" is a snapshot of every repo in a scope's working tree
 * (including untracked files) captured as a real git commit and held alive
 * by `refs/wd/<scope-hash>/<n>` in each repo. A small JSON manifest at
 * `~/.work/diffs/<scope-hash>.checkpoints.json` records the per-checkpoint
 * timestamp + repo→sha mapping so the SPA can list checkpoints and ask for
 * a diff between any two (or between one and the live working tree).
 *
 * Snapshots are taken automatically:
 *   - once when a scope is first registered (the "Initial" point). This
 *     baseline captures HEAD's tree, NOT the working tree — so a range of
 *     "Initial → working" equals the full uncommitted diff (`git diff HEAD`
 *     plus untracked), and any pre-existing uncommitted work the user
 *     already had when `wd` launched stays visible instead of being baked
 *     into an invisible baseline.
 *   - again whenever the scope's fs-watch debounce fires AND the working
 *     tree differs from the previous snapshot (the dedup keeps idle saves
 *     from spawning empty checkpoints)
 *
 * The capture mechanism uses a temp git index file so the real index is
 * never disturbed:
 *
 *     GIT_INDEX_FILE=<tmp> git read-tree HEAD
 *     GIT_INDEX_FILE=<tmp> git add -A
 *     GIT_INDEX_FILE=<tmp> git write-tree   →  <tree-sha>
 *     git commit-tree <tree-sha> -p HEAD -m "wd checkpoint"  →  <commit-sha>
 *     git update-ref refs/wd/<hash>/<n> <commit-sha>
 *
 * Untracked files end up in the snapshot because `git add -A` against the
 * temp index promotes them. `.gitignore` is honoured (same as the diff
 * pipeline's untracked detection).
 */

import fs from 'node:fs';
import { configDirPath } from '../platform/config-dir.js';
import path from 'node:path';
import spawn from '../platform/spawn.js';
import { atomicWriteFile, ensureFile, withFileLock } from '../platform/fs-safe.js';
import { runGitAsync, writeTempTreeAsync } from './git-tree-snapshot.js';
import { workingBranch } from '../git/git-head.js';

export interface CheckpointEntry {
  /** Monotonic per-scope sequence id, starting at 0 for the initial
   *  snapshot. */
  id: number;
  /** ISO timestamp of capture. */
  ts: string;
  /** Human label — "Initial" for id 0, otherwise empty (the SPA shows
   *  "#1", "#2", ...). Reserved for future user-labelled checkpoints. */
  label?: string;
  /** Per-repo commit sha captured. Keyed by repo name (the same `name`
   *  used in `RepoData`). When a repo has no head yet (fresh repo, no
   *  commits), the value is null — diff ranges that touch it on the
   *  "from" side fall back to the empty tree. */
  repos: Record<string, string | null>;
  /** Per repo (keyed as `repos`), the branch checked out when it was taken (null: detached). A turn whose
   *  branch differs from the one before it crossed a branch switch: its diff is the switch, not a revert.
   *  Absent on entries from before. */
  branches?: Record<string, string | null>;
}

/** Each repo's checked-out branch now (HEAD files, no git). */
export function branchesOf(repos: ScopeRepo[]): Record<string, string | null> {
  // In the middle of a rebase, the branch being rebased: a turn that ends on a conflict is still on it.
  return Object.fromEntries(repos.map((r) => [r.name, workingBranch(r.root)]));
}

export interface CheckpointManifest {
  version: 1;
  scopeHash: string;
  entries: CheckpointEntry[];
}

/** Where this scope's manifest lives on disk. */
export function manifestPath(scopeHash: string): string {
  const dir = path.join(configDirPath(), 'diffs');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${scopeHash}.checkpoints.json`);
}

function emptyManifest(scopeHash: string): CheckpointManifest {
  return { version: 1, scopeHash, entries: [] };
}

/** Read manifest from disk (returns an empty one if the file is missing
 *  or unparseable). Never throws. */
export function loadManifest(scopeHash: string): CheckpointManifest {
  const file = manifestPath(scopeHash);
  if (!fs.existsSync(file)) return emptyManifest(scopeHash);
  try {
    const raw = fs.readFileSync(file, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<CheckpointManifest>;
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
      return emptyManifest(scopeHash);
    }
    return {
      version: 1,
      scopeHash,
      entries: parsed.entries as CheckpointEntry[],
    };
  } catch {
    return emptyManifest(scopeHash);
  }
}

// (Previously a separate `appendCheckpoint` lived here. It was folded
// into `takeCheckpoint` so id assignment + snapshot + ref write + manifest
// append all happen under a single lock — concurrent fs-watch fires across
// the same scope must not race on `nextId`.)

/**
 * Capture a single repo as a commit and return its sha. Updates
 * `refs/wd/<scopeHash>/<id>` to point at the commit so git GC can't
 * reclaim it. Returns null on failure (caller should skip this repo).
 *
 * `includeWorkingTree` (default true) controls what tree is captured:
 *   - true  — the working tree, incl. untracked files (subject to
 *             .gitignore). This is the normal per-change snapshot.
 *   - false — HEAD's tree verbatim (no `git add -A`). Used for the
 *             "Initial" baseline so a diff of Initial → working reproduces
 *             the full uncommitted diff rather than hiding pre-existing
 *             changes inside the baseline. On a repo with no commits this
 *             yields the empty tree (everything shows as added).
 *
 * Internally uses a temp `GIT_INDEX_FILE` so the user's real index is
 * untouched. The temp file is unlinked on success and on most failures.
 */
/** A commit's (or rev's) tree, off the event loop; null when git can't say. */
async function treeOfAsync(root: string, rev: string | null): Promise<string | null> {
  if (!rev) return null;
  const r = await runGitAsync(root, { args: ['rev-parse', `${rev}^{tree}`] });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

/** Every repo's tree of `a` equals its tree of `b` (each known). */
async function sameTrees(repos: ScopeRepo[], a: (r: ScopeRepo) => string | null, b: (r: ScopeRepo) => string | null): Promise<boolean> {
  for (const repo of repos) {
    const cur = await treeOfAsync(repo.root, a(repo));
    if (cur === null || cur !== (await treeOfAsync(repo.root, b(repo)))) return false;
  }
  return true;
}

export async function snapshotRepo(repoRoot: string, scopeHash: string, id: number, includeWorkingTree = true): Promise<string | null> {
  // Build the tree (HEAD baseline, or full working tree) via the shared
  // temp-index helper — same dance `diff-pipeline.ts` uses to diff against
  // a checkpoint.
  // Off the event loop, one per repo at a time (writeTempTreeAsync): this
  // runs on every Claude turn of every session.
  const tree = await writeTempTreeAsync(repoRoot, { includeWorkingTree });
  if (!tree) return null;
  const { treeSha, headSha } = tree;

  // commit-tree doesn't need the temp index. Use a fixed author/committer +
  // date so two snapshots of identical content produce the SAME commit sha
  // (the tree sha is already identical; matching commit shas help dedup).
  // The dedup path in `takeCheckpoint` relies on this: when nothing changed
  // between captures, every repo's recomputed sha matches the previous entry
  // and the new manifest row is discarded. (The id isn't in the message; it
  // lives in the ref name + manifest entry.)
  const commitArgs = ['commit-tree', treeSha, '-m', 'wd checkpoint'];
  if (headSha) commitArgs.push('-p', headSha);
  const commitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'wd',
    GIT_AUTHOR_EMAIL: 'wd@local',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
    GIT_COMMITTER_NAME: 'wd',
    GIT_COMMITTER_EMAIL: 'wd@local',
    GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
  };
  const commit = await runGitAsync(repoRoot, { args: commitArgs, env: commitEnv });
  if (commit.status !== 0 || !commit.stdout) return null;
  const commitSha = commit.stdout.trim();

  const refName = `refs/wd/${scopeHash}/${id}`;
  const updateRef = await runGitAsync(repoRoot, { args: ['update-ref', refName, commitSha] });
  if (updateRef.status !== 0) return null;

  return commitSha;
}

export interface ScopeRepo {
  name: string;
  root: string;
}

/**
 * Take one checkpoint across every repo in a scope. Returns the appended
 * entry, or null when the snapshot is identical to the previous entry's
 * (every repo's commit sha matches — i.e. nothing changed). The caller
 * uses the null return to skip the SSE broadcast.
 *
 * When this is the first checkpoint for the scope, `label` defaults to
 * "Initial" so the SPA can render it specially.
 */
export async function takeCheckpoint(
  scopeHash: string,
  repos: ScopeRepo[],
  opts: { force?: boolean; label?: string } = {},
): Promise<CheckpointEntry | null> {
  // Entire flow runs under one file lock so concurrent fs-watch fires
  // (or a register-handler racing with a debounced auto-snapshot) can't
  // assign duplicate ids or interleave manifest writes. Snapshot work
  // itself is git-side-effect-safe to concurrent — git's index/ref
  // locking handles same-repo overlap, and our temp `GIT_INDEX_FILE`
  // means the user's real index is untouched either way. We only need
  // the file lock to serialise the *id assignment + ref write + append*
  // triple, which has to be atomic across processes.
  const file = manifestPath(scopeHash);
  ensureFile(file, JSON.stringify(emptyManifest(scopeHash), null, 2));
  return withFileLock(file, async () => {
    const manifest = loadManifest(scopeHash);
    const isFirst = manifest.entries.length === 0;
    const nextId = isFirst ? 0 : manifest.entries[manifest.entries.length - 1].id + 1;

    // The first checkpoint baselines HEAD (not the working tree) so
    // pre-existing uncommitted work stays visible in an "Initial → working"
    // range. Every subsequent checkpoint captures the working tree.
    const captured: Record<string, string | null> = {};
    for (const repo of repos) {
      captured[repo.name] = await snapshotRepo(repo.root, scopeHash, nextId, !isFirst);
    }

    // Delete `refs/wd/<hash>/<id>` in every listed repo. Used by both
    // the partial-failure bailout and the dedup-cancel path —
    // `update-ref -d` is a no-op on a missing ref, so the same helper
    // covers "rollback what we wrote" and "rollback what we might
    // have written" without needing per-repo state.
    const rollbackRefs = async () => {
      const refName = `refs/wd/${scopeHash}/${nextId}`;
      for (const repo of repos) await runGitAsync(repo.root, { args: ['update-ref', '-d', refName] });
    };

    // If any repo snapshot failed (returned null), bail — a partial
    // entry would let range diffs against this id silently produce
    // empty diffs for the failed repos (via the `?? 'HEAD'` fallback
    // in scope-routes) instead of surfacing the problem. The next
    // fs-event will retry.
    if (repos.some((r) => captured[r.name] === null)) {
      await rollbackRefs();
      return null;
    }

    // Dedup: when not forced, compare against the previous entry by
    // TREE sha rather than commit sha. Two captures of the same working
    // tree produce identical trees but can have different commit shas
    // (different parent because HEAD moved, different `-p` argument
    // when one capture saw an empty HEAD). Compare-by-tree means we
    // drop checkpoints that didn't actually change any content —
    // exactly what the user expects from "no changes since last snapshot".
    if (!opts.force && !isFirst) {
      const prev = manifest.entries[manifest.entries.length - 1];
      const allTreesMatch = await sameTrees(
        repos,
        (r) => captured[r.name],
        (r) => prev.repos[r.name] ?? null,
      );
      if (allTreesMatch) {
        await rollbackRefs();
        return null;
      }
    }

    const entry: CheckpointEntry = {
      id: nextId,
      ts: new Date().toISOString(),
      repos: captured,
      branches: branchesOf(repos),
    };
    const label = opts.label ?? (isFirst ? 'Initial' : undefined);
    if (label) entry.label = label;
    manifest.entries.push(entry);
    // At most MAX_CHECKPOINTS per scope: the oldest steps go (never the
    // Initial baseline), refs and all — each ref keeps a full snapshot's
    // objects from git's garbage collection.
    const dropped = checkpointsOverCap(manifest.entries);
    if (dropped.length) {
      const gone = new Set(dropped.map((e) => e.id));
      manifest.entries = manifest.entries.filter((e) => !gone.has(e.id));
    }
    atomicWriteFile(file, JSON.stringify(manifest, null, 2));
    for (const e of dropped) {
      for (const repo of repos) await runGitAsync(repo.root, { args: ['update-ref', '-d', `refs/wd/${scopeHash}/${e.id}`] });
    }
    return entry;
  });
}

/** How many checkpoints a scope keeps (Initial included). */
export const MAX_CHECKPOINTS = 200;

/** The entries to drop to get back to `max`: the oldest after the Initial one. */
export function checkpointsOverCap<T extends { id: number }>(entries: T[], max = MAX_CHECKPOINTS): T[] {
  if (entries.length <= max) return [];
  return entries.slice(1, 1 + (entries.length - max));
}

export type UpdateCheckpointResult = { status: 'updated'; entry: CheckpointEntry } | { status: 'unchanged' } | { status: 'missing' };

/**
 * Re-snapshot every repo into an EXISTING checkpoint `id`, replacing its
 * captured shas + timestamp in place. This is the "one step per instruction"
 * primitive: while a Claude instruction is in progress, each turn refreshes
 * the same (live) checkpoint instead of appending a brand-new step, so all
 * the turns answering one prompt collapse into a single entry. The label is
 * cleared on a real change so the caller re-summarises the new content.
 *
 * Returns:
 *   - { status:'updated', entry } — content changed and was written
 *   - { status:'unchanged' }      — the refreshed tree matches what's stored
 *   - { status:'missing' }        — no entry with `id`, or a repo snapshot
 *                                   failed (caller should append instead)
 *
 * Ref/manifest consistency: `snapshotRepo` overwrites `refs/wd/<hash>/<id>`.
 * On both the 'missing' (partial-failure) and 'unchanged' paths we restore
 * each ref to the entry's recorded sha so a moved ref can't orphan the commit
 * the manifest still points at.
 */
export async function updateCheckpoint(scopeHash: string, repos: ScopeRepo[], id: number): Promise<UpdateCheckpointResult> {
  const file = manifestPath(scopeHash);
  ensureFile(file, JSON.stringify(emptyManifest(scopeHash), null, 2));
  return withFileLock(file, async () => {
    const manifest = loadManifest(scopeHash);
    const entry = manifest.entries.find((e) => e.id === id);
    if (!entry) return { status: 'missing' as const };

    const refName = `refs/wd/${scopeHash}/${id}`;
    const restoreRefs = async () => {
      for (const repo of repos) {
        const old = entry.repos[repo.name] ?? null;
        await runGitAsync(repo.root, { args: old ? ['update-ref', refName, old] : ['update-ref', '-d', refName] });
      }
    };

    // Capture the current working tree into the SAME ref id (overwrites the
    // previous commit for this id).
    const captured: Record<string, string | null> = {};
    for (const repo of repos) {
      captured[repo.name] = await snapshotRepo(repo.root, scopeHash, id, true);
    }
    if (repos.some((r) => captured[r.name] === null)) {
      await restoreRefs();
      return { status: 'missing' as const };
    }

    const unchanged = await sameTrees(
      repos,
      (r) => captured[r.name],
      (r) => entry.repos[r.name] ?? null,
    );
    if (unchanged) {
      await restoreRefs();
      return { status: 'unchanged' as const };
    }

    entry.repos = captured;
    entry.branches = branchesOf(repos);
    entry.ts = new Date().toISOString();
    delete entry.label; // content changed → re-summarise
    atomicWriteFile(file, JSON.stringify(manifest, null, 2));
    return { status: 'updated' as const, entry };
  });
}

/**
 * Atomically re-baseline a scope at the current HEAD: under a SINGLE file
 * lock, capture a fresh "Initial" snapshot (HEAD's tree, not the working
 * tree) for every repo into id 0, delete the refs of all previous steps, and
 * replace the manifest with just that Initial entry.
 *
 * This is the locked, all-or-nothing form of "clearCheckpoints +
 * takeCheckpoint": doing those as two separate (and, for clearCheckpoints,
 * unlocked) steps let a concurrent checkpoint write interleave between the
 * clear and the new Initial — leaving a dangling ref or a dropped entry.
 * Holding one lock across the whole reset closes that window.
 *
 * Returns the new Initial entry, or null if any repo's snapshot failed (the
 * manifest is left untouched in that case; the partial id-0 ref is undone).
 */
export async function resetBaseline(scopeHash: string, repos: ScopeRepo[]): Promise<CheckpointEntry | null> {
  const file = manifestPath(scopeHash);
  ensureFile(file, JSON.stringify(emptyManifest(scopeHash), null, 2));
  return withFileLock(file, async () => {
    const prevIds = loadManifest(scopeHash).entries.map((e) => e.id);

    // Fresh Initial baselines HEAD (includeWorkingTree=false). snapshotRepo
    // overwrites refs/wd/<hash>/0 in place.
    const captured: Record<string, string | null> = {};
    for (const repo of repos) {
      captured[repo.name] = await snapshotRepo(repo.root, scopeHash, 0, false);
    }

    const delRef = async (id: number) => {
      for (const repo of repos) await runGitAsync(repo.root, { args: ['update-ref', '-d', `refs/wd/${scopeHash}/${id}`] });
    };

    // Any repo failed → undo the partial id-0 write, leave the old manifest.
    if (repos.some((r) => captured[r.name] === null)) {
      await delRef(0);
      return null;
    }

    // Drop every previous step's ref except id 0 (just overwritten with the
    // fresh Initial). These are the now-orphaned snapshots being discarded.
    for (const id of prevIds) {
      if (id !== 0) await delRef(id);
    }

    const entry: CheckpointEntry = {
      id: 0,
      ts: new Date().toISOString(),
      label: 'Initial',
      repos: captured,
      branches: branchesOf(repos),
    };
    const manifest: CheckpointManifest = {
      version: 1,
      scopeHash,
      entries: [entry],
    };
    atomicWriteFile(file, JSON.stringify(manifest, null, 2));
    return entry;
  });
}

/**
 * Set (cache) a checkpoint's human label. Runs under the same file lock as
 * `takeCheckpoint` so a concurrent auto-snapshot can't clobber the write.
 * No-op when the id isn't found. Idempotent.
 */
export async function setCheckpointLabel(scopeHash: string, id: number, label: string): Promise<void> {
  const file = manifestPath(scopeHash);
  ensureFile(file, JSON.stringify(emptyManifest(scopeHash), null, 2));
  await withFileLock(file, () => {
    const manifest = loadManifest(scopeHash);
    const entry = manifest.entries.find((e) => e.id === id);
    if (!entry || entry.label === label) return;
    entry.label = label;
    atomicWriteFile(file, JSON.stringify(manifest, null, 2));
  });
}

/**
 * True when the branch has advanced (pull / merge / new commit) since the
 * Initial (id 0) checkpoint was captured — i.e. any repo's current HEAD tree
 * differs from the tree the Initial baseline recorded.
 *
 * The Initial checkpoint commits HEAD's tree verbatim (`snapshotRepo` with
 * `includeWorkingTree=false`), so its tree equals HEAD-at-capture's tree. When
 * that no longer matches the live HEAD's tree the baseline is stale, and an
 * "Initial → working" range silently absorbs every commit pulled in since
 * (e.g. a `git pull`/merge of an upstream branch) — ballooning the diff far
 * beyond the user's own work. Callers re-baseline when this returns true.
 *
 * Returns false when there's no Initial entry, when HEAD can't be resolved, or
 * when every recorded tree still matches (uncommitted edits don't move HEAD's
 * tree, so a dirty-but-not-advanced worktree is correctly left alone).
 */
export async function headAdvancedSinceInitial(scopeHash: string, repos: ScopeRepo[]): Promise<boolean> {
  const manifest = loadManifest(scopeHash);
  const initial = manifest.entries.find((e) => e.id === 0);
  if (!initial) return false;
  // Off the event loop: this runs on every turn of every session.
  for (const repo of repos) {
    const headTree = await treeOfAsync(repo.root, 'HEAD');
    if (headTree === null) continue; // can't resolve HEAD → don't reset
    const baselineSha = initial.repos[repo.name];
    if (!baselineSha) return true; // baseline had no commit, HEAD exists now
    const baselineTree = await treeOfAsync(repo.root, baselineSha);
    if (baselineTree === null) continue; // baseline ref gone → leave it
    if (baselineTree !== headTree) return true;
  }
  return false;
}

/**
 * Whether the repo is on another branch than when the turn was taken (the turn recorded its branches; one from
 * before didn't: not known, false). A detached HEAD on either side isn't a switch (a rebase is read as its branch,
 * `workingBranch`; anything else detached can't be told): only branch to branch is, so a rebase onto main still
 * re-baselines. HEAD files only.
 */
export function switchedBranch(turn: Pick<CheckpointEntry, 'branches'>, repo: ScopeRepo): boolean {
  if (!turn.branches || !(repo.name in turn.branches)) return false;
  const was = turn.branches[repo.name];
  const now = workingBranch(repo.root);
  return !!was && !!now && was !== now;
}

/**
 * A session's scope keeps its turns across its own commits, but not across
 * a HEAD move that brought in work the session didn't do: the next turn,
 * diffed against the one before, would show all of it as Claude's. Since the
 * newest checkpoint (whose snapshot commit's parent is the HEAD then): a
 * rebase or reset (that HEAD is no longer underneath), a merge (Update from
 * main, a pull that merged), or commits already on the main branch
 * (`origin/HEAD`: a fast-forward pull, a rebase onto main) — true; only new
 * commits of its own on top — false. Can't tell (git failed): false.
 */
export async function headBroughtInOtherWork(scopeHash: string, repos: ScopeRepo[]): Promise<boolean> {
  const entries = loadManifest(scopeHash).entries;
  if (entries.length === 0) return false;
  const newest = entries.reduce((a, b) => (b.id > a.id ? b : a));
  // Off the event loop: this runs on every turn of every session, up to seven git calls a repo.
  const run = async (root: string, args: string[]) => {
    const r = await runGitAsync(root, { args });
    return { ok: r.status === 0, out: r.stdout.trim() };
  };
  const count = async (root: string, args: string[]) => {
    const r = await run(root, ['rev-list', '--count', ...args]);
    return r.ok && /^\d+$/.test(r.out) ? Number(r.out) : null;
  };
  const broughtIn = async (repo: ScopeRepo): Promise<boolean> => {
    const snap = newest.repos[repo.name];
    if (!snap) return false;
    // Another branch checked out since (Claude moved on to a new branch, or back to an old one): the session's
    // own history goes on — the next turn is marked as the switch (`branchSwitch`), never taken for Claude's work.
    // Starting over here wiped every turn of a session that worked on more than one branch.
    if (switchedBranch(newest, repo)) return false;
    const was = await run(repo.root, ['rev-parse', '--verify', '--quiet', `${snap}^`]);
    const now = await run(repo.root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    if (!was.ok || !now.ok || !was.out || was.out === now.out) return false;
    if (!(await run(repo.root, ['merge-base', '--is-ancestor', was.out, now.out])).ok) return true;
    const range = `${was.out}..${now.out}`;
    if (((await count(repo.root, ['--merges', range])) ?? 0) > 0) return true;
    const main = await run(repo.root, ['rev-parse', '--verify', '--quiet', 'origin/HEAD']);
    if (!main.ok) return false;
    const all = await count(repo.root, [range]);
    const own = await count(repo.root, [range, '^origin/HEAD']);
    return all !== null && own !== null && own < all;
  };
  for (const repo of repos) if (await broughtIn(repo)) return true;
  return false;
}

/** Remove the manifest + every ref for this scope. Called when a scope
 *  is explicitly torn down. Best-effort — partial failure leaves orphaned
 *  refs but doesn't otherwise corrupt state. */
export function clearCheckpoints(scopeHash: string, repoRoots: string[]): void {
  const manifest = loadManifest(scopeHash);
  for (const root of repoRoots) {
    for (const entry of manifest.entries) {
      const refName = `refs/wd/${scopeHash}/${entry.id}`;
      spawn.sync('git', ['update-ref', '-d', refName], {
        cwd: root,
        encoding: 'utf-8',
        windowsHide: true,
      });
    }
  }
  const file = manifestPath(scopeHash);
  if (fs.existsSync(file)) {
    try {
      fs.unlinkSync(file);
    } catch {
      // Leave it — next register will overwrite.
    }
  }
}
