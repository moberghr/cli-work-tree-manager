import path from 'node:path';
import { agentOf, liveAgents } from '../agents/index.js';
import { isArchiving } from '../archive/archiving.js';
import { accountSwitchRefusal, peekPty, ptyPid, ptyPids, haltPty, readPtyScreen, resumePtyOnAccount, writeToPty } from '../pty/pty-pool.js';
import { failedTurnToCarryOn, type AccountSwitchDeps } from './account-switch.js';
import { readStatus } from '../status/session-status.js';
import { shownState } from '../status/turn-activity.js';
import { createOwnerAnswers, type OwnerAnswers } from './account-switch-owner.js';
import { loadHistory, setSessionAccount, setSwitchFollowUp } from './history.js';
import { agentsBySession } from './live-agents.js';
import { findSession } from './web-state.js';

/** The real inputs of createAccountSwitcher (account-switch.ts); dirigent web gives `busy`, the Activity notes and the broadcast. */
export function defaultAccountSwitchDeps(opts: Pick<AccountSwitchDeps, 'busy'> & Partial<AccountSwitchDeps>): AccountSwitchDeps {
  return {
    session: findSession,
    beingArchived: isArchiving,
    accounts: (s) => {
      const accounts = agentOf(s).accounts;
      return accounts ? { list: accounts.list(), current: accounts.current(s) } : null;
    },
    switchFiles: (s, to) => {
      const accounts = agentOf(s).accounts;
      if (!accounts) throw new Error('its agent has no accounts');
      return accounts.switchFiles(s, to);
    },
    record: async (s, to) => {
      if (!(await setSessionAccount(s.target, s.branch, to))) throw new Error('unknown session');
    },
    hostRuns: peekPty,
    // Claude Code's process files say one runs for it that isn't the host's (terminal-ws.ts, session-control-routes.ts).
    runningOutside: (id) => {
      const hostPids = ptyPids();
      return (agentsBySession(liveAgents(), loadHistory()).get(id) ?? []).some((c) => !hostPids.has(c.pid));
    },
    othersRunningIn: (s, id) => {
      const folders = agentOf(s).accounts?.folders(s) ?? [];
      if (!folders.length) return null;
      const own = ptyPid(id);
      const key = (p: string) => {
        const r = path.resolve(p).replace(/[\\/]+$/, '');
        return process.platform === 'win32' ? r.toLowerCase() : r;
      };
      const wanted = new Map(folders.map((f) => [key(f), f]));
      const other = liveAgents().find((a) => a.pid !== own && wanted.has(key(a.cwd)));
      return other ? (wanted.get(key(other.cwd)) ?? other.cwd) : null;
    },
    hostRefusal: accountSwitchRefusal,
    // Its last turn stopped on an API error and nothing happened since: the stored row, and what the dashboard shows.
    failedTurn: (id) => {
      const s = findSession(id);
      return s ? failedTurnToCarryOn(readStatus(id), shownState(s)) : null;
    },
    // On the session's own record, next to its account: kept until its next start, a restart of dirigent web too.
    awaitStart: async (id, to, failed) => {
      const s = findSession(id);
      const mark = { to, at: new Date().toISOString(), ...(failed ? { failed } : {}) };
      if (!s || !(await setSwitchFollowUp(s.target, s.branch, mark))) throw new Error('unknown session');
    },
    halt: haltPty,
    resume: resumePtyOnAccount,
    ...opts,
  };
}

/** The reader of a session's agent for its "whose conversation" question (`AgentInput.ownerQuestion`); null: none. */
const ownerReader = (id: string) => {
  const s = findSession(id);
  return s ? (agentOf(s).input.ownerQuestion ?? null) : null;
};

/** The switches' say-so to answer that question, with the real terminals (account-switch-owner.ts). */
export function defaultOwnerAnswers(): OwnerAnswers {
  return createOwnerAnswers({
    io: (id) => {
      const read = ownerReader(id);
      return read ? { screen: () => readPtyScreen(id), write: (data) => writeToPty(id, data), read } : null;
    },
    account: (id) => {
      const s = findSession(id);
      return s ? (agentOf(s).accounts?.current(s) ?? null) : null;
    },
  });
}

/** The say-so for a switch of `id` to `to`, with the identity of `to`'s login when its agent's files say it. */
export function grantOwnerAnswer(answers: OwnerAnswers, id: string, to: string): void {
  const s = findSession(id);
  const identity = s
    ? agentOf(s)
        .accounts?.list()
        .find((a) => a.name === to)?.identity
    : undefined;
  answers.grant(id, to, identity);
}

/** Its agent's "whose conversation" question is on its terminal's screen now. */
export async function ownerQuestionShows(id: string): Promise<boolean> {
  const read = ownerReader(id);
  if (!read) return false;
  const screen = await readPtyScreen(id).catch(() => null);
  return !!screen && read(screen) !== null;
}
