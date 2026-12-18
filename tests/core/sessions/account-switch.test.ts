import { describe, expect, it, vi } from 'vitest';
import {
  CONTINUE_TEXT,
  CONTINUED,
  continueWhenReady,
  createAccountSwitcher,
  INTERRUPTED,
  interruptedBySwitch,
  restartedReady,
  stoppedOnContinued,
  failedTurnToCarryOn,
  failedTurnWords,
  nextStartFollowUp,
  followUpNotes,
  type AccountSwitchDeps,
} from '../../../src/core/sessions/account-switch.js';
import type { AccountInfo } from '../../../src/core/agents/types.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';

const now = new Date().toISOString();
const session = (over: Partial<WorktreeSession> = {}): WorktreeSession => ({
  target: 'api',
  branch: 'feat/x',
  isGroup: false,
  paths: ['/wt/api/feat-x'],
  createdAt: now,
  lastAccessedAt: now,
  ...over,
});
const ACCOUNTS: AccountInfo[] = [
  { name: 'default', dir: '/acc/default', isDefault: true, loggedIn: true },
  { name: 'work', dir: '/acc/work', isDefault: false, loggedIn: true },
  { name: 'out', dir: '/acc/out', isDefault: false, loggedIn: false },
  { name: 'mac', dir: '/acc/mac', isDefault: false, loggedIn: null },
];

/** A world of one session `s`, whose Claude is `running` in the host or not, `outside` it, `busy` or not. */
function world(
  over: { s?: WorktreeSession | null; running?: boolean; outside?: boolean; busy?: boolean; carryOn?: AccountSwitchDeps['carryOn'] } = {},
) {
  const w = {
    s: over.s === undefined ? session() : over.s,
    running: over.running ?? true,
    outside: over.outside ?? false,
    busy: over.busy ?? false,
    archiving: false,
    log: [] as string[],
    debug: [] as string[],
    notes: [] as Array<[string, string]>,
    failMove: null as string | null,
    failRecord: null as string | null,
    failRestart: null as string | null,
    failHalt: null as string | null,
    halted: 'halted' as 'halted' | 'stopped' | 'gone',
    /** resume fails only while the session records the NEW account (so a rollback's resume still works) */
    failResumeOnAnyAccount: false,
  };
  const deps: AccountSwitchDeps = {
    session: (id) => (w.s && id === 'api:feat/x' ? w.s : null),
    beingArchived: () => w.archiving,
    accounts: (s) => ({ list: ACCOUNTS, current: s.account ?? 'default' }),
    switchFiles: async (s, to) => {
      w.log.push(`move ${s.account ?? 'default'}→${to}`);
      if (w.failMove) throw new Error(w.failMove);
      return { moved: ['a', 'b'] };
    },
    record: async (s, to) => {
      if (w.failRecord) throw new Error(w.failRecord);
      w.log.push(`record ${to}`);
      w.s = { ...s, account: to };
    },
    hostRuns: () => w.running,
    runningOutside: () => w.outside,
    busy: () => w.busy,
    halt: async () => {
      w.log.push('halt');
      if (w.failHalt) throw new Error(w.failHalt);
      return w.halted;
    },
    resume: async (_id, how) => {
      w.log.push(`resume ${how} on ${w.s?.account ?? 'default'}`);
      if (w.failRestart && (w.failResumeOnAnyAccount || w.s?.account)) throw new Error(w.failRestart);
    },
    note: (id, text, level) => w.notes.push([level, text]),
    log: (line) => w.debug.push(line),
    ...(over.carryOn ? { carryOn: over.carryOn } : {}),
  };
  return { w, sw: createAccountSwitcher(deps) };
}
const ID = 'api:feat/x';

