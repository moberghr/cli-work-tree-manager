import { ARCHIVED_BY, type ArchivedBy } from '../api-types.js';
import fs from 'node:fs';
import { isSavedUncommitted, type SavedUncommitted } from './archive-uncommitted.js';
import { logSwallowed } from '../platform/best-effort.js';
import { clearSnooze } from '../rail/snooze-store.js';
import { whileArchiving } from './archiving.js';
import path from 'node:path';
import zlib from 'node:zlib';
import { getConfigDir } from '../platform/config.js';
import { promptsSince } from '../conversations/digest.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import { sessionIdFor } from '../sessions/session-id.js';
import { readJsonlTail } from '../conversations/jsonl.js';
import { agentOf } from '../agents/index.js';
import type { ConversationEntry } from '../agents/types.js';

/**
 * Archiving a session: out of the way, its disk space back, its history kept.
 *
 *   0. unless forced, nothing is waiting in it: replies Claude drafted for
 *      you to post, notes not yet delivered to its Claude, a Claude mid-turn
 *      or waiting for your answer (`waiting`);
 *   1. its Claude, its setup script and its dev server are stopped;
 *   2. its conversation (every transcript) is copied to
 *      ~/.work/archive/<id>/transcripts — Claude Code deletes old transcripts
 *      by itself, and this is what "recall what we did" reads;
 *   3. a summary is written next to it: your prompts, its PRs, how it ended,
 *      the branch tips — and, in the background, a few sentences on what was
 *      done and why (`writeArchiveSummary`, an internal `claude -p`);
 *   4. the worktree is removed — only when cleanup's own check says nothing
 *      would be lost (merged, clean), its repos' archive scripts run in it
 *      first (a failure is a warning) — and then a branch already merged into
 *      the main branch is deleted, or one merged through a PR (squash, rebase)
 *      whose head is the branch's tip, that tip kept under a ref first (the
 *      tip is recorded; Restore recreates it). Otherwise the worktree stays, the
 *      reason is recorded, and its build output (node_modules, bin/obj, …)
 *      is cleared to give the disk back anyway;
 *   5. the session is marked archived.
 *
 * Restoring (`dirigent tree` into it, or Restore in the dashboard) recreates the
 * branch if archiving deleted it, the worktree from the branch, and puts the
 * transcripts back where Claude looks for them, so it continues the
 * conversation. Old archives are compressed (archive-retention.ts).
 */

export interface ArchivedPr {
  repo: string;
  number: number;
  url: string;
  state: string;
}

/** A repo's git-ignored files archiving copied (archive-ignored.ts). */
export interface SavedIgnored {
  files: number;
  bytes: number;
  /** Left out: over a cap. */
  skipped: number;
  /** It stopped looking at MAX_IGNORED_FILES files: more were there. */
  partial?: true;
  /** Put back by a Restore (then not again). */
  restoredAt?: string;
  /** A Restore that couldn't put them back: why (not tried again). */
  restoreError?: string;
}

