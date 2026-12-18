import type { HeldWhy } from '../api-types.js';
import type { AccountInfo, LiveAgent } from '../agents/types.js';
import type { WorktreeSession } from './session-types.js';
import type { ActivityLog } from '../platform/activity.js';
import type { SessionStatus } from '../status/session-status.js';
import { switchRefusal } from './account-switch-rules.js';

/**
 * Moving a session to another account of its agent (Claude: another login, for when the first one's limit runs out).
 * The policy is here; I/O is passed in (account-routes.ts and web-server.ts give the real one, tests a fake).
 *
 * Refused: an unknown or archived session, an agent with no accounts, an unknown account, one nobody is logged in to, the
 * account it is on, a Claude running in a terminal outside work (a switch can't stop it), one switch already being done.
 *
 * Not running in the PTY host: its conversations move and the account is recorded — the next start uses it. Running and
 * idle: its Claude is halted in the host (stopped, its terminals kept), the conversations move, the account is recorded, and it
 * is resumed in place on the new account — in that order, so nothing writes into the old folder while it moves. Working, or waiting
 * on you: the same, at once — its turn is interrupted (asked for: a switch that waited for the turn to end kept a session
 * whose limit ran out on the old account). The turn it interrupted is continued: once the restarted Claude is ready,
 * Dirigent tells it to (`carryOn`, asked for: "send continue after the switch is done", for the interrupted ones only); an
 * idle session is not told anything — unless its turn had stopped on an API error (the usage limit: the reason to switch)
 * and nothing happened since (`failedTurnToCarryOn`): that turn is continued the same way. One not running gets the same
 * follow-up at its next start, however late (`awaitStart`, `nextStartFollowUp`). A switch to a different login brings the agent's "whose conversation" question
 * (Claude Code: "This session belongs to another account"), which the same follow-up answers for that switch — Copy … and
 * continue, under the rules in account-switch-owner.ts. Without `carryOn` the answer and Activity say to tell it. An agent restart waiting
 * for that turn is dropped (the switch restarts it), and one asked for meanwhile is folded into it (account-switch-link.ts).
 */

