import fs from 'node:fs';
import path from 'node:path';
import { checkedOutBranch } from '../git/git-head.js';
import { loadConfig, type WorkConfig } from '../platform/config.js';
import { report } from '../platform/report.js';
import { cancelSetup, runArchiveScripts, scriptsFor, setupStopped } from '../worktree/repo-scripts.js';
import { agentOf } from '../agents/index.js';
import { examineWorktree, normPath, type CleanupSession } from '../cleanup/cleanup.js';
import { loadHistory, setSessionArchived, type WorktreeSession } from '../sessions/history.js';
import { disposePty } from '../pty/pty-pool.js';
import { sessionIdFor } from '../sessions/session-id.js';
import { readStatus, turnInProgress } from '../status/session-status.js';
import { shownState } from '../status/turn-activity.js';
import { defaultRunner, type CommandRunner } from '../pr/ship.js';
import { teardownWorktree } from '../worktree/worktree.js';
import { archiveSession, type ArchiveDeps, type ArchivedPr, type TidyResult } from './session-archive.js';
import { archiveBranchRefFor, archiveRefFor, dropSaved, saveUncommitted, type SavedUncommitted } from './archive-uncommitted.js';
import { mergedPrAt, mergedPrHeads, type MergedPrHead } from '../pr/merged-pr-heads.js';
import { logSwallowed } from '../platform/best-effort.js';
import { readPendingForSession } from '../comments/pending-delivery.js';
import { listReplies } from '../pr/pr-replies.js';
import { stopDev } from '../worktree/dev-server.js';
import { runningFromNames, stopRunningFrom } from '../platform/running-from.js';
import { buildFoldersOf, clearBuildFolders } from '../cleanup/build-folders.js';
import { runInternal } from '../diff/checkpoint-summary.js';
import { summarizeArchive } from './archive-summary.js';
import { isLeftover } from '../worktree/leftover.js';
import { saveIgnored, type SavedIgnored } from './archive-ignored.js';
import { worktreeFor } from './archive-restore.js';
import { recordedRepos, sessionAliases } from '../sessions/session-repos.js';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What archiving now would leave unfinished, in words (empty: nothing):
 * replies Claude drafted for you to post, notes its Claude hasn't been
 * given yet, a Claude mid-turn or waiting for your answer.
 */
export function archiveWaiting(id: string): string[] {
  const out: string[] = [];
  const drafts = listReplies(id).filter((r) => r.status === 'draft').length;
  if (drafts) out.push(`${plural(drafts, 'reply', 'replies')} to post on review threads`);
  const pending = readPendingForSession(id).length;
  if (pending) out.push(`${plural(pending, 'note', 'notes')} not yet delivered to its Claude`);
  // As the dashboard shows it (a Claude that died mid-turn isn't "working" forever).
  const session = loadHistory().find((s) => sessionIdFor(s) === id);
  const st = session ? shownState(session) : readStatus(id)?.state;
  if (st === 'working') out.push('its Claude is working');
  if (st === 'needs_input') out.push('its Claude is waiting for your answer');
  return out;
}

/**
 * The PR watch's archive of merged work (its `archive` dep): `merged`, so
 * nothing waiting in it holds it up. Resolves to what it kept that was
 * waiting ("2 reply drafts") and the local branches it deleted, for the
 * Activity note; throws when it didn't archive (a turn in progress), so the
 * watch notes it and tries again.
 */
export async function archiveMergedSession(
  id: string,
  deps: ArchiveDeps,
  onChanged: () => void = () => {},
): Promise<{ kept?: string; branches?: string } | undefined> {
  const s = loadHistory().find((x) => sessionIdFor(x) === id);
  if (!s || s.archivedAt) return undefined;
  // The PR watch, unasked: what you run from it is yours, so it keeps the worktree rather than stop it.
  const out = await archiveSession(s, deps, { merged: true, unattended: true, by: 'pr-merged' });
  onChanged();
  if (!out.ok) throw new Error(out.message);
  // An archive script that failed didn't hold it up: said where reports go (dirigent web: the debug log). The PR watch's
  // Activity note shows only `kept` and `branches` (a known gap, .claude/references/work/repo-scripts.md).
  for (const w of out.warnings ?? []) report('warn', w);
  return { ...(out.kept ? { kept: out.kept } : {}), ...(out.branches ? { branches: out.branches } : {}) };
}

/** The folders its repos' archive scripts would run in now (`only`: just those repos): each one's worktree still
 *  there (a worktree already gone has nothing to run one in). */
