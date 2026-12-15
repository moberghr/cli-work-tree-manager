import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '../../../src/core/plan/plan-elements.js';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { approvalNote } from '../../../src/core/plan/plan-notes.js';
import { currentPlan, currentRevision } from '../../../src/core/plan/plan-record.js';
import {
  addComment,
  addCriticDoubts,
  answerDecision,
  approve,
  emptyRecord,
  isEmptyRecord,
  isPlanRecord,
  markSeen,
  markThreadsSent,
  MAX_COMMENT_CHARS,
  MAX_CRITIC_DOUBTS,
  MAX_REVISIONS,
  type PlanChange,
  requestChanges,
  resolveThread,
  setCritic,
  setMode,
  submitRevision,
  unansweredDecisions,
  unsentForAgent,
} from '../../../src/core/plan/plan-state.js';
import type { LintFinding, Plan, PlanMode, PlanRecord } from '../../../src/core/plan/plan-types.js';

const NOW = '2026-12-09T10:00:00.000Z';
const LATER = '2026-12-09T11:00:00.000Z';
const LINT: LintFinding[] = [{ id: 'l1', anchor: 'entity:Message', level: 'note', text: 'A note.' }];

/** The accepted result of a transition (fails the test on a refusal). */
function ok<X extends object>(r: PlanChange<X>): Extract<PlanChange<X>, { ok: true }> {
  if (!r.ok) throw new Error(`refused: ${r.error}`);
  return r as Extract<PlanChange<X>, { ok: true }>;
}

/** The refusal's reason (fails the test when it was accepted). */
function refused(r: PlanChange<object>): string {
  if (r.ok) throw new Error('accepted, expected a refusal');
  return r.error;
}

