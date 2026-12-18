import type { HeldWhy } from '../api-types.js';
import type { OwnerQuestionScreen } from '../agents/types.js';
import type { AccountIdentity } from './account-identity.js';
import { CONTINUE_TEXT, type FollowUp } from './account-switch.js';

/**
 * After a switch to another login, the agent asks whose the conversation is (Claude Code 2.1.34x: "This session belongs
 * to another account", with Exit Claude Code · Change login · Copy to <login> and continue; measured: it shows as soon as
 * the conversation is resumed, the cursor on Exit). Asked for: "we said we want to move accounts, so we should work around
 * it, we know the risk, we did it intentionally" — the switch you asked for is your say-so to carry the conversation over.
 *
 * § Dirigent answers it only for a session it just switched (`createOwnerAnswers`'s consent, granted by that switch,
 * for `OWNER_WINDOW_MS`), only to the account the session now records, only while its screen shows exactly that question
 * (`AgentInput.ownerQuestion`) and only when the login the screen names is the target account's (`loginMatches`, when the
 * account's identity is known). It picks only the carry-over (Copy … and continue, then Continue): each key is one step,
 * the screen read again before the next, Enter typed only while the cursor is on that option — never Exit, never Change
 * login, never anything on another screen. Otherwise the question stays the user's: its status says needs you, and
 * Activity says why it wasn't answered. Nothing in the agent's own files is touched to avoid it.
 */

/** How long after a switch its consent lasts: the follow-up's minute, and the user's first message to an idle session. */
export const OWNER_WINDOW_MS = 10 * 60_000;
/** The pause after each key: the menu redraws. */
const KEY_GAP_MS = 400;
/** At most this many keys for one answer (Down twice, Enter, Up, Enter is five). */
const MAX_KEYS = 10;

/** Why an answer wasn't given when the question wasn't there at all. */
export const OWNER_NOT_SHOWN = "the question isn't on its screen";

export type OwnerAnswer = { answered: true } | { answered: false; why: string };

const key = (s: string | undefined) => (s ?? '').trim().toLowerCase();

/**
 * The login a screen names ("ana@example.com (Acme)", or the email alone) is the account's (`identity`): the same email,
 * case-blind, and the same organisation when both say one. True when the account's email isn't known — the screen's
 * own check (the option names the login it is logged in as) is then all there is. Pure.
 */
export function loginMatches(login: string, identity: AccountIdentity | null | undefined): boolean {
  const email = key(identity?.email);
  if (!email) return true;
  const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(login.trim());
  const [shownEmail, shownOrg] = m ? [key(m[1]), key(m[2])] : [key(login), ''];
  if (shownEmail !== email) return false;
  const org = key(identity?.organization);
  return !org || !shownOrg || org === shownOrg;
}

export interface OwnerAnswerIo {
  /** Its terminal's screen; null: it can't be read. */
  screen: () => Promise<string | null>;
  /** Type into its terminal; false: it couldn't. */
  write: (data: string) => Promise<boolean>;
  /** Its agent's reading of the screen (`AgentInput.ownerQuestion`). */
  read: (screen: string) => OwnerQuestionScreen | null;
  sleep?: (ms: number) => Promise<void>;
}

const sleeper = (io: { sleep?: (ms: number) => Promise<void> }) =>
  io.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

/**
 * Carry the conversation over: one key at a time, the screen read before each. Answered once the question is gone
 * right after an Enter on the carry-over (its confirm, or the option itself on a version without one).
 */
export async function answerOwnerQuestion(io: OwnerAnswerIo, identity: AccountIdentity | null | undefined): Promise<OwnerAnswer> {
  const sleep = sleeper(io);
  let submitted = false;
  let typed = 0;
  for (;;) {
    const screen = await io.screen();
    if (screen === null) return { answered: false, why: "its terminal couldn't be read" };
    const q = io.read(screen);
    if (!q) {
      if (submitted) return { answered: true };
      return { answered: false, why: typed ? 'its screen changed while it was being answered' : OWNER_NOT_SHOWN };
    }
    if (!loginMatches(q.login, identity))
      return { answered: false, why: `it offers to copy it to ${q.login}, which is not the login of the account it was switched to` };
    if (typed >= MAX_KEYS) return { answered: false, why: "it didn't take the keys" };
    if (!(await io.write(q.key))) return { answered: false, why: "its terminal couldn't be reached" };
    typed++;
    submitted = q.submits;
    await sleep(KEY_GAP_MS);
  }
}

/** A switch's say-so to carry a session's conversation over. */
interface Consent {
  to: string;
  identity?: AccountIdentity;
  until: number;
}

/**
 * The switches' say-so, per session, and one answer at a time (the follow-up and the screen watch may both see the
 * question). `answer` refuses without a live consent for the account the session records now.
 */