export interface ArchiveRecord {
  sessionId: string;
  target: string;
  branch: string;
  isGroup: boolean;
  paths: string[];
  archivedAt: string;
  /** Who archived it (ArchiveOptions.by); none in an archive from before it was recorded. */
  archivedBy?: ArchivedBy;
  /** The worktree folder(s) were removed (false: kept, see keptBecause). */
  worktreeRemoved: boolean;
  keptBecause: string | null;
  /** Removed only in part: git stopped at a file in use, leaving these folders with no git in
   *  them. The save is kept; Restore makes the worktree again and copies them back (leftover.ts). */
  leftovers?: string[];
  /** Transcript file names under transcripts/, by the folder they belong to
   *  (on disk `<file>` or, once compressed, `<file>.gz`). */
  transcripts: Array<{ file: string; projectDir: string }>;
  summary: {
    prompts: Array<{ ts: string; text: string }>;
    promptCount: number;
    lastSummary: string | null;
    prs: ArchivedPr[];
    issueKey: string | null;
    /** What was done and why, in a few sentences (written after archiving). */
    written?: string | null;
  };
  /** Each repo's branch tip when archived (repo alias → commit): of the branch checked out (`heads`), else the session's. */
  tips?: Record<string, string>;
  /** Repos checked out on another branch than the session's when archived (alias → branch): Restore brings that branch back. */
  heads?: Record<string, string>;
  /** Repos whose local branch was deleted (merged): Restore recreates it at its tip. */
  branchesDeleted?: string[];
  /** Each branch deleted (both the session's and the one checked out), and why. One merged through a PR (squash or
   *  rebase: git can't see it merged) was at that PR's head, and its tip is kept under `ref` so Restore can always
   *  recreate it (nothing else reaches it; deleted with the session). */
  deletedBranches?: DeletedBranch[];
  /** Build output cleared from a kept worktree. */
  buildFolders?: { folders: number; bytes: number };
  /** Uncommitted work saved because the worktree was removed (repo alias → where it is): Restore puts it back (archive-uncommitted.ts). */
  uncommitted?: Record<string, SavedUncommitted>;
  /** Git-ignored files that aren't build output (local settings, the editor's state), copied because the
   *  worktree was removed (repo alias → how many): Restore puts them back (archive-ignored.ts). */
  ignored?: Record<string, SavedIgnored>;
  /** What was still waiting in it when archived (a merged session isn't held up by these): they stay in
   *  state.db with the session, so Restore brings them back — drafts in the header, notes delivered on
   *  its next turn. Listed here so the archive says what it holds. */
  kept?: ArchiveKept;
  /** Saved work an earlier Restore couldn't put back, carried over when archived again (still in its ref and patch). */
  unrestored?: SavedUncommitted[];
  /** When the copied git-ignored files were deleted for retention (ISO): they can hold secrets. */
  ignoredDroppedAt?: string;
  /** When the transcripts were compressed / deleted for retention (ISO). */
  compressedAt?: string;
  transcriptsDroppedAt?: string;
}

/**
 * It was archived because its PR merged (the PR watch, or Ship's merge) — so a Restore is you saying you still want
 * it, and it is kept after its merge from then on (`keepAfterMerge`), not archived again a day later.
 */
export function archivedForMerge(id: string): boolean {
  const by = archivedByOf(readArchive(id) ?? {});
  return by === 'pr-merged' || by === 'shipped';
}

/** Who archived it, as stored (archive.json is read back as JSON): only a value work writes. */
export function archivedByOf(rec: { archivedBy?: unknown }): ArchivedBy | undefined {
  return ARCHIVED_BY.find((b) => b === rec.archivedBy);
}

/** A local branch archiving deleted (`tidy`). */
export interface DeletedBranch {
  repo: string;
  branch: string;
  tip: string;
  /** Merged through this PR (its head was the branch's tip); absent: merged into the main branch. */
  pr?: { number: number; url: string };
  /** Where its tip is kept (refs/work/archive/<id>/<repo>/branch/<branch>/<time>): for one merged through a PR. */
  ref?: string;
}

/** What `tidy` deleted: `branchesDeleted` (the repos whose checked-out branch went: what Restore recreates) and every branch. */
export interface TidyResult {
  deleted: string[];
  branches: DeletedBranch[];
}

export interface ArchiveKept {
  replyDrafts: Array<{ threadId: string; url: string; reviewer: string; draft: string }>;
  notes: Array<{ id: string; text: string }>;
  /** Its Claude was waiting for your answer: what it asked. */
  askingYou?: string;
}

