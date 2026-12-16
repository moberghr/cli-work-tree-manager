import { describe, it, expect } from 'vitest';
import {
  AFTER_ENTER_MS,
  AFTER_TYPED_MS,
  DraftRecord,
  ECHO_WAIT_MS,
  PromptGate,
  QUIET_MS,
  typedPart,
  typeWhenFree,
  type TypeOutcome,
} from '../../../src/core/pty/prompt-gate.js';
import type { PromptState } from '../../../src/core/agents/types.js';

/** A gate over a fake PTY: what reached it, a clock, a screen reading the test sets. */
function setup(o: { read?: PromptState | 'none' } = {}) {
  const pty: string[] = [];
  const t = { now: 100_000, output: 0, exited: false, state: ('read' in o ? o.read : 'empty') as PromptState | 'none' };
  const sleeps: Array<() => void> = [];
  const gate = new PromptGate({
    write: (d) => void pty.push(d),
    exited: () => t.exited,
    ...(t.state === 'none' ? {} : { read: () => t.state as PromptState }),
    settled: () => Promise.resolve(),
    lastOutputAt: () => t.output,
    now: () => t.now,
    // Pauses resolve when the test says (`tick`): the typing's own timing is under its control.
    sleep: () => new Promise<void>((r) => sleeps.push(r)),
  });
  const tick = async () => {
    for (let i = 0; i < 20; i++) {
      await Promise.resolve();
      const s = sleeps.shift();
      if (s) s();
    }
    await new Promise((r) => setTimeout(r, 0));
  };
  return { gate, pty, t, tick };
}

/** The agent's own submit, as Claude's: the text, a pause, then Enter, each a write. */
const submit = (text: string) => async (w: (d: string) => Promise<boolean>) => {
  if (!(await w(text))) return false;
  await Promise.resolve();
  return w('\r');
};

describe('typedPart: what of a terminal’s input is someone typing', () => {
  it('replies, focus and mouse reports are not typing; keys, pastes and controls are', () => {
    expect(typedPart('\x1b[I')).toBe('');
    expect(typedPart('\x1b[O\x1b[<35;10;4M')).toBe('');
    expect(typedPart('\x1b[<0;10;4M\x1b[<0;10;4m')).toBe(''); // a click
    expect(typedPart('\x1b[<64;10;4M')).toBe(''); // the wheel
    expect(typedPart('\x1b[?62;22c\x1b]11;rgb:0000/0000/0000\x07')).toBe('');
    expect(typedPart('h')).toBe('h');
    expect(typedPart('\x1b[A')).toBe('\x1b[A');
    expect(typedPart('\x15')).toBe('\x15');
    expect(typedPart('\x1b[200~pasted\x1b[201~')).toBe('\x1b[200~pasted\x1b[201~');
    expect(typedPart('\x1b[Ia')).toBe('a');
  });
});

describe('DraftRecord: the prompt line from your keys, for an agent whose screen is not read', () => {
  const after = (...keys: string[]) => {
    const r = new DraftRecord();
    for (const k of keys) r.feed(k);
    return r.empty;
  };
  it('empty after Enter, Ctrl+C, everything backspaced, Ctrl+U', () => {
    expect(after()).toBe(true);
    expect(after('hello', '\r')).toBe(true);
    expect(after('hel', '\x03')).toBe(true);
    expect(after('ab', '\x7f\x7f')).toBe(true);
    expect(after('abc', '\x15')).toBe(true);
    expect(after('x', '\x1b[13u')).toBe(true); // kitty Enter
  });
  it('a draft while anything is typed, pasted, or not followed — until it is submitted', () => {
    expect(after('h')).toBe(false);
    expect(after('ab', '\x7f')).toBe(false);
    expect(after('\x1b[200~one\ntwo\x1b[201~')).toBe(false);
    expect(after('\x1b[200~split ', 'paste')).toBe(false); // a paste not ended yet
    expect(after('\x1b[A')).toBe(false); // history recalled
    expect(after('\x1b[A', '\x15')).toBe(false); // Ctrl+U after something not followed: still unknown
    expect(after('\x1b[A', '\r')).toBe(true);
    expect(after('line one\\', '\r')).toBe(false); // `\` Enter: a line break, not a submit
    expect(after('a', '\t')).toBe(false);
  });
});

