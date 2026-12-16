import { describe, expect, it, vi } from 'vitest';
import {
  carriedOnNote,
  recordCarriedOn,
  takeCarriedOn,
  CARRY_ON_FRESH_MS,
  carryOn,
  doneInterrupted,
  interruptedBy,
  interruptedWaiting,
  pendingInterrupted,
  recordInterrupted,
  unrecordInterrupted,
} from '../../../src/core/pty/restart-carry-on.js';

/** Reported: after a host restart, five sessions that were mid-turn (one at a permission question) sat idle. */
describe('the turns a host restart cut off', () => {
  const terminals = [
    { id: 'a', pid: 20 },
    { id: 'b', pid: 21 },
    { id: 'c', pid: 22 },
    { id: 'd', pid: 23 },
  ];
  const agent = (pid: number, state: 'busy' | 'idle' | 'waiting' | 'shell') => ({ pid, state });

  it('are the host’s own terminals whose agent is mid-turn or waiting on you; never idle, background-only, or outside the host', () => {
    const agents = [agent(20, 'busy'), agent(21, 'waiting'), agent(22, 'idle'), agent(23, 'shell'), agent(30, 'busy')];
    expect(interruptedBy(terminals, agents)).toEqual(['a', 'b']);
  });

  it('are kept until each is dealt with; a stale record is dropped unread', () => {
    const at = new Date('2026-11-30T10:00:00Z');
    recordInterrupted(['a', 'b'], at);
    expect(interruptedWaiting(at.getTime() + 60_000)).toBe(2);
    expect(pendingInterrupted(at.getTime() + 60_000)).toEqual(['a', 'b']);
    expect(pendingInterrupted(at.getTime() + 60_000)).toEqual(['a', 'b']); // read, not taken
    doneInterrupted('a');
    expect(pendingInterrupted(at.getTime() + 60_000)).toEqual(['b']);
    doneInterrupted('b');
    expect(pendingInterrupted(at.getTime() + 60_000)).toEqual([]);
    recordInterrupted(['a'], at);
    expect(interruptedWaiting(at.getTime() + CARRY_ON_FRESH_MS + 1)).toBe(0);
    expect(pendingInterrupted(at.getTime() + CARRY_ON_FRESH_MS + 1)).toEqual([]);
  });

  it('review: a host stopped again before it got to them leaves them for the next one, with the new ones', () => {
    const at = new Date('2026-11-30T10:00:00Z');
    recordInterrupted(['x'], at);
    // The next host hasn't dealt with x yet; it is stopped again with y mid-turn.
    expect(recordInterrupted(['y'], new Date(at.getTime() + 60_000))).toEqual(['x', 'y']);
    expect(pendingInterrupted(at.getTime() + 120_000)).toEqual(['x', 'y']);
    doneInterrupted('x');
    doneInterrupted('y');
  });

  it('review: a stop that failed takes its own out again; an earlier stop’s stay', () => {
    const at = new Date('2026-11-30T10:00:00Z');
    recordInterrupted(['x'], at);
    recordInterrupted(['a', 'b'], at);
    unrecordInterrupted(['a', 'b'], at.getTime());
    expect(pendingInterrupted(at.getTime())).toEqual(['x']);
    doneInterrupted('x');
  });

  it('each is told to continue once its agent is at its prompt, and marked done; not restored or never ready: told nothing', async () => {
    let checks = 0;
    const submit = vi.fn(async () => true);
    const done = vi.fn();
    const out = await carryOn(
      ['a', 'gone', 'slow'],
      {
        pidOf: (id) => (id === 'gone' ? null : 1),
        ready: (id) => id === 'a' && ++checks >= 3, // a is ready on the third look
        submit,
        done,
        sleep: async () => {},
      },
      { everyMs: 1, timeoutMs: 10 },
    );
    expect(out).toEqual({ a: 'told', gone: 'not-restored', slow: 'never-ready' });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith('a', 'continue');
    expect(done.mock.calls.map((c) => c[0]).sort()).toEqual(['a', 'gone', 'slow']);
  });

  it('review: a terminal that ends while it is waited for stops the wait (nothing typed); a submit that fails says so', async () => {
    let alive = true;
    const submit = vi.fn(async () => true);
    const out = await carryOn(
      ['a'],
      {
        pidOf: () => (alive ? 1 : null),
        ready: () => ((alive = false), false),
        submit,
        sleep: async () => {},
      },
      { everyMs: 1, timeoutMs: 100 },
    );
    expect(out).toEqual({ a: 'not-restored' });
    expect(submit).not.toHaveBeenCalled();
    const failed = await carryOn(['a'], { pidOf: () => 1, ready: () => true, submit: async () => false, sleep: async () => {} });
    expect(failed).toEqual({ a: 'failed' });
  });

  it('you were writing in it all along (or sent your own): left to you, not failed; each outcome is told', async () => {
    const outcome = vi.fn();
    const out = await carryOn(['a'], { pidOf: () => 1, ready: () => true, submit: async () => 'left', outcome, sleep: async () => {} });
    expect(out).toEqual({ a: 'left-to-you' });
    expect(outcome).toHaveBeenCalledWith('a', 'left-to-you');
  });

  it('outcomes are kept for dirigent web’s Activity until it takes them, each said in words', () => {
    expect(takeCarriedOn()).toEqual([]);
    recordCarriedOn('a', 'told', new Date('2026-12-16T10:00:00Z'));
    recordCarriedOn('b', 'left-to-you', new Date('2026-12-16T10:00:01Z'));
    expect(takeCarriedOn()).toEqual([
      { id: 'a', how: 'told', at: '2026-12-16T10:00:00.000Z' },
      { id: 'b', how: 'left-to-you', at: '2026-12-16T10:00:01.000Z' },
    ]);
    expect(takeCarriedOn()).toEqual([]);
    expect(carriedOnNote('left-to-you')).toEqual([
      expect.stringMatching(/you were writing in its terminal.*Sending your message carries the turn on/),
      'info',
    ]);
    expect(carriedOnNote('told')[1]).toBe('action');
    expect(carriedOnNote('failed')[1]).toBe('warn');
  });
});
