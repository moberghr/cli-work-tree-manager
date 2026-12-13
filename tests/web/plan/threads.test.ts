import { describe, expect, it } from 'vitest';
import { addComment, addCriticDoubts, emptyRecord, requestChanges, resolveThread } from '../../../src/core/plan/plan-state.js';
import {
  CRITIC_EXPLAINER,
  authorName,
  commentButtonLabel,
  elementLabels,
  excerpt,
  resolvedLine,
  threadGroup,
  threadGroups,
  threadStartsOpen,
  threadState,
  unsentIn,
  orphanThreads,
  threadCounts,
  threadsByAnchor,
} from '../../../src/web/src/state/plan/threads.js';
import { AT, ok, submitted, wireOf, thread } from './helpers.js';

describe('threads', () => {
  const list = [
    thread({ id: 'a', anchor: 'intent' }),
    thread({ id: 'b', anchor: 'entity:User', author: 'critic', level: 'blocking' }),
    thread({
      id: 'c',
      anchor: 'intent',
      resolved: true,
      sent: true,
      replies: [{ id: 'c1', author: 'user', body: 'ok', at: AT, sent: false }],
    }),
    thread({ id: 'd', anchor: 'entity:Gone', inPlan: false, author: 'critic', resolved: true }),
    thread({ id: 'e', anchor: 'risk:x1', author: 'agent', sent: true }),
  ];
  it('groups by element in the order they were started', () => {
    const by = threadsByAnchor(list);
    expect([...by.keys()]).toEqual(['intent', 'entity:User', 'entity:Gone', 'risk:x1']);
    expect(by.get('intent')!.map((t) => t.id)).toEqual(['a', 'c']);
  });
  it('counts open and the critic’s open', () => {
    expect(threadCounts(list)).toEqual({ open: 3, critic: 1 });
    expect(threadCounts([])).toEqual({ open: 0, critic: 0 });
  });
  it('the orphans are on elements the current revision no longer has', () => {
    expect(orphanThreads(list).map((t) => t.id)).toEqual(['d']);
  });
  it('agrees with the server on what would be sent', () => {
    let record = submitted();
    record = ok(addComment(record, { anchor: 'entity:User', body: 'is this right?' }, 'user', AT, 'u1'));
    record = ok(addCriticDoubts(record, 1, [{ anchor: 'intent', level: 'question', text: 'why?' }], AT, () => 'c1'));
    const wire = wireOf(record);
    expect(wire.threads.reduce((n, t) => n + unsentIn(t), 0)).toBe(wire.unsent);
  });
});