describe('switchAccount refusals', () => {
  it('an unknown session, an archived one, one being archived', async () => {
    expect(await world({ s: null }).sw.switchAccount(ID, 'work')).toMatchObject({ ok: false, status: 404 });
    expect(await world({ s: session({ archivedAt: now }) }).sw.switchAccount(ID, 'work')).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('archived'),
    });
    const { w, sw } = world();
    w.archiving = true;
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: false, status: 409 });
    expect(w.log).toEqual([]);
  });

  it('an agent without accounts', async () => {
    const { sw } = world();
    const bare = createAccountSwitcher({ ...baseDeps(), accounts: () => null });
    expect(await bare.switchAccount(ID, 'work')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('accounts') });
    expect(sw).toBeDefined();
  });

  it('an unknown account, one not logged in; an unknown login state (null) is allowed', async () => {
    const a = world({ running: false });
    expect(await a.sw.switchAccount(ID, 'nope')).toMatchObject({ ok: false, status: 400, error: expect.stringContaining('no account') });
    expect(await a.sw.switchAccount(ID, 'out')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('logged in') });
    expect(a.w.log).toEqual([]);
    expect(await a.sw.switchAccount(ID, 'mac')).toMatchObject({ ok: true, outcome: 'recorded' });
  });

  it('the account it is on', async () => {
    const { w, sw } = world({ s: session({ account: 'work' }) });
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('already') });
    // A row from before accounts is on the default.
    const b = world();
    expect(await b.sw.switchAccount(ID, 'default')).toMatchObject({ ok: false, status: 409 });
    expect(w.log).toEqual([]);
  });

  it('its Claude running in a terminal outside the host', async () => {
    const { w, sw } = world({ running: false, outside: true });
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('outside work') });
    expect(w.log).toEqual([]);
  });

  it('a switch already being done', async () => {
    const { w } = world();
    let release!: () => void;
    const sw = createAccountSwitcher({ ...baseDeps(w), halt: () => new Promise((r) => (release = () => r('halted'))) });
    const going = sw.switchAccount(ID, 'work');
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await sw.switchAccount(ID, 'mac')).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('already being done'),
    });
    release();
    expect(await going).toMatchObject({ ok: true, outcome: 'switched' });
  });
});

describe('switchAccount', () => {
  it('not running in the host: the files move and the account is recorded (the next start uses it), nothing restarted', async () => {
    const { w, sw } = world({ running: false });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'recorded', moved: 2 });
    expect(w.log).toEqual(['move default→work', 'record work']);
    expect(w.notes[0][1]).toContain('work');
  });

  it('idle in the host: moved, recorded, then restarted — on the NEW account (recorded before the restart)', async () => {
    const { w, sw } = world();
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 2 });
    // Stopped first, the files move only then, and it starts again on the NEW account (recorded before the resume).
    expect(w.log).toEqual(['halt', 'move default→work', 'record work', 'resume halted on work']);
    expect(w.notes).toEqual([['action', expect.stringContaining('restarted on it')]]);
  });

  it('working or waiting on you: switched at once — its turn is interrupted, and the answer and the note say so', async () => {
    const { w, sw } = world({ busy: true });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 2, interrupted: true });
    expect(w.log).toEqual(['halt', 'move default→work', 'record work', 'resume halted on work']);
    expect(w.notes).toEqual([['action', expect.stringContaining(INTERRUPTED)]]);
  });

  it('busy but not running in the host: recorded, nothing interrupted', async () => {
    const { sw } = world({ busy: true, running: false });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'recorded', moved: 2 });
  });
});

describe('the debug log (a black window after a move of all sessions left no trace of the switch)', () => {
  it('a switch says its start (from, to, how) and how it ended', async () => {
    const { w, sw } = world({ busy: true });
    await sw.switchAccount(ID, 'work');
    expect(w.debug[0]).toBe(
      'account switch: api feat/x from default to work: starting (its agent runs in the PTY host: stopped and restarted)',
    );
    expect(w.debug.at(-1)).toBe('account switch: api feat/x to work: switched (2 entries moved), its turn interrupted');
  });

  it('not running: recorded for its next start, said so', async () => {
    const { w, sw } = world({ running: false });
    await sw.switchAccount(ID, 'work');
    expect(w.debug[0]).toContain('not running: recorded for its next start');
    expect(w.debug.at(-1)).toBe('account switch: api feat/x to work: recorded (2 entries moved)');
  });

  it('a refusal is said with its status and reason', async () => {
    const { w, sw } = world();
    await sw.switchAccount(ID, 'nobody');
    expect(w.debug).toEqual([expect.stringMatching(/^account switch: api feat\/x to nobody: refused \(\d{3}\): /)]);
  });

  it('every Activity note goes to the log too, the owner question follow-up included', async () => {
    let follow: (() => void) | null = null;
    const done = new Promise<void>((r) => (follow = r));
    const { w, sw } = world({
      carryOn: async () => {
        follow?.();
        return { copied: true, continued: null };
      },
    });
    await sw.switchAccount(ID, 'work');
    await done;
    await new Promise((r) => setTimeout(r, 0));
    expect(w.notes.length).toBeGreaterThan(1);
    for (const [, text] of w.notes) expect(w.debug).toContainEqual(`account switch: api feat/x: ${text}`);
    expect(w.debug.some((l) => l.includes('copy the conversation to the work login'))).toBe(true);
  });

  it('a failure note is marked warn', async () => {
    const { w, sw } = world();
    w.failMove = 'disk full';
    await sw.switchAccount(ID, 'work');
    expect(w.debug.some((l) => l.startsWith('account switch: api feat/x: warn: ') && l.includes('disk full'))).toBe(true);
  });
});