export interface ArchiveDeps {
  stopClaude: (id: string) => Promise<void>;
  /** Would removing its worktree lose anything? (cleanup's verdict). With
   *  `uncommittedSaved`, uncommitted files don't count: they were saved. */
  removable: (s: WorktreeSession, opts?: { uncommittedSaved?: boolean }) => Promise<{ ok: boolean; reason: string }>;
  /** Save each repo's uncommitted work (archive-uncommitted.ts) before the worktree may go. */
  saveUncommitted?: (
    s: WorktreeSession,
    archiveDir: string,
    stamp: number,
  ) => Promise<{ saved: Record<string, SavedUncommitted>; error: string | null }>;
  /** Drop saves that weren't needed (the worktree stayed). */
  dropSaved?: (s: WorktreeSession, saved: Record<string, SavedUncommitted>, archiveDir: string) => Promise<void>;
  /** Copy each repo's git-ignored files that aren't build output into `<archiveDir>/ignored/<repo>` (archive-ignored.ts). */
  saveIgnored?: (s: WorktreeSession, archiveDir: string) => Promise<Record<string, SavedIgnored>>;
  removeWorktree: (s: WorktreeSession) => Promise<boolean>;
  /** After a removal git refused: the session's folders left with no git in them (it stopped halfway). */
  halfRemoved?: (s: WorktreeSession) => string[];
  setArchived: (s: WorktreeSession) => Promise<boolean>;
  /** The session's transcript files. */
  transcripts: (s: WorktreeSession) => string[];
  prs?: (id: string) => ArchivedPr[];
  lastSummary?: (id: string) => string | null;
  /** What archiving now would leave behind unfinished (empty: nothing). */
  waiting?: (id: string) => string[];
  /** Its Claude is in the middle of a turn (stopping it would cut the turn off). */
  working?: (id: string) => boolean;
  /** What waits in it, to list in the record (drafts, notes, a question). */
  kept?: (id: string) => ArchiveKept;
  stopDev?: (id: string) => void;
  /** Stop its setup script if one still runs (repo-scripts.ts), dropping the agent start that waited on it; a promise
   *  settles once its process tree is gone (bounded), and is awaited before anything touches the folder. */
  cancelSetup?: (id: string) => void | Promise<void>;
  /** Run its repos' archive scripts in the folders that are about to go (repo-scripts.ts): whether any ran, and
   *  what went wrong (a failure or a timeout is a warning; the archive goes on). */
  runArchiveScript?: (s: WorktreeSession) => Promise<{ ran: boolean; warnings: string[] }>;
  /** Stop what still runs from its folders (a dev server or watcher its Claude started in the background,
   *  running-from.ts) and say what: otherwise it holds files, and the worktree is removed only in part. */
  stopRunningFrom?: (s: WorktreeSession) => Promise<string[]>;
  /** What runs from its folders, by name, stopping nothing (an unattended archive keeps the worktree then).
   *  Rejects when it can't tell, which keeps it too. */
  runningFrom?: (s: WorktreeSession) => Promise<string[]>;
  /** Repos checked out on another branch than the session's (alias → branch). */
  heads?: (s: WorktreeSession) => Record<string, string>;
  /** Each repo's branch tip (alias → commit): of `heads[alias]`, else the session's branch. */
  tips?: (s: WorktreeSession, heads: Record<string, string>) => Promise<Record<string, string>>;
  /** A kept worktree: clear its git-ignored build output. */
  clearBuildFolders?: (s: WorktreeSession) => Promise<{ folders: number; bytes: number }>;
  /** A removed worktree: merged local branches — the session's and the one checked out: merged into the main branch,
   *  or merged through a PR whose head is the branch's tip (kept under a ref first, `stamp` names it). */
  tidy?: (s: WorktreeSession, heads: Record<string, string>, stamp: number) => Promise<TidyResult>;
  /** A few sentences on what was done (background; null: none). */
  summarize?: (rec: ArchiveRecord) => Promise<string | null>;
  archiveRoot?: string;
  now?: () => number;
}

export interface ArchiveOutcome {
  ok: boolean;
  worktreeRemoved: boolean;
  keptBecause: string | null;
  transcripts: number;
  message: string;
  /** Not archived: these were waiting (archive with force to go ahead). */
  blocked?: string[];
  /** What waited in it and was kept with it ("2 reply drafts, 1 note for its Claude"). */
  kept?: string;
  /** The local branches it deleted and why ("feat/x in api (merged via PR #12)"). */
  branches?: string;
  /** An archive script that failed, ran past its limit or couldn't run (archived anyway). */
  warnings?: string[];
}

/** Most prompts kept in the summary: the first ones (what it was about) and the latest. */
const SUMMARY_PROMPTS = 40;

export const archiveRoot = (): string => path.join(getConfigDir(), 'archive');
export const archiveDirFor = (id: string, root = archiveRoot()): string => path.join(root, id);

/** Told after each archive that went through (dirigent web: stacked sessions move onto main). */
const afterArchive = new Set<(s: WorktreeSession) => void | Promise<unknown>>();

