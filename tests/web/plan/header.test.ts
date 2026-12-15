import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import {
  addComment,
  addCriticDoubts,
  answerDecision,
  approve,
  emptyRecord,
  requestChanges,
  setCritic,
} from '../../../src/core/plan/plan-state.js';
import { planSize, planSizeLine } from '../../../src/core/plan/plan-wire.js';
import { ANSWER_SETTLE_MS } from '../../../src/web/src/state/plan/decisions.js';
import {
  REOPEN_LABEL,
  approveHint,
  approvedLine,
  criticLine,
  deliveryLine,
  staleLine,
  modeChoices,
  planSizeOf,
  planTabMeta,
  reopenQuestion,
  reopenTitle,
  requestChangesLabel,
  revisionLabel,
  sizeLine,
  statusBadge,
} from '../../../src/web/src/state/plan/header.js';
import { AT, MODE, ok, submitted, answeredAll, wireOf } from './helpers.js';

describe('planTabMeta and statusBadge', () => {
  it('say where the plan stands, in a tone; nothing without a plan', () => {
    expect(planTabMeta(undefined)).toBeUndefined();
    expect(planTabMeta({ status: 'review', seen: false, rev: 1, line: '' })).toEqual({ text: 'to review', tone: 'review' });
    expect(planTabMeta({ status: 'changes', seen: true, rev: 2, line: '' })).toEqual({ text: 'changes asked', tone: 'neutral' });
    expect(planTabMeta({ status: 'approved', seen: true, rev: 3, line: '' })).toEqual({ text: 'approved', tone: 'ok' });
    expect(statusBadge('review')).toEqual({ text: 'To review', tone: 'review' });
    expect(statusBadge('changes').text).toBe('Changes asked');
    expect(statusBadge('approved').tone).toBe('ok');
    expect(statusBadge('none').text).toBe('No plan');
  });
});

describe('modeChoices', () => {
  it('Default says what it inherits and from where; the session’s own mode is the value', () => {
    const inherited = modeChoices(MODE);
    expect(inherited.value).toBe('default');
    expect(inherited.options.map((o) => o.value)).toEqual(['default', 'off', 'data-model', 'always']);
    expect(inherited.options[0].label).toBe('Default: when the data model is touched (repo setting)');
    expect(modeChoices({ effective: 'off', own: null, source: 'default', label: 'Off' }).options[0].label).toBe(
      'Default: off (Dirigent’s default)',
    );
    const own = modeChoices({ effective: 'always', own: 'always', source: 'session', label: 'Always' });
    expect(own.value).toBe('always');
    expect(own.options[0].label).toBe('Default (the repo or global setting)');
  });
});

describe('planSizeOf and sizeLine', () => {
  it('measures a plan as core does', () => {
    expect(planSizeOf(examplePlan())).toEqual(planSize(examplePlan()));
  });
  it('says each part with its changes, leaves out a part that is zero, singular for one', () => {
    // With every part there, the same line as core's (the session row's).
    expect(sizeLine(planSize(examplePlan()))).toBe(planSizeLine(planSize(examplePlan())));
    expect(sizeLine(planSize(examplePlan()))).toMatch(/^4 entities \(1 new, 1 changed\) · 3 migration steps \(1 destructive\) · /);
    const one = {
      entities: { total: 1, new: 1, changed: 0, removed: 0 },
      steps: { total: 1, destructive: 0 },
      files: { total: 1, new: 0, changed: 1, removed: 0 },
      decisions: 1,
      behaviours: 1,
    };
    expect(sizeLine(one)).toBe('1 entity (1 new) · 1 migration step · 1 file (~1) · 1 decision');
    const none = {
      entities: { total: 0, new: 0, changed: 0, removed: 0 },
      steps: { total: 0, destructive: 0 },
      files: { total: 2, new: 1, changed: 0, removed: 1 },
      decisions: 0,
      behaviours: 1,
    };
    expect(sizeLine(none)).toBe('2 files (+1 −1)');
  });
});