describe('PromptGate: Dirigent types only into a free prompt', () => {
  it('types into an empty prompt nobody is typing at: the text, then Enter', async () => {
    const { gate, pty, tick } = setup();
    const r = await gate.type(submit('NOTE'));
    expect(r.typed).toBe(true);
    await tick();
    expect(await (r as Extract<TypeOutcome, { typed: true }>).done).toBe(true);
    expect(pty).toEqual(['NOTE', '\r']);
  });

  it('not over a draft, not while you type, not over a screen it can’t read', async () => {
    const { gate, pty, t } = setup();
    t.state = 'draft';
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'draft' });
    t.state = null;
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'unreadable' });
    t.state = 'empty';
    gate.input('a');
    t.output = t.now; // drawn
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'typing' });
    t.now += QUIET_MS - 1;
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'typing' });
    t.now += 1;
    expect((await gate.type(submit('N'))).typed).toBe(true);
    expect(pty[0]).toBe('a');
  });

  it('a key the agent has not drawn yet is still being typed (no output since it), up to ECHO_WAIT_MS', async () => {
    const { gate, t } = setup();
    t.output = t.now - 5;
    gate.input('x');
    t.now += QUIET_MS + 10;
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'typing' });
    t.now += ECHO_WAIT_MS;
    expect((await gate.type(submit('N'))).typed).toBe(true);
  });

  it('focus, mouse and replies are not typing', async () => {
    const { gate, pty } = setup();
    gate.input('\x1b[I');
    gate.input('\x1b[<35;3;3M');
    expect((await gate.type(submit('N'))).typed).toBe(true);
    expect(pty.slice(0, 2)).toEqual(['\x1b[I', '\x1b[<35;3;3M']);
  });

  it('the race: your keys while it types are held, and written after its Enter — never merged or submitted', async () => {
    const { gate, pty, t, tick } = setup();
    let release!: () => void;
    const slow = async (w: (d: string) => Promise<boolean>) => {
      await w('NOTE');
      await new Promise<void>((r) => (release = r)); // the 250 ms between text and Enter
      return w('\r');
    };
    const r = await gate.type(slow);
    expect(r.typed).toBe(true);
    gate.input('z'); // you press a key in the middle
    gate.write('\x1b[?1;2c'); // and a reply arrives
    expect(pty).toEqual(['NOTE']);
    // A second note meanwhile is refused: Dirigent is typing.
    expect(await gate.type(submit('OTHER'))).toEqual({ typed: false, why: 'dirigent' });
    release();
    await tick();
    expect(await (r as Extract<TypeOutcome, { typed: true }>).done).toBe(true);
    expect(pty).toEqual(['NOTE', '\r', 'z', '\x1b[?1;2c']);
    // Right after, not again (the agent hasn't said it's busy yet), and your key counts as typing anyway.
    t.now += AFTER_TYPED_MS - 1;
    expect((await gate.type(submit('N'))).typed).toBe(false);
  });

  it('your held keys wait AFTER_ENTER_MS past the Enter, not in its read', async () => {
    const { gate, pty, tick } = setup();
    const r = await gate.type(submit('N'));
    gate.input('k');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(pty).toEqual(['N', '\r']); // Enter in, the pause not over: k still held
    await tick();
    await (r as Extract<TypeOutcome, { typed: true }>).done;
    expect(pty).toEqual(['N', '\r', 'k']);
    expect(AFTER_ENTER_MS).toBeGreaterThan(0);
  });

  it('a terminal that ended is gone; a submit that throws still releases your keys', async () => {
    const { gate, pty, t, tick } = setup();
    const r = await gate.type(async () => {
      throw new Error('x');
    });
    gate.input('q');
    await tick();
    expect(await (r as Extract<TypeOutcome, { typed: true }>).done).toBe(false);
    expect(pty).toEqual(['q']);
    t.exited = true;
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'gone' });
  });

  it('an agent with no reader: the keystroke record decides', async () => {
    const { gate, t, tick } = setup({ read: 'none' });
    const first = await gate.type(submit('N'));
    await tick();
    await (first as Extract<TypeOutcome, { typed: true }>).done;
    t.now += 10 * AFTER_TYPED_MS;
    gate.input('half');
    t.output = t.now;
    t.now += QUIET_MS;
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'draft' });
    gate.input('\x15');
    t.output = t.now;
    t.now += QUIET_MS;
    expect((await gate.type(submit('N'))).typed).toBe(true);
  });

  it('a first prompt: an unreadable screen is free only while you never typed in it', async () => {
    const { gate, t, tick } = setup({ read: null });
    const first = await gate.type(submit('N'), { unreadableOk: true });
    await tick();
    await (first as Extract<TypeOutcome, { typed: true }>).done;
    t.now += 10 * AFTER_TYPED_MS;
    gate.input('a');
    t.output = t.now;
    t.now += QUIET_MS;
    expect(await gate.type(submit('N'), { unreadableOk: true })).toEqual({ typed: false, why: 'unreadable' });
  });
});

