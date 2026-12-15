import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getConfigDir } from './config.js';
import { importLegacyState } from './db-import.js';

/**
 * The session-state database, ~/.work/state.db (SQLite, WAL).
 *
 * Every `dirigent` process shares it — the CLI, one `dirigent hook` process per
 * Claude event, dirigent web, the PTY host — so it replaces the per-file lock +
 * atomic-rewrite dance that each JSON state file needed (§5.2). Writers
 * that must see-then-change use `tx()` (BEGIN IMMEDIATE: one writer at a
 * time across processes, others wait up to `timeout`).
 *
 * Rows hold each record as JSON (`data`) beside the columns we look things
 * up by — the shapes the code already uses, with transactions, per-row
 * writes and one place to delete a session (`purgeSessionRows`).
 *
 * This is the only module that imports the SQLite engine (architecture
 * test), so swapping it (e.g. to node:sqlite) is one file.
 *
 * Connection lifetime: long-lived processes keep one connection (cheap
 * queries, ~0.2 ms). With WORK_DB_EPHEMERAL=1 (tests) each outermost call
 * opens and closes it, so a test's temp HOME can be deleted on Windows.
 */

export type Db = Database.Database;

/** 1: the first schema (and the JSON import). 2: pr_replies. */
export const SCHEMA_VERSION = 17;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  branch TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (target, branch)
);

