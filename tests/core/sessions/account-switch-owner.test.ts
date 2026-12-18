import { describe, expect, it } from 'vitest';
import { claudeOwnerQuestion } from '../../../src/core/agents/claude/owner-question.js';
import {
  answerOwnerQuestion,
  createOwnerAnswers,
  followSwitch,
  loginMatches,
  OWNER_NOT_SHOWN,
  type FollowUpIo,
} from '../../../src/core/sessions/account-switch-owner.js';
import { followUpNotes } from '../../../src/core/sessions/account-switch.js';

const LOGIN = 'ana@example.com (Acme)';
const IDENTITY = { email: 'Ana@Example.com', organization: 'Acme' };

/**
 * A fake Claude Code at that question, as measured on 2.1.345: the menu with the cursor on Exit, Down/Up move it (no
 * wrap), Enter on Exit or Change login ends it, on Copy opens the confirm (cursor on Go Back), Continue there copies.
 */
function fakeClaude(opts: { login?: string; at?: 'menu' | 'prompt'; askOnSend?: boolean } = {}) {
  const login = opts.login ?? LOGIN;
  const st = {
    stage: (opts.at ?? 'menu') as 'menu' | 'confirm' | 'prompt' | 'exited' | 'changing',
    cursor: 0,
    sent: [] as string[],
    keys: [] as string[],
  };
  let askOnSend = !!opts.askOnSend;
  const render = (): string => {
    if (st.stage === 'menu')
      return [
        'This session belongs to another account',
        'Started as    another account',
        `Logged in as  ${login}`,
        `${st.cursor === 0 ? '❯' : ' '} Exit Claude Code`,
        `${st.cursor === 1 ? '❯' : ' '} Change login`,
        `${st.cursor === 2 ? '❯' : ' '} Copy to ${login} and continue`,
        'enter to confirm · esc to exit',
      ].join('\n');
    if (st.stage === 'confirm')
      return [
        `Copy this session to ${login}?`,
        `${st.cursor === 0 ? '❯' : ' '} Continue`,
        `${st.cursor === 1 ? '❯' : ' '} Go Back`,
        'enter to confirm · esc to cancel',
      ].join('\n');
    if (st.stage === 'prompt') return '⏺ hi\n❯ \n  ? for shortcuts';
    return 'Resume this session with:\nclaude --resume x';
  };
  const write = async (k: string) => {
    st.keys.push(k);
    if (st.stage === 'menu') {
      if (k === '\x1b[B') st.cursor = Math.min(2, st.cursor + 1);
      else if (k === '\x1b[A') st.cursor = Math.max(0, st.cursor - 1);
      else if (k === '\r') {
        if (st.cursor === 2) st.stage = 'confirm';
        else st.stage = st.cursor === 0 ? 'exited' : 'changing';
        st.cursor = 1;
      }
    } else if (st.stage === 'confirm') {
      if (k === '\x1b[A') st.cursor = 0;
      else if (k === '\x1b[B') st.cursor = 1;
      else if (k === '\r') {
        st.stage = st.cursor === 0 ? 'prompt' : 'menu';
        st.cursor = 0;
      }
    }
    return true;
  };
  return {
    st,
    io: { screen: async () => render(), write, read: claudeOwnerQuestion, sleep: async () => {} },
    /** A message typed at its prompt: sent, or (askOnSend, once) opens the question and is not sent. */
    send: async (text: string) => {
      if (st.stage !== 'prompt') throw new Error(`typed "${text}" into the ${st.stage} screen`);
      if (askOnSend) {
        askOnSend = false;
        st.stage = 'menu';
        st.cursor = 0;
        return;
      }
      st.sent.push(text);
    },
    ready: () => st.stage === 'prompt',
  };
}

describe('loginMatches', () => {
  it('the same email (case-blind) and organisation', () => {
    expect(loginMatches(LOGIN, IDENTITY)).toBe(true);
    expect(loginMatches('ana@example.com', IDENTITY)).toBe(true);
    expect(loginMatches('ana@example.com (Acme)', { email: 'ana@example.com' })).toBe(true);
  });
  it('another email or organisation: no', () => {
    expect(loginMatches('eve@example.com (Acme)', IDENTITY)).toBe(false);
    expect(loginMatches('ana@example.com (Other)', IDENTITY)).toBe(false);
  });
  it("the account's login not known: the screen's own check is all there is", () => {
    expect(loginMatches(LOGIN, undefined)).toBe(true);
    expect(loginMatches(LOGIN, { organization: 'Acme' })).toBe(true);
  });
});