describe('stop → move → start', () => {
  it('the move happens only after the halt, and the resume only after the record', async () => {
    const { w, sw } = world();
    await sw.switchAccount(ID, 'work');
    const at = (x: string) => w.log.findIndex((l) => l.startsWith(x));
    expect(at('halt')).toBeLessThan(at('move'));
    expect(at('move')).toBeLessThan(at('record'));
    expect(at('record')).toBeLessThan(at('resume'));
  });

  it('a halt that fails (its Claude would not stop): nothing moved, nothing recorded, stays on the old account', async () => {
    const { w, sw } = world();
    w.failHalt = 'its agent did not stop within 3 s';
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 502, error: expect.stringContaining("stays on default: couldn't stop its Claude") });
    expect(w.log).toEqual(['halt']);
    expect(w.s?.account).toBeUndefined();
  });

  it('an older host (halt stopped it the old way): moved and recorded, then started from a fresh spec', async () => {
    const { w, sw } = world();
    w.halted = 'stopped';
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: true, outcome: 'switched' });
    expect(w.log).toEqual(['halt', 'move default→work', 'record work', 'resume stopped on work']);
  });

  it('nothing was running by the time it was halted (gone): the files move and the account is recorded, nothing resumed', async () => {
    const { w, sw } = world();
    w.halted = 'gone';
    // Asked while it ran (so 'switched'), but nothing is left to start: the next start uses the new account.
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: true, outcome: 'switched' });
    expect(w.log).toEqual(['halt', 'move default→work', 'record work']);
  });

  it('a failed move and a Claude that then cannot be started again: said, with the old account kept', async () => {
    const { w, sw } = world();
    w.failMove = 'EBUSY';
    w.failRestart = 'spawn failed';
    w.failResumeOnAnyAccount = true;
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 502, error: expect.stringContaining("couldn't start its Claude again") });
    expect(r.ok === false && r.error).toContain('stays on default');
    expect(w.s?.account).toBeUndefined();
  });
});

describe('a failure keeps the old account', () => {
  it('a move that fails: nothing recorded, no restart, its Claude goes on running on the old account', async () => {
    const { w, sw } = world();
    w.failMove = 'EBUSY: resource busy';
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 502, error: expect.stringContaining('stays on default') });
    expect(r.ok === false && r.error).toContain('EBUSY');
    // Halted, the move failed (and rolled itself back): resumed on the OLD account.
    expect(w.log).toEqual(['halt', 'move default→work', 'resume halted on default']);
    expect(w.s?.account).toBeUndefined();
    expect(w.notes).toEqual([['warn', expect.stringContaining("couldn't switch")]]);
    // And it can be tried again.
    w.failMove = null;
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: true, outcome: 'switched' });
  });

  it('a move that fails while not running: the old account stays, 502', async () => {
    const { w, sw } = world({ running: false });
    w.failMove = 'EACCES';
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({
      ok: false,
      status: 502,
      error: expect.stringContaining('stays on default'),
    });
    expect(w.log).toEqual(['move default→work']);
  });

  it('a record that fails after the move: the files are put back', async () => {
    const { w, sw } = world();
    w.failRecord = 'database is locked';
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 502, error: expect.stringContaining('database is locked') });
    expect(w.log).toEqual(['halt', 'move default→work', 'move work→default', 'resume halted on default']);
  });

  it('a restart that fails after the move: the account is recorded (the next start uses it), and it says so', async () => {
    const { w, sw } = world();
    w.failRestart = 'its agent did not stop';
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({
      ok: false,
      status: 502,
      error: expect.stringContaining("moved to the work account, but its Claude couldn't be restarted"),
    });
    expect(w.s?.account).toBe('work');
    expect(w.notes).toEqual([['warn', expect.stringContaining('opening the session starts it on work')]]);
  });

  it('an older host (it restarted by stopping and starting): its note is kept in the outcome text', async () => {
    const world1 = world();
    const sw = createAccountSwitcher({ ...baseDeps(world1.w), resume: async () => 'stopped and started again (an older PTY host)' });
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: true, outcome: 'switched' });
    expect(world1.w.notes[0][1]).toContain('an older PTY host');
  });
});