export function archiveScriptFolders(s: WorktreeSession, cfg: WorkConfig | null, only?: readonly string[]): string[] {
  return scriptsFor('archive', s, cfg, only)
    .map((e) => e.cwd)
    .filter((p) => fs.existsSync(p));
}

/**
 * Before a worktree is removed (Archive, `dirigent remove`, Clean up's delete, the dashboard's delete): its repos'
 * archive scripts, run in the folders still there (repo-scripts.ts, each bounded by its limit). `only`: just the
 * repos whose worktree the removal takes (in a group, git removes each clean one though another is refused); `logGoes`:
 * the session and its log go after (runArchiveScripts). `ran`: one ran, in `ranIn` (one of those git keeps afterwards
 * is said); `warnings`: what failed. Never rejects: a script never stops a removal.
 */
export async function archiveScriptsBeforeRemoval(
  s: WorktreeSession,
  cfg: WorkConfig | null,
  opts: { only?: readonly string[]; logGoes?: boolean } = {},
): Promise<{ ran: boolean; ranIn: string[]; warnings: string[] }> {
  try {
    const ranIn = archiveScriptFolders(s, cfg, opts.only);
    if (!ranIn.length) return { ran: false, ranIn, warnings: [] };
    return { ran: true, ranIn, warnings: await runArchiveScripts(s, cfg, opts) };
  } catch (err) {
    logSwallowed(`archive scripts of ${sessionIdFor(s)}`, err);
    return { ran: false, ranIn: [], warnings: [`The archive script could not run: ${(err as Error).message}`] };
  }
}

/** Before a worktree is removed: its setup script, if one still runs, is stopped and the agent start that waited
 *  on it dropped (repo-scripts.ts); resolves once its process tree is gone or given up on (bounded: setupStopped), so
 *  archive scripts and the removal never run beside it. Best-effort, logged: it never stops a removal. */
export async function cancelSetupBeforeRemoval(id: string): Promise<void> {
  try {
    cancelSetup(id);
  } catch (err) {
    logSwallowed(`cancelling the setup script of ${id}`, err);
  }
  await setupStopped(id);
}

export interface ArchiveDepsOptions {
  /** Release other handles on its folders first (the web server's watchers,
   *  a Claude): Windows won't delete a folder something holds open. */
  release?: (sessionId: string) => Promise<void>;
  /** How its worktree is removed (dirigent web: in a child process, remove-child.ts — git's delete is synchronous). */
  removeWorktree?: (s: WorktreeSession) => Promise<boolean>;
  /** Its PRs, for the summary (the PR watch's cache). */
  prs?: (sessionId: string) => ArchivedPr[];
  run?: CommandRunner;
}