describe('answerOwnerQuestion', () => {
  it('picks Copy, then Continue: Down, Down, Enter, Up, Enter — the screen read before each key', async () => {
    const c = fakeClaude();
    expect(await answerOwnerQuestion(c.io, IDENTITY)).toEqual({ answered: true });
    expect(c.st.keys).toEqual(['\x1b[B', '\x1b[B', '\r', '\x1b[A', '\r']);
    expect(c.st.stage).toBe('prompt');
  });

  it("another login than the target's: nothing typed", async () => {
    const c = fakeClaude({ login: 'eve@example.com (Acme)' });
    expect(await answerOwnerQuestion(c.io, IDENTITY)).toEqual({ answered: false, why: expect.stringContaining('eve@example.com (Acme)') });
    expect(c.st.keys).toEqual([]);
  });

  it('not on screen: nothing typed', async () => {
    const c = fakeClaude({ at: 'prompt' });
    expect(await answerOwnerQuestion(c.io, IDENTITY)).toEqual({ answered: false, why: OWNER_NOT_SHOWN });
    expect(c.st.keys).toEqual([]);
  });

  it('a screen that turns into something else midway: stops, says so', async () => {
    const c = fakeClaude();
    let reads = 0;
    const io = { ...c.io, screen: async () => (++reads > 1 ? 'something else' : c.io.screen()) };
    expect(await answerOwnerQuestion(io, IDENTITY)).toEqual({ answered: false, why: 'its screen changed while it was being answered' });
    expect(c.st.keys).toEqual(['\x1b[B']);
  });

  it("a terminal that doesn't take the keys: gives up", async () => {
    const c = fakeClaude();
    expect(await answerOwnerQuestion({ ...c.io, write: async () => true }, IDENTITY)).toEqual({
      answered: false,
      why: "it didn't take the keys",
    });
    expect(await answerOwnerQuestion({ ...c.io, write: async () => false }, IDENTITY)).toEqual({
      answered: false,
      why: "its terminal couldn't be reached",
    });
    expect(await answerOwnerQuestion({ ...c.io, screen: async () => null }, IDENTITY)).toEqual({
      answered: false,
      why: "its terminal couldn't be read",
    });
  });
});

describe('createOwnerAnswers: only for the session a switch just moved', () => {
  const setup = (account = 'work') => {
    let now = 1000;
    const c = fakeClaude();
    const answers = createOwnerAnswers({ io: (id) => (id === 's' ? c.io : null), account: () => account, now: () => now });
    return { c, answers, later: (ms: number) => (now += ms) };
  };

  it('no switch: refused, nothing typed', async () => {
    const { c, answers } = setup();
    expect(await answers.answer('s')).toEqual({ answered: false, why: expect.stringContaining('no switch') });
    expect(c.st.keys).toEqual([]);
  });

  it('within the window, on the account switched to: answered, then the say-so is used up', async () => {
    const { c, answers } = setup();
    answers.grant('s', 'work', IDENTITY);
    expect(answers.has('s')).toBe(true);
    expect(await answers.answer('s')).toEqual({ answered: true });
    expect(c.st.stage).toBe('prompt');
    expect(answers.has('s')).toBe(false);
  });

  it('past the window: refused', async () => {
    const { c, answers, later } = setup();
    answers.grant('s', 'work', IDENTITY, 60_000);
    later(60_001);
    expect(answers.has('s')).toBe(false);
    expect(await answers.answer('s')).toMatchObject({ answered: false });
    expect(c.st.keys).toEqual([]);
  });

  it('the session is on another account now (switched again): refused', async () => {
    const { c, answers } = setup('default');
    answers.grant('s', 'work');
    expect(await answers.answer('s')).toEqual({ answered: false, why: 'the session is no longer on work' });
    expect(c.st.keys).toEqual([]);
  });

  it('an identity mismatch: refused, the say-so kept (the user may still answer it)', async () => {
    const { c, answers } = setup();
    answers.grant('s', 'work', { email: 'eve@example.com' });
    expect(await answers.answer('s')).toMatchObject({ answered: false });
    expect(c.st.keys).toEqual([]);
  });

  it('one answer at a time', async () => {
    const { answers } = setup();
    answers.grant('s', 'work');
    const [a, b] = await Promise.all([answers.answer('s'), answers.answer('s')]);
    expect(a).toEqual({ answered: true });
    expect(b).toEqual({ busy: true });
  });
});