export function createOwnerAnswers(deps: {
  /** The io for a session's terminal (its agent's reader included); null: its agent has no such question. */
  io: (id: string) => OwnerAnswerIo | null;
  /** The account the session records now. */
  account: (id: string) => string | null;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const consents = new Map<string, Consent>();
  const busy = new Set<string>();
  const live = (id: string): Consent | null => {
    const c = consents.get(id);
    if (c && c.until > now()) return c;
    if (c) consents.delete(id);
    return null;
  };
  return {
    /** A switch of `id` to `to` was just done (by your asking): its question may be answered for a while. */
    grant(id: string, to: string, identity?: AccountIdentity, ms = OWNER_WINDOW_MS): void {
      consents.set(id, { to, ...(identity ? { identity } : {}), until: now() + ms });
    },
    /** It has a consent now (its screen is worth watching after a turn too). */
    has: (id: string): boolean => live(id) !== null,
    /** Being answered now. */
    answering: (id: string): boolean => busy.has(id),
    /** Answer its question, when everything allows (the § above). `busy`: being answered by the other caller. */
    async answer(id: string): Promise<OwnerAnswer | { busy: true }> {
      if (busy.has(id)) return { busy: true };
      const c = live(id);
      if (!c) return { answered: false, why: 'no switch asked for it in the last minutes' };
      if (deps.account(id) !== c.to) return { answered: false, why: `the session is no longer on ${c.to}` };
      const io = deps.io(id);
      if (!io) return { answered: false, why: "its agent's question isn't one Dirigent knows" };
      busy.add(id);
      try {
        const r = await answerOwnerQuestion(io, c.identity);
        // Once carried over the new conversation is this login's: nothing more to answer for this switch.
        if (r.answered) consents.delete(id);
        return r;
      } finally {
        busy.delete(id);
      }
    },
  };
}

export type OwnerAnswers = ReturnType<typeof createOwnerAnswers>;

export interface FollowUpIo {
  /** Its agent's "whose conversation" question is on its screen now. */
  asks: (id: string) => Promise<boolean>;
  /** Answer it (`OwnerAnswers.answer`). */
  answer: (id: string) => Promise<OwnerAnswer | { busy: true }>;
  /** The restarted agent says it is at its prompt (`restartedReady`). */
  ready: (id: string) => boolean;
  /** Type a message in, as `dirigent send` does. */
  /** Queue `text` as a note: what became of it (held: waits for its prompt to be free). */
  send: (id: string, text: string) => Promise<{ held?: HeldWhy } | void>;
  /** The turn to continue is still the last one (a turn an API error stopped: nothing newer since — your own message
   *  that started it, say); false: nothing is sent, and the answer says it wasn't asked to (`continued: null`). */
  stillDue?: (id: string) => boolean;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * After a switch restarted a session's agent: answer its "whose conversation" question when it shows (any session,
 * idle or not), then — only for a turn the switch interrupted — tell it to continue once it is at its prompt. A message
 * that opens the question instead of going out (a version that asks on the first message: unmeasured, said by the
 * report) is typed again once it is answered. Looks every `everyMs` up to `timeoutMs`, and `afterSendMs` past the
 * message. `continue` is never typed while the question shows: Enter there is Exit.
 */
export async function followSwitch(
  id: string,
  io: FollowUpIo,
  opts: { interrupted: boolean; everyMs?: number; timeoutMs?: number; afterSendMs?: number },
): Promise<FollowUp> {
  const every = opts.everyMs ?? 1000;
  const sleep = sleeper(io);
  let left = Math.max(1, Math.ceil((opts.timeoutMs ?? 60_000) / every));
  const afterSend = Math.max(1, Math.ceil((opts.afterSendMs ?? 15_000) / every));
  let copied = false;
  let sent = false;
  let held: HeldWhy | undefined;
  let answers = 0;
  for (; left > 0; left--) {
    if (await io.asks(id)) {
      const r = await io.answer(id);
      if ('busy' in r) {
        await sleep(every);
        continue;
      }
      if (!r.answered) return { copied, continued: opts.interrupted ? false : null, unanswered: r.why };
      copied = true;
      // The message that opened it wasn't sent: once more when it is ready again.
      sent = false;
      // Never in a loop: a question that keeps coming back is the user's.
      if (++answers >= 2) left = Math.min(left, afterSend);
      continue;
    }
    if (io.ready(id)) {
      if (!opts.interrupted) return { copied, continued: null };
      if (!sent && io.stillDue && !io.stillDue(id)) return { copied, continued: null };
      if (!sent) {
        held = (await io.send(id, CONTINUE_TEXT))?.held;
        sent = true;
        // Look a little longer, for a question the message opens.
        left = Math.min(left, afterSend + 1);
      }
    }
    await sleep(every);
  }
  return { copied, continued: opts.interrupted ? sent : null, ...(sent && held ? { held } : {}) };
}