/** The deps of a world, to override one in a test. */
function baseDeps(w = world().w): AccountSwitchDeps {
  return {
    session: () => w.s,
    beingArchived: () => false,
    accounts: (s) => ({ list: ACCOUNTS, current: s.account ?? 'default' }),
    switchFiles: async () => ({ moved: ['a'] }),
    record: async (s, to) => void (w.s = { ...s, account: to }),
    hostRuns: () => true,
    runningOutside: () => false,
    busy: () => false,
    halt: async () => 'halted',
    resume: async () => {},
    note: (id, text, level) => w.notes.push([level, text]),
  };
}

describe('a rollback that fails is said (review W5)', () => {
  it('a record that fails and a move back that fails too: both in the answer and the Activity note, stuck paths included', async () => {
    const { w, sw } = world();
    w.failRecord = 'database is locked';
    const sw2 = createAccountSwitcher({
      ...baseDeps(w),
      switchFiles: async (s, to) => {
        if ((s.account ?? 'default') === 'work' && to === 'default')
          throw new Error("couldn't move its conversations: 1 put back, 1 could not be: /acc/work/projects/x");
        return { moved: ['a'] };
      },
      record: async () => {
        throw new Error('database is locked');
      },
    });
    const r = await sw2.switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 502 });
    expect(r.ok === false && r.error).toContain('database is locked');
    expect(r.ok === false && r.error).toContain("couldn't all be moved back");
    expect(r.ok === false && r.error).toContain('/acc/work/projects/x');
    expect(w.notes.at(-1)).toEqual(['warn', expect.stringContaining('/acc/work/projects/x')]);
    expect(sw).toBeDefined();
  });
});

describe('another Claude in its folders, an older PTY host (review W2, W4)', () => {
  it('refused before anything stops when another Claude runs in one of the folders it would move', async () => {
    const { w } = world();
    const sw = createAccountSwitcher({
      ...baseDeps(w),
      halt: async () => {
        w.log.push('halt');
        return 'halted';
      },
      othersRunningIn: () => '/wt/api/feat-x',
    });
    const r = await sw.switchAccount(ID, 'work');
    expect(r).toMatchObject({
      ok: false,
      status: 409,
      error: 'stays on default: a Claude outside this session runs in /wt/api/feat-x',
    });
    expect(w.log).toEqual([]);
    expect(w.s?.account).toBeUndefined();
  });

  it('a PTY host from before accounts: refused before halting, nothing changed; not asked when it does not run in the host', async () => {
    const { w } = world();
    const asked: string[] = [];
    const deps = {
      ...baseDeps(w),
      halt: async () => {
        w.log.push('halt');
        return 'halted' as const;
      },
      hostRefusal: async () => {
        asked.push('host');
        return 'the PTY host is from before Claude accounts: run `dirigent pty-host --restart`';
      },
    };
    const r = await createAccountSwitcher(deps).switchAccount(ID, 'work');
    expect(r).toMatchObject({ ok: false, status: 409, error: expect.stringContaining('dirigent pty-host --restart') });
    expect(w.log).toEqual([]);
    expect(w.s?.account).toBeUndefined();
    // Not in the host: nothing to start there now, the account is recorded (the next start says it, ensurePty).
    const r2 = await createAccountSwitcher({ ...deps, hostRuns: () => false }).switchAccount(ID, 'work');
    expect(r2).toMatchObject({ ok: true, outcome: 'recorded' });
    expect(asked).toEqual(['host']);
  });
});

describe('restartsAnyway: a switch being done (the agent restarter folds into it)', () => {
  it('names where it goes while it is done, and nothing before or after', async () => {
    const { w } = world();
    let release!: () => void;
    const sw = createAccountSwitcher({ ...baseDeps(w), halt: () => new Promise((r) => (release = () => r('halted'))) });
    expect(sw.restartsAnyway(ID)).toBeNull();
    const going = sw.switchAccount(ID, 'work');
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(sw.restartsAnyway(ID)).toBe('work');
    release();
    await going;
    expect(sw.restartsAnyway(ID)).toBeNull();
  });
});