export interface AccountSwitchDeps {
  session: (id: string) => WorktreeSession | null;
  /** Being archived right now (its Claude was stopped on purpose, and mustn't be started again). */
  beingArchived: (id: string) => boolean;
  /** Its agent's accounts; null: its agent has none. */
  accounts: (session: WorktreeSession) => { list: AccountInfo[]; current: string } | null;
  /** Move its conversations to `to`'s folders (puts back what it moved when it fails, and throws). */
  switchFiles: (session: WorktreeSession, to: string) => Promise<{ moved: string[] }>;
  /** Record the account on the session, in one transaction. */
  record: (session: WorktreeSession, to: string) => Promise<void>;
  /** Its Claude runs in the PTY host. */
  hostRuns: (id: string) => boolean;
  /** Its Claude runs in a terminal outside work. */
  runningOutside: (id: string) => boolean;
  /** A folder whose conversations the switch would move where another agent (of any account, not this session's own in
   *  the host) runs now — its files would move from under it; null: none. */
  othersRunningIn?: (session: WorktreeSession, id: string) => string | null;
  /** Why the PTY host can't run it on another account (one from before accounts), or null. Asked before anything stops. */
  hostRefusal?: () => Promise<string | null>;
  /** Working, or waiting on you: a switch doesn't wait for it, but says the turn it interrupted (`interruptedBySwitch`). */
  busy: (id: string, opts?: { turnEnded?: boolean }) => boolean;
  /** Its last turn ended on an API error worth carrying on after a switch, and nothing happened since (`failedTurnToCarryOn`):
   *  that error's kind (`rate_limit`, …); null: none. Asked before anything stops. */
  failedTurn?: (id: string) => string | null;
  /** Not running: leave the switch's follow-up for its next start, however late (`WorktreeSession.switchFollowUp`,
   *  `nextStartFollowUp`) — the owner question answered there, and `continue` for a turn that had stopped on `failed`. */
  awaitStart?: (id: string, to: string, failed: string | null) => Promise<void>;
  /** Stop its Claude in the host and keep its session (terminals attached) until `resume`: the files move only after it is stopped.
   *  `stopped`: an older host stopped it the old way; `gone`: nothing was running. */
  halt: (id: string) => Promise<'halted' | 'stopped' | 'gone'>;
  /** Start it again after `halt`, on the account the session records now (so the old one after a switch that failed): in place
   *  when it was `halted` (its terminals carry on), from a fresh spec when `stopped` (an older host). A string: how it went instead. */
  resume: (id: string, how: 'halted' | 'stopped') => Promise<string | void>;
  /** One line of what a switch decided, for the Activity panel. */
  note?: (id: string, text: string, level: 'action' | 'info' | 'warn') => void;
  /** A line for the debug log: each switch's start and how it ended, and every note (dirigent web: `debugLog`). */
  log?: (line: string) => void;
  changed?: () => void;
  /** Drop an agent restart waiting for its turn (agent-restart.ts): the switch restarts it anyway. True when one was waiting. */
  cancelRestart?: (id: string) => boolean;
  /** The follow-up of a restart on the new account (`followSwitch`, account-switch-owner.ts): answer the agent's "whose
   *  conversation" question a switch to a different login brings (Copy … and continue: the switch is your say-so), and
   *  — `interrupted` — tell the restarted Claude to continue once it is ready for a prompt (`since`: when the switch
   *  stopped the old one, whose word doesn't count — `restartedReady`). Run for every restart, idle or not. `interrupted`
   *  is also set for a turn that had stopped on an API error (`failed`: its kind), which the notes then name. */
  carryOn?: (id: string, since: number, opts: { interrupted: boolean; to: string; failed?: string }) => Promise<FollowUp>;
  /** The switch to `to` is done (recorded, and restarted when it ran): your say-so to answer that question for a while
   *  (`OwnerAnswers.grant`) — at its restart, or at its next start when it wasn't running. */
  consent?: (id: string, to: string) => void;
}

export type SwitchOutcome = 'switched' | 'recorded';

export type SwitchResult =
  | {
      ok: true;
      outcome: SwitchOutcome;
      moved?: number;
      interrupted?: boolean;
      /** Told to continue: now (`switched`), or at its next start (`recorded`, with `stoppedOn`). */
      continued?: boolean;
      /** Its turn had stopped on an API error, in words ("the usage limit"): that turn is the one continued. */
      stoppedOn?: string;
    }
  | { ok: false; status: 400 | 404 | 409 | 502; error: string };

/** Said of a switch that stopped its Claude mid-turn: the conversation is there, the turn's remaining work isn't done. */
export const INTERRUPTED = '; it was working or waiting on you, so that turn was interrupted: tell it to continue';
/** Said when Dirigent tells it to continue itself (asked for: "send continue after the switch is done"). */
export const CONTINUED = '; it was working or waiting on you, so that turn was interrupted: Dirigent tells it to continue once it is ready';

