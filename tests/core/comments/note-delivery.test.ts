import { describe, expect, it } from 'vitest';
import { noteDelivery } from '../../../src/core/comments/note-delivery.js';

const base = { author: 'user', hosted: true, pending: 1, live: [] as Array<'busy' | 'idle' | 'waiting' | 'shell' | null>, shown: null };

describe('noteDelivery', () => {
  it("the agent's own word first: idle at its prompt is typed into, even when the hooks still say working (an interrupted turn)", () => {
    expect(noteDelivery({ ...base, live: ['idle'], shown: 'working' })).toBe('typed');
    expect(noteDelivery({ ...base, live: ['shell'], shown: 'working' })).toBe('typed');
  });

  it('mid-turn, or waiting on you (Enter would answer its prompt): left for the turn end', () => {
    expect(noteDelivery({ ...base, live: ['busy'], shown: 'idle' })).toBe('next-turn');
    expect(noteDelivery({ ...base, live: ['waiting'] })).toBe('next-turn');
    // …and when only the hooks' record says it waits on you (the agent says nothing): a recheck must not answer it.
    expect(noteDelivery({ ...base, live: [null], shown: 'needs_input' })).toBe('next-turn');
    expect(noteDelivery({ ...base, shown: 'needs_input' })).toBe('next-turn');
  });

  it('the agent says nothing: the status as the dashboard shows it', () => {
    expect(noteDelivery({ ...base, live: [null], shown: 'working' })).toBe('next-turn');
    expect(noteDelivery({ ...base, shown: 'idle' })).toBe('typed');
    expect(noteDelivery({ ...base, shown: null })).toBe('typed');
  });

  it("nothing to do: a Claude's own reply, no terminal of work's, nothing pending", () => {
    expect(noteDelivery({ ...base, author: 'claude', live: ['idle'] })).toBeNull();
    expect(noteDelivery({ ...base, hosted: false, live: ['idle'] })).toBeNull();
    expect(noteDelivery({ ...base, pending: 0, live: ['idle'] })).toBeNull();
  });
});

describe('what a refused typing means for the note (outcomeOf), and when it is looked at again', () => {
  it('typed; held with why; Dirigent typed a moment ago: that turn carries it; gone: nothing', async () => {
    const { outcomeOf, outcomeFromWire, recheckAfter, HELD_AFTER_MS, RECHECK_AFTER_MS } =
      await import('../../../src/core/comments/note-delivery.js');
    expect(outcomeOf({ typed: true })).toEqual({ delivery: 'typed' });
    expect(outcomeOf({ typed: false, why: 'draft' })).toEqual({ delivery: 'held', held: 'draft' });
    expect(outcomeOf({ typed: false, why: 'typing' })).toEqual({ delivery: 'held', held: 'typing' });
    expect(outcomeOf({ typed: false, why: 'unreadable' })).toEqual({ delivery: 'held', held: 'unreadable' });
    expect(outcomeOf({ typed: false, why: 'old-host' })).toEqual({ delivery: 'held', held: 'old-host' });
    expect(outcomeOf({ typed: false, why: 'dirigent' })).toEqual({ delivery: 'next-turn' });
    expect(outcomeOf({ typed: false, why: 'gone' })).toEqual({ delivery: null });
    // Read back from the route's answer, shape-checked.
    expect(outcomeFromWire({ delivery: 'held', held: 'typing' })).toEqual({ delivery: 'held', held: 'typing' });
    expect(outcomeFromWire({ delivery: 'held', held: 'nonsense' })).toEqual({ delivery: 'held', held: 'draft' });
    expect(outcomeFromWire({ delivery: 'typed' })).toEqual({ delivery: 'typed' });
    expect(outcomeFromWire(null)).toEqual({ delivery: null });
    // Held: soon, then every 30 s, for as long as it waits; a turn's end: 20 s, 90 s, then every 5 min.
    expect([0, 1, 2].map((n) => recheckAfter('held', n))).toEqual(HELD_AFTER_MS.slice(0, 3));
    expect(recheckAfter('held', 500)).toBe(30_000);
    expect([0, 1, 2, 3, 100].map((n) => recheckAfter('next-turn', n))).toEqual([...RECHECK_AFTER_MS, 300_000, 300_000]);
  });
});