describe('typeWhenFree: tried again until the prompt is free, while it still matters', () => {
  it('types once free; stops when no longer ready or the terminal is gone', async () => {
    const answers: TypeOutcome[] = [
      { typed: false, why: 'draft' },
      { typed: false, why: 'typing' },
      { typed: true, done: Promise.resolve(true) },
    ];
    const tries: string[] = [];
    const ok = await typeWhenFree(async (t) => (tries.push(t), answers.shift()!), 'continue', { ready: () => true, sleep: async () => {} });
    expect(ok).toBe('typed');
    expect(tries).toEqual(['continue', 'continue', 'continue']);

    let ready = true;
    const none = await typeWhenFree(async () => ((ready = false), { typed: false, why: 'draft' }), 'continue', {
      ready: () => ready,
      sleep: async () => {},
    });
    expect(none).toBe('left'); // you sent something of your own meanwhile: not typed after it — yours carries on
    expect(await typeWhenFree(async () => ({ typed: false, why: 'gone' }), 'x', { ready: () => true })).toBe('failed');
    expect(await typeWhenFree(async () => ({ typed: true, done: Promise.resolve(false) }), 'x', { ready: () => true })).toBe('failed');
  });

  it('gives up after forMs', async () => {
    let now = 0;
    const r = await typeWhenFree(async () => ({ typed: false, why: 'draft' }), 'x', {
      ready: () => true,
      forMs: 1000,
      now: () => now,
      sleep: async (ms) => void (now += ms),
      everyMs: 300,
    });
    expect(r).toBe('left'); // held by your draft all along: its own send carries the turn on
    expect(now).toBeGreaterThanOrEqual(900);
  });
});

describe('PromptGate.act: answering what the screen shows, as one step', () => {
  it('refused while you type or Dirigent types; else it runs with your keys held until after its keys', async () => {
    const { gate, pty, t, tick } = setup();
    gate.input('a');
    expect(await gate.act(async () => 'x')).toEqual({ acted: false, why: 'typing' });
    t.output = t.now; // drawn
    t.now += QUIET_MS;
    const acting = gate.act(async (w) => {
      await w('1');
      // You press Enter in the middle of it: held, written after.
      gate.input('\r');
      await w('\r');
      return 'answered';
    });
    await tick();
    expect(await acting).toEqual({ acted: true, value: 'answered' });
    expect(pty).toEqual(['a', '1', '\r', '\r']);
    t.exited = true;
    expect(await gate.act(async () => 'x')).toEqual({ acted: false, why: 'gone' });
  });

  it('nothing else of Dirigent’s runs meanwhile; a throwing act still lets your keys through', async () => {
    const { gate, pty, tick } = setup();
    let release!: () => void;
    const first = gate.act(() => new Promise<void>((r) => (release = r)));
    await Promise.resolve();
    expect(await gate.act(async () => 'x')).toEqual({ acted: false, why: 'dirigent' });
    expect(await gate.type(submit('N'))).toEqual({ typed: false, why: 'dirigent' });
    release();
    await tick();
    await first;
    const boom = gate.act(async () => {
      gate.input('k');
      throw new Error('boom');
    });
    await expect(boom).rejects.toThrow('boom');
    expect(pty).toEqual(['k']);
  });
});
