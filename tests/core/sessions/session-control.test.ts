import { describe, expect, it, vi } from 'vitest';
import {
  answersFromChoices,
  checkAnswers,
  parseDuration,
  pendingQuestions,
  questionsText,
  pendingRequest,
  sendHowText,
  sendToSession,
  waitForTurn,
  MAX_SEND_CHARS,
  type SendDeps,
  type TurnStatus,
} from '../../../src/core/sessions/session-control.js';
import { stillUnsafeMessage } from '../../../src/core/sessions/legacy-unsafe.js';

/** Driving a session from outside its terminal: the policy (session-control.ts), with its I/O faked. */

const deps = (over: Partial<SendDeps> = {}, delivered: 'typed' | 'next-turn' | null = null): SendDeps & { posted: string[] } => {
  const posted: string[] = [];
  return {
    posted,
    post: vi.fn(async (_id: string, body: string) => (posted.push(body), { delivery: delivered })),
    hostRuns: () => false,
    runningOutside: () => false,
    start: vi.fn(async () => true),
    state: () => 'idle',
    archived: () => null,
    ...over,
  };
};
const NOW = () => new Date('2026-10-02T09:00:00Z');

describe('sendToSession', () => {
  it('in the PTY host: says what the comment route did — typed in, or left for the end of the turn (reviewed: not a second look at the state)', async () => {
    const d = deps({ hostRuns: () => true, state: () => 'working' }, 'typed'); // the route typed it; the state read after says otherwise
    expect(await sendToSession('s', '  Run the tests  ', d, { now: NOW })).toEqual({
      ok: true,
      how: 'typed',
      sentAt: '2026-10-02T09:00:00.000Z',
    });
    expect(d.posted).toEqual(['Run the tests']);
    expect(await sendToSession('s', 'x', deps({ hostRuns: () => true }, 'next-turn'))).toMatchObject({ how: 'next-turn' });
    // The host runs it but the route typed nothing (it had nothing pending to nudge): its next turn.
    expect(await sendToSession('s', 'x', deps({ hostRuns: () => true }, null))).toMatchObject({ how: 'next-turn' });
  });

  it('an agent still running as started --unsafe before the retirement is refused, nothing posted (remove next release)', async () => {
    const d = deps({ stillUnsafe: (id) => (id === 's' ? 'old-host' : null), hostRuns: () => true });
    expect(await sendToSession('s', 'Run the tests', d)).toEqual({ ok: false, status: 409, error: stillUnsafeMessage('old-host') });
    expect(stillUnsafeMessage('old-host')).toContain('run `dirigent pty-host --restart`');
    expect(d.posted).toEqual([]);
    expect(d.start).not.toHaveBeenCalled();
    expect(await sendToSession('t', 'x', d)).toMatchObject({ ok: true });
  });

  it('running in a terminal outside work: queued for its next turn there, nothing started', async () => {
    const d = deps({ runningOutside: () => true });
    expect(await sendToSession('s', 'x', d)).toMatchObject({ ok: true, how: 'outside' });
    expect(d.start).not.toHaveBeenCalled();
  });

  it('not running anywhere: its Claude is started for it; a start that fails says the note waits', async () => {
    const d = deps();
    expect(await sendToSession('s', 'x', d)).toMatchObject({ ok: true, how: 'started' });
    expect(d.start).toHaveBeenCalledWith('s');
    expect(await sendToSession('s', 'x', deps({ start: async () => false }))).toMatchObject({
      ok: false,
      status: 502,
      error: expect.stringContaining('queued'),
    });
  });

  it('refused: empty, too long, archived', async () => {
    expect(await sendToSession('s', '   ', deps())).toMatchObject({ ok: false, status: 400 });
    expect(await sendToSession('s', 'x'.repeat(MAX_SEND_CHARS + 1), deps())).toMatchObject({ ok: false, status: 400 });
    // Saying how to bring it back: there is no `work restore` (an agent tried commands until `dirigent tree` worked; `dirigent start` restores it).
    expect(
      await sendToSession('s', 'x', deps({ archived: () => ({ target: 'straumur-backend', branch: 'deploy-monitor' }) })),
    ).toMatchObject({
      ok: false,
      status: 409,
      error: expect.stringContaining('`dirigent start straumur-backend deploy-monitor`'),
    });
  });

  it('says how in a line', () => {
    expect(sendHowText('typed')).toContain('typed into its terminal');
    expect(sendHowText('started')).toContain('started');
    expect(sendHowText('outside')).toContain('outside Dirigent');
    expect(sendHowText('next-turn')).toContain('when the turn ends');
  });
});