CREATE TABLE IF NOT EXISTS session_status (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS comments (
  store TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (store, id)
);

CREATE TABLE IF NOT EXISTS comment_deliveries (
  session_id TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  PRIMARY KEY (session_id, comment_id)
);

CREATE TABLE IF NOT EXISTS pty_sessions (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS pr_watch_seen (
  session_id TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (session_id, key)
);

CREATE TABLE IF NOT EXISTS dev_runs (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Review threads handed to a session's Claude, and the reply it drafted
-- for you to post (pr-replies.ts).
CREATE TABLE IF NOT EXISTS pr_replies (
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (session_id, thread_id)
);

CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY, data TEXT NOT NULL);

-- What the Jira watch did with each issue assigned to you (jira-watch.ts). (v4)
CREATE TABLE IF NOT EXISTS jira_watch (issue_key TEXT PRIMARY KEY, data TEXT NOT NULL);

-- A session snoozed out of the Inbox for a while or until it changes (snooze.ts). (v5)
CREATE TABLE IF NOT EXISTS session_snooze (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Where a session sits in the rail: pinned, or under one of your sections (rail-layout.ts). (v6)
CREATE TABLE IF NOT EXISTS rail_place (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Your notes on a session (session-notes.ts), what it waits on (session-blocks.ts),
-- and the Jira worklogs written for its days of work (jira-worklog.ts). (v7)
CREATE TABLE IF NOT EXISTS session_notes (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_blocks (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS worklogs (session_id TEXT NOT NULL, day TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (session_id, day));

-- How far you have looked at a session's diff: the Diff tab's "Since you last looked" (diff-seen.ts). (v8)
CREATE TABLE IF NOT EXISTS diff_seen (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- The Time tab: each workday's evidence, suggested hours and your edits (core/time/time-store.ts). (v9)
CREATE TABLE IF NOT EXISTS time_days (day TEXT PRIMARY KEY, data TEXT NOT NULL);

-- The PR watch's last check of each session, so a restart shows its PRs at once (pr-watch-store.ts). (v10)
CREATE TABLE IF NOT EXISTS pr_watch_state (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Prepared PR reviews, one per PR (repo alias + number), redone when its head moves (core/review/review-store.ts). (v11)
CREATE TABLE IF NOT EXISTS pr_reviews (key TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Every branch a session's repos have been on (core/sessions/session-branches.ts). (v12)
CREATE TABLE IF NOT EXISTS session_branches (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Every pull request a session made or worked on, from its agent's conversation and its branches (core/pr/session-prs.ts). (v13)
CREATE TABLE IF NOT EXISTS session_prs (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- A session's own review, the last one prepared, with the notes sent and dismissed (core/review/local-review-store.ts). (v14)
CREATE TABLE IF NOT EXISTS session_reviews (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- A session started by another (dirigent child spawn): child → its coordinator; and the coordinators' grant (work
-- coordinate --on). core/sessions/session-children.ts. (v15)
CREATE TABLE IF NOT EXISTS session_parents (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_coordinators (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- A session's plan: its revisions, the threads on them, your answers, approval and its own plan mode
-- (core/plan/plan-store.ts). (v16)
CREATE TABLE IF NOT EXISTS session_plans (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);
-- A session's last setup-script run: running / done / failed, the script's pid, each repo's exit, and the agent
-- start that waits on it (core/worktree/repo-scripts.ts). (v17)
CREATE TABLE IF NOT EXISTS script_runs (session_id TEXT PRIMARY KEY, data TEXT NOT NULL);

-- Change counters, so a long-lived reader (dirigent web's sidebar) can notice
-- another process's writes by polling one row instead of watching files.
INSERT OR IGNORE INTO meta (key, value) VALUES ('rev:sessions', '0'), ('rev:tasks', '0');
CREATE TRIGGER IF NOT EXISTS sessions_rev_i AFTER INSERT ON sessions BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS sessions_rev_u AFTER UPDATE ON sessions BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS sessions_rev_d AFTER DELETE ON sessions BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS tasks_rev_i AFTER INSERT ON tasks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:tasks'; END;
CREATE TRIGGER IF NOT EXISTS tasks_rev_u AFTER UPDATE ON tasks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:tasks'; END;
CREATE TRIGGER IF NOT EXISTS tasks_rev_d AFTER DELETE ON tasks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:tasks'; END;
-- A status a hook recorded counts as a sessions change too: dirigent web's poll
-- sees it within a second even when the hook's nudge (POST) never arrived
-- (dirigent web busy, restarting, or started after the hook ran). (v3)
CREATE TRIGGER IF NOT EXISTS status_rev_i AFTER INSERT ON session_status BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS status_rev_u AFTER UPDATE ON session_status BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
-- What the CLI changes (dirigent snooze / pin / section / note / block) reaches an
-- open dashboard the same way: snoozes, notes and blocks are on the sessions
-- list; the rail's pins and sections have a counter of their own. (v7)
INSERT OR IGNORE INTO meta (key, value) VALUES ('rev:rail', '0');
CREATE TRIGGER IF NOT EXISTS snooze_rev_i AFTER INSERT ON session_snooze BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS snooze_rev_u AFTER UPDATE ON session_snooze BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS snooze_rev_d AFTER DELETE ON session_snooze BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS notes_rev_i AFTER INSERT ON session_notes BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS notes_rev_u AFTER UPDATE ON session_notes BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS notes_rev_d AFTER DELETE ON session_notes BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS blocks_rev_i AFTER INSERT ON session_blocks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS blocks_rev_u AFTER UPDATE ON session_blocks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS blocks_rev_d AFTER DELETE ON session_blocks BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS rail_rev_i AFTER INSERT ON rail_place BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:rail'; END;
CREATE TRIGGER IF NOT EXISTS rail_rev_u AFTER UPDATE ON rail_place BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:rail'; END;
CREATE TRIGGER IF NOT EXISTS rail_rev_d AFTER DELETE ON rail_place BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:rail'; END;
CREATE TRIGGER IF NOT EXISTS rail_sections_rev_i AFTER INSERT ON meta WHEN NEW.key = 'ui:rail-sections' BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:rail'; END;
-- A branch new to a session shows in its row (the header's Branches line). (v12)
CREATE TRIGGER IF NOT EXISTS branches_rev_i AFTER INSERT ON session_branches BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS branches_rev_u AFTER UPDATE ON session_branches BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
-- A child started, a grant given or taken back: the sessions list shows both. (v15)
CREATE TRIGGER IF NOT EXISTS parents_rev_i AFTER INSERT ON session_parents BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS parents_rev_d AFTER DELETE ON session_parents BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS coordinators_rev_i AFTER INSERT ON session_coordinators BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS coordinators_rev_d AFTER DELETE ON session_coordinators BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
-- A plan submitted (by the CLI, with no dirigent web running), approved or sent back: its status is on the session's row. (v16)
CREATE TRIGGER IF NOT EXISTS plans_rev_i AFTER INSERT ON session_plans BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS plans_rev_u AFTER UPDATE ON session_plans BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS plans_rev_d AFTER DELETE ON session_plans BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:sessions'; END;
CREATE TRIGGER IF NOT EXISTS rail_sections_rev_u AFTER UPDATE ON meta WHEN NEW.key = 'ui:rail-sections' BEGIN UPDATE meta SET value = value + 1 WHERE key = 'rev:rail'; END;
`;

export function dbPath(): string {
  return path.join(getConfigDir(), 'state.db');
}

const isBusy = (err: unknown) => /SQLITE_BUSY|database is locked/i.test(String((err as { code?: string }).code ?? err));

/** Retry `fn` while the database is busy. The busy timeout covers normal
 *  reads and writes, but not every step: switching a brand-new file to WAL
 *  while another process is doing the same fails at once with "database is
 *  locked". Seen with four processes starting together. */
function retryBusy<T>(fn: () => T, deadlineMs = 15_000): T {
  const until = Date.now() + deadlineMs;
  for (let wait = 10; ; wait = Math.min(wait * 2, 250)) {
    try {
      return fn();
    } catch (err) {
      if (!isBusy(err) || Date.now() > until) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/** Most the write-ahead log (`state.db-wal`) keeps between checkpoints. */
export const WAL_SIZE_LIMIT = 4 * 1024 * 1024;

function open(file: string): Db {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new Database(file, { timeout: 10_000 });
  try {
    retryBusy(() => d.pragma('journal_mode = WAL'));
    d.pragma('synchronous = NORMAL');
    // SQLite folds the WAL back into the database at ~4 MB but never shrinks
    // the file; this truncates it to at most 4 MB after each checkpoint.
    d.pragma(`journal_size_limit = ${WAL_SIZE_LIMIT}`);
    retryBusy(() => migrate(d, path.dirname(file)));
  } catch (err) {
    d.close();
    throw err;
  }
  return d;
}

/** Create the schema and, the first time, import the old JSON files — in
 *  one IMMEDIATE transaction, so two processes starting together can't
 *  both import. */
function migrate(d: Db, configDir: string): void {
  if ((d.pragma('user_version', { simple: true }) as number) >= SCHEMA_VERSION) return;
  let imported: string[] = [];
  d.transaction(() => {
    // Re-check under the write lock: another process may have just done it.
    const from = d.pragma('user_version', { simple: true }) as number;
    if (from >= SCHEMA_VERSION) return;
    d.exec(SCHEMA); // every statement is IF NOT EXISTS: a later version only adds its tables
    if (from < 1) {
      imported = importLegacyState(d, configDir);
      d.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('migrated_at', ?)").run(new Date().toISOString());
    }
    d.pragma(`user_version = ${SCHEMA_VERSION}`);
  }).immediate();
  // Keep the old files (renamed), so a downgrade can go back to them.
  for (const f of imported) {
    try {
      fs.renameSync(f, `${f}.migrated`);
    } catch {
      /* in use or gone — it is already imported, and never read again */
    }
  }
}

const ephemeral = () => process.env.WORK_DB_EPHEMERAL === '1';

let conn: { file: string; db: Db } | null = null;
let depth = 0;

/**
 * Would this build migrate state.db (its schema newer than the database's)?
 * Read without opening it the usual way, which migrates. For the dev server
 * (`dirigent web --dev`): it runs a checkout's build on the real database next
 * to the installed Dirigent, and must not move the database past what that one
 * reads. No database yet counts as one to make (`from: 0`): the installed
 * work makes it, importing what it finds — not a checkout. Null when there's
 * nothing to move. A database busy past the wait throws, with the reason.
 */
export function pendingMigration(file: string = dbPath()): { from: number; to: number } | null {
  if (!fs.existsSync(file)) return { from: 0, to: SCHEMA_VERSION };
  const from = retryBusy(() => {
    const d = new Database(file, { readonly: true, fileMustExist: true });
    try {
      return d.pragma('user_version', { simple: true }) as number;
    } finally {
      d.close();
    }
  });
  return from < SCHEMA_VERSION ? { from, to: SCHEMA_VERSION } : null;
}

/** Run `fn` with the database. */
export function withDb<T>(fn: (d: Db) => T): T {
  const file = dbPath();
  if (!conn || conn.file !== file) {
    if (conn && depth === 0) conn.db.close();
    conn = { file, db: open(file) };
  }
  const current = conn;
  depth++;
  try {
    return fn(current.db);
  } finally {
    depth--;
    if (depth === 0 && ephemeral() && conn === current) {
      current.db.close();
      conn = null;
    }
  }
}

/** A write transaction: BEGIN IMMEDIATE, so a read-then-write can't race
 *  another process. Nested calls become savepoints. */
export function tx<T>(fn: (d: Db) => T): T {
  return withDb((d) => (d.inTransaction ? d.transaction(() => fn(d))() : d.transaction(() => fn(d)).immediate()));
}

/** A consistent copy of the whole database in one file (moving to another
 *  computer): `VACUUM INTO`, safe while other processes write. */
export function snapshotDb(dest: string): void {
  withDb((d) => d.prepare('VACUUM INTO ?').run(dest));
}

/** Put a snapshot in place of the database. Only while no other work
 *  process has it open (the caller checks): their connections would keep
 *  the old file. */
export function replaceDb(snapshot: string): void {
  closeDb();
  const file = dbPath();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(snapshot, file);
}

/** Close the cached connection (process shutdown, tests). */
export function closeDb(): void {
  if (conn && depth === 0) {
    conn.db.close();
    conn = null;
  }
}

/** Change counter for `sessions` or `tasks` — bumps on every write by any
 *  process. */
export function revision(table: 'sessions' | 'tasks' | 'rail'): number {
  return withDb((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(`rev:${table}`) as { value: string } | undefined;
    return row ? Number(row.value) : 0;
  });
}

/** Every row a session owns, outside `sessions` itself. */
export function purgeSessionRows(d: Db, sessionId: string): void {
  for (const table of [
    'session_status',
    'comment_deliveries',
    'pty_sessions',
    'pr_watch_seen',
    'dev_runs',
    'pr_replies',
    'session_snooze',
    'rail_place',
    'session_notes',
    'session_blocks',
    'worklogs',
    'diff_seen',
    'pr_watch_state',
    'session_branches',
    'session_prs',
    'session_reviews',
    'session_parents',
    'session_coordinators',
    'session_plans',
    'script_runs',
  ]) {
    d.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
  }
  d.prepare('DELETE FROM comments WHERE store = ?').run(sessionId);
  // Its children are nobody's now: a later session on the same repo and branch (the same id) must not inherit them.
  d.prepare("DELETE FROM session_parents WHERE json_extract(data, '$.parentId') = ?").run(sessionId);
}

/** JSON.parse that returns `unknown` (and null on bad JSON): stored rows
 *  are only trusted after the caller checks their shape. */
export const json = {
  parse(text: string): unknown {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  },
};