/** Listen for archives (every path: the button, Ship, the PR watch, cleanup); returns the unsubscribe. A listener may be async: its failure is logged, never the archive's. */
export function onArchived(listener: (s: WorktreeSession) => void | Promise<unknown>): () => void {
  afterArchive.add(listener);
  return () => afterArchive.delete(listener);
}

/**
 * `merged`: the session's PR merged (the PR watch, Ship). That decides it:
 * reply drafts, undelivered notes and a question for you don't hold it up —
 * they stay with the session and are listed in the record — and only a
 * Claude in the middle of a turn does (the caller tries again later).
 */
export interface ArchiveOptions {
  /** Who asked: kept in the record, and shown with the archived session. */
  by?: ArchivedBy;
  force?: boolean;
  merged?: boolean;
  /** No one asked (the PR watch, a merged PR): nothing running from the worktree is stopped — it keeps it. */
  unattended?: boolean;
}

export async function archiveSession(s: WorktreeSession, deps: ArchiveDeps, opts: ArchiveOptions = {}): Promise<ArchiveOutcome> {
  // Nothing starts its Claude again while this runs (archiving.ts).
  const out = await whileArchiving(sessionIdFor(s), () => archiveSteps(s, deps, opts));
  if (out.ok)
    for (const l of afterArchive) {
      // Sync throws and async rejections alike: a listener's trouble isn't the archive's.
      void Promise.resolve()
        .then(() => l(s))
        .catch((err) => logSwallowed('after archiving', err));
    }
  return out;
}

