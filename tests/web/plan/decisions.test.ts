import { describe, expect, it } from 'vitest';
import { answerDecision, emptyRecord } from '../../../src/core/plan/plan-state.js';
import { choiceLine, decisionState, nextUnanswered, toAnswerLine, withPick } from '../../../src/web/src/state/plan/decisions.js';
import { ok, submitted, wireOf } from './helpers.js';

describe('decisions', () => {
  it('each decision with what holds: the answer when it names an option, else the agent’s default', () => {
    let record = submitted();
    record = ok(answerDecision(record, { decision: 'd1', option: 'o3', note: 'cheaper' }));
    const wire = wireOf(record);
    const [d1, d2] = decisionState(wire);
    expect(d1).toMatchObject({ id: 'd1', defaultId: 'o2', chosen: 'o3', isDefault: false, answered: true, note: 'cheaper' });
    expect(d2).toMatchObject({ id: 'd2', chosen: 'o1', isDefault: true, answered: false });
    expect(d2.note).toBeUndefined();
    // An answer naming an option the revision no longer has does not count.
    expect(decisionState({ ...wire, answers: { d1: { option: 'gone' } } })[0]).toMatchObject({ answered: false, chosen: 'o2' });
    expect(decisionState(wireOf(emptyRecord()))).toEqual([]);
  });
});

describe('answering the decisions', () => {
  const [d1, d2] = decisionState(wireOf(submitted()));
  it('withPick: the option just chosen holds, answered, default or not; an unknown one changes nothing', () => {
    expect(withPick(d1, 'o3')).toMatchObject({ chosen: 'o3', answered: true, isDefault: false });
    expect(withPick(d1, d1.defaultId)).toMatchObject({ chosen: d1.defaultId, answered: true, isDefault: true });
    expect(withPick(d1, undefined)).toBe(d1);
    expect(withPick(d1, 'gone')).toBe(d1);
    expect(d2.answered).toBe(false);
  });
  it('the bar’s count and the line under an answer', () => {
    expect(toAnswerLine(3, 2)).toBe('2 of 3 to answer');
    expect(toAnswerLine(3, 0)).toBe('All 3 answered');
    expect(toAnswerLine(1, 0)).toBe('Answered');
    expect(choiceLine({ answered: false, isDefault: true })).toBe('');
    expect(choiceLine({ answered: true, isDefault: true })).toBe('You chose the agent’s default');
    expect(choiceLine({ answered: true, isDefault: false })).toBe('You chose differently from the agent — it will be told');
  });
  it('nextUnanswered: the next one waiting after the last shown, from the top again; none when all are answered', () => {
    const order = ['d1', 'd2', 'd3'];
    expect(nextUnanswered(order, ['d1', 'd3'])).toBe('d1');
    expect(nextUnanswered(order, ['d1', 'd3'], 'd1')).toBe('d3');
    expect(nextUnanswered(order, ['d1', 'd3'], 'd3')).toBe('d1');
    expect(nextUnanswered(order, ['d3'], 'd3')).toBe('d3');
    expect(nextUnanswered(order, [], 'd1')).toBeNull();
  });
});