describe('accountSwitchNote: the Activity panel (review W6)', () => {
  it('one run per note; a failure fails the run (the dot lights), the rest are done', async () => {
    const { accountSwitchNote } = await import('../../../src/core/sessions/account-switch.js');
    const runs: Array<{ notes: Array<[string, unknown]>; end?: [string, string] }> = [];
    const activity = {
      start: () => {
        const r: (typeof runs)[number] = { notes: [] };
        runs.push(r);
        return {
          note: (text: string, o?: unknown) => void r.notes.push([text, o]),
          done: (t?: string) => void (r.end = ['done', t ?? '']),
          fail: (t: string) => void (r.end = ['fail', t]),
          progress: () => {},
        };
      },
    };
    const note = accountSwitchNote(activity as never, (id) => (id === ID ? 'api feat/x' : null));
    note(ID, 'will move to the work account when its turn ends', 'info');
    note(ID, "couldn't switch: stays on default: EBUSY", 'warn');
    note('gone', 'moved', 'action');
    expect(runs.map((r) => r.end?.[0])).toEqual(['done', 'fail', 'done']);
    expect(runs[1].end?.[1]).toContain('EBUSY');
    expect(runs[1].notes[0]).toEqual(["api feat/x: couldn't switch: stays on default: EBUSY", { level: 'warn', sessionId: ID }]);
    expect(runs[2].notes[0]).toEqual(['gone: moved', { level: 'action', sessionId: undefined }]);
  });
});

/** Asked for: "when switching a Claude account for a session, send continue after the switch is done". */
const carrying = (
  over: Parameters<typeof world>[0] & {
    told?: boolean | Error;
    copied?: boolean;
    held?: 'draft';
    failed?: string | null;
    atStart?: Error | null;
    noAtStart?: boolean;
  } = {},
) => {
  const { w } = world(over);
  const told: string[] = [];
  const follows: string[] = [];
  const consents: string[] = [];
  const since: number[] = [];
  const failedSeen: Array<string | undefined> = [];
  const marked: string[] = [];
  let haltedAt = 0;
  const sw = createAccountSwitcher({
    session: (id) => (w.s && id === ID ? w.s : null),
    beingArchived: () => false,
    accounts: (s) => ({ list: ACCOUNTS, current: s.account ?? 'default' }),
    switchFiles: async () => ({ moved: ['a'] }),
    record: async (s, to) => {
      w.s = { ...s, account: to };
    },
    hostRuns: () => w.running,
    runningOutside: () => false,
    busy: () => w.busy,
    failedTurn: () => over.failed ?? null,
    ...(over.noAtStart
      ? {}
      : {
          awaitStart: async (id: string, to: string, failed: string | null) => {
            if (over.atStart) throw over.atStart;
            marked.push(`${id} to ${to}${failed ? ` after ${failed}` : ''}`);
          },
        }),
    halt: async () => {
      haltedAt = Date.now();
      return 'halted';
    },
    resume: async () => {
      w.log.push('resume');
    },
    note: (_id, text, level) => w.notes.push([level, text]),
    // The follow-up runs after every restart; only an interrupted turn is told to continue.
    carryOn: async (id, from, { interrupted, to, failed }) => {
      follows.push(`${id} to ${to}${interrupted ? ' interrupted' : ''}`);
      failedSeen.push(failed);
      if (!interrupted) return { copied: !!over.copied, continued: null };
      told.push(`${id} after ${w.log.join(',')}`);
      since.push(from);
      if (over.told instanceof Error) throw over.told;
      return { copied: !!over.copied, continued: over.told ?? true, ...(over.held ? { held: over.held } : {}) };
    },
    consent: (id, to) => consents.push(`${id} to ${to}`),
  });
  return { w, sw, told, follows, consents, failedSeen, marked, since: () => since, haltedAt: () => haltedAt };
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the turn a switch interrupted is continued after it', () => {
  it('interrupted by the switch: told to continue once restarted; the answer says so', async () => {
    const { w, sw, told, since, haltedAt } = carrying({ busy: true });
    const before = Date.now();
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 1, interrupted: true, continued: true });
    await settle();
    expect(told).toEqual([`${ID} after resume`]);
    // When the old Claude was stopped: only one started after it counts as ready (restartedReady).
    expect(since()).toHaveLength(1);
    expect(since()[0]).toBeGreaterThanOrEqual(before);
    expect(since()[0]).toBeLessThanOrEqual(haltedAt());
    expect(w.notes).toEqual([
      ['action', expect.stringContaining(CONTINUED)],
      ['action', 'told it to continue'],
    ]);
  });

  // Asked for: "dont continue every session, just interrupted ones".
  it('idle (its turn done): nothing is sent; the follow-up still watches for the owner question', async () => {
    const { sw, told, follows, consents } = carrying();
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 1 });
    await settle();
    expect(told).toEqual([]);
    expect(follows).toEqual([`${ID} to work`]);
    expect(consents).toEqual([`${ID} to work`]);
  });

  it('not running in the host (recorded for its next start): nothing is sent, the say-so is given for its next start', async () => {
    const { sw, told, follows, consents, marked } = carrying({ running: false });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'recorded', moved: 1 });
    await settle();
    expect(told).toEqual([]);
    expect(follows).toEqual([]);
    expect(consents).toEqual([`${ID} to work`]);
    // Its follow-up waits for its next start, however late (the owner question answered there).
    expect(marked).toEqual([`${ID} to work`]);
  });

  it('a switch that fails gives no say-so', async () => {
    const { w } = world({ busy: true });
    const consents: string[] = [];
    const sw = createAccountSwitcher({
      session: (id) => (w.s && id === ID ? w.s : null),
      beingArchived: () => false,
      accounts: (s) => ({ list: ACCOUNTS, current: s.account ?? 'default' }),
      switchFiles: async () => {
        throw new Error('EBUSY');
      },
      record: async () => {},
      hostRuns: () => true,
      runningOutside: () => false,
      busy: () => false,
      halt: async () => 'halted',
      resume: async () => {},
      consent: (id, to) => consents.push(`${id} to ${to}`),
    });
    expect(await sw.switchAccount(ID, 'work')).toMatchObject({ ok: false });
    expect(consents).toEqual([]);
  });

  it('the owner question answered: Activity says Dirigent chose Copy and why', async () => {
    const { w, sw } = carrying({ busy: true, copied: true });
    await sw.switchAccount(ID, 'work');
    await settle();
    expect(w.notes.slice(1)).toEqual([
      ['action', expect.stringContaining('Dirigent answered "Copy … and continue" (you asked for the switch)')],
      ['action', 'told it to continue'],
    ]);
  });

  it('never ready, or the send failed: a warning in Activity, saying what to do', async () => {
    const late = carrying({ busy: true, told: false });
    await late.sw.switchAccount(ID, 'work');
    await settle();
    expect(late.w.notes.at(-1)).toEqual(['warn', expect.stringContaining('send it a message to carry on')]);
    const broken = carrying({ busy: true, told: new Error('queueing it failed (500)') });
    await broken.sw.switchAccount(ID, 'work');
    await settle();
    expect(broken.w.notes.at(-1)).toEqual(['warn', "couldn't tell it to continue: queueing it failed (500)"]);
  });

  it('without a carryOn (the CLI with no dirigent web): as before, the answer says to tell it', async () => {
    const { w, sw } = world({ busy: true });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 2, interrupted: true });
    expect(w.notes).toEqual([['action', expect.stringContaining(INTERRUPTED)]]);
  });
});