describe('what holds Approve, the revision and the critic', () => {
  it('Approve says what holds it: the decisions to answer, else the server’s reason; nothing when it can be taken', () => {
    expect(approveHint(wireOf(emptyRecord()))).toBe('');
    const record = submitted();
    expect(approveHint(wireOf(record))).toBe('Answer 3 decisions first');
    const two = ok(answerDecision(ok(answerDecision(record, { decision: 'd1', option: 'o1' })), { decision: 'd2', option: 'o1' }));
    expect(approveHint(wireOf(two))).toBe('Answer the decision first');
    const all = answeredAll(record);
    expect(wireOf(all).canApprove).toBe(true);
    expect(approveHint(wireOf(all))).toBe('');
    const approved = ok(approve(all, AT));
    expect(approveHint(wireOf(approved))).toBe(wireOf(approved).blockers.join(' '));
    expect(approveHint(wireOf(approved))).toMatch(/approved already/);
  });
  it('Request changes says how many comments it would send', () => {
    const record = submitted();
    expect(requestChangesLabel(wireOf(record))).toBe('Request changes');
    const commented = ok(addComment(record, { anchor: 'intent', body: 'shorter?' }, 'user', AT, 'u1'));
    expect(requestChangesLabel(wireOf(commented))).toBe('Request changes (1)');
    expect(wireOf(commented).canRequestChanges).toBe(requestChanges(commented, AT).ok);
  });
  it('names a revision against the latest', () => {
    expect(revisionLabel(1, 3)).toBe('Revision 1 of 3');
  });
  it('the critic’s line: reading, its doubts on which revision, failed or off with a way to run it again, nothing before it ran', () => {
    const record = submitted();
    expect(criticLine(wireOf(record))).toBeNull();
    const running = ok(setCritic(record, { rev: 1, status: 'running' }));
    expect(criticLine(wireOf(running))).toEqual({ text: 'A second agent is reading this plan…', rerun: false, tone: 'neutral' });
    const failed = ok(setCritic(record, { rev: 1, status: 'failed', error: 'timed out' }));
    expect(criticLine(wireOf(failed))).toEqual({ text: 'A second agent could not read it: timed out', rerun: true, tone: 'warn' });
    expect(criticLine(wireOf(ok(setCritic(record, { rev: 1, status: 'off' }))))?.text).toContain('off in Settings');
    expect(criticLine(wireOf(ok(setCritic(record, { rev: 1, status: 'off' }))))?.rerun).toBe(true);
    const offWhy = criticLine(wireOf(ok(setCritic(record, { rev: 1, status: 'off', error: 'no agent found' }))));
    expect(offWhy?.text).toBe('The second read did not run: no agent found');
    expect(offWhy?.text).not.toContain('Settings');
    const doubts = ok(
      addCriticDoubts(
        record,
        1,
        [
          { anchor: 'intent', level: 'question', text: 'a' },
          { anchor: 'entity:User', level: 'blocking', text: 'b' },
        ],
        AT,
        (() => {
          let n = 0;
          return () => `c${++n}`;
        })(),
      ),
    );
    expect(criticLine(wireOf(doubts))).toEqual({ text: 'A second agent read this plan and had 2 doubts.', rerun: false, tone: 'review' });
    const clean = ok(setCritic(record, { rev: 1, status: 'done' }));
    expect(criticLine(wireOf(clean))?.text).toBe('A second agent read this plan and had no doubts.');
    // A critic's run on an earlier revision (a new one clears it in core; the line still says which it read).
    const later = wireOf(submitted({ ...examplePlan(), title: 'Again' }, clean));
    expect(criticLine({ ...later, critic: { rev: 1, status: 'done' } })?.text).toBe(
      'A second agent read this plan (revision 1) and had no doubts.',
    );
  });
});

describe('the header once approved, and reopening', () => {
  it('says the approved state plainly, with the revision and when', () => {
    expect(approvedLine(3, '2 hours ago')).toBe('Approved · revision 3 · 2 hours ago');
    expect(approvedLine(1, '')).toBe('Approved · revision 1');
    expect(REOPEN_LABEL).toBe('Reopen with changes…');
  });

  it("Reopen's tooltip says it sends the comments and holds the edits again, and why it waits when it can't be taken", () => {
    expect(reopenTitle({ canRequestChanges: true })).toMatch(/comments not sent yet.*holds its edits again/);
    expect(reopenTitle({ canRequestChanges: true })).not.toMatch(/Nothing to send/);
    expect(reopenTitle({ canRequestChanges: false })).toMatch(/Nothing to send yet: comment on the plan first\.$/);
  });

  it('the question before reopening counts what goes', () => {
    expect(reopenQuestion({ unsent: 1 })).toBe(
      'Reopen the approved plan? 1 comment goes to the agent, and its edits are held again until you approve its next revision.',
    );
    expect(reopenQuestion({ unsent: 2 })).toMatch(/2 comments go to the agent/);
    expect(reopenQuestion({ unsent: 0 })).toMatch(/Your answers go to the agent/);
  });

  it('an approved plan with critic doubts unsent can be reopened (the server says so), not approved again', () => {
    let r = answeredAll(submitted());
    r = ok(approve(r, AT));
    r = ok(addCriticDoubts(r, 1, [{ anchor: 'intent', level: 'question', text: 'sure?' }], AT, () => 'c1'));
    const w = wireOf(r);
    expect(w.status).toBe('approved');
    expect(w.canApprove).toBe(false);
    expect(w.canRequestChanges).toBe(true);
    expect(requestChangesLabel(w)).toBe('Request changes (1)');
  });

  it('a choice settles 400 ms after the last change before it is sent', () => {
    expect(ANSWER_SETTLE_MS).toBe(400);
  });
});

describe('what an approval or a send-back says, and a failed refresh', () => {
  it('says the agent was told, unless the server says it was not running', () => {
    expect(deliveryLine('approve', { rev: 2 })).toBe('Revision 2 approved: the agent was told, and may edit now.');
    expect(deliveryLine('approve', { rev: 2, delivered: true })).toContain('the agent was told');
    expect(deliveryLine('changes', { rev: 2, sent: 1 })).toBe(
      'Sent back: 1 comment went to the agent with your answers. It revises and submits again.',
    );
    for (const what of ['approve', 'changes'] as const)
      expect(deliveryLine(what, { rev: 2, sent: 3, delivered: false })).toBe(
        'Saved. The agent is not running now: it gets this when it next starts or takes a turn.',
      );
  });
  it('the stale banner carries the reason', () => {
    expect(staleLine('failed (500)')).toBe('Could not refresh this plan: failed (500). What you see may be out of date.');
  });
});
