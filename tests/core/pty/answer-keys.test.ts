import { describe, it, expect } from 'vitest';
import { answerSpecFrom, checkAnswerScreen, isAnswerRefusal } from '../../../src/core/pty/answer-keys.js';

const input = {
  permissionDialog: {
    check: (screen: string) => (screen.includes('Do you want') ? ({ ok: true } as const) : ({ ok: false, reason: 'no-dialog' } as const)),
    keys: { allow: '\r', deny: '\x1b' },
  },
};

describe('answer-keys: an answer checked on the screen, and read off the wire', () => {
  it('the agent’s own check decides; an agent that has none, or a request it can’t read, is refused', () => {
    const request = { tool: 'Bash', detail: 'npm test' };
    expect(checkAnswerScreen(input, ' Do you want to proceed?', { request })).toEqual({ answered: true });
    expect(checkAnswerScreen(input, '❯ ', { request })).toEqual({ answered: false, why: 'no-dialog' });
    expect(checkAnswerScreen(input, '', { questions: [] })).toEqual({ answered: false, why: 'no-reader' });
    const throwing = {
      questionMenu: {
        check: () => {
          throw new Error('bad');
        },
        keys: () => [],
      },
    };
    expect(checkAnswerScreen(throwing, '', { questions: [] })).toEqual({ answered: false, why: 'other-menu' });
  });

  it('a spec has keys and a request or questions; a sane pause', () => {
    expect(answerSpecFrom({ keys: ['\r'], request: { tool: 'Bash', detail: 'x' } })).toEqual({
      keys: ['\r'],
      request: { tool: 'Bash', detail: 'x' },
    });
    expect(answerSpecFrom({ keys: ['1', '\r'], questions: [], gapMs: 300 })).toEqual({ keys: ['1', '\r'], questions: [], gapMs: 300 });
    expect(answerSpecFrom({ keys: ['1'], questions: [], gapMs: 99_999 })).toEqual({ keys: ['1'], questions: [] });
    expect(answerSpecFrom({ keys: [], request: { tool: 'Bash' } })).toBeNull();
    expect(answerSpecFrom({ keys: [1], request: { tool: 'Bash' } })).toBeNull();
    expect(answerSpecFrom({ keys: ['\r'] })).toBeNull();
    expect(answerSpecFrom(null)).toBeNull();
    expect(isAnswerRefusal('draft')).toBe(true);
    expect(isAnswerRefusal('nope')).toBe(false);
  });
});
