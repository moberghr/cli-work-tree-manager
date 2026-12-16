import { logSwallowed } from '../platform/best-effort.js';
import { json, tx, withDb } from '../platform/db.js';
import { emptyRecord, isEmptyRecord, isPlanRecord, type PlanChange } from './plan-state.js';
import type { PlanRecord } from './plan-types.js';

/**
 * A session's plan record — its revisions, the threads on them, the answers, approval, the critic and the session's
 * own mode — one row per session in state.db `session_plans` (schema v16, gone with the session: purgeSessionRows).
 * Written by `dirigent plan submit` (no dirigent web needed), dirigent web's routes and the critic; read by the edit-gate hook.
 * The transitions themselves are pure (`plan-state.ts`); this only reads and writes the row.
 *
 * A row that is there but isn't a record this work can read (corrupt, or written by a newer work) is not "no plan":
 * reading it throws `UnreadablePlanError`, and nothing is ever written over it — starting from an empty record would
 * replace its revisions, threads and answers.
 */

type Row = { data: string };

/** What every front-end says of a plan record this work can't read. */
export const UNREADABLE_PLAN = 'This plan record cannot be read by this version of Dirigent (written by a newer one?).';

/** The session's plan row is there but isn't a plan record this work can read (§5.5): never treated as none. */
export class UnreadablePlanError extends Error {
  constructor(readonly sessionId: string) {
    super(UNREADABLE_PLAN);
    this.name = 'UnreadablePlanError';
  }
}

/** The read paths that met an unreadable row, by session: each logs it once per process, not on every read. */
const logged = new Set<string>();

function unreadable(where: string, sessionId: string): UnreadablePlanError {
  const err = new UnreadablePlanError(sessionId);
  const key = `${where}\0${sessionId}`;
  if (!logged.has(key)) {
    logged.add(key);
    logSwallowed(`${where}: the plan record of session ${sessionId}`, err);
  }
  return err;
}

function parseRow(data: string): PlanRecord | null {
  const v = json.parse(data);
  return isPlanRecord(v) ? v : null;
}

/** The session's plan record; null when it has none. Throws `UnreadablePlanError` for a row it can't read. */
export function readPlan(sessionId: string): PlanRecord | null {
  const row = withDb((d) => d.prepare('SELECT data FROM session_plans WHERE session_id = ?').get(sessionId) as Row | undefined);
  if (!row) return null;
  const record = parseRow(row.data);
  if (!record) throw unreadable('readPlan', sessionId);
  return record;
}

/**
 * Read the record, change it with `fn` and write it back, in ONE transaction (§0.2): the CLI, the hook and dirigent web
 * write it from different processes. A session with no record starts from `emptyRecord()`; a row this work can't read
 * throws `UnreadablePlanError` and is left as it is (never replaced). The record `fn` returns is written — unless it
 * is the one it was given (a refusal changes nothing, and writing would bump the sessions counter for nothing) — and
 * a record that holds nothing (`isEmptyRecord`) deletes the row. `fn` must be synchronous: a transaction never spans
 * an await.
 */
export function updatePlan<T>(sessionId: string, fn: (record: PlanRecord) => { record: PlanRecord; result: T }): T {
  return tx((d) => {
    const row = d.prepare('SELECT data FROM session_plans WHERE session_id = ?').get(sessionId) as Row | undefined;
    const current = row ? parseRow(row.data) : emptyRecord();
    if (!current) throw unreadable('updatePlan', sessionId);
    const { record, result } = fn(current);
    if (record === current) return result;
    if (isEmptyRecord(record)) d.prepare('DELETE FROM session_plans WHERE session_id = ?').run(sessionId);
    else d.prepare('INSERT OR REPLACE INTO session_plans (session_id, data) VALUES (?, ?)').run(sessionId, JSON.stringify(record));
    return result;
  });
}

/**
 * A transition (`plan-state.ts`) in one transaction (§0.2): its new record written; a refusal (or the record given
 * back) writes nothing. A record this work can't read is a refusal too (`UNREADABLE_PLAN`): it is never written over.
 * What the CLI and dirigent web's routes change the record through.
 */
export function changePlan<X extends object = object>(sessionId: string, fn: (record: PlanRecord) => PlanChange<X>): PlanChange<X> {
  try {
    return updatePlan<PlanChange<X>>(sessionId, (record) => {
      const r = fn(record);
      return { record: r.ok ? r.record : record, result: r };
    });
  } catch (err) {
    if (err instanceof UnreadablePlanError) return { ok: false, error: UNREADABLE_PLAN };
    throw err;
  }
}

/**
 * Every session's readable plan record — dirigent web's look at start (critics the last one lost, revisions submitted
 * while none ran whose critic never read them). A row this work can't read is skipped, logged.
 */
export function planRows(): Array<{ sessionId: string; record: PlanRecord }> {
  const rows = withDb((d) => d.prepare('SELECT session_id, data FROM session_plans').all() as Array<{ session_id: string; data: string }>);
  return rows.flatMap((r) => {
    const record = parseRow(r.data);
    if (record) return [{ sessionId: r.session_id, record }];
    unreadable('planRows', r.session_id);
    return [];
  });
}