// Reported: three sessions stopped on the usage limit, moved with Move all sessions here, restarted and their owner
// question answered — and never told to continue ("Stopped on an API error (rate limit)" for good).
describe('a turn an API error had stopped is continued after a switch', () => {
  it('running and idle on the usage limit: told to continue once restarted, the answer, the note and the log say why', async () => {
    const { w, sw, told, failedSeen } = carrying({ failed: 'rate_limit' });
    expect(await sw.switchAccount(ID, 'work')).toEqual({
      ok: true,
      outcome: 'switched',
      moved: 1,
      continued: true,
      stoppedOn: 'the usage limit',
    });
    await settle();
    expect(told).toEqual([`${ID} after resume`]);
    expect(failedSeen).toEqual(['rate_limit']);
    expect(w.notes).toEqual([
      ['action', expect.stringContaining(stoppedOnContinued('rate_limit'))],
      ['action', 'its turn had stopped on the usage limit: told it to continue'],
    ]);
  });

  it('held behind a draft in its prompt: said so, with why it was told', async () => {
    const { w, sw } = carrying({ failed: 'rate_limit', held: 'draft' });
    await sw.switchAccount(ID, 'work');
    await settle();
    expect(w.notes.at(-1)).toEqual(['info', expect.stringMatching(/^its turn had stopped on the usage limit: `continue` is queued/)]);
  });

  it('working (the switch interrupts it): an interrupted turn, not asked about an earlier error', async () => {
    const { sw, failedSeen } = carrying({ busy: true, failed: 'rate_limit' });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 1, interrupted: true, continued: true });
    await settle();
    expect(failedSeen).toEqual([undefined]);
  });

  it('nothing newer since is the dep’s to say: none (null), nothing is sent', async () => {
    const { sw, told } = carrying({ failed: null });
    expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'switched', moved: 1 });
    await settle();
    expect(told).toEqual([]);
  });

  it('not running (asleep since): recorded for its next start, which is told to continue', async () => {
    const { w, sw, told, marked } = carrying({ running: false, failed: 'rate_limit' });
    expect(await sw.switchAccount(ID, 'work')).toEqual({
      ok: true,
      outcome: 'recorded',
      moved: 1,
      continued: true,
      stoppedOn: 'the usage limit',
    });
    await settle();
    expect(told).toEqual([]);
    expect(marked).toEqual([`${ID} to work after rate_limit`]);
    expect(w.notes).toEqual([
      ['action', expect.stringContaining('its turn had stopped on the usage limit: its next start tells it to continue')],
    ]);
  });

  it('not running, and the mark could not be written (or no dirigent web to act on it): the note says to send a message', async () => {
    for (const over of [{ atStart: new Error('busy db') }, { noAtStart: true }]) {
      const { w, sw, marked } = carrying({ running: false, failed: 'authentication_failed', ...over });
      expect(await sw.switchAccount(ID, 'work')).toEqual({ ok: true, outcome: 'recorded', moved: 1, stoppedOn: 'a login error' });
      expect(marked).toEqual([]);
      expect(w.notes.at(-1)).toEqual(['action', expect.stringContaining('send it a message when you start it, to carry on')]);
    }
  });
});