/** Said when Dirigent tells a turn an API error stopped to continue (`failedTurnToCarryOn`). */
export const stoppedOnContinued = (failed: string): string =>
  `; its turn had stopped on ${failedTurnWords(failed)}: Dirigent tells it to continue once it is ready`;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createAccountSwitcher(given: AccountSwitchDeps) {
  /** Where each switch being done goes. */
  const targets = new Map<string, string>();

  const name = (s: WorktreeSession) => `${s.target} ${s.branch}`;
  const log = (line: string) => given.log?.(`account switch: ${line}`);
  const labelOf = (id: string) => {
    const s = given.session(id);
    return s ? name(s) : id;
  };
  // Every note goes to the debug log too: what the Activity panel showed is also there after a restart of the app.
  const deps: AccountSwitchDeps = {
    ...given,
    note: (id, text, level) => {
      log(`${labelOf(id)}: ${level === 'warn' ? 'warn: ' : ''}${text}`);
      given.note?.(id, text, level);
    },
  };

  /** Move the files and record the account; a failed record puts the files back. Returns how many entries moved. */
  const moveAndRecord = async (s: WorktreeSession, to: string, from: string): Promise<number> => {
    const { moved } = await deps.switchFiles(s, to);
    try {
      await deps.record(s, to);
    } catch (err) {
      // The files are in the new account's folders and the session still says the old one: back, or its --continue finds
      // nothing. A move back that fails is said with the error (its message names what is stuck where).
      const back = await deps.switchFiles({ ...s, account: to }, from).then(
        () => '',
        (e2: unknown) => `; and its conversations couldn't all be moved back: ${msg(e2)}`,
      );
      throw new Error(`${msg(err)}${back}`, { cause: err });
    }
    return moved.length;
  };

  /** A switch of a session running in the host: the stop, the move, the record, the start again. */
  const perform = async (
    id: string,
    to: string,
  ): Promise<{ moved: number; interrupted: boolean; continued: boolean; failed: string | null }> => {
    const s = deps.session(id);
    try {
      if (!s) throw new Error('the session is gone');
      if (s.archivedAt || deps.beingArchived(id)) throw new Error('it was archived meanwhile');
      const acc = deps.accounts(s);
      if (!acc) throw new Error('its agent has no accounts');
      const from = acc.current;
      if (from === to) return { moved: 0, interrupted: false, continued: false, failed: null };
      const before = await refusalBeforeStop(s, id);
      if (before) throw new Error(`stays on ${from}: ${before}`);
      // A restart of its agent that waited for this turn too would stop it a second time: the switch's restart does its job.
      if (deps.cancelRestart?.(id)) deps.note?.(id, 'its agent restart that waited for this turn is done by the switch instead', 'info');
      // Stopped first: a running (or just exiting) Claude writes to its transcript, and on Windows holds the file.
      let halted: 'halted' | 'stopped' | null = null;
      let interrupted = false;
      // Its turn had stopped on an API error (the usage limit, mostly: the reason to switch) and nothing happened since:
      // carried on like an interrupted one. Read before the stop, which changes nothing of it but is said to.
      let failed: string | null = null;
      // A Claude that says it is ready must have started after this: until then, only the old one could.
      const stoppedAt = Date.now();
      if (deps.hostRuns(id)) {
        interrupted = deps.busy(id);
        if (!interrupted) failed = deps.failedTurn?.(id) ?? null;
        let h: 'halted' | 'stopped' | 'gone';
        try {
          h = await deps.halt(id);
        } catch (err) {
          throw new Error(`stays on ${from}: couldn't stop its Claude: ${msg(err)}`, { cause: err });
        }
        if (h !== 'gone') halted = h;
      }
      /** Start it again on the account the session records (still the old one until the record is made). */
      const resume = async (): Promise<string | void> => (halted ? deps.resume(id, halted) : undefined);
      let moved: number;
      try {
        moved = await moveAndRecord(s, to, from);
      } catch (err) {
        // Put back (the move rolled itself back, a failed record moved the files back): it goes on running on the account it has.
        const back = await resume().then(
          () => '',
          (e2: unknown) => ` (and couldn't start its Claude again: ${msg(e2)}; opening the session starts it)`,
        );
        throw new Error(`stays on ${from}: ${msg(err)}${back}`, { cause: err });
      }
      deps.consent?.(id, to);
      if (!halted) {
        deps.note?.(id, `moved to the ${to} account (${moved} entries moved; its next start uses it)`, 'action');
        return { moved, interrupted: false, continued: false, failed: null };
      }
      try {
        const how = await resume();
        // Interrupted by this switch, or stopped earlier on an API error and untouched since: told to continue, once its
        // Claude is up — not awaited, so the switch answers at once; the note says how that went. Only those turns: an
        // idle session is left alone (asked for: "just interrupted ones").
        const carry = interrupted || failed !== null;
        const continued = carry && !!deps.carryOn;
        const cut = failed
          ? continued
            ? stoppedOnContinued(failed)
            : `; its turn had stopped on ${failedTurnWords(failed)}: tell it to continue`
          : continued
            ? CONTINUED
            : interrupted
              ? INTERRUPTED
              : '';
        deps.note?.(id, `moved to the ${to} account: its Claude restarted on it${how ? ` (${how})` : ''}${cut}`, 'action');
        if (deps.carryOn)
          void deps.carryOn(id, stoppedAt, { interrupted: carry, to, ...(failed ? { failed } : {}) }).then(
            (f) => followUpNotes(f, to, failed ?? undefined).forEach(([text, level]) => deps.note?.(id, text, level)),
            (err: unknown) => deps.note?.(id, `${carry ? "couldn't tell it to continue" : 'its follow-up failed'}: ${msg(err)}`, 'warn'),
          );
        return { moved, interrupted, continued, failed };
      } catch (err) {
        // The account is recorded and the files are there: opening the session starts it on the new one.
        const why = `moved to the ${to} account, but its Claude couldn't be restarted: ${msg(err)} (opening the session starts it on ${to})`;
        deps.note?.(id, why, 'warn');
        throw new Error(why, { cause: err });
      }
    } catch (err) {
      if (s && !String(msg(err)).startsWith('moved to')) deps.note?.(id, `couldn't switch: ${msg(err)}`, 'warn');
      throw err;
    }
  };

  /** Leave the follow-up for its next start; false (said in the debug log) when that couldn't be written. */
  const markNextStart = async (id: string, to: string, failed: string | null): Promise<boolean> => {
    try {
      await deps.awaitStart?.(id, to, failed);
      return true;
    } catch (err) {
      log(`${labelOf(id)}: couldn't record the follow-up for its next start: ${msg(err)}`);
      return false;
    }
  };

  /** What stops a switch before anything is stopped or moved: an older PTY host, another Claude in one of its folders. */
  const refusalBeforeStop = async (s: WorktreeSession, id: string): Promise<string | null> => {
    const other = deps.othersRunningIn?.(s, id);
    if (other) return `a Claude outside this session runs in ${other}`;
    return deps.hostRuns(id) ? ((await deps.hostRefusal?.()) ?? null) : null;
  };

  async function switchAccount(id: string, to: string): Promise<SwitchResult> {
    const r = await switchOne(id, to);
    log(
      `${labelOf(id)} to ${to}: ` +
        (r.ok
          ? `${r.outcome}${r.moved !== undefined ? ` (${r.moved} entries moved)` : ''}${r.interrupted ? ', its turn interrupted' : ''}` +
            `${r.stoppedOn ? `, its turn had stopped on ${r.stoppedOn}` : ''}` +
            `${r.continued ? (r.outcome === 'recorded' ? ', told to continue at its next start' : ', told to continue once ready') : ''}`
          : `refused (${r.status}): ${r.error}`),
    );
    return r;
  }

  async function switchOne(id: string, to: string): Promise<SwitchResult> {
    const s = deps.session(id);
    if (!s) return { ok: false, status: 404, error: 'unknown session' };
    const acc = deps.accounts(s);
    const inHost = deps.hostRuns(id);
    const refused = switchRefusal(to, {
      archived: !!s.archivedAt || deps.beingArchived(id),
      accounts: acc,
      pendingTo: targets.get(id) ?? null,
      inHost,
      runningOutside: !inHost && deps.runningOutside(id),
    });
    if (refused) return { ok: false, ...refused };
    if (!acc) return { ok: false, status: 409, error: "its agent doesn't have accounts" }; // (refused above: for the type)

    const before = await refusalBeforeStop(s, id);
    if (before) return { ok: false, status: 409, error: `stays on ${acc.current}: ${before}` };

    log(
      `${name(s)} from ${acc.current} to ${to}: starting (${inHost ? 'its agent runs in the PTY host: stopped and restarted' : 'not running: recorded for its next start'})`,
    );
    if (!inHost) {
      // Nothing to stop: the files move and the account is recorded; the next start uses it, and gets the switch's
      // follow-up there, however late (asked for: a session opened after the consent's minutes sat at the owner question).
      // A turn that had stopped on an API error (asleep since: idle sleep puts it away 10 minutes later) is continued then.
      const failed = deps.failedTurn?.(id) ?? null;
      try {
        const moved = await moveAndRecord(s, to, acc.current);
        deps.consent?.(id, to);
        const atStart = deps.awaitStart ? await markNextStart(id, to, failed) : false;
        const turn = !failed
          ? ''
          : atStart
            ? `; its turn had stopped on ${failedTurnWords(failed)}: its next start tells it to continue`
            : `; its turn had stopped on ${failedTurnWords(failed)}: send it a message when you start it, to carry on`;
        deps.note?.(id, `${name(s)}: moved to the ${to} account (${moved} entries moved; its next start uses it)${turn}`, 'action');
        deps.changed?.();
        return {
          ok: true,
          outcome: 'recorded',
          moved,
          ...(failed ? { stoppedOn: failedTurnWords(failed) } : {}),
          ...(failed && atStart ? { continued: true } : {}),
        };
      } catch (err) {
        deps.note?.(id, `couldn't switch: ${msg(err)}`, 'warn');
        return { ok: false, status: 502, error: `stays on ${acc.current}: ${msg(err)}` };
      }
    }

    // At once, working or not: a switch is asked for when the account must change now (its limit ran out).
    targets.set(id, to);
    try {
      const { moved, interrupted, continued, failed } = await perform(id, to);
      return {
        ok: true,
        outcome: 'switched',
        moved,
        ...(interrupted ? { interrupted: true } : {}),
        ...(continued ? { continued: true } : {}),
        ...(failed ? { stoppedOn: failedTurnWords(failed) } : {}),
      };
    } catch (err) {
      return { ok: false, status: 502, error: msg(err) };
    } finally {
      targets.delete(id);
      deps.changed?.();
    }
  }

  return {
    switchAccount,
    /** The account a switch being done now moves it to; null: none. Its agent restarts with it. */
    restartsAnyway: (id: string): string | null => targets.get(id) ?? null,
  };
}