/** Freezes the record all the way down: a transition that changed its input would throw. */
function frozen<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) frozen((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

const plan = (edit?: (p: Plan) => void): Plan => {
  const p = examplePlan();
  edit?.(p);
  return p;
};

/** A record with the example plan submitted as revision 1. */
const submitted = (p: Plan = plan()): PlanRecord => ok(submitRevision(emptyRecord(), p, LINT, NOW)).record;

/** Every decision of the example answered with the agent's default. */
const answered = (r: PlanRecord = submitted()): PlanRecord =>
  [
    ['d1', 'o2'],
    ['d2', 'o1'],
    ['d3', 'o1'],
  ].reduce((rec, [decision, option]) => ok(answerDecision(rec, { decision, option })).record, r);

let n = 0;
const comment = (r: PlanRecord, input: Parameters<typeof addComment>[1], author: 'user' | 'agent' = 'user', id = `t${++n}`) =>
  ok(addComment(r, input, author, NOW, id));

describe('the empty record', () => {
  it('has no mode, no revision, status none, seen', () => {
    expect(emptyRecord()).toEqual({
      mode: null,
      revisions: [],
      status: 'none',
      seen: true,
      threads: [],
      answers: {},
      approved: null,
      critic: null,
    });
    expect(isEmptyRecord(emptyRecord())).toBe(true);
    expect(isEmptyRecord(ok(setMode(emptyRecord(), 'always')).record)).toBe(false);
    expect(currentRevision(emptyRecord())).toBeNull();
    expect(currentPlan(emptyRecord())).toBeNull();
  });
});

describe('submitRevision', () => {
  it('SC1: stores a plan as revision 1, waiting for review, unseen, with its lint', () => {
    const before = frozen(emptyRecord());
    const r = ok(submitRevision(before, plan(), LINT, NOW));
    expect(r.rev).toBe(1);
    expect(r.record).toMatchObject({ status: 'review', seen: false, approved: null, critic: null });
    expect(r.record.revisions).toEqual([{ n: 1, at: NOW, plan: examplePlan(), lint: LINT }]);
    expect(currentRevision(r.record)?.n).toBe(1);
    expect(currentPlan(r.record)?.title).toBe('Scheduled sends from the composer');
    expect(before).toEqual(emptyRecord()); // the input is untouched
  });

  it(`numbers on past the ${MAX_REVISIONS} revisions it keeps`, () => {
    let r = emptyRecord();
    for (let i = 0; i < MAX_REVISIONS + 2; i++) r = ok(submitRevision(r, plan(), [], NOW)).record;
    expect(r.revisions.map((x) => x.n)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(ok(submitRevision(r, plan(), [], NOW)).rev).toBe(13);
  });

  it('drops the answers to decisions or options the new revision no longer has, keeps the rest', () => {
    const r = frozen(
      [
        ['d1', 'o3'],
        ['d2', 'o2'],
        ['d3', 'o2'],
      ].reduce((rec, [decision, option]) => ok(answerDecision(rec, { decision, option, note: 'mine' })).record, submitted()),
    );
    const next = plan((p) => {
      p.decisions = p.decisions.filter((d) => d.id !== 'd3'); // d3 gone
      p.decisions[1].options = p.decisions[1].options.filter((o) => o.id !== 'o2'); // d2's chosen option gone
    });
    const after = ok(submitRevision(r, next, [], LATER)).record;
    expect(after.answers).toEqual({ d1: { option: 'o3', note: 'mine' } });
  });

  it('keeps every thread, also one on an element the new revision does not have', () => {
    const r = frozen(comment(submitted(), { anchor: 'field:Message.sendAfter', body: 'Why drop it?' }).record);
    const next = plan((p) => {
      const message = p.dataModel.entities.find((e) => e.name === 'Message')!;
      message.fields = message.fields.filter((f) => f.name !== 'sendAfter');
    });
    const after = ok(submitRevision(r, next, [], LATER)).record;
    expect(after.threads).toEqual(r.threads);
  });

  it('SC4: a revision after approval reopens it — back to review, approval lifted, unseen, critic cleared', () => {
    const approved = ok(approve(answered(), NOW)).record;
    const withCritic = ok(setCritic(approved, { rev: 1, status: 'done' })).record;
    const r = ok(submitRevision(frozen(withCritic), plan(), [], LATER));
    expect(r.record).toMatchObject({ status: 'review', approved: null, seen: false, critic: null });
    expect(r.record.answers).toEqual(withCritic.answers); // the same decisions: the answers stand
    expect(r.rev).toBe(2);
  });
});

describe('addComment', () => {
  it('is refused with no revision', () => {
    expect(refused(addComment(emptyRecord(), { anchor: 'intent', body: 'x' }, 'user', NOW, 'a'))).toMatch(/no plan/);
  });

  it('puts a comment on an element of the current revision, trimmed, at that revision', () => {
    const r = frozen(submitted());
    const { thread, record } = comment(r, { anchor: 'field:ScheduledMessage.sendAt', body: '  Nullable?  ' }, 'user', 'c1');
    expect(thread).toEqual({ id: 'c1', anchor: 'field:ScheduledMessage.sendAt', rev: 1, author: 'user', body: 'Nullable?', at: NOW });
    expect(record.threads).toEqual([thread]);
  });

  it('refuses an element the revision does not have, no anchor, an empty or too long body, a taken id', () => {
    const r = submitted();
    expect(refused(addComment(r, { anchor: 'entity:Nope', body: 'x' }, 'user', NOW, 'a'))).toMatch(/no element "entity:Nope"/);
    expect(refused(addComment(r, { body: 'x' }, 'user', NOW, 'a'))).toMatch(/none given/);
    expect(refused(addComment(r, { anchor: 'intent', body: '   ' }, 'user', NOW, 'a'))).toMatch(/needs some text/);
    expect(refused(addComment(r, { anchor: 'intent', body: 'x'.repeat(MAX_COMMENT_CHARS + 1) }, 'user', NOW, 'a'))).toMatch(/at most 4000/);
    expect(addComment(r, { anchor: 'intent', body: 'x'.repeat(MAX_COMMENT_CHARS) }, 'user', NOW, 'a').ok).toBe(true);
    const taken = comment(r, { anchor: 'intent', body: 'x' }, 'user', 'dup').record;
    expect(refused(addComment(taken, { anchor: 'intent', body: 'y' }, 'user', NOW, 'dup'))).toMatch(/already/);
  });

  it("a reply — the user's or the agent's — takes its thread's element; only a thread (not a reply) can be replied to", () => {
    const first = comment(submitted(), { anchor: 'step:m3', body: 'Is this safe?' }, 'user', 'root');
    const reply = comment(first.record, { parentId: 'root', anchor: 'intent', body: 'Yes: it copies first.' }, 'agent', 'r1');
    expect(reply.thread).toMatchObject({ id: 'r1', anchor: 'step:m3', parentId: 'root', author: 'agent', rev: 1 });
    expect(refused(addComment(reply.record, { parentId: 'r1', body: 'x' }, 'user', NOW, 'r2'))).toMatch(/no thread r1/);
    expect(refused(addComment(reply.record, { parentId: 'nope', body: 'x' }, 'user', NOW, 'r2'))).toMatch(/no thread nope/);
  });

  it(`refuses a comment or a reply once the record holds ${PLAN_LIMITS.threadMessages} messages, whoever wrote them`, () => {
    const max = PLAN_LIMITS.threadMessages;
    const base = submitted();
    const full = (count: number): PlanRecord => ({
      ...base,
      threads: Array.from({ length: count }, (_, i) => ({
        id: `m${i}`,
        anchor: 'intent',
        rev: 1,
        author: i % 3 === 0 ? ('critic' as const) : ('user' as const),
        body: 'x',
        at: NOW,
      })),
    });
    expect(addComment(full(max - 1), { anchor: 'intent', body: 'the last one' }, 'user', NOW, 'last').ok).toBe(true);
    const r = frozen(full(max));
    expect(refused(addComment(r, { anchor: 'intent', body: 'one more' }, 'user', NOW, 'more'))).toBe(
      `This plan holds ${max} comments and replies, the most it keeps: no more can be added to it.`,
    );
    expect(refused(addComment(r, { parentId: 'm1', body: 'a reply' }, 'agent', NOW, 'more'))).toMatch(/the most it keeps/);
  });
});

describe('resolveThread and markThreadsSent', () => {
  it('resolves a thread and opens it again; refuses a reply or an unknown id', () => {
    const r = comment(
      comment(submitted(), { anchor: 'intent', body: 'a' }, 'user', 'x').record,
      { parentId: 'x', body: 'b' },
      'agent',
      'y',
    ).record;
    const resolved = ok(resolveThread(frozen(r), 'x', true)).record;
    expect(resolved.threads[0].resolved).toBe(true);
    const reopened = ok(resolveThread(resolved, 'x', false)).record;
    expect(reopened.threads[0]).not.toHaveProperty('resolved');
    expect(refused(resolveThread(r, 'y', true))).toMatch(/no thread y/);
    expect(refused(resolveThread(r, 'zzz', true))).toMatch(/no thread zzz/);
  });

  it('stamps the comments not sent yet; one sent before keeps its time; unknown ids are passed over', () => {
    const r = comment(
      comment(submitted(), { anchor: 'intent', body: 'a' }, 'user', 'p').record,
      { anchor: 'intent', body: 'b' },
      'user',
      'q',
    ).record;
    const once = ok(markThreadsSent(frozen(r), ['p'], NOW)).record;
    const twice = ok(markThreadsSent(once, ['p', 'q', 'nope'], LATER)).record;
    expect(twice.threads.map((t) => t.sentAt)).toEqual([NOW, LATER]);
  });
});

describe('answerDecision and unansweredDecisions', () => {
  it('records an answer with its note (trimmed; an empty one left out)', () => {
    const r = frozen(submitted());
    expect(unansweredDecisions(r)).toEqual(['d1', 'd2', 'd3']);
    const a = ok(answerDecision(r, { decision: 'd1', option: 'o3', note: '  Never late.  ' })).record;
    const b = ok(answerDecision(a, { decision: 'd2', option: 'o1', note: '   ' })).record;
    expect(b.answers).toEqual({ d1: { option: 'o3', note: 'Never late.' }, d2: { option: 'o1' } });
    expect(unansweredDecisions(b)).toEqual(['d3']);
    expect(unansweredDecisions(emptyRecord())).toEqual([]);
  });

  it('refuses an unknown decision or option, a long note, no revision, and an approved plan', () => {
    const r = submitted();
    expect(refused(answerDecision(r, { decision: 'd9', option: 'o1' }))).toMatch(/no decision d9/);
    expect(refused(answerDecision(r, { decision: 'd1', option: 'o9' }))).toMatch(/no option o9/);
    expect(refused(answerDecision(r, { decision: 'd1', option: 'o1', note: 'n'.repeat(2001) }))).toMatch(/at most 2000/);
    expect(refused(answerDecision(emptyRecord(), { decision: 'd1', option: 'o1' }))).toMatch(/no plan/);
    const approved = ok(approve(answered(), NOW)).record;
    expect(refused(answerDecision(approved, { decision: 'd1', option: 'o1' }))).toMatch(/approved; request changes/);
  });

  it("an answer whose decision id reads like an object's own key is not mistaken for one", () => {
    const r = submitted(
      plan((p) => {
        p.decisions = [{ ...p.decisions[0], id: 'constructor' }];
      }),
    );
    expect(unansweredDecisions(r)).toEqual(['constructor']);
    expect(refused(approve(r, NOW))).toMatch(/1 decision still needs an answer \(constructor\)/);
  });
});

describe('unsentForAgent', () => {
  it("is the user's unsent comments and the critic's unsent, unresolved doubts — never the agent's", () => {
    let r = submitted();
    r = comment(r, { anchor: 'intent', body: 'mine, unsent' }, 'user', 'u1').record;
    r = comment(r, { anchor: 'intent', body: 'mine, sent' }, 'user', 'u2').record;
    r = ok(markThreadsSent(r, ['u2'], NOW)).record;
    r = comment(r, { parentId: 'u2', body: "the agent's" }, 'agent', 'g1').record;
    let ids = 0;
    r = ok(
      addCriticDoubts(
        r,
        1,
        [
          { anchor: 'intent', level: 'question', text: 'kept' },
          { anchor: 'intent', level: 'blocking', text: 'resolved' },
        ],
        NOW,
        () => `k${++ids}`,
      ),
    ).record;
    r = ok(resolveThread(r, 'k2', true)).record;
    expect(unsentForAgent(r).map((t) => t.id)).toEqual(['u1', 'k1']);
  });
});

describe('requestChanges', () => {
  it('is refused with no revision, and with nothing to send', () => {
    expect(refused(requestChanges(emptyRecord(), NOW))).toMatch(/no plan/);
    expect(refused(requestChanges(answered(), NOW))).toMatch(/nothing to send/); // answers at the defaults are nothing to send
  });

  it('SC6: sends every unsent comment, marks them sent, sets changes; a second time it has nothing to send', () => {
    let r = submitted();
    r = comment(r, { anchor: 'field:ScheduledMessage.sendAt', body: 'Store it in UTC.' }, 'user', 'a1').record;
    r = comment(r, { anchor: 'step:m3', body: 'Say how long the lock lasts.' }, 'user', 'a2').record;
    const out = ok(requestChanges(frozen(r), LATER));
    expect(out.sent).toEqual(['a1', 'a2']);
    expect(out.record).toMatchObject({ status: 'changes', approved: null, seen: true });
    expect(out.record.threads.map((t) => t.sentAt)).toEqual([LATER, LATER]);
    expect(out.note).toContain('Store it in UTC.');
    expect(out.note).toContain('Say how long the lock lasts.');
    expect(refused(requestChanges(out.record, LATER))).toMatch(/nothing to send/);
  });

  it('an answer away from the default is something to send', () => {
    const r = ok(answerDecision(submitted(), { decision: 'd2', option: 'o2', note: 'Teams plan a year ahead.' })).record;
    const out = ok(requestChanges(r, NOW));
    expect(out.sent).toEqual([]);
    expect(out.note).toContain('d2: How far ahead may a message be scheduled? → "One year" (your default: "30 days")');
    expect(out.note).toContain('My note: Teams plan a year ahead.');
    expect(out.note).not.toContain('## My comments');
    expect(out.note).not.toContain('dirigent plan reply'); // no thread to answer
    expect(out.note).toContain('Revise the plan and submit it again with `dirigent plan submit <file>`.');
  });

  it('after approval it reopens the plan: changes, approval lifted', () => {
    const approved = ok(approve(answered(), NOW)).record;
    const r = comment(approved, { anchor: 'risk:x1', body: 'And a test for it.' }).record;
    expect(ok(requestChanges(r, LATER)).record).toMatchObject({ status: 'changes', approved: null });
  });
});

describe('approve (SC7)', () => {
  it('is refused with no revision, and while a decision has no answer — saying how many', () => {
    expect(refused(approve(emptyRecord(), NOW))).toMatch(/no plan/);
    expect(refused(approve(submitted(), NOW))).toBe(
      '3 decisions still need an answer (d1, d2, d3): answer every decision before approving.',
    );
    const two = ok(
      answerDecision(ok(answerDecision(submitted(), { decision: 'd1', option: 'o1' })).record, { decision: 'd3', option: 'o1' }),
    ).record;
    expect(refused(approve(two, NOW))).toMatch(/^1 decision still needs an answer \(d2\)/);
  });

  it('approves the current revision, seen; refused a second time at the same revision', () => {
    const r = ok(approve(frozen(answered()), LATER));
    expect(r.record).toMatchObject({ status: 'approved', approved: { rev: 1, at: LATER }, seen: true });
    expect(refused(approve(r.record, LATER))).toMatch(/Revision 1 is approved already/);
  });

  it('a plan with no decisions is approved at once', () => {
    const r = submitted(plan((p) => (p.decisions = [])));
    expect(ok(approve(r, NOW)).note).not.toContain('## Decisions');
  });

  it("the note lists every decision with the option chosen, marking those not the agent's default, with notes", () => {
    let r = answered();
    r = ok(answerDecision(r, { decision: 'd1', option: 'o3', note: 'Late is worse than never.' })).record;
    r = ok(answerDecision(r, { decision: 'd3', option: 'o1', note: 'Keep their times.' })).record;
    const { note } = ok(approve(r, NOW));
    expect(note.split('\n')[0]).toBe(
      'I approved revision 1 of the plan "Scheduled sends from the composer": you can start implementing it.',
    );
    expect(note).toContain(
      '- d1: A message whose time passed while the worker was down: send it late, or not at all? → "Never send it late" — NOT your default ("Send it if under an hour late"): build it this way.',
    );
    expect(note).toContain('  - My note: Late is worse than never.');
    expect(note).toContain('- d2: How far ahead may a message be scheduled? → "30 days" (your default)');
    expect(note).toContain('- d3: What happens to the pending send-later drafts? → "Move them into scheduled sends (m3)" (your default)');
    expect(note).toContain('  - My note: Keep their times.');
  });

  it('the note names the threads left open, and says to submit a changed plan again and to export it into the PR', () => {
    let r = answered();
    r = comment(r, { anchor: 'entity:Message', body: 'Open one.' }, 'user', 'o1').record;
    r = comment(r, { anchor: 'intent', body: 'Closed one.' }, 'user', 'o2').record;
    r = ok(resolveThread(r, 'o2', true)).record;
    const { note } = ok(approve(r, NOW));
    expect(note).toContain('## Left open');
    expect(note).toContain('- Entity Message (`entity:Message`) — thread `o1` (mine)');
    expect(note).not.toContain('`o2`');
    expect(note).toContain('`dirigent plan submit <file>`');
    expect(note).toContain('`dirigent plan export --format md`');
    expect(approvalNote(ok(approve(r, NOW)).record)).toBe(note);
  });
});

describe('markSeen, setMode, setCritic', () => {
  it('marks it seen', () => {
    expect(ok(markSeen(frozen(submitted()))).record.seen).toBe(true);
  });

  it('sets the mode, or clears it; refuses one that is no mode', () => {
    const r = ok(setMode(frozen(emptyRecord()), 'data-model')).record;
    expect(r.mode).toBe('data-model');
    expect(ok(setMode(r, null)).record.mode).toBeNull();
    expect(refused(setMode(r, 'sometimes' as PlanMode))).toMatch(/no plan mode sometimes/);
  });

  it("sets the critic's state", () => {
    expect(ok(setCritic(frozen(submitted()), { rev: 1, status: 'failed', error: 'timed out' })).record.critic).toEqual({
      rev: 1,
      status: 'failed',
      error: 'timed out',
    });
  });
});

describe('addCriticDoubts', () => {
  it("makes threads by the critic on the revision's elements, an unknown element on intent, at most 8, empty ones skipped", () => {
    let i = 0;
    const doubts = [
      { anchor: 'field:ScheduledMessage.sendAt', level: 'blocking' as const, text: '  Time zones?  ' },
      { anchor: 'entity:Nope', level: 'question' as const, text: 'On no element.' },
      { anchor: 'intent', level: 'question' as const, text: '   ' },
      ...Array.from({ length: 10 }, (_, k) => ({ anchor: 'intent', level: 'question' as const, text: `More ${k}` })),
    ];
    const r = ok(addCriticDoubts(frozen(submitted()), 1, doubts, NOW, () => `k${++i}`));
    expect(r.added).toHaveLength(MAX_CRITIC_DOUBTS);
    expect(r.added[0]).toEqual({
      id: 'k1',
      anchor: 'field:ScheduledMessage.sendAt',
      rev: 1,
      author: 'critic',
      body: 'Time zones?',
      at: NOW,
      level: 'blocking',
    });
    expect(r.added[1]).toMatchObject({ anchor: 'intent', body: 'On no element.', level: 'question' });
    expect(r.added.map((t) => t.body)).not.toContain('');
    expect(r.record.threads).toEqual(r.added);
    expect(r.record.critic).toEqual({ rev: 1, status: 'done' });
  });

  it('leaves the record as it was when a later revision came in meanwhile', () => {
    const r = ok(submitRevision(submitted(), plan(), [], LATER)).record;
    const out = ok(addCriticDoubts(r, 1, [{ anchor: 'intent', level: 'question', text: 'Old.' }], NOW, () => 'x'));
    expect(out.record).toBe(r);
    expect(out.added).toEqual([]);
    expect(out.replaced).toEqual([]);
  });

  it("run again on the same revision, replaces its earlier doubts the user didn't act on; keeps those sent, resolved or replied to", () => {
    const doubt = (text: string) => ({ anchor: 'intent', level: 'question' as const, text });
    let r = ok(addCriticDoubts(submitted(), 1, ['untouched', 'sent', 'resolved', 'replied'].map(doubt), NOW, () => `k${++n}`)).record;
    const [untouched, sent, resolved, replied] = r.threads.map((t) => t.id);
    r = ok(markThreadsSent(r, [sent], NOW)).record;
    r = ok(resolveThread(r, resolved, true)).record;
    r = comment(r, { parentId: replied, body: 'Good point.' }).record;
    // Another revision's doubt, and the user's own comment, are not the critic's of this revision.
    r = comment(r, { anchor: 'intent', body: 'Mine.' }, 'user', 'mine').record;

    const again = ok(addCriticDoubts(frozen(r), 1, [doubt('fresh')], LATER, () => 'k-new'));
    expect(again.replaced).toEqual([untouched]);
    expect(again.added.map((t) => t.id)).toEqual(['k-new']);
    expect(again.record.threads.map((t) => t.body)).toEqual(['sent', 'resolved', 'replied', 'Good point.', 'Mine.', 'fresh']);

    // A run that finds nothing removes the untouched ones all the same.
    const empty = ok(addCriticDoubts(again.record, 1, [], LATER, () => 'never'));
    expect(empty.replaced).toEqual(['k-new']);
    expect(empty.record.threads.some((t) => t.id === 'k-new')).toBe(false);
  });
});

describe('isPlanRecord', () => {
  /** A record with one of everything, as it comes back from the database. */
  function stored(): PlanRecord {
    let r = answered();
    r = comment(r, { anchor: 'intent', body: 'a' }, 'user', 'p').record;
    r = comment(r, { parentId: 'p', body: 'b' }, 'agent', 'q').record;
    r = ok(resolveThread(r, 'p', true)).record;
    r = ok(markThreadsSent(r, ['p'], NOW)).record;
    r = ok(addCriticDoubts(r, 1, [{ anchor: 'intent', level: 'blocking', text: 'c' }], NOW, () => 'k')).record;
    r = ok(setMode(r, 'always')).record;
    r = ok(approve(r, NOW)).record;
    return JSON.parse(JSON.stringify(r)) as PlanRecord;
  }
  /** The stored record with one thing made wrong (`as never`: a value its type doesn't allow). */
  const edit = (change: (r: PlanRecord) => unknown): unknown => {
    const r = stored();
    change(r);
    return r;
  };

  it('accepts the records the transitions make', () => {
    expect(isPlanRecord(emptyRecord())).toBe(true);
    expect(isPlanRecord(stored())).toBe(true);
    expect(isPlanRecord(edit((r) => (r.critic = { rev: 1, status: 'failed', error: 'x' })))).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isPlanRecord(null)).toBe(false);
    expect(isPlanRecord('x')).toBe(false);
    expect(isPlanRecord([])).toBe(false);
    expect(isPlanRecord(edit((r) => (r.mode = 'sometimes' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.status = 'done' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.seen = 'yes' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.threads = {} as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.threads[0].author = 'someone' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.threads[0].rev = '1' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.threads[0].resolved = 'yes' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.threads[2].level = 'huge' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => Reflect.deleteProperty(r.revisions[0], 'lint')))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.revisions[0].n = 1.5)))).toBe(false);
    expect(isPlanRecord(edit((r) => Reflect.deleteProperty(r.revisions[0].plan, 'title')))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.revisions[0].plan.version = 2 as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.revisions[0].plan.dataModel.entities[0].fields = null as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.revisions[0].plan.decisions[0].options = 'o1' as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.answers = [] as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.answers.d1 = { option: 1 } as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.approved = { rev: 1 } as never)))).toBe(false);
    expect(isPlanRecord(edit((r) => (r.critic = { rev: 1, status: 'thinking' } as never)))).toBe(false);
  });
});