async function archiveSteps(s: WorktreeSession, deps: ArchiveDeps, opts: ArchiveOptions): Promise<ArchiveOutcome> {
  const id = sessionIdFor(s);
  const root = deps.archiveRoot ?? archiveRoot();
  const dir = archiveDirFor(id, root);
  const now = deps.now ?? Date.now;

  // 0. Work still waiting in it would vanish from view with it.
  const waiting = opts.force
    ? []
    : opts.merged
      ? deps.working?.(id)
        ? ['its Claude is in the middle of a turn']
        : []
      : (deps.waiting?.(id) ?? []);
  if (waiting.length) {
    return {
      ok: false,
      worktreeRemoved: false,
      keptBecause: null,
      transcripts: 0,
      blocked: waiting,
      message: `Not archived: ${waiting.join('; ')}.`,
    };
  }

  await deps.stopClaude(id);
  // A setup script still running in it stops first, and the agent start that waited on it is dropped: awaited until its
  // tree is gone (bounded), so no archive script or removal runs beside it.
  try {
    await deps.cancelSetup?.(id);
  } catch (err) {
    logSwallowed('cancelling its setup script', err);
  }
  try {
    deps.stopDev?.(id);
  } catch {
    /* not running */
  }
  // Which branch each repo is on: Claude may have switched from the session's.
  let heads: Record<string, string> = {};
  try {
    heads = deps.heads?.(s) ?? {};
  } catch {
    /* unreadable: the session's branch, as before */
  }
  const tips = (await deps.tips?.(s, heads).catch(() => ({}))) ?? {};

  // 2. The conversation. Copied before anything is removed; a copy that fails
  //    stops the archive (nothing removed, nothing marked).
  const copied: ArchiveRecord['transcripts'] = [];
  // Read as its agent writes them (none when work can't read that agent's conversations).
  const toEntries = agentOf(s).conversation?.entries ?? (() => []);
  const entries: ConversationEntry[][] = [];
  try {
    fs.mkdirSync(path.join(dir, 'transcripts'), { recursive: true });
    for (const file of deps.transcripts(s)) {
      const name = path.basename(file);
      fs.copyFileSync(file, path.join(dir, 'transcripts', name));
      copied.push({ file: name, projectDir: path.basename(path.dirname(file)) });
      entries.push(toEntries(readJsonlTail(file, 64 * 1024 * 1024)));
    }
  } catch (err) {
    return {
      ok: false,
      worktreeRemoved: false,
      keptBecause: null,
      transcripts: copied.length,
      message: `Not archived: could not copy its conversation (${(err as Error).message}).`,
    };
  }

  // 3. Uncommitted work is saved (a snapshot commit + a patch), so it
  //    doesn't keep the worktree: Restore puts it back. A save that fails
  //    keeps the worktree, as before.
  const saving = deps.saveUncommitted
    ? await deps.saveUncommitted(s, dir, now()).catch((err: Error) => ({ saved: {}, error: err.message }))
    : { saved: {}, error: null };
  let saved: Record<string, SavedUncommitted> = saving.error ? {} : saving.saved;
  if (saving.error) await deps.dropSaved?.(s, saving.saved, dir).catch(() => {});

  // 4. The folder goes only if nothing would be lost.
  const verdict = await deps.removable(s, { uncommittedSaved: !saving.error });
  let worktreeRemoved = false;
  let keptBecause: string | null = null;
  let leftovers: string[] = [];
  let ignored: Record<string, SavedIgnored> = {};
  const ignoredDir = path.join(dir, 'ignored');
  let stopped: string[] = [];
  const warnings: string[] = [];
  // Unasked (the PR watch): what runs from the folder is yours — it keeps the worktree rather than stop it, and
  // stops nothing (not even what started after this look). Processes it can't read keep it too: no guess.
  const runningThere =
    verdict.ok && opts.unattended
      ? ((await deps.runningFrom?.(s).catch(() => ["(couldn't tell: the process list didn't answer)"])) ?? [])
      : [];
  if (verdict.ok && runningThere.length === 0) {
    // Its repos' archive scripts, in the folder that is about to go (never a kept one), each bounded by its limit
    // (repo-scripts.ts) — unattended too. One that fails is a warning, never the archive's failure. First, so what
    // a script leaves running is stopped with the rest below.
    const script = deps.runArchiveScript
      ? await deps
          .runArchiveScript(s)
          .catch((err: Error) => ({ ran: false, warnings: [`The archive script could not run: ${err.message}`] }))
      : { ran: false, warnings: [] };
    warnings.push(...script.warnings);
    // Only for a folder that goes (never a repo's own checkout, never a kept worktree: what runs there is
    // yours), and only when you asked: what still runs from it holds its files, and git would remove it only in part.
    if (!opts.unattended) stopped = (await deps.stopRunningFrom?.(s).catch(() => [])) ?? [];
    // Local settings and the editor's state go with the folder: kept, so Restore brings them back.
    fs.rmSync(ignoredDir, { recursive: true, force: true });
    ignored = deps.saveIgnored ? await deps.saveIgnored(s, dir).catch(() => ({})) : {};
    worktreeRemoved = await deps.removeWorktree(s);
    // git deletes the files first and stops at one in use (Visual Studio's): the folder
    // that's left is no worktree any more. That's removed — and its save is the copy.
    leftovers = worktreeRemoved ? [] : (deps.halfRemoved?.(s) ?? []);
    // Removed only when every folder is gone or half-removed: a repo of a group whose
    // removal failed outright is still a worktree, and the session keeps it.
    if (leftovers.length && s.paths.every((p) => leftovers.includes(p) || !fs.existsSync(p))) worktreeRemoved = true;
    else if (!worktreeRemoved)
      keptBecause = leftovers.length
        ? `git removed ${leftovers.join(', ')} only in part (a file in use) and kept the rest`
        : 'git refused to remove the worktree';
    if (!worktreeRemoved && script.ran) warnings.push(keptAfterArchiveScript(keptBecause ?? 'git refused to remove the worktree'));
  } else {
    keptBecause = runningThere.length
      ? `still running from it: ${runningThere.join(', ')}`
      : saving.error && !verdict.reason.includes(saving.error)
        ? `${verdict.reason} (${saving.error})`
        : verdict.reason;
  }
  // Kept: the changes are still in it, so the saves aren't needed.
  // (Not when part of it is gone: the saves are the only copy of that.)
  if (!worktreeRemoved && !leftovers.length && Object.keys(saved).length) {
    await deps.dropSaved?.(s, saved, dir).catch(() => {});
    saved = {};
  }
  if (!worktreeRemoved && !leftovers.length && Object.keys(ignored).length) {
    fs.rmSync(ignoredDir, { recursive: true, force: true });
    ignored = {};
  }
  // What waits in it (kept with the session in state.db), listed in the record.
  const kept = deps.kept?.(id);
  // Work an earlier Restore couldn't put back stays known (its ref and patch are still there).
  const earlier = readArchive(id, root);
  const unrestored = [...(earlier?.unrestored ?? []), ...Object.values(earlier?.uncommitted ?? {}).filter((u) => !u.restoredAt)];
  let tidied: TidyResult = { deleted: [], branches: [] };
  let buildFolders: ArchiveRecord['buildFolders'];
  if (worktreeRemoved) tidied = (await deps.tidy?.(s, heads, now()).catch(() => null)) ?? tidied;
  // Not under what still runs from it (a dev server's node_modules): kept so as to leave it alone.
  else if (keptBecause !== "it is the repo's own checkout" && runningThere.length === 0 && deps.clearBuildFolders) {
    buildFolders = await deps.clearBuildFolders(s).catch(() => undefined);
  }
  const branchesDeleted = tidied.deleted;

  const all = promptsSince(entries, 0);
  const prompts = all.length > SUMMARY_PROMPTS ? [...all.slice(0, SUMMARY_PROMPTS / 2), ...all.slice(-SUMMARY_PROMPTS / 2)] : all;
  const record: ArchiveRecord = {
    sessionId: id,
    target: s.target,
    branch: s.branch,
    isGroup: s.isGroup,
    paths: s.paths,
    archivedAt: new Date(now()).toISOString(),
    ...(opts.by ? { archivedBy: opts.by } : {}),
    worktreeRemoved,
    keptBecause,
    ...(leftovers.length ? { leftovers } : {}),
    transcripts: copied,
    summary: {
      prompts,
      promptCount: all.length,
      lastSummary: deps.lastSummary?.(id) ?? null,
      prs: deps.prs?.(id) ?? [],
      issueKey: s.issueKey ?? null,
    },
    ...(Object.keys(tips).length ? { tips } : {}),
    ...(Object.keys(heads).length ? { heads } : {}),
    ...(branchesDeleted.length ? { branchesDeleted } : {}),
    ...(tidied.branches.length ? { deletedBranches: tidied.branches } : {}),
    ...(buildFolders && buildFolders.folders ? { buildFolders } : {}),
    ...(Object.keys(saved).length ? { uncommitted: saved } : {}),
    ...(Object.keys(ignored).length ? { ignored } : {}),
    ...(unrestored.length ? { unrestored } : {}),
    ...(keptAny(kept) ? { kept } : {}),
  };
  fs.writeFileSync(path.join(dir, 'archive.json'), JSON.stringify(record, null, 2));

  await deps.setArchived(s);
  // A snooze doesn't outlive the archive: Restore brings it back as it is now.
  try {
    clearSnooze(id);
  } catch {
    /* best effort */
  }
  if (deps.summarize) void writeArchiveSummary(id, deps.summarize, root).catch(() => {});
  const branches = deletedList(tidied.branches);
  return {
    ok: true,
    worktreeRemoved,
    keptBecause,
    transcripts: copied.length,
    message:
      (worktreeRemoved
        ? `Archived; worktree removed, conversation kept${savedFiles(saved) ? `, ${savedFiles(saved)} uncommitted file${savedFiles(saved) === 1 ? '' : 's'} saved for Restore` : ''}${leftovers.length ? `; git stopped at a file in use, so part of the folder is left (${leftovers.join(', ')}): close what holds it and delete it, or Restore puts it back` : ''}`
        : `Archived; worktree kept (${keptBecause})`) +
      (keptList(kept) ? `; kept for Restore: ${keptList(kept)}` : '') +
      (stopped.length ? `; stopped what still ran from it: ${stopped.join(', ')}` : '') +
      (branches ? `; deleted the local branch${tidied.branches.length === 1 ? '' : 'es'} ${branches}` : ''),
    ...(keptList(kept) ? { kept: keptList(kept) } : {}),
    ...(branches ? { branches } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/** The warning when an archive script ran and git then kept the worktree anyway. */
export function keptAfterArchiveScript(reason: string): string {
  return `Its archive script already ran, but the worktree was kept (${reason})`;
}

const savedFiles = (saved: Record<string, SavedUncommitted>): number => Object.values(saved).reduce((n, u) => n + u.files, 0);
const keptAny = (k: ArchiveKept | undefined): k is ArchiveKept => !!k && (k.replyDrafts.length > 0 || k.notes.length > 0 || !!k.askingYou);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** "2 reply drafts, 1 note for its Claude, its question to you" (empty: nothing kept). */
export function keptList(k: ArchiveKept | undefined): string {
  if (!keptAny(k)) return '';
  return [
    ...(k.replyDrafts.length ? [plural(k.replyDrafts.length, 'reply draft', 'reply drafts')] : []),
    ...(k.notes.length ? [plural(k.notes.length, 'note for its Claude', 'notes for its Claude')] : []),
    ...(k.askingYou ? ['its question to you'] : []),
  ].join(', ');
}

/** "feat/x in api (merged via PR #12), feat/y in web (merged into the main branch)" (empty: none). */
export function deletedList(branches: readonly DeletedBranch[]): string {
  return branches
    .map((b) => `${b.branch} in ${b.repo} (${b.pr ? `merged via PR #${b.pr.number}` : 'merged into the main branch'})`)
    .join(', ');
}

/** Ask for the written summary and store it in the record (background, after archiving). */
export async function writeArchiveSummary(
  id: string,
  summarize: (rec: ArchiveRecord) => Promise<string | null>,
  root = archiveRoot(),
): Promise<string | null> {
  const rec = readArchive(id, root);
  if (!rec || rec.summary.written) return rec?.summary.written ?? null;
  const text = (await summarize(rec))?.trim() || null;
  if (!text) return null;
  const now = readArchive(id, root); // re-read: it may have changed meanwhile
  if (!now) return null;
  now.summary.written = text;
  writeArchiveRecord(now, root);
  return text;
}

export function writeArchiveRecord(rec: ArchiveRecord, root = archiveRoot()): void {
  const file = path.join(archiveDirFor(rec.sessionId, root), 'archive.json');
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
  fs.renameSync(tmp, file);
}

/** An archived transcript's text, compressed or not (null: gone). */
export function readArchivedTranscript(id: string, file: string, root = archiveRoot()): string | null {
  const plain = path.join(archiveDirFor(id, root), 'transcripts', file);
  try {
    return fs.readFileSync(plain, 'utf8');
  } catch {
    /* compressed, or gone */
  }
  try {
    return zlib.gunzipSync(fs.readFileSync(`${plain}.gz`)).toString('utf8');
  } catch {
    return null;
  }
}

/** The archive record, or null (never archived with a copy, or unreadable). */
export function readArchive(id: string, root = archiveRoot()): ArchiveRecord | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(archiveDirFor(id, root), 'archive.json'), 'utf8'));
    return isArchiveRecord(raw) ? withValidSaves(raw) : null;
  } catch {
    return null;
  }
}