export type AccountSwitcher = ReturnType<typeof createAccountSwitcher>;

/** What a switch's follow-up did (`followSwitch`, account-switch-owner.ts). */
export interface FollowUp {
  /** The agent's "whose conversation" question was answered: carried over to the new login. */
  copied: boolean;
  /** Told to continue (an interrupted turn); null: not asked to (an idle session). */
  continued: boolean | null;
  /** Its question showed and wasn't answered: why. */
  unanswered?: string;
  /** `continue` was queued, not typed: its prompt wasn't free (you were writing in it); typed once it is (driving-a-session…). */
  held?: HeldWhy;
}

/** What a switch's follow-up did, as Activity lines. Pure. */
export function followUpNotes(f: FollowUp, to: string, failed?: string): Array<[string, 'action' | 'info' | 'warn']> {
  // A turn an API error had stopped (not one the switch cut): which, so you know why it was told.
  const why = failed ? `its turn had stopped on ${failedTurnWords(failed)}: ` : '';
  const out: Array<[string, 'action' | 'info' | 'warn']> = [];
  if (f.copied)
    out.push([
      `Claude Code asked whether to copy the conversation to the ${to} login: Dirigent answered "Copy … and continue" (you asked for the switch). The copy goes on; the original stays with the old login`,
      'action',
    ]);
  if (f.unanswered)
    out.push([
      `Claude Code asks whether to copy the conversation to the ${to} login, and Dirigent didn't answer: ${f.unanswered}. Answer it in its terminal (Copy … and continue carries the conversation over)`,
      'warn',
    ]);
  if (f.continued === true && f.held) out.push([`${why}${HELD_CONTINUE[f.held]}`, 'info']);
  else if (f.continued === true) out.push([`${why}told it to continue`, 'action']);
  else if (f.continued === false && !f.unanswered)
    out.push([`${why}couldn't tell it to continue (it didn't get ready in time): send it a message to carry on`, 'warn']);
  return out;
}