describe('failedTurnToCarryOn: which stopped turn a switch carries on', () => {
  const row = (failedTurn?: string, state: 'idle' | 'working' | 'needs_input' = 'idle') => ({
    state,
    ...(failedTurn ? { failedTurn } : {}),
  });
  it('the usage limit, a billing or login error, and passing ones (server, overloaded, network): yes, while idle', () => {
    for (const k of ['rate_limit', 'billing_error', 'authentication_failed', 'server_error', 'overloaded', 'unknown'])
      expect(failedTurnToCarryOn(row(k), 'idle')).toBe(k);
  });
  it('an error the same turn would hit again (invalid request, output too long), or one not known: no', () => {
    for (const k of ['invalid_request', 'max_output_tokens', 'something_new']) expect(failedTurnToCarryOn(row(k), 'idle')).toBeNull();
  });
  it('anything newer: no error on the row (a prompt, a later turn), not idle, or shown working (a turn its hooks missed)', () => {
    expect(failedTurnToCarryOn(row(), 'idle')).toBeNull();
    expect(failedTurnToCarryOn(row('rate_limit', 'working'), 'working')).toBeNull();
    expect(failedTurnToCarryOn(row('rate_limit'), 'working')).toBeNull();
    expect(failedTurnToCarryOn(row('rate_limit'), null)).toBeNull();
    expect(failedTurnToCarryOn(null, 'idle')).toBeNull();
  });
  it('words', () => {
    expect(failedTurnWords('rate_limit')).toBe('the usage limit');
    expect(failedTurnWords('max_output_tokens')).toBe('an API error (max output tokens)');
  });
});

// Asked for: a session the switch only recorded, opened later, sat at the owner question; and its turn the limit stopped.
describe('nextStartFollowUp: the follow-up a switch left for a session that was not running', () => {
  const t0 = Date.parse('2026-12-18T13:19:27Z');
  const mark = (failed?: string) => ({ to: 'admin', at: new Date(t0).toISOString(), ...(failed ? { failed } : {}) });
  const idle = { state: 'idle' as const, failedTurn: 'rate_limit' };
  it('started after the switch on the account switched to: due however late — the question, and the continue', () => {
    expect(nextStartFollowUp(mark(), t0 + 51_000, 'admin', null, null)).toEqual({ act: 'follow', failed: null });
    expect(nextStartFollowUp(mark('rate_limit'), t0 + 7 * 24 * 3600_000, 'admin', idle, 'idle')).toEqual({
      act: 'follow',
      failed: 'rate_limit',
    });
  });
  it('a newer turn since (the row no longer says that error, or it shows working): the question only', () => {
    expect(nextStartFollowUp(mark('rate_limit'), t0 + 1000, 'admin', { state: 'idle' }, 'idle')).toEqual({ act: 'follow', failed: null });
    expect(nextStartFollowUp(mark('rate_limit'), t0 + 1000, 'admin', idle, 'working')).toEqual({ act: 'follow', failed: null });
    expect(nextStartFollowUp(mark(), t0 + 1000, 'admin', idle, 'idle')).toEqual({ act: 'follow', failed: null });
  });
  it('an agent from before the switch: wait; on another account now: dropped; no mark: dropped', () => {
    expect(nextStartFollowUp(mark(), t0 - 1, 'admin', null, null)).toEqual({ act: 'wait' });
    expect(nextStartFollowUp(mark(), t0 + 1000, 'default', null, null)).toMatchObject({ act: 'drop' });
    expect(nextStartFollowUp(undefined, t0 + 1000, 'admin', null, null)).toMatchObject({ act: 'drop' });
  });
});