function isSavedIgnored(v: unknown): v is SavedIgnored {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return typeof o.files === 'number' && typeof o.bytes === 'number' && typeof o.skipped === 'number';
}

function isDeletedBranch(v: unknown): v is DeletedBranch {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  const pr = o.pr as Record<string, unknown> | undefined;
  return (
    typeof o.repo === 'string' &&
    typeof o.branch === 'string' &&
    typeof o.tip === 'string' &&
    (o.ref === undefined || (typeof o.ref === 'string' && o.ref.startsWith('refs/work/archive/'))) &&
    (pr === undefined || (!!pr && typeof pr === 'object' && typeof pr.number === 'number' && typeof pr.url === 'string'))
  );
}

/** Saved work comes back only in its known shape (stored JSON); anything else is dropped from the record read. */
function withValidSaves(r: ArchiveRecord): ArchiveRecord {
  const out = { ...r };
  if (r.uncommitted !== undefined) {
    const valid =
      typeof r.uncommitted === 'object' && r.uncommitted ? Object.entries(r.uncommitted).filter(([, v]) => isSavedUncommitted(v)) : [];
    if (valid.length) out.uncommitted = Object.fromEntries(valid);
    else delete out.uncommitted;
  }
  if (r.unrestored !== undefined) {
    const valid = Array.isArray(r.unrestored) ? r.unrestored.filter(isSavedUncommitted) : [];
    if (valid.length) out.unrestored = valid;
    else delete out.unrestored;
  }
  if (r.deletedBranches !== undefined) {
    const valid = Array.isArray(r.deletedBranches) ? r.deletedBranches.filter(isDeletedBranch) : [];
    if (valid.length) out.deletedBranches = valid;
    else delete out.deletedBranches;
  }
  if (r.ignored !== undefined) {
    const valid = typeof r.ignored === 'object' && r.ignored ? Object.entries(r.ignored).filter(([, v]) => isSavedIgnored(v)) : [];
    if (valid.length) out.ignored = Object.fromEntries(valid);
    else delete out.ignored;
  }
  return out;
}