/** What a switch's follow-up says of a `continue` it queued, by why it waits. */
const HELD_CONTINUE: Record<HeldWhy, string> = {
  typing:
    "`continue` is queued until you finish typing in its terminal: Dirigent doesn't type over your message (sending yours carries the turn on too)",
  draft:
    "`continue` is queued: its terminal holds a message you haven't sent, which Dirigent doesn't type over. Send or clear it (sending carries the turn on)",
  unreadable: "`continue` is queued: Dirigent can't see its prompt on screen (a dialog or menu open), and types it once it can",
  'old-host':
    '`continue` is queued: the PTY host is from before Dirigent checked its prompt, so it types only into an unattended, empty one (`dirigent pty-host --restart` adds the check)',
};

/** What a switch types to carry on a turn it found cut short. */
export const CONTINUE_TEXT = 'continue';

/**
 * Tell a just-restarted Claude to continue, once it says it is at its prompt (`ready`): typed before Claude Code is up,
 * the nudge would be lost and the message wait for your next prompt. Asked every `everyMs` up to `timeoutMs`; false
 * when it never got ready (nothing is sent).
 */
export async function continueWhenReady(
  id: string,
  io: { ready: (id: string) => boolean; send: (id: string, text: string) => Promise<unknown>; sleep?: (ms: number) => Promise<void> },
  opts: { everyMs?: number; timeoutMs?: number } = {},
): Promise<boolean> {
  const every = opts.everyMs ?? 1000;
  const tries = Math.max(1, Math.ceil((opts.timeoutMs ?? 60_000) / every));
  const sleep = io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < tries; i++) {
    if (io.ready(id)) {
      await io.send(id, CONTINUE_TEXT);
      return true;
    }
    await sleep(every);
  }
  return false;
}

