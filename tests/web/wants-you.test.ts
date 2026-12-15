import { describe, expect, it } from 'vitest';
import { cycleWantsYou, waitingTab } from '../../src/web/src/state/wants-you.js';
import type { InboxSubject } from '../../src/core/status/attention.js';

describe('cycleWantsYou (Alt+I / Alt+Shift+I)', () => {
  const Q = ['a', 'b', 'c'];

  it('goes round all of them forward, wrapping: a → b → c → a (it went a → b → a and never reached c)', () => {
    expect(cycleWantsYou(Q, 'a', 1)).toBe('b');
    expect(cycleWantsYou(Q, 'b', 1)).toBe('c');
    expect(cycleWantsYou(Q, 'c', 1)).toBe('a');
  });

  it('and back: a → c → b → a', () => {
    expect(cycleWantsYou(Q, 'a', -1)).toBe('c');
    expect(cycleWantsYou(Q, 'c', -1)).toBe('b');
    expect(cycleWantsYou(Q, 'b', -1)).toBe('a');
  });

  it('from a session not in the queue (or none open): the first, the last going back', () => {
    expect(cycleWantsYou(Q, 'x', 1)).toBe('a');
    expect(cycleWantsYou(Q, null, 1)).toBe('a');
    expect(cycleWantsYou(Q, 'x', -1)).toBe('c');
  });

  it('nothing waits: nothing', () => {
    expect(cycleWantsYou([], 'a', 1)).toBeNull();
    expect(cycleWantsYou([], null, -1)).toBeNull();
  });

  it('one waits: that one, from it too (the key takes you to what waits in it)', () => {
    expect(cycleWantsYou(['a'], 'a', 1)).toBe('a');
    expect(cycleWantsYou(['a'], 'b', -1)).toBe('a');
  });

  it('a session that left the queue as you opened it (finished work, now seen): on from where it stood', () => {
    // a, b, c waited; Alt+I took you to b, which opening marked seen.
    expect(cycleWantsYou(['a', 'c'], 'b', 1, ['a', 'b', 'c'])).toBe('c');
    expect(cycleWantsYou(['a', 'c'], 'b', -1, ['a', 'b', 'c'])).toBe('a');
    // The last one: round to the first that still waits.
    expect(cycleWantsYou(['a', 'b'], 'c', 1, ['a', 'b', 'c'])).toBe('a');
    // None of the others waits any more: the queue's first.
    expect(cycleWantsYou(['d'], 'b', 1, ['a', 'b', 'c'])).toBe('d');
  });
});

describe('waitingTab: where a session that wants you opens (its Inbox row and Alt+I alike)', () => {
  const since = '2026-12-15T10:00:00Z';

  it('a question: its terminal', () => {
    expect(waitingTab({ attention: { state: 'needs_input', since } } as InboxSubject)).toEqual({ sub: 'term', lastTurn: false });
  });

  it('finished work not looked at: its diff, on the last turn', () => {
    expect(waitingTab({ attention: { state: 'idle', since, seen: false } } as InboxSubject)).toEqual({ sub: 'diff', lastTurn: true });
  });

  it('a plan to review: its Plan tab, before anything else that waits', () => {
    const s = { plan: { status: 'review' }, replyDrafts: 2, localReview: { status: 'ready' } } as InboxSubject;
    expect(waitingTab(s)).toEqual({ sub: 'plan', lastTurn: false });
  });

  it('its own review alone: its Review tab; with something on its PR too: the PR tab', () => {
    expect(waitingTab({ localReview: { status: 'ready' } } as InboxSubject).sub).toBe('review');
    expect(waitingTab({ localReview: { status: 'ready' }, openReviewThreads: 1 } as InboxSubject).sub).toBe('pr');
  });

  it('replies to post, threads, a PR ready or failing: its PR tab', () => {
    expect(waitingTab({ replyDrafts: 1 } as InboxSubject).sub).toBe('pr');
    expect(waitingTab({ prStage: { kind: 'ready' } } as InboxSubject).sub).toBe('pr');
  });

  it('a session that wants nothing (a snoozed one): its terminal, as any move to a session', () => {
    expect(waitingTab({ snoozed: true, attention: { state: 'needs_input', since } } as InboxSubject)).toEqual({
      sub: 'term',
      lastTurn: false,
    });
  });
});