describe('waitForTurn', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  };

  it('without `after`: returns as soon as it isn’t working', async () => {
    const statuses: TurnStatus[] = [
      { state: 'working', since: 'x' },
      { state: 'working', since: 'x' },
      { state: 'idle', since: '2026-10-02T09:01:00Z', summary: 'Done.' },
    ];
    const c = clock();
    const r = await waitForTurn('s', { ...c, status: () => statuses.shift() ?? null }, { timeoutMs: 60_000 });
    expect(r).toEqual({ ok: true, status: { state: 'idle', since: '2026-10-02T09:01:00Z', summary: 'Done.' } });
    expect(c.now()).toBe(2000); // two polls
  });

  it('with `after`: the turn before the message doesn’t count; asking you does', async () => {
    const statuses: TurnStatus[] = [
      { state: 'idle', since: '2026-10-02T08:00:00Z' }, // the old turn
      { state: 'working', since: '2026-10-02T09:00:01Z' },
      { state: 'needs_input', since: '2026-10-02T09:00:30Z', summary: 'Bash npm test' },
    ];
    const r = await waitForTurn(
      's',
      { ...clock(), status: () => statuses.shift() ?? null },
      { after: '2026-10-02T09:00:00Z', timeoutMs: 60_000 },
    );
    expect(r).toMatchObject({ ok: true, status: { state: 'needs_input' } });
  });

  it('gives up at the timeout, with the state it saw', async () => {
    const r = await waitForTurn('s', { ...clock(), status: () => ({ state: 'working', since: 'x' }) }, { timeoutMs: 5000 });
    expect(r).toEqual({ ok: false, reason: 'timeout', status: { state: 'working', since: 'x' } });
  });
});

describe('the small helpers', () => {
  it('pendingRequest: only while waiting on a permission prompt', () => {
    const request = { tool: 'Bash', detail: 'npm test' };
    expect(pendingRequest({ state: 'needs_input', request })).toEqual(request);
    expect(pendingRequest({ state: 'needs_input' })).toBeNull(); // a question, not a tool call
    expect(pendingRequest({ state: 'idle', request })).toBeNull();
    expect(pendingRequest(null)).toBeNull();
  });

  it('parseDuration: s, m, h or plain seconds', () => {
    expect(parseDuration('90s')).toBe(90_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('1.5h')).toBe(5_400_000);
    expect(parseDuration('30')).toBe(30_000);
    expect(parseDuration('soon')).toBeNull();
  });
});

describe('answering a question menu', () => {
  const colour = {
    question: 'Pick a colour',
    multiSelect: false,
    options: [{ label: 'Red' }, { label: 'Green', description: 'the calm one' }],
  };
  const size = { question: 'Pick a size', multiSelect: false, options: [{ label: 'S' }, { label: 'L' }] };

  it('--choose: a number among its options picks it; anything else is your words; one per question', () => {
    expect(answersFromChoices([colour], ['2'])).toEqual({ ok: true, answers: [{ option: 2 }] });
    expect(answersFromChoices([colour], ['Purple'])).toEqual({ ok: true, answers: [{ text: 'Purple' }] });
    // Not one of its options: your words.
    expect(answersFromChoices([colour], ['7'])).toEqual({ ok: true, answers: [{ text: '7' }] });
    expect(answersFromChoices([colour, size], ['1', '2'])).toEqual({ ok: true, answers: [{ option: 1 }, { option: 2 }] });
    expect(answersFromChoices([colour, size], ['1'])).toEqual({
      ok: false,
      error: 'it asks 2 questions: give one answer for each, in order',
    });
  });

  it('as sent: an option it has, or words; several-option questions are the terminal’s', () => {
    expect(checkAnswers([colour], [{ option: 3 }])).toEqual({ ok: false, error: '"Pick a colour" has options 1 to 2' });
    expect(checkAnswers([colour], [{ text: '  ' }])).toEqual({ ok: false, error: 'no answer for "Pick a colour"' });
    expect(checkAnswers([colour], [{ text: 'a\nb' }])).toEqual({ ok: true, answers: [{ text: 'a b' }] });
    expect(checkAnswers([{ ...colour, multiSelect: true }], [{ option: 1 }]).ok).toBe(false);
    expect(checkAnswers([colour], 'nope').ok).toBe(false);
  });

  it('what it waits on, and how it is printed', () => {
    expect(pendingQuestions({ state: 'needs_input', questions: [colour] })).toEqual([colour]);
    expect(pendingQuestions({ state: 'working', questions: [colour] })).toBeNull();
    expect(questionsText([colour])).toBe('Pick a colour\n   1. Red\n   2. Green — the calm one\n   or your own words');
  });
});