/**
 * The turn a switch interrupts: the agent's own word for its process (mid-turn, or waiting on you) or its status (working,
 * needing your input). Not its terminal printing, which a restart's wait also counts (`busyForRestart`): an idle Claude
 * prints too — a resize repaints its screen, a focus change redraws it — so opening its terminal, or the menu the switch
 * is in, made an idle session "interrupted", and work told it to continue. Pure.
 */
export function interruptedBySwitch(state: 'working' | 'needs_input' | 'idle' | null, live: LiveAgent['state']): boolean {
  return live === 'busy' || live === 'waiting' || state === 'working' || state === 'needs_input';
}

/**
 * The API errors a switch carries a stopped turn on past (Claude Code's StopFailure `error`), in words.
 * - `rate_limit`, `billing_error`: the old account's usage limit or credit — what a switch is for; the new one has its own.
 * - `authentication_failed`: the old login failed; the new account is another login.
 * - `server_error`, `overloaded`, `unknown` (a network error): not the account's, but passing — the turn didn't finish for
 *   no fault of its own, and the switch has just restarted it anyway; at worst one more request fails the same way, and is
 *   recorded the same way. Asked: "decide whether other API errors count too".
 * Not `invalid_request` (a prompt too long, say) or `max_output_tokens`: the same turn again fails the same way, and what to
 * do instead is yours. Nor a kind not listed here (a newer Claude Code's): its status line already says to send a message.
 */
const CARRY_ON_ERRORS: Readonly<Record<string, string>> = {
  rate_limit: 'the usage limit',
  billing_error: 'a billing error',
  authentication_failed: 'a login error',
  server_error: 'a server error',
  overloaded: 'an overloaded API',
  overloaded_error: 'an overloaded API',
  unknown: 'a network error',
};

/** An API error's kind in words ("the usage limit"); one not carried on: "an API error (<kind>)". Pure. */
export function failedTurnWords(failed: string): string {
  return Object.hasOwn(CARRY_ON_ERRORS, failed) ? CARRY_ON_ERRORS[failed]! : `an API error (${failed.replace(/_/g, ' ')})`;
}

