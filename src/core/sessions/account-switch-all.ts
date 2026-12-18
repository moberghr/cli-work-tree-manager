import type { SwitchOutcome, SwitchResult } from './account-switch.js';

/**
 * Move every session to one account in one go (asked for: an account ran out, and each session had to be switched
 * by hand). Each goes through the same switch as one session's (account-switch.ts): a live agent restarts on the new
 * account (a working one too: its turn is interrupted), one that isn't running starts there next time. Archived
 * sessions stay where they are (their Restore decides). One after another: a restart at a time.
 */

export interface SwitchAllSession {
  target: string;
  branch: string;
  account?: string;
  archivedAt?: string;
}

export interface SwitchAllRow {
  id: string;
  /** "api · feat/x". */
  label: string;
  /** How it went (absent: it was refused, `error` says why). */
  outcome?: SwitchOutcome;
  /** Its turn was interrupted by the switch: tell it to continue. */
  interrupted?: boolean;
  /** The turn it interrupted is continued by work (account-switch.ts `carryOn`). */
  continued?: boolean;
  /** Its turn had stopped on an API error ("the usage limit"): continued now, or at its next start (`recorded`). */
  stoppedOn?: string;
  error?: string;
}

/**
 * The sessions a switch of all would move to `to`: not archived, not on it already, and — with `from` — only those
 * on that account. Pure.
 */
export function sessionsToSwitch<T extends SwitchAllSession>(
  sessions: readonly T[],
  accountOf: (s: T) => string,
  to: string,
  from?: string,
): T[] {
  return sessions.filter((s) => !s.archivedAt && accountOf(s) !== to && (from === undefined || accountOf(s) === from));
}

export async function switchAllSessions<T extends SwitchAllSession>(
  deps: {
    sessions: () => readonly T[];
    accountOf: (s: T) => string;
    idOf: (s: T) => string;
    switchAccount: (id: string, to: string) => Promise<SwitchResult>;
    /** A line for the debug log: which sessions it moves, from which account, and how it ended. */
    log?: (line: string) => void;
  },
  to: string,
  from?: string,
): Promise<SwitchAllRow[]> {
  const rows: SwitchAllRow[] = [];
  const list = sessionsToSwitch(deps.sessions(), deps.accountOf, to, from);
  const log = (line: string) => deps.log?.(`account switch (move all to ${to}${from ? `, from ${from}` : ''}): ${line}`);
  log(
    list.length
      ? `starting: ${list.length} session${list.length === 1 ? '' : 's'}, one after another: ${list.map((s) => `${s.target} · ${s.branch} (on ${deps.accountOf(s)})`).join(', ')}`
      : 'nothing to move',
  );
  for (const s of list) {
    const id = deps.idOf(s);
    const label = `${s.target} · ${s.branch}`;
    // One that fails is said and the rest still go.
    // (The switcher logs each switch's own start and end; a throw past it is said here.)
    const r = await deps.switchAccount(id, to).catch((err: unknown): SwitchResult => {
      const error = err instanceof Error ? err.message : String(err);
      log(`${label}: failed: ${error}`);
      return { ok: false, status: 502, error };
    });
    rows.push(
      r.ok
        ? {
            id,
            label,
            outcome: r.outcome,
            ...(r.interrupted ? { interrupted: true } : {}),
            ...(r.continued ? { continued: true } : {}),
            ...(r.stoppedOn ? { stoppedOn: r.stoppedOn } : {}),
          }
        : { id, label, error: r.error },
    );
  }
  if (list.length) log(`done: ${switchAllSummary(rows, to)}`);
  return rows;
}

/** "4 sessions moved to admin: 3 restarted on it, 1 on its next start; 1 refused. 1 was mid-turn: tell it to continue". Pure. */
export function switchAllSummary(rows: readonly SwitchAllRow[], to: string): string {
  if (rows.length === 0) return `No session to move: every one is on ${to} already.`;
  const n = (o: SwitchOutcome) => rows.filter((r) => r.outcome === o).length;
  const moved = rows.filter((r) => r.outcome).length;
  const refused = rows.length - moved;
  // Mid-turn and not continued by work: yours to tell. Continued: said so.
  const cut = rows.filter((r) => r.interrupted && !r.continued).length;
  const carried = rows.filter((r) => r.interrupted && r.continued).length;
  // Stopped on an API error (the usage limit) before the switch: told to continue now, at their next start, or yours to tell.
  const failedNow = rows.filter((r) => r.stoppedOn && r.continued && r.outcome === 'switched').length;
  const failedLater = rows.filter((r) => r.stoppedOn && r.continued && r.outcome === 'recorded').length;
  const failedYours = rows.filter((r) => r.stoppedOn && !r.continued).length;
  const parts = [n('switched') ? `${n('switched')} restarted on it` : '', n('recorded') ? `${n('recorded')} on its next start` : ''].filter(
    Boolean,
  );
  return (
    `${moved} session${moved === 1 ? '' : 's'} moved to ${to}${parts.length ? `: ${parts.join(', ')}` : ''}` +
    (refused ? `; ${refused} refused` : '') +
    (cut ? `. ${cut} ${cut === 1 ? 'was' : 'were'} mid-turn: tell ${cut === 1 ? 'it' : 'them'} to continue` : '') +
    (carried ? `. ${carried} ${carried === 1 ? 'was' : 'were'} mid-turn: told to continue` : '') +
    (failedNow ? `. ${failedNow} had stopped on an API error: told to continue` : '') +
    (failedLater ? `. ${failedLater} had stopped on an API error: told to continue at the next start` : '') +
    (failedYours ? `. ${failedYours} had stopped on an API error: tell ${failedYours === 1 ? 'it' : 'them'} to continue` : '')
  );
}