describe('followSwitch (a fake host Claude)', () => {
  const wire = (c: ReturnType<typeof fakeClaude>, identity = IDENTITY): FollowUpIo => {
    const answers = createOwnerAnswers({ io: () => c.io, account: () => 'work' });
    answers.grant('s', 'work', identity);
    return {
      asks: async () => claudeOwnerQuestion(await c.io.screen()) !== null,
      answer: (id) => answers.answer(id),
      ready: c.ready,
      send: (_id, text) => c.send(text),
      sleep: async () => {},
    };
  };

  it('interrupted, the question at its start (measured): Copy chosen, then "continue" sent once it is at its prompt', async () => {
    const c = fakeClaude();
    expect(await followSwitch('s', wire(c), { interrupted: true, everyMs: 10, timeoutMs: 1000, afterSendMs: 50 })).toEqual({
      copied: true,
      continued: true,
    });
    expect(c.st.sent).toEqual(['continue']);
  });

  it('idle: Copy chosen, nothing sent', async () => {
    const c = fakeClaude();
    expect(await followSwitch('s', wire(c), { interrupted: false, everyMs: 10, timeoutMs: 1000 })).toEqual({
      copied: true,
      continued: null,
    });
    expect(c.st.sent).toEqual([]);
  });

  it('asked by the message (as reported): answered, then "continue" typed again', async () => {
    const c = fakeClaude({ at: 'prompt', askOnSend: true });
    expect(await followSwitch('s', wire(c), { interrupted: true, everyMs: 10, timeoutMs: 1000, afterSendMs: 50 })).toEqual({
      copied: true,
      continued: true,
    });
    expect(c.st.sent).toEqual(['continue']);
    expect(c.st.stage).toBe('prompt');
  });

  it('the same login (no question): just continued', async () => {
    const c = fakeClaude({ at: 'prompt' });
    expect(await followSwitch('s', wire(c), { interrupted: true, everyMs: 10, timeoutMs: 1000, afterSendMs: 50 })).toEqual({
      copied: false,
      continued: true,
    });
  });

  it("a login that isn't the target's: not answered, never typed into (Enter there would be Exit)", async () => {
    const c = fakeClaude({ login: 'eve@example.com (Acme)' });
    const f = await followSwitch('s', wire(c), { interrupted: true, everyMs: 10, timeoutMs: 1000 });
    expect(f).toEqual({ copied: false, continued: false, unanswered: expect.stringContaining('eve@example.com') });
    expect(c.st.keys).toEqual([]);
    expect(c.st.stage).toBe('menu');
  });

  it('its prompt not free (you are writing in it): `continue` queued, and said so — not "told it to continue"', async () => {
    const c = fakeClaude({ at: 'prompt' });
    const io = { ...wire(c), send: async () => ({ held: 'typing' as const }) };
    expect(await followSwitch('s', io, { interrupted: true, everyMs: 10, timeoutMs: 1000, afterSendMs: 50 })).toEqual({
      copied: false,
      continued: true,
      held: 'typing',
    });
  });

  it('a turn an API error stopped, carried on meanwhile (your own message): Copy chosen, nothing sent', async () => {
    const c = fakeClaude();
    const io = { ...wire(c), stillDue: () => false };
    expect(await followSwitch('s', io, { interrupted: true, everyMs: 10, timeoutMs: 1000 })).toEqual({ copied: true, continued: null });
    expect(c.st.sent).toEqual([]);
    const due = fakeClaude({ at: 'prompt' });
    expect(
      await followSwitch('s', { ...wire(due), stillDue: () => true }, { interrupted: true, everyMs: 10, timeoutMs: 1000, afterSendMs: 50 }),
    ).toEqual({ copied: false, continued: true });
    expect(due.st.sent).toEqual(['continue']);
  });

  it('never ready and no question: not told, after the window', async () => {
    const c = fakeClaude({ at: 'prompt' });
    const io = { ...wire(c), ready: () => false };
    expect(await followSwitch('s', io, { interrupted: true, everyMs: 10, timeoutMs: 50 })).toEqual({ copied: false, continued: false });
  });
});

describe('followUpNotes', () => {
  it('copied, continued: two action lines', () => {
    expect(followUpNotes({ copied: true, continued: true }, 'admin')).toEqual([
      [expect.stringContaining('copy the conversation to the admin login: Dirigent answered "Copy … and continue"'), 'action'],
      ['told it to continue', 'action'],
    ]);
  });
  it('unanswered: one warning saying why and what to do', () => {
    expect(followUpNotes({ copied: false, continued: false, unanswered: 'its screen changed' }, 'admin')).toEqual([
      [expect.stringMatching(/didn't answer: its screen changed\. Answer it in its terminal/), 'warn'],
    ]);
  });
  it('held: what it waits for, never "told it to continue"', () => {
    expect(followUpNotes({ copied: false, continued: true, held: 'typing' }, 'admin')).toEqual([
      [expect.stringContaining('`continue` is queued until you finish typing in its terminal'), 'info'],
    ]);
    expect(followUpNotes({ copied: false, continued: true, held: 'draft' }, 'admin')[0][0]).toMatch(/message you haven't sent/);
    expect(followUpNotes({ copied: false, continued: true, held: 'old-host' }, 'admin')[0][0]).toMatch(/pty-host --restart/);
  });
  it('not ready: the old warning', () => {
    expect(followUpNotes({ copied: false, continued: false }, 'admin')).toEqual([[expect.stringContaining('send it a message'), 'warn']]);
    expect(followUpNotes({ copied: false, continued: null }, 'admin')).toEqual([]);
  });
});