function isArchiveRecord(x: unknown): x is ArchiveRecord {
  const r = x as ArchiveRecord | null;
  return (
    !!r &&
    typeof r === 'object' &&
    typeof r.sessionId === 'string' &&
    typeof r.worktreeRemoved === 'boolean' &&
    Array.isArray(r.transcripts) &&
    !!r.summary &&
    Array.isArray(r.summary.prompts)
  );
}

/** How far back the newest restored transcript is dated: past the Terminal tab's 5 minutes of "written just now". */
export const RESTORED_AGE_MS = 10 * 60_000;

/**
 * When a conversation file's last entry was written, as its agent reads it (`conversation.entries` over its
 * tail), or 0 — no time in it (an empty file, a summary only).
 */
export function lastEntryTime(file: string, entries: (lines: readonly unknown[]) => ConversationEntry[]): number {
  // 64 KB back almost always has a time; up to 4 MB when it doesn't (a last line can be a big tool result).
  for (const bytes of [64 * 1024, 4 * 1024 * 1024]) {
    let t = 0;
    for (const e of entries(readJsonlTail(file, bytes))) {
      const at = Date.parse(e.at);
      if (Number.isFinite(at) && at > t) t = at;
    }
    if (t || fileSize(file) <= bytes) return t;
  }
  return 0;
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * Put an archived conversation back where Claude looks for it (the project
 * folder of the session's worktree), so `--continue` picks it up. Files that
 * are already there are left alone. Returns how many were restored.
 *
 * Then every conversation in that folder — restored, and kept by Claude Code (it deletes the old ones first) —
 * is dated in the order it was written (by its last entry; one with no time first), a second apart, the newest
 * a few minutes back: --continue and every "its newest conversation" reader take the newest, whichever were kept;
 * none reads as written just now (the Terminal tab's "running in another terminal"); none lands near Claude
 * Code's 30 days (cleanupPeriodDays), which would delete it.
 */
export function restoreArchivedTranscripts(
  s: WorktreeSession,
  root = archiveRoot(),
  /** Where its agent looks for them (agents/: `conversation.restoreDir`; none: it starts fresh, the archive keeps them). */
  restoreDir: (s: WorktreeSession) => string | null = (x) => agentOf(x).conversation?.restoreDir?.(x) ?? null,
): number {
  const id = sessionIdFor(s);
  const rec = readArchive(id, root);
  if (!rec) return 0;
  const dest = restoreDir(s);
  if (!dest) return 0;
  const written = new Set<string>();
  for (const t of rec.transcripts) {
    const to = path.join(dest, t.file);
    if (fs.existsSync(to)) continue;
    const text = readArchivedTranscript(id, t.file, root);
    if (text === null) continue;
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(to, text);
    written.add(to);
  }
  if (written.size === 0) return 0;
  // Only this session's own conversations (the archive's list): another conversation in the same folder — you
  // ran Claude there yourself — keeps its date.
  const entries = agentOf(s).conversation?.entries ?? (() => []);
  const files: Array<{ file: string; last: number }> = [];
  for (const t of rec.transcripts) {
    const file = path.join(dest, t.file);
    try {
      // Its last entry's time; with none readable (none at all, or a last line past the tail read), its own
      // date — but not for one just written, whose date is now: that one goes first, never the one resumed.
      files.push({ file, last: lastEntryTime(file, entries) || (written.has(file) ? 0 : fs.statSync(file).mtimeMs) });
    } catch {
      /* gone: nothing to date */
    }
  }
  files.sort((a, b) => a.last - b.last);
  const newest = Date.now() - RESTORED_AGE_MS;
  for (const [i, { file }] of files.entries()) {
    const at = new Date(newest - (files.length - 1 - i) * 1000);
    try {
      fs.utimesSync(file, at, at);
    } catch {
      /* dated as it is */
    }
  }
  return written.size;
}
