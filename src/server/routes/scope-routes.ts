import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { runGitAsync } from '../../core/diff/git-tree-snapshot.js';
import { computeDiff, computeRangeDiff } from '../../core/diff/diff-pipeline.js';
import { readContextLines } from '../../core/diff/file-context.js';
import { resolveRepoDiff, sessionBaseForPath } from '../../core/diff/diff-scope.js';
import { git } from '../../core/git/git.js';
import {
  clearCheckpoints,
  headAdvancedSinceInitial,
  headBroughtInOtherWork,
  loadManifest,
  resetBaseline,
  setCheckpointLabel,
  takeCheckpoint,
  updateCheckpoint,
  type CheckpointEntry,
} from '../../core/diff/checkpoint.js';
import { summarizeCheckpoint } from '../../core/diff/checkpoint-summary.js';
import { agentWriteMs } from '../../core/agents/index.js';
import { activeWithin } from '../../core/sessions/session-activity.js';
import {
  commentStoreIdForScope,
  findScope,
  getScope,
  listScopes,
  markScopeEnded,
  registerScope,
  removeScope,
  reviveScope,
  ScopePathRejectedError,
  scopesForCwd,
  subscribeScope,
  suppressScopeWatch,
} from '../../core/diff/scope-manager.js';
import type { Scope } from '../../core/diff/scope-manager.js';
import { scopeHashForPaths, sessionOwnsScope } from '../../core/diff/scope-manager.js';
import { loadHistory } from '../../core/sessions/history.js';
import { getCommentFileStore } from '../../core/comments/comment-file-store.js';
import { commentInputSchema, resolveSchema, submitReviewSchema } from '../../core/comments/comment-schemas.js';
import {
  announceChange,
  linkedComments,
  linkedSession,
  scopeLinkedStoreIds,
  storeHolding,
  type Tell,
} from '../../core/comments/linked-stores.js';
import { deliverViaOwnedPty } from './session-comment-routes.js';
import { streamSSE } from 'hono/streaming';
import { report } from '../../core/platform/report.js';

export interface ScopeMountOptions {
  /** Server-level broadcast. Scope events go here too. */
  broadcast: (event: string, data: unknown) => void;
}

/**
 * Hono sub-app exposing the per-scope diff + review surface that lets
 * `wd` and `wd -c` consolidate onto the `dirigent web` server.
 *
 * Routes:
 *   POST   /api/scopes                       — register a scope; returns
 *                                              `{ hash, diffUrl, reviewUrl }`
 *   GET    /api/scopes                       — list active scopes
 *   DELETE /api/scopes/:hash                 — deregister
 *   GET    /api/scopes/:hash/diff?base=…     — diff data (same shape as
 *                                              session diff)
 *   GET    /api/scopes/:hash/comments        — list comments
 *   POST   /api/scopes/:hash/comments        — add (zod-validated)
 *   DELETE /api/scopes/:hash/comments/:cid   — remove
 *   POST   /api/scopes/:hash/submit-review   — promote drafts
 *   POST   /api/scopes/:hash/discard-review  — drop drafts
 *   GET    /api/scopes/:hash/events          — SSE: diff-changed,
 *                                              comments-changed
 */