describe('the threads as the page shows them', () => {
  const agentReply = { id: 'r1', author: 'agent' as const, body: 'Because of time zones.', at: AT, sent: true };
  const mine = thread({ id: 'mine' }); // the user's, not sent
  const sentMine = thread({ id: 'sent', sent: true }); // sent, no answer yet
  const answered = thread({ id: 'answered', sent: true, replies: [agentReply] });
  const myReply = thread({
    id: 'reply',
    sent: true,
    replies: [agentReply, { id: 'r2', author: 'user', body: 'Fine, but say so.', at: AT, sent: false }],
  });
  const doubt = thread({ id: 'doubt', author: 'critic', level: 'blocking' });
  const keptBack = thread({ id: 'kept', author: 'critic', level: 'question', resolved: true });
  const sentDoubt = thread({ id: 'sentDoubt', author: 'critic', level: 'question', sent: true });
  const done = thread({ id: 'done', sent: true, resolved: true, replies: [agentReply] });
  const all = [mine, sentMine, answered, myReply, doubt, keptBack, sentDoubt, done];

  it('unsentIn counts what Request changes would send of a thread: its first message and the user’s replies', () => {
    expect(all.map(unsentIn)).toEqual([1, 0, 0, 1, 1, 0, 0, 0]);
    // A resolved comment of the user's still goes (the server sends it either way).
    expect(unsentIn(thread({ resolved: true }))).toBe(1);
  });
  it('threadGroup: to send, else resolved, else who spoke last', () => {
    expect(all.map(threadGroup)).toEqual(['send', 'waiting', 'replied', 'send', 'send', 'resolved', 'waiting', 'resolved']);
  });
  it('threadStartsOpen: unresolved, and the critic’s, or something to send, or the agent’s answer waiting', () => {
    expect(all.filter(threadStartsOpen).map((t) => t.id)).toEqual(['mine', 'answered', 'reply', 'doubt', 'sentDoubt']);
  });
  it('threadGroups: in order, empty ones left out, the To send count the messages, the resolved folded', () => {
    const groups = threadGroups(all, 3);
    expect(groups.map((g) => [g.key, g.title, g.count, g.folded])).toEqual([
      ['send', 'To send', 3, false],
      ['waiting', 'Waiting on the agent', 2, false],
      ['replied', 'Agent replied', 1, false],
      ['resolved', 'Resolved', 2, true],
    ]);
    expect(groups[0].threads.map((t) => t.id)).toEqual(['mine', 'reply', 'doubt']);
    expect(threadGroups([sentMine], 0).map((g) => g.key)).toEqual(['waiting']);
    expect(threadGroups([], 0)).toEqual([]);
  });
  it('unsentIn summed agrees with the wire’s count of what would go', () => {
    let record = submitted();
    record = ok(addComment(record, { anchor: 'entity:ScheduledMessage', body: 'is this right?' }, 'user', AT, 'u1'));
    record = ok(
      addCriticDoubts(
        record,
        1,
        [
          { anchor: 'intent', level: 'question', text: 'why?' },
          { anchor: 'step:m3', level: 'blocking', text: 'locks the table' },
        ],
        AT,
        (() => {
          let n = 0;
          return () => `c${++n}`;
        })(),
      ),
    );
    record = ok(resolveThread(record, 'c1', true));
    const before = wireOf(record);
    expect(before.threads.reduce((n, t) => n + unsentIn(t), 0)).toBe(before.unsent);
    expect(before.unsent).toBe(2);
    // Sent: nothing left to send; the agent answers; the user replies, which is to send again.
    record = ok(requestChanges(record, AT));
    record = ok(addComment(record, { parentId: 'u1', body: 'Done.' }, 'agent', AT, 'a1'));
    expect(threadGroups(wireOf(record).threads, 0).find((g) => g.key === 'send')).toBeUndefined();
    expect(threadGroup(wireOf(record).threads.find((t) => t.id === 'u1')!)).toBe('replied');
    record = ok(addComment(record, { parentId: 'u1', body: 'Thanks, but also…' }, 'user', AT, 'u2'));
    const after = wireOf(record);
    expect(after.threads.reduce((n, t) => n + unsentIn(t), 0)).toBe(after.unsent);
    expect(after.unsent).toBe(1);
  });
  it('threadState: what goes, what went, what the critic said and you dropped; nothing for an agent’s own', () => {
    expect(threadState(mine)).toEqual({ text: 'Not sent yet — goes with Request changes', kind: 'send' });
    expect(threadState(doubt)?.kind).toBe('send');
    expect(threadState(myReply)?.kind).toBe('send');
    expect(threadState(sentMine)).toEqual({ text: 'Sent to the agent', kind: 'sent' });
    expect(threadState(answered)).toEqual({ text: 'Sent to the agent · it replied', kind: 'sent' });
    expect(threadState(sentDoubt)?.text).toBe('Sent to the agent');
    expect(threadState(keptBack)).toEqual({ text: 'Resolved — kept back from the agent', kind: 'kept' });
    expect(threadState(thread({ author: 'agent', sent: true }))).toBeNull();
  });
  it('authors, the folded line, an excerpt, the button’s label, the critic’s word', () => {
    expect([authorName('user'), authorName('agent'), authorName('critic')]).toEqual(['You', 'Agent', 'Critic']);
    expect(resolvedLine(done)).toBe('Resolved · 2 messages');
    expect(resolvedLine(keptBack)).toBe('Resolved · 1 message');
    expect(excerpt('\n\n## Why a timestamp?\nmore')).toBe('Why a timestamp?');
    expect(excerpt('> quoted')).toBe('quoted');
    expect(excerpt('- a point')).toBe('a point');
    expect(excerpt('2. second')).toBe('second');
    expect(excerpt('Is **this** stored in UTC? The `sendAt` column, see [the doc](http://x/y).')).toBe(
      'Is this stored in UTC? The sendAt column, see the doc.',
    );
    expect(excerpt('an _emphasised_ word, but send_after and a*b stay')).toBe('an emphasised word, but send_after and a*b stay');
    expect(excerpt('')).toBe('');
    expect(excerpt('word '.repeat(40), 20).length).toBeLessThanOrEqual(20);
    expect(commentButtonLabel('ScheduledMessage.sendAt', 0)).toBe('Comment on ScheduledMessage.sendAt');
    expect(commentButtonLabel('Intent', 1)).toBe('1 comment on Intent');
    expect(commentButtonLabel('Intent', 2, true)).toBe('2 comments on Intent, a doubt from the critic');
    expect(CRITIC_EXPLAINER).toMatch(/^A second agent read the plan before you\./);
  });
  it('elementLabels: the current revision’s, by id; none before a plan', () => {
    const labels = elementLabels(wireOf(submitted()));
    expect(labels.get('intent')).toBeTruthy();
    expect(labels.get('field:ScheduledMessage.sendAt')).toContain('sendAt');
    expect(labels.size).toBe(wireOf(submitted()).current!.elements.length);
    expect(elementLabels(wireOf(emptyRecord())).size).toBe(0);
  });
});