/**
 * The turn a switch carries on although nothing was running: its last turn ended on an API error worth another try
 * (`CARRY_ON_ERRORS`), and nothing happened since — its stored status still idle from that stop (a prompt you typed, a
 * later turn's start or end, an answer, all drop `failedTurn`: session-status.ts), and as shown idle too (`shown`: a turn
 * its hooks missed, read from its transcript, means something newer ran). Its kind; null: none. Pure.
 */
export function failedTurnToCarryOn(
  status: Pick<SessionStatus, 'state' | 'failedTurn'> | null,
  shown: SessionStatus['state'] | null,
): string | null {
  const failed = status?.failedTurn;
  if (typeof failed !== 'string' || !Object.hasOwn(CARRY_ON_ERRORS, failed)) return null;
  return status?.state === 'idle' && shown === 'idle' ? failed : null;
}

/** What a session's start does with the follow-up a switch left for it (`WorktreeSession.switchFollowUp`). */
export type NextStartFollowUp = { act: 'wait' } | { act: 'drop'; why: string } | { act: 'follow'; failed: string | null };

/**
 * A session a switch moved while it wasn't running runs in the PTY host again (`startedAt`: its agent's start, ms): its
 * follow-up is due — however late — when that agent started after the switch (`wait` otherwise: one from before isn't the
 * start it was left for) and the session still records the account switched to (`drop` otherwise). `failed`: its turn
 * had stopped on that API error and still is the last one (`failedTurnToCarryOn`), so it is told to continue; null: only
 * the owner question is answered. Pure.
 */
export function nextStartFollowUp(
  mark: WorktreeSession['switchFollowUp'] | null | undefined,
  startedAt: number,
  account: string | null,
  status: Pick<SessionStatus, 'state' | 'failedTurn'> | null,
  shown: SessionStatus['state'] | null,
): NextStartFollowUp {
  if (!mark || typeof mark.to !== 'string' || typeof mark.at !== 'string') return { act: 'drop', why: 'no follow-up left' };
  const at = Date.parse(mark.at);
  if (!Number.isFinite(at) || !Number.isFinite(startedAt) || startedAt < at) return { act: 'wait' };
  if (account !== mark.to) return { act: 'drop', why: `it is on ${account ?? 'no account'} now, not ${mark.to}` };
  const now = typeof mark.failed === 'string' ? failedTurnToCarryOn(status, shown) : null;
  return { act: 'follow', failed: now === mark.failed ? now : null };
}

/**
 * The restarted Claude is at its prompt: one of the session's agents in the host (`hostPids`) that started after the
 * switch stopped the old one (`since`) says it is idle. The old one's word doesn't count: the host's process list and the
 * agents' states are a few seconds old, so right after the restart they still showed the old Claude idle at its prompt,
 * and the note was typed into a Claude Code still starting up — its Enter lost, the line left in the prompt to go out
 * with your next message. One that doesn't say when it started can't be told from the old one. Pure.
 */
export function restartedReady(
  agents: ReadonlyArray<Pick<LiveAgent, 'pid' | 'state' | 'startedAt'>>,
  hostPids: ReadonlySet<number>,
  since: number,
): boolean {
  return agents.some((a) => hostPids.has(a.pid) && a.state === 'idle' && a.startedAt !== null && a.startedAt >= since);
}

/** The switcher's `note` as Activity runs: one run per note, a failure (`warn`) failing it, so the Activity dot lights. */
export function accountSwitchNote(
  activity: Pick<ActivityLog, 'start'>,
  label: (id: string) => string | null,
): NonNullable<AccountSwitchDeps['note']> {
  return (id, text, level) => {
    const name = label(id);
    const run = activity.start('accounts', 'Switching a Claude account');
    run.note(`${name ?? id}: ${text}`, { level, sessionId: name ? id : undefined });
    if (level === 'warn') run.fail(text);
    else run.done(text);
  };
}