export function mountScopeRoutes(
  app: Hono,
  opts: ScopeMountOptions,
): {
  ensureScope: (paths: string[], label?: string) => Scope;
  sessionScope: (paths: string[], label?: string) => Scope;
  releaseSessionScope: (paths: string[], clearRefs: boolean) => boolean;
  /** A comment of this scope's page changed (a session's, which the page lists too): tell its stream and the dashboard. */
  emitCommentsChanged: (payload: { scopeHash: string } & Record<string, unknown>) => void;
  /** Resolves once the checkpoint work started in the background so far has finished (tests). */
  settled: () => Promise<void>;
} {
  // Checkpoint work started in the background (a scope registered, a manual edit settled): kept so a test can wait
  // for it to finish before it deletes the repo (`settled`); git on Windows holds its folder while it runs.
  const background = new Set<Promise<unknown>>();
  const inBackground = <T>(p: Promise<T>): Promise<T> => {
    background.add(p);
    void p.finally(() => background.delete(p)).catch(() => {});
    return p;
  };

  // -- Lifecycle -----------------------------------------------------------

  // Scopes that already have an auto-snapshot subscriber wired. The
  // register endpoint is idempotent (same paths → same hash), and we
  // only want one subscriber per scope no matter how many times `wd`
  // re-registers in the same `dirigent web` lifetime.
  const checkpointWatched = new Set<string>();

  // Per-scope fingerprint of the last working-tree state we observed.
  // `git status --porcelain --no-renames -z` is dramatically cheaper
  // than the full snapshot path (`git add -A` against a temp index +
  // write-tree + commit-tree + update-ref ≈ 6 spawns per repo) — when
  // a save touches an `.gitignore`'d file or doesn't actually change
  // content (editor rewriting the same bytes), the status output is
  // unchanged and we can skip the whole snapshot pipeline.
  const lastStatus = new Map<string, string>();

  // Per-scope id of the "live" (in-progress) checkpoint — the step for the
  // instruction Claude is currently answering. While set, each turn's Stop
  // hook REFRESHES this checkpoint (updateCheckpoint) instead of appending a
  // new one, so every turn answering one prompt collapses into a single step.
  // A new user prompt (UserPromptSubmit → /api/checkpoint/seal) clears it, so
  // the next turn opens a fresh step. Cleared on scope teardown.
  const liveCheckpoint = new Map<string, number>();

  // `${hash}:${id}` of checkpoints with a summary request in flight, so a
  // burst of refreshes for the same live step doesn't stack `claude -p` runs.
  const summarizing = new Set<string>();

  // Per-scope coalescing timer for auto-snapshots. Rather than checkpointing
  // on every 150ms fs-watch burst (one checkpoint per file-save — far too
  // granular to be meaningful), we wait for edits to settle AND for Claude's
  // transcript to go quiet, so a whole turn's worth of changes collapses into
  // ONE checkpoint. Hook-free (reads ~/.claude/projects mtimes), so it works
  // in the lean `wd` autostart that installs no Claude hooks.
  const snapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Working tree must be quiet this long before the timer snapshots. */
  const CHECKPOINT_SETTLE_MS = 4000;
  /** If Claude wrote its transcript within this window, a session is active
   *  for the scope and the Stop hook owns checkpoints — the timer suppresses
   *  itself entirely so it can never fire before/around a Claude turn. The
   *  timer only acts when no Claude has been active for this long (manual
   *  edits with no session). */
  const CLAUDE_SESSION_MS = 5 * 60_000;

  /** `git status` of each repo, off the event loop (it walks the whole tree). */
  async function workingTreeFingerprint(paths: string[]): Promise<string> {
    const parts: string[] = [];
    for (const p of paths) parts.push((await runGitAsync(p, { args: ['status', '--porcelain', '--no-renames', '-z'] })).stdout);
    return parts.join('\0|\0');
  }

  // In-process bus for checkpoint events — lets the per-scope SSE handler
  // forward `checkpoints-changed` to subscribers of a single scope's
  // stream. Server-level `/events` still gets the same event via
  // `opts.broadcast`; both paths are needed because the SPA chooses one
  // stream or the other depending on whether it's mounted via `dirigent web`
  // or running standalone.
  const scopeBus = new EventEmitter();
  scopeBus.setMaxListeners(0);

  /** Broadcast a comment event on BOTH streams: the server-level /events
   *  stream and the scope-narrowed /api/scopes/:hash/events stream (via
   *  scopeBus). The review SPA listens on the scope stream so each tab
   *  holds a single SSE connection instead of one per concern. */
  function emitCommentsChanged(payload: { scopeHash: string } & Record<string, unknown>): void {
    opts.broadcast('comments-changed', payload);
    scopeBus.emit('comments-changed', payload);
  }

  /** Build the repo list for `takeCheckpoint`. The `name` field is the
   *  manifest key — must be unique within a scope, otherwise two repos
   *  with the same basename in a group worktree would overwrite each
   *  other's SHA in the entry. Using the full resolved path guarantees
   *  uniqueness (paths in a scope are already de-duplicated by
   *  `registerScope`'s sort+normalise). */
  function scopeRepos(scopePaths: string[]) {
    return scopePaths.map((p) => ({ name: p, root: p }));
  }

  /** Name a checkpoint at creation: run the (lazy, cached) Claude summary in
   *  the background and persist it to the manifest label, then broadcast so
   *  the picker re-renders with the name. Fire-and-forget; guarded so the
   *  same step never has two `claude -p` runs in flight. The Initial baseline
   *  (id 0) keeps its "Initial" label and is skipped. */
  function ensureSummary(scope: { hash: string; paths: string[] }, id: number) {
    if (id === 0) return;
    const key = `${scope.hash}:${id}`;
    if (summarizing.has(key)) return;
    summarizing.add(key);
    summarizeCheckpoint(scope.hash, scopeRepos(scope.paths), id)
      .then((label) => setCheckpointLabel(scope.hash, id, label))
      .then(() => {
        const payload = { scopeHash: scope.hash, id };
        opts.broadcast('checkpoints-changed', payload);
        scopeBus.emit('checkpoints-changed', payload);
      })
      .catch(() => {
        /* best-effort — selecting the step in the UI will retry */
      })
      .finally(() => summarizing.delete(key));
  }

  /**
   * Keep the checkpoint baseline pinned to the LAST COMMIT. When HEAD has
   * advanced since the Initial baseline — a commit landed (yours or Claude's),
   * or a pull/merge moved the branch — drop the now-stale step history and
   * re-baseline at the new HEAD. Net effect: the checkpoint strip only ever
   * shows the steps taken since your last commit, and "Initial → working"
   * stays equal to the uncommitted diff (it can never balloon across a
   * commit). The committed/branch arc is intentionally NOT modelled here —
   * that's the "Since branch" diff (vs the parent branch).
   *
   * Called before every checkpoint write (Stop-hook, auto-snapshot) and on
   * scope register, so a commit resets the strip at the next opportunity.
   * Returns true when it reset. Idempotent: once Initial == HEAD, returns
   * false until HEAD moves again (no reload loop).
   *
   * A session's scope keeps its turns across its own commits: they are its
   * history, listed in the Diff tab beside the commits (a session where
   * Claude committed each step was left with nothing but "Initial"). Work
   * that came from elsewhere — a pull, a merge, a rebase onto main — still
   * re-baselines it (headBroughtInOtherWork), or the next turn would show
   * all of it as Claude's.
   */
  async function rebaselineIfHeadAdvanced(hash: string, paths: string[]): Promise<boolean> {
    const repos = scopeRepos(paths);
    if (
      sessionOwnsScope(
        hash,
        loadHistory().map((s) => s.paths),
      ) &&
      !(await headBroughtInOtherWork(hash, repos))
    )
      return false;
    // Cheap pre-check OUTSIDE the lock so the common no-commit path (every
    // checkpoint event) stays lock-free. A benign TOCTOU remains — two
    // concurrent callers may both reset — but `resetBaseline` is atomic and
    // idempotent (both produce the same single-Initial manifest), so there's
    // no half-state. The dangerous interleaving (clear vs new-Initial) is
    // what the single lock inside `resetBaseline` closes.
    if (!(await headAdvancedSinceInitial(hash, repos))) return false;
    liveCheckpoint.delete(hash);
    lastStatus.delete(hash);
    const entry = await resetBaseline(hash, repos).catch(() => null);
    if (entry) {
      const payload = { scopeHash: hash, id: entry.id };
      opts.broadcast('checkpoints-changed', payload);
      scopeBus.emit('checkpoints-changed', payload);
    }
    return true;
  }

  /**
   * Register (or refresh) a scope for `paths` and wire its checkpointing:
   * the Initial baseline, re-baselining on a new HEAD, and the fs-watch
   * fallback. Used by POST /api/scopes (`wd`) and by dirigent web for dashboard
   * sessions, so a session's Claude turns are checkpointed — and "last turn"
   * diffs exist — without anyone opening `wd`. Throws ScopePathRejectedError.
   */
  function ensureScope(paths: string[], label?: string): Scope {
    const scope = registerScope(paths, label);

    // Re-registering an ENDED scope means a new `wd -c` run on the same
    // paths. Reset the flag and clear the previous run's comments —
    // otherwise the CLI proxy replays the old comments as new and sees
    // `ended: true` on its first poll, emitting `--- review done ---`
    // immediately.
    if (reviveScope(scope.hash)) {
      const cleared = commentStore(scope.hash).clearAll();
      if (cleared > 0) {
        emitCommentsChanged({ scopeHash: scope.hash });
      }
    }

    opts.broadcast('scopes-changed', { hash: scope.hash });

    const announceCheckpoint = (entry: CheckpointEntry) => {
      const payload = { scopeHash: scope.hash, id: entry.id };
      opts.broadcast('checkpoints-changed', payload);
      scopeBus.emit('checkpoints-changed', payload);
    };

    // Establish / refresh the "Initial" checkpoint — the baseline every
    // subsequent step diffs against. Two cases:
    //   - empty manifest: first time this scope is seen → take Initial.
    //   - existing manifest: the baseline is pinned to the last commit, so
    //     if HEAD advanced since (a commit/pull/merge between sessions)
    //     re-baseline at the new HEAD (`rebaselineIfHeadAdvanced`).
    // Fire and forget: `git add -A` against a large untracked tree can
    // take hundreds of ms, and the `wd` foreground caller is waiting on
    // this response to open the browser. The SPA fetches checkpoints
    // separately and will see the entry once it lands (or via the
    // `checkpoints-changed` SSE event below).
    if (loadManifest(scope.hash).entries.length === 0) {
      void inBackground(takeCheckpoint(scope.hash, scopeRepos(scope.paths)))
        .then((entry) => {
          if (entry) announceCheckpoint(entry);
        })
        .catch((err) => {
          // Best-effort, but DO surface persistent failures (disk full on
          // `~/.work/diffs/`, stale lockfile, git permission denied).
          // report() lands in
          // `~/.work/debug.log` for a diagnostic trail.
          report('warn', `[checkpoint] initial snapshot failed: ${(err as Error).message}`);
        });
    } else {
      inBackground(rebaselineIfHeadAdvanced(scope.hash, scope.paths)).catch((err) => {
        report('warn', `[checkpoint] re-baseline failed: ${(err as Error).message}`);
      });
    }

    // Wire an auto-snapshot subscriber that fires on every debounced
    // fs change for this scope. A cheap `git status` fingerprint
    // gate short-circuits before the expensive snapshot pipeline
    // when the working tree hasn't moved — common when editor
    // autosave rewrites a file with identical content, or when
    // chokidar fires for an `.gitignore`'d path that git wouldn't
    // capture anyway.
    if (!checkpointWatched.has(scope.hash)) {
      checkpointWatched.add(scope.hash);
      const hash = scope.hash;
      // Fires once the edit burst settles. Defers while Claude is still
      // writing its transcript so the checkpoint maps to a finished turn,
      // then runs the cheap status-fingerprint gate before the expensive
      // snapshot pipeline.
      const runSnapshot = async () => {
        snapshotTimers.delete(hash);
        const agentMs = scope.paths.reduce((m, p) => Math.max(m, agentWriteMs(p)), 0);
        if (activeWithin(agentMs, Date.now(), CLAUDE_SESSION_MS)) {
          // A Claude session is active for this scope — the Stop hook is
          // authoritative for checkpoints, so the timer stands down. This
          // is what guarantees the timer can never snapshot before Claude
          // finishes a turn. It only acts below when no Claude is around.
          return;
        }
        try {
          const fp = await workingTreeFingerprint(scope.paths);
          if (lastStatus.get(hash) === fp) return;
          lastStatus.set(hash, fp);
        } catch {
          // Fingerprint failure shouldn't block the snapshot — fall
          // through to takeCheckpoint and let its own logic decide.
        }
        // A manual commit (no Claude around) advances HEAD — re-baseline
        // first so the strip resets to "since the last commit", then
        // capture any remaining uncommitted edits as the first new step.
        inBackground(rebaselineIfHeadAdvanced(hash, scope.paths).then(() => takeCheckpoint(hash, scopeRepos(scope.paths))))
          .then((entry) => {
            if (entry) {
              announceCheckpoint(entry);
              ensureSummary(scope, entry.id);
            }
          })
          .catch((err) => {
            report('warn', `[checkpoint] auto-snapshot failed: ${(err as Error).message}`);
          });
      };
      // Coalesce: every fs burst resets the settle timer, so a flurry of
      // saves produces one checkpoint at the end, not one per save.
      subscribeScope(hash, () => {
        const pending = snapshotTimers.get(hash);
        if (pending) clearTimeout(pending);
        snapshotTimers.set(
          hash,
          setTimeout(() => void runSnapshot(), CHECKPOINT_SETTLE_MS),
        );
      });
    }
    return scope;
  }

  app.post(
    '/api/scopes',
    zValidator(
      'json',
      z.object({
        paths: z.array(z.string().min(1)).min(1),
        label: z.string().optional(),
      }),
    ),
    (c) => {
      const { paths, label } = c.req.valid('json');
      try {
        const scope = ensureScope(paths, label);

        return c.json({
          hash: scope.hash,
          diffUrl: `/diff/${scope.hash}`,
          reviewUrl: `/review/${scope.hash}`,
        });
      } catch (err) {
        if (err instanceof ScopePathRejectedError) {
          return c.json({ error: err.message, rejected: err.rejected }, 403);
        }
        throw err;
      }
    },
  );

  app.get('/api/scopes', (c) => c.json({ scopes: listScopes() }));

  // Stop-hook bridge: `dirigent hook checkpoint` POSTs the Claude cwd here when a
  // turn ends. We map cwd → scope(s) and REFRESH the instruction's live step
  // rather than appending one per turn: if the scope has a live checkpoint
  // (an instruction is in progress) we update it in place; otherwise we open a
  // new step and mark it live. A new prompt seals the live step (see
  // /api/checkpoint/seal) so the NEXT turn opens a fresh one. Net effect: one
  // step per instruction, always reflecting the latest turn's result. No-op
  // (200) when the cwd isn't a tracked scope — the Stop hook is global.
  app.post('/api/checkpoint', zValidator('json', z.object({ cwd: z.string().min(1) })), async (c) => {
    const { cwd } = c.req.valid('json');
    const matched = scopesForCwd(cwd);
    let snapshotted = 0;
    for (const s of matched) {
      // A commit may have landed this turn (Claude or the user committed) —
      // re-baseline first so steps are always "since the last commit". This
      // clears the live step too, so the logic below opens a fresh step
      // capturing any post-commit uncommitted edits.
      await rebaselineIfHeadAdvanced(s.hash, s.paths);

      const liveId = liveCheckpoint.get(s.hash);
      let entry: CheckpointEntry | null = null;

      if (liveId !== undefined) {
        // Refresh the in-progress step with this turn's working tree.
        const res = await updateCheckpoint(s.hash, scopeRepos(s.paths), liveId).catch(() => ({ status: 'missing' as const }));
        if (res.status === 'updated') {
          entry = res.entry;
        } else if (res.status === 'missing') {
          // The live step vanished (manifest cleared) — fall through to
          // open a fresh one below.
          liveCheckpoint.delete(s.hash);
        }
        // 'unchanged' → nothing changed this turn; keep the live step as-is.
      }

      if (entry === null && !liveCheckpoint.has(s.hash)) {
        // No live step (first turn of an instruction, or it was sealed):
        // append a new one and mark it live.
        const appended = await takeCheckpoint(s.hash, scopeRepos(s.paths)).catch(() => null);
        if (appended) {
          entry = appended;
          liveCheckpoint.set(s.hash, appended.id);
        }
      }

      if (entry) {
        const payload = { scopeHash: s.hash, id: entry.id };
        opts.broadcast('checkpoints-changed', payload);
        scopeBus.emit('checkpoints-changed', payload);
        ensureSummary(s, entry.id);
        snapshotted++;
      }
    }
    return c.json({ ok: true, scopes: matched.length, snapshotted });
  });

  // UserPromptSubmit bridge: `dirigent hook checkpoint-seal` POSTs the Claude cwd
  // here when the user submits a new prompt. Sealing clears the scope's live
  // step so the work answering THIS prompt opens a fresh checkpoint instead of
  // folding into the previous instruction's step. No snapshot is taken — the
  // previous instruction's result was already captured by its last Stop.
  app.post('/api/checkpoint/seal', zValidator('json', z.object({ cwd: z.string().min(1) })), (c) => {
    const { cwd } = c.req.valid('json');
    const matched = scopesForCwd(cwd);
    let sealed = 0;
    for (const s of matched) {
      if (liveCheckpoint.delete(s.hash)) sealed++;
    }
    return c.json({ ok: true, scopes: matched.length, sealed });
  });

  /**
   * Tear a scope down: its file watch, our bookkeeping (auto-snapshot
   * wiring, fingerprint, live step, pending timers, summaries in flight) and,
   * with `clearRefs`, its checkpoint refs and manifest. Archiving a session
   * releases its scope (Windows won't remove a folder an open watch holds,
   * and an archived session's watch otherwise stayed open until dirigent web
   * restarted); deleting it clears the refs too — git GC can't reclaim the
   * commits behind a named ref.
   */
  function dropScope(hash: string, opts2: { clearRefs: boolean }): boolean {
    // The paths BEFORE removeScope: clearCheckpoints needs the repo roots.
    const scope = getScope(hash);
    const repoPaths = scope ? [...scope.paths] : [];
    const ok = removeScope(hash);
    checkpointWatched.delete(hash);
    lastStatus.delete(hash);
    liveCheckpoint.delete(hash);
    for (const key of summarizing) {
      if (key.startsWith(`${hash}:`)) summarizing.delete(key);
    }
    const pendingTimer = snapshotTimers.get(hash);
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      snapshotTimers.delete(hash);
    }
    if (opts2.clearRefs && repoPaths.length > 0) clearCheckpoints(hash, repoPaths);
    if (ok) opts.broadcast('scopes-changed', { hash });
    return ok;
  }

  app.delete('/api/scopes/:hash', (c) => c.json({ ok: dropScope(c.req.param('hash'), { clearRefs: true }) }));

  // -- Diff ----------------------------------------------------------------

  /** Parse "0", "1", ... as a numeric id; everything else as undefined.
   *  The literal "working" stays as the sentinel — only meaningful for
   *  the `to` parameter. */
  function parseCheckpointParam(raw: string | undefined): number | 'working' | undefined {
    if (raw === undefined || raw === '') return undefined;
    if (raw === 'working') return 'working';
    const n = Number(raw);
    if (Number.isInteger(n) && n >= 0) return n;
    return undefined;
  }

  app.get('/api/scopes/:hash/diff', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const base = c.req.query('base') === 'branch' ? 'branch' : 'uncommitted';
    const fromParam = parseCheckpointParam(c.req.query('from'));
    const toParam = parseCheckpointParam(c.req.query('to'));
    try {
      // `from='working'` is meaningless — the working tree only makes
      // sense as the right endpoint. Reject explicitly instead of
      // silently falling through to legacy mode and serving a HEAD-vs-
      // working diff that looks like the requested range.
      if (fromParam === 'working') {
        return c.json({ error: "'working' is not valid as a from-checkpoint" }, 400);
      }
      // Checkpoint-range mode: ignore `base`, look up commits from the
      // manifest, run computeRangeDiff per repo. Either endpoint can be
      // an id or (for `to`) 'working'. Missing checkpoint id for a repo
      // → fall back to HEAD (treats that repo as if there's no snapshot).
      if (fromParam !== undefined) {
        const manifest = loadManifest(scope.hash);
        const fromEntry = manifest.entries.find((e) => e.id === fromParam);
        if (!fromEntry) {
          return c.json({ error: `unknown from checkpoint ${fromParam}` }, 400);
        }
        let toEntry: CheckpointEntry | undefined;
        if (toParam !== undefined && toParam !== 'working') {
          toEntry = manifest.entries.find((e) => e.id === toParam);
          if (!toEntry) {
            return c.json({ error: `unknown to checkpoint ${toParam}` }, 400);
          }
          // Reject reversed ranges. `git diff <toSha> <fromSha>` produces
          // an inverted diff (adds look like deletes) — clearly wrong but
          // would still return 200. Surface the misuse so callers (the
          // SPA or curl users) get a clear error instead of confusing
          // output.
          if (toEntry.id < fromEntry.id) {
            return c.json({ error: `to (${toEntry.id}) must be >= from (${fromEntry.id})` }, 400);
          }
        }
        const repos = scope.paths.map((p) => {
          // Manifest is keyed by full path (see `scopeRepos`). The
          // response's `name` is still the basename — it's the user-
          // visible repo tab label and doesn't need to be unique-by-key.
          const fromSha = fromEntry.repos[p] ?? 'HEAD';
          const toSha: string | 'working' = toEntry === undefined ? 'working' : (toEntry.repos[p] ?? 'HEAD');
          return {
            name: path.basename(p),
            root: p,
            files: computeRangeDiff({ root: p, fromRef: fromSha, toRef: toSha }),
          };
        });
        // Suppress the fs-watch churn our own git commands (writeTempTree's
        // `git add -A` for a `to=working` range) just produced — otherwise it
        // fires `diff-changed` → refetch → recompute → loop.
        suppressScopeWatch(scope.hash, 800);
        return c.json({
          scopeHash: scope.hash,
          base: 'uncommitted',
          resolvedBase: `checkpoint-${fromEntry.id}`,
          from: fromEntry.id,
          to: toEntry?.id ?? 'working',
          repos,
        });
      }

      // Resolve each repo independently — they may have different parent
      // branches in a group worktree. Each entry carries its own
      // `resolvedBase` so the UI can label per-repo if it wants to. The
      // recorded fork point (`dirigent tree --base`) wins over auto-detection,
      // per-repo — so a group forked `backend=dev frontend=feat/x` diffs
      // each repo against its own base.
      const resolved = scope.paths.map((p) => resolveRepoDiff(p, base, sessionBaseForPath(p)));
      const repos = scope.paths.map((p, i) => ({
        name: path.basename(p),
        root: p,
        resolvedBase: resolved[i].resolvedBase,
        files: computeDiff({ root: p, diffArg: resolved[i].diffArg }),
      }));
      // Top-level `resolvedBase` is the primary repo's value — used for
      // the single-line "vs X" badge in the sidebar header. Mirrors what
      // session-diff returns from web-server.ts.
      const resolvedBase = resolved[0]?.resolvedBase ?? 'HEAD';
      // Current branch of the primary repo, for the "<branch> vs <base>"
      // title. In work-web mode the SPA synthesizes its context from the
      // URL hash (no headBranch), so it reads this off the diff instead.
      const head = git(['rev-parse', '--abbrev-ref', 'HEAD'], scope.paths[0]);
      const headBranch = head.exitCode === 0 && head.stdout && head.stdout !== 'HEAD' ? head.stdout : undefined;
      // Same self-churn suppression as the range branch (e.g. the
      // HEAD-vs-working `git diff` refreshing `.git/index`).
      suppressScopeWatch(scope.hash, 800);
      return c.json({
        scopeHash: scope.hash,
        base,
        resolvedBase,
        headBranch,
        repos,
      });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  // -- Expand context ------------------------------------------------------
  //
  // Reveals the unchanged lines around a hunk ("expand lines" in the SPA).
  // The expandable region is identical on both diff sides, so the client
  // reads one side and maps old line numbers via the gap offset. `ref` is
  // omitted for the common working-tree case; supplied (a checkpoint sha)
  // when the diff's new side is a committed snapshot.
  app.get('/api/scopes/:hash/file-lines', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const repoName = c.req.query('repo') ?? '';
    const relPath = c.req.query('path') ?? '';
    const start = Number(c.req.query('start'));
    const end = Number(c.req.query('end'));
    const ref = c.req.query('ref') || undefined;
    if (!relPath || !Number.isInteger(start) || !Number.isInteger(end)) {
      return c.json({ error: 'bad path/start/end' }, 400);
    }
    // Resolve the repo root. Single-repo scopes have exactly one path;
    // group scopes key each repo's response `name` by basename, so match
    // the same way the diff route labels them.
    const root = scope.paths.length === 1 ? scope.paths[0] : scope.paths.find((p) => path.basename(p) === repoName);
    if (!root) return c.json({ error: 'unknown repo' }, 404);
    const result = readContextLines({ root, relPath, start, end, ref });
    if (!result) return c.json({ error: 'cannot read file' }, 400);
    return c.json(result);
  });

  // -- Checkpoints ---------------------------------------------------------

  app.get('/api/scopes/:hash/checkpoints', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const manifest = loadManifest(scope.hash);
    return c.json({
      scopeHash: scope.hash,
      entries: manifest.entries,
    });
  });

  // Lazy + cached Claude summary of what changed at a checkpoint. The SPA
  // calls this for the selected `to` endpoint; the result is persisted to
  // the manifest `label` so it's generated at most once per checkpoint.
  app.post('/api/scopes/:hash/checkpoints/:id/summary', async (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id < 0) {
      return c.json({ error: 'bad checkpoint id' }, 400);
    }
    const entry = loadManifest(scope.hash).entries.find((e) => e.id === id);
    if (!entry) return c.json({ error: 'unknown checkpoint' }, 404);
    // Cached, or the Initial baseline (nothing to summarise).
    if (entry.label && entry.label.trim()) return c.json({ label: entry.label });
    if (id === 0) return c.json({ label: 'Initial' });

    const label = await summarizeCheckpoint(scope.hash, scopeRepos(scope.paths), id);
    await setCheckpointLabel(scope.hash, id, label);
    opts.broadcast('checkpoints-changed', { scopeHash: scope.hash, id });
    return c.json({ label });
  });

  // -- Comments ------------------------------------------------------------

  function commentStore(hash: string) {
    return getCommentFileStore(commentStoreIdForScope(hash));
  }

  // The page's stores: the scope's own, then the session(s) whose worktree it covers (the Diff tab's comments).
  // Read once a request: the history and, per read, the stores in one query.
  function context(hash: string) {
    const sessions = loadHistory().map(linkedSession);
    return { own: commentStoreIdForScope(hash), sessions, ids: scopeLinkedStoreIds(hash, sessions) };
  }
  type Context = ReturnType<typeof context>;
  const listFor = (ctx: Context) => linkedComments(ctx.ids);
  const tell: Tell = {
    scope: (_hash, data) => emitCommentsChanged(data as { scopeHash: string }),
    session: (_id, data) => opts.broadcast('comments-changed', data),
  };
  const storeChanged = (ctx: Context, storeId: string, data: Record<string, unknown>) => announceChange(storeId, ctx.sessions, tell, data);

  // `?linked=1` (the page) adds the session's comments; without it, the scope's alone — what `wd -c` polls and
  // prints for its Claude, which gets the session's comments through its own hooks.
  app.get('/api/scopes/:hash/comments', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    return c.json({
      comments: c.req.query('linked') === '1' ? listFor(context(scope.hash)) : commentStore(scope.hash).snapshot(),
      ended: scope.ended,
    });
  });

  app.post('/api/scopes/:hash/comments', zValidator('json', commentInputSchema), (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const ctx = context(scope.hash);
    const input = c.req.valid('json');
    // A reply goes where its thread is: a comment made on the Diff tab is in the session's store.
    const home = input.parentId ? (storeHolding(ctx.ids, input.parentId) ?? ctx.own) : ctx.own;
    const store = getCommentFileStore(home);
    try {
      // Published there: the other view's drafts aren't listed here, so a draft reply would vanish.
      const comment = store.post(home === ctx.own ? input : { ...input, status: 'published' });
      storeChanged(ctx, home, { id: comment.id });
      // In the session's store, it's that session's Claude's: an idle one in the host gets it now, as from the Diff tab.
      if (home !== ctx.own) void deliverViaOwnedPty(home, comment.author);
      return c.json({ comment, comments: listFor(ctx) });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete('/api/scopes/:hash/comments/:cid', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const ctx = context(scope.hash);
    const cid = c.req.param('cid');
    const home = storeHolding(ctx.ids, cid);
    if (home && getCommentFileStore(home).remove(cid)) storeChanged(ctx, home, { deleted: cid });
    return c.json({ comments: listFor(ctx) });
  });

  app.post('/api/scopes/:hash/comments/:cid/resolve', zValidator('json', resolveSchema), (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const ctx = context(scope.hash);
    const cid = c.req.param('cid');
    const home = storeHolding(ctx.ids, cid);
    const updated = home ? getCommentFileStore(home).setResolved(cid, c.req.valid('json').resolved) : null;
    if (home && updated) storeChanged(ctx, home, { id: updated.id });
    return c.json({ comments: listFor(ctx) });
  });

  app.post('/api/scopes/:hash/submit-review', zValidator('json', submitReviewSchema), (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const ctx = context(scope.hash);
    const result = commentStore(scope.hash).submit(c.req.valid('json').summary);
    storeChanged(ctx, ctx.own, { submittedCount: result.drafts.length });
    return c.json({
      count: result.drafts.length,
      comments: listFor(ctx),
    });
  });

  app.post('/api/scopes/:hash/discard-review', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const ctx = context(scope.hash);
    const discarded = commentStore(scope.hash).discardDrafts();
    if (discarded > 0) storeChanged(ctx, ctx.own, {});
    return c.json({ discarded, comments: listFor(ctx) });
  });

  // End Review button hits this. Sets the scope's `ended` flag so the
  // `wd -c` CLI proxy can emit `--- review done ---` and exit on the
  // next poll. Scope itself stays alive — the browser tab keeps
  // working, reloading the URL keeps working.
  app.post('/api/scopes/:hash/done', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    const store = commentStore(scope.hash);
    const count = store.list().length;
    markScopeEnded(scope.hash);
    const payload = { scopeHash: scope.hash, count };
    opts.broadcast('review-done', payload);
    scopeBus.emit('review-done', payload);
    return c.json({ ok: true, count });
  });

  // -- Per-scope SSE -------------------------------------------------------
  //
  // The shared /events stream already broadcasts global events; this
  // endpoint adds a scope-narrowed stream so the `wd -c` CLI can tail
  // *just* its scope's comments without filtering at the client.

  app.get('/api/scopes/:hash/events', (c) => {
    const scope = getScope(c.req.param('hash'));
    if (!scope) return c.json({ error: 'unknown scope' }, 404);
    return streamSSE(c, async (stream) => {
      const unsubscribe = subscribeScope(scope.hash, () => {
        stream
          .writeSSE({
            event: 'diff-changed',
            data: JSON.stringify({ scopeHash: scope.hash }),
          })
          .catch(() => {
            /* */
          });
      });
      // Relay checkpoint events for THIS scope only. The auto-snapshot
      // subscriber emits to `scopeBus` whenever a new checkpoint passes
      // the dedup, so the SPA's strip refreshes without polling.
      const onCheckpoint = (payload: { scopeHash: string; id: number }) => {
        if (payload.scopeHash !== scope.hash) return;
        stream
          .writeSSE({
            event: 'checkpoints-changed',
            data: JSON.stringify(payload),
          })
          .catch(() => {
            /* */
          });
      };
      scopeBus.on('checkpoints-changed', onCheckpoint);
      // Relay comment + review-lifecycle events for THIS scope so the
      // review SPA can subscribe to one stream per tab (instead of also
      // holding the global /events stream open — browsers cap concurrent
      // connections per host, and stale review tabs were starving the
      // pool, leaving fresh tabs stuck on "Loading diff…").
      const onComments = (payload: { scopeHash: string }) => {
        if (payload.scopeHash !== scope.hash) return;
        stream
          .writeSSE({
            event: 'comments-changed',
            data: JSON.stringify(payload),
          })
          .catch(() => {
            /* */
          });
      };
      scopeBus.on('comments-changed', onComments);
      const onDone = (payload: { scopeHash: string }) => {
        if (payload.scopeHash !== scope.hash) return;
        stream
          .writeSSE({
            event: 'review-done',
            data: JSON.stringify(payload),
          })
          .catch(() => {
            /* */
          });
      };
      scopeBus.on('review-done', onDone);
      await stream.writeSSE({ event: 'connected', data: '' });
      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          unsubscribe?.();
          scopeBus.off('checkpoints-changed', onCheckpoint);
          scopeBus.off('comments-changed', onComments);
          scopeBus.off('review-done', onDone);
          resolve();
        });
      });
    });
  });

  /**
   * The scope for a dashboard session's paths, for its turn checkpoints.
   * An existing scope is returned untouched: `ensureScope` also does what a
   * NEW `wd -c` run needs — revive an ended review, clear its comments,
   * relabel — and a dashboard lookup (on every Claude hook) must never do
   * that to a review someone ran in the same worktree. Only a scope that
   * doesn't exist yet is created, through ensureScope, with its checkpoint
   * baseline and watcher.
   */
  function sessionScope(paths: string[], label?: string): Scope {
    const existing = findScope(paths);
    return existing ?? ensureScope(paths, label);
  }

  /** A session's scope, by its paths (archive / delete). */
  const releaseSessionScope = (paths: string[], clearRefs: boolean) => dropScope(scopeHashForPaths(paths), { clearRefs });
  /** Resolves once the checkpoint work started in the background so far has finished (tests). */
  const settled = async (): Promise<void> => {
    while (background.size) await Promise.allSettled([...background]);
  };
  return { ensureScope, sessionScope, releaseSessionScope, emitCommentsChanged, settled };
}