/** The real inputs of archiveSession, the same for the dashboard, the PR watch and the CLI. */
export function defaultArchiveDeps(opts: ArchiveDepsOptions = {}): ArchiveDeps {
  const run = opts.run ?? defaultRunner;
  const config = () => {
    const c = loadConfig();
    if (!c) throw new Error('No config: run `dirigent init` first.');
    return c;
  };
  return {
    stopClaude: async (id) => {
      await disposePty(id);
      await opts.release?.(id);
    },
    removable: async (s, { uncommittedSaved = false } = {}) => {
      const cfg = loadConfig();
      if (!cfg) return { ok: false, reason: 'no dirigent config to check it against' };
      const repos = Object.values(cfg.repos).map(normPath);
      // A session on a repo's own checkout (`dirigent tree <repo>` without a
      // branch) points at the repo itself: that folder is never removed.
      if (s.paths.some((p) => repos.includes(normPath(p)))) return { ok: false, reason: "it is the repo's own checkout" };
      if (s.paths.every((p) => !fs.existsSync(p))) return { ok: true, reason: 'already gone' };
      const cs: CleanupSession = {
        id: sessionIdFor(s),
        target: s.target,
        branch: s.branch,
        isGroup: s.isGroup,
        paths: s.paths,
        archivedAt: null,
        lastActiveMs: 0,
        aliases: sessionAliases(s, cfg),
      };
      const c = await examineWorktree(cs, { baseCheckouts: () => Object.values(cfg.repos), run });
      // Uncommitted files that were saved don't keep it; commits not in the
      // main branch still do (nothing else has them).
      const savedAway = uncommittedSaved && c.verdict === 'dirty' && c.repos.every((r) => !r.exists || r.merged !== null);
      return { ok: c.verdict === 'merged' || c.verdict === 'gone' || savedAway, reason: c.reason };
    },
    saveUncommitted: async (s, dir, stamp) => {
      const id = sessionIdFor(s);
      const saved: Record<string, SavedUncommitted> = {};
      for (const [alias, repo] of repoPaths(s, loadConfig())) {
        const wt = worktreeOf(s, repo, alias);
        // A repo's own checkout is never removed, so nothing of it needs saving.
        if (!wt || !fs.existsSync(wt) || normPath(wt) === normPath(repo)) continue;
        const r = await saveUncommitted(wt, alias, archiveRefFor(id, alias, stamp), dir, `${alias}-${stamp}`);
        if ('error' in r) return { saved, error: r.error };
        if ('saved' in r) saved[alias] = r.saved;
      }
      return { saved, error: null };
    },
    dropSaved: async (s, saved, dir) => {
      const cfg = loadConfig();
      for (const [alias, u] of Object.entries(saved)) {
        const repo = cfg?.repos[alias];
        if (repo) await dropSaved(repo, u, dir);
      }
    },
    halfRemoved: (s) => s.paths.filter(isLeftover),
    saveIgnored: async (s, dir) => {
      const cfg = loadConfig();
      const out: Record<string, SavedIgnored> = {};
      for (const [alias] of repoPaths(s, cfg)) {
        const wt = cfg ? worktreeFor(s, alias, cfg) : null;
        if (!wt || !fs.existsSync(wt)) continue;
        const r = await saveIgnored(wt, path.join(dir, 'ignored', alias));
        if (r.files || r.skipped) out[alias] = r;
      }
      return out;
    },
    removeWorktree: async (s) => {
      if (s.paths.every((p) => !fs.existsSync(p))) return true;
      if (opts.removeWorktree) return opts.removeWorktree(s);
      return teardownWorktree(s.target, s.isGroup, s.branch, config(), true, s.paths);
    },
    setArchived: (s) => setSessionArchived(s.target, s.branch, true),
    transcripts: (s: WorktreeSession) => (agentOf(s).conversation?.files(s) ?? []).map((t) => t.file),
    prs: opts.prs,
    lastSummary: (id) => readStatus(id)?.summary ?? null,
    waiting: archiveWaiting,
    // Mid-turn: working as the dashboard shows it, or at a dialog mid-turn (turnInProgress).
    working: (id) => {
      const session = loadHistory().find((x) => sessionIdFor(x) === id);
      return (session ? shownState(session) : readStatus(id)?.state) === 'working' || turnInProgress(readStatus(id));
    },
    kept: (id) => {
      const st = readStatus(id);
      return {
        replyDrafts: listReplies(id)
          .filter((r) => r.status === 'draft')
          .map((r) => ({ threadId: r.threadId, url: r.url, reviewer: r.reviewer, draft: r.draft ?? '' })),
        notes: readPendingForSession(id).map((c) => ({ id: c.id, text: c.body })),
        ...(st?.state === 'needs_input' && st.summary ? { askingYou: st.summary } : {}),
      };
    },
    stopDev: (id) => void stopDev(id),
    cancelSetup: cancelSetupBeforeRemoval,
    runArchiveScript: (s) => archiveScriptsBeforeRemoval(s, loadConfig()),
    stopRunningFrom: (s) => stopRunningFrom(s.paths),
    runningFrom: (s) => runningFromNames(s.paths),
    heads: (s) => {
      const out: Record<string, string> = {};
      for (const [alias, repo] of repoPaths(s, loadConfig())) {
        const wt = worktreeOf(s, repo, alias);
        const branch = wt ? checkedOutBranch(wt) : null;
        if (branch && branch !== s.branch) out[alias] = branch;
      }
      return out;
    },
    tips: async (s, heads) => {
      const cfg = loadConfig();
      const out: Record<string, string> = {};
      for (const [alias, repo] of repoPaths(s, cfg)) {
        const r = await run('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${heads[alias] ?? s.branch}`], repo);
        if (r.code === 0 && r.stdout.trim()) out[alias] = r.stdout.trim();
      }
      return out;
    },
    clearBuildFolders: async (s) => {
      let folders = 0;
      let bytes = 0;
      for (const p of s.paths) {
        if (!fs.existsSync(p)) continue;
        const sized = await buildFoldersOf(p, run);
        const r = await clearBuildFolders(p, run);
        folders += r.removed.length;
        bytes += sized.filter((f) => r.removed.includes(f.path)).reduce((n, f) => n + f.bytes, 0);
      }
      return { folders, bytes };
    },
    tidy: async (s, heads, stamp) => {
      const cfg = loadConfig();
      const repos = repoPaths(s, cfg);
      const id = sessionIdFor(s);
      // Its per-turn checkpoints stay (refs in the repos, and their manifest): Restore puts the
      // worktree back at the same path, so the Diff tab's turns come back with it. They go when
      // the session is deleted (clearSessionCheckpoints).
      // A local branch goes when nothing on it would be lost — both the session's branch and the one checked out,
      // when Claude switched: one already in the main branch (reachable from it, so Restore can recreate it at its
      // recorded tip), or one merged through a PR (squash, rebase: git can't see it merged) whose tip is exactly
      // that PR's head — a commit beyond it, or no known head, keeps it. Its commits are reachable from nothing
      // else then, so its tip is kept under the archive's own ref first (deleted with the session).
      // Never the main branch, never a branch checked out anywhere (a repo's own checkout, another session's worktree).
      let prHeads: MergedPrHead[] = [];
      try {
        prHeads = mergedPrHeads(id);
      } catch (err) {
        logSwallowed("reading the session's merged PRs", err); // none known: a squash-merged branch stays, as before
      }
      const out: TidyResult = { deleted: [], branches: [] };
      const git = (repo: string, ...args: string[]) => run('git', ['-C', repo, ...args], repo);
      for (const [alias, repo] of repos) {
        const base = (await git(repo, 'rev-parse', '--abbrev-ref', 'origin/HEAD')).stdout.trim();
        if (!base || base === 'origin/HEAD') continue;
        const mainBranch = base.replace(/^origin\//, '');
        const merged = (await git(repo, 'branch', '--merged', base, '--format=%(refname:short)')).stdout.split('\n').map((l) => l.trim());
        const inUse = (await git(repo, 'worktree', 'list', '--porcelain')).stdout;
        const head = heads[alias] ?? s.branch;
        for (const branch of new Set([s.branch, head])) {
          if (branch === mainBranch || inUse.includes(`branch refs/heads/${branch}\n`)) continue;
          const tip = (await git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`)).stdout.trim();
          if (!tip) continue;
          let gone: boolean;
          let viaPr: MergedPrHead | undefined;
          let ref: string | undefined;
          if (merged.includes(branch)) {
            gone = (await git(repo, 'branch', '-D', branch)).code === 0;
          } else {
            viaPr = mergedPrAt(prHeads, branch, tip);
            if (!viaPr) continue;
            ref = archiveBranchRefFor(id, alias, branch, stamp);
            if ((await git(repo, 'update-ref', ref, tip)).code !== 0) continue;
            // Only while it is still at that tip (update-ref's old value): a commit made meanwhile keeps it.
            gone = (await git(repo, 'update-ref', '-d', `refs/heads/${branch}`, tip)).code === 0;
            if (gone)
              await git(repo, 'config', '--remove-section', `branch.${branch}`); // its tracking, as `branch -D` drops it
            else await git(repo, 'update-ref', '-d', ref);
          }
          if (!gone) continue;
          out.branches.push({
            repo: alias,
            branch,
            tip,
            ...(viaPr ? { pr: { number: viaPr.number, url: viaPr.url } } : {}),
            ...(ref ? { ref } : {}),
          });
          // Reported only for the checked-out one: that is what Restore recreates.
          if (branch === head) out.deleted.push(alias);
        }
      }
      return out;
    },
    summarize: (rec) => summarizeArchive(rec, (prompt) => runInternal(prompt, 60_000)),
  };
}

/** The session's worktree of a repo: its only path, or (a group) its recorded one, else the one named after the repo's folder. */
function worktreeOf(s: WorktreeSession, repo: string, alias: string): string | null {
  if (!s.isGroup) return s.paths[0] ?? null;
  const own = recordedRepos(s);
  if (own) return own.find((r) => r.alias === alias)?.path ?? null;
  const name = path.basename(repo).toLowerCase();
  return s.paths.find((p) => path.basename(p).toLowerCase() === name) ?? null;
}

/** The session's repos as [alias, base checkout path] (its own, sessionAliases; a row from before: each group member). */
function repoPaths(s: WorktreeSession, cfg: ReturnType<typeof loadConfig>): Array<[string, string]> {
  if (!cfg) return [];
  const aliases = sessionAliases(s, cfg);
  return aliases.filter((a) => cfg.repos[a] && fs.existsSync(cfg.repos[a])).map((a) => [a, cfg.repos[a]]);
}