describe('followUpNotes', () => {
  it('a turn an API error had stopped: each continue line says why; without one, as before', () => {
    expect(followUpNotes({ copied: false, continued: true }, 'work', 'rate_limit')).toEqual([
      ['its turn had stopped on the usage limit: told it to continue', 'action'],
    ]);
    expect(followUpNotes({ copied: false, continued: false }, 'work', 'server_error')).toEqual([
      [
        "its turn had stopped on a server error: couldn't tell it to continue (it didn't get ready in time): send it a message to carry on",
        'warn',
      ],
    ]);
    expect(followUpNotes({ copied: false, continued: true }, 'work')).toEqual([['told it to continue', 'action']]);
  });
});

describe('continueWhenReady', () => {
  it('waits until its Claude is at its prompt, then sends "continue" once', async () => {
    let checks = 0;
    const sent: string[] = [];
    const ok = await continueWhenReady(
      'x',
      { ready: () => ++checks >= 3, send: async (id, t) => void sent.push(`${id}:${t}`), sleep: async () => {} },
      { everyMs: 10, timeoutMs: 100 },
    );
    expect(ok).toBe(true);
    expect(sent).toEqual([`x:${CONTINUE_TEXT}`]);
    expect(CONTINUE_TEXT).toBe('continue');
  });

  it('never ready: nothing sent, false', async () => {
    const send = vi.fn();
    expect(await continueWhenReady('x', { ready: () => false, send, sleep: async () => {} }, { everyMs: 10, timeoutMs: 50 })).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
});

/**
 * Reported: "whenever i change claude account, i get a message typed into terminal" — an idle session (its last turn an
 * hour before) was counted as interrupted, and the note's line was typed 13 ms after its Claude restarted and left in its prompt.
 */
describe('interruptedBySwitch', () => {
  it('a turn going on, or waiting on you, as the agent or its status says', () => {
    expect(interruptedBySwitch(null, 'busy')).toBe(true);
    expect(interruptedBySwitch(null, 'waiting')).toBe(true);
    expect(interruptedBySwitch('working', 'idle')).toBe(true);
    expect(interruptedBySwitch('needs_input', null)).toBe(true);
  });

  it('idle, or at its prompt with background commands: not interrupted, whatever its terminal just printed', () => {
    // It takes no terminal output: opening an idle Claude's terminal (a resize) or the switch's menu (a focus change) makes it print.
    expect(interruptedBySwitch('idle', 'idle')).toBe(false);
    expect(interruptedBySwitch('idle', 'shell')).toBe(false);
    expect(interruptedBySwitch(null, null)).toBe(false);
  });
});

describe('restartedReady', () => {
  const SINCE = 1_000_000;
  const host = new Set([10, 20]);
  const old = { pid: 10, state: 'idle' as const, startedAt: SINCE - 3_600_000 };

  it("the old Claude's word doesn't count: still listed idle right after the restart (the lists are seconds old)", () => {
    expect(restartedReady([old], host, SINCE)).toBe(false);
  });

  it('the restarted one at its prompt: ready', () => {
    expect(restartedReady([old, { pid: 20, state: 'idle', startedAt: SINCE + 400 }], host, SINCE)).toBe(true);
  });

  it('the restarted one still starting, not in the host, or not saying when it started: not ready', () => {
    expect(restartedReady([{ pid: 20, state: 'busy', startedAt: SINCE + 400 }], host, SINCE)).toBe(false);
    expect(restartedReady([{ pid: 30, state: 'idle', startedAt: SINCE + 400 }], host, SINCE)).toBe(false);
    expect(restartedReady([{ pid: 20, state: 'idle', startedAt: null }], host, SINCE)).toBe(false);
  });
});
