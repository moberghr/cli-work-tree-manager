// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CUE_CHANGED,
  claimCue,
  createCuePlayer,
  cueForNotify,
  cueKindOf,
  cueLength,
  cueNotes,
  readCueOn,
  writeCueOn,
  type CueAudio,
} from '../../src/web/src/state/cue-sound.js';

beforeEach(() => localStorage.clear());
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

/** An AudioContext with only what the cue uses, recording the notes it was asked to play. */
function fakeAudio(state: 'running' | 'suspended', resumes: 'at once' | 'never' | 'fails' = 'at once') {
  const played: Array<{ type: string; freq: number; peak: number; start: number }> = [];
  const audio = {
    state: state as string,
    currentTime: 1,
    destination: {} as AudioNode,
    resume: vi.fn(() => {
      if (resumes === 'never') return new Promise<void>(() => {});
      if (resumes === 'fails') return Promise.reject(new Error('not allowed'));
      audio.state = 'running';
      return Promise.resolve();
    }),
    createOscillator: () => {
      const osc = {
        type: '',
        freq: 0,
        frequency: { setValueAtTime: (f: number) => (osc.freq = f) },
        connect: () => {},
        start: (t: number) => played.push({ type: osc.type, freq: osc.freq, peak: gain.peak, start: t }),
        stop: () => {},
      };
      return osc as unknown as OscillatorNode;
    },
    createGain: () => {
      gain = {
        peak: 0,
        gain: {
          setValueAtTime: () => {},
          linearRampToValueAtTime: (v: number) => (gain.peak = v),
          exponentialRampToValueAtTime: () => {},
        },
        connect: () => {},
      };
      return gain as unknown as GainNode;
    },
  };
  let gain = { peak: 0 } as { peak: number; gain?: unknown; connect?: unknown };
  return { audio: audio as unknown as CueAudio & { state: string }, played, resume: audio.resume };
}

describe('the cue’s notes', () => {
  it('needs you: A4 then D5, short and quiet — under 0.6 s, peaks between 0.08 and 0.12', () => {
    const notes = cueNotes('needs');
    expect(notes.map((n) => Math.round(n.freq))).toEqual([440, 587]);
    expect(notes[1].at).toBeGreaterThan(notes[0].at);
    expect(cueLength(notes)).toBeLessThan(0.6);
    for (const n of notes) {
      expect(n.peak).toBeGreaterThanOrEqual(0.08);
      expect(n.peak).toBeLessThanOrEqual(0.12);
      expect(['sine', 'triangle']).toContain(n.type);
      expect(n.attack).toBeLessThan(0.03);
      expect(n.decay).toBeCloseTo(0.25, 1);
    }
  });

  it('done: one lower note', () => {
    const notes = cueNotes('done');
    expect(notes).toHaveLength(1);
    expect(notes[0].freq).toBeLessThan(440);
    expect(cueLength(notes)).toBeLessThan(0.6);
  });

  it('only needs input and a finished turn have a sound', () => {
    expect(cueKindOf('needs_input')).toBe('needs');
    expect(cueKindOf('idle')).toBe('done');
    expect(['pr', 'review', 'plan', 'unblocked'].map((k) => cueKindOf(k as never))).toEqual([null, null, null, null]);
  });
});

describe('the switch, per browser', () => {
  it('off by default; on is kept, off forgets it; each change is said', () => {
    expect(readCueOn()).toBe(false);
    const changed = vi.fn();
    window.addEventListener(CUE_CHANGED, changed);
    writeCueOn(true);
    expect(localStorage.getItem('work-web:cue-sound')).toBe('on');
    expect(readCueOn()).toBe(true);
    writeCueOn(false);
    expect(localStorage.getItem('work-web:cue-sound')).toBeNull();
    expect(readCueOn()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    window.removeEventListener(CUE_CHANGED, changed);
  });
});

describe('createCuePlayer', () => {
  it('a running context plays the notes at once; the context is made once, on first use', () => {
    const { audio, played } = fakeAudio('running');
    const make = vi.fn(() => audio);
    const player = createCuePlayer(make);
    expect(make).not.toHaveBeenCalled();
    player.play('needs');
    player.play('done');
    expect(make).toHaveBeenCalledTimes(1);
    expect(played.map((p) => Math.round(p.freq))).toEqual([440, 587, 294]);
    expect(played[0].start).toBeGreaterThanOrEqual(1);
    expect(played[0].peak).toBe(0.1);
  });

  it('a suspended context that starts at once (the switch’s click): it plays', async () => {
    const { audio, played, resume } = fakeAudio('suspended');
    createCuePlayer(() => audio).play('needs');
    await Promise.resolve();
    await Promise.resolve();
    expect(resume).toHaveBeenCalled();
    expect(played).toHaveLength(2);
  });

  it('a context the browser won’t start: silent, never later', async () => {
    vi.useFakeTimers();
    const { audio, played } = fakeAudio('suspended', 'never');
    createCuePlayer(() => audio).play('needs');
    vi.advanceTimersByTime(1000);
    await Promise.resolve();
    expect(played).toHaveLength(0);
    const failing = fakeAudio('suspended', 'fails');
    createCuePlayer(() => failing.audio).play('needs');
    await Promise.resolve();
    await Promise.resolve();
    expect(failing.played).toHaveLength(0);
  });

  it('no Web Audio, or one that throws: silent, no error', () => {
    expect(() => createCuePlayer(() => null).play('needs')).not.toThrow();
    expect(() =>
      createCuePlayer(() => {
        throw new Error('blocked');
      }).play('needs'),
    ).not.toThrow();
    const { audio } = fakeAudio('running');
    const broken = {
      ...audio,
      state: 'running',
      createOscillator: () => {
        throw new Error('closed');
      },
    } as CueAudio;
    expect(() => createCuePlayer(() => broken).play('needs')).not.toThrow();
  });
});

describe('once per event', () => {
  it('the same session’s same news within 2 s is one event: the first tab to claim it plays', async () => {
    let t = 1000;
    const now = () => t;
    expect(await claimCue('s1:needs_input', now)).toBe(true);
    expect(await claimCue('s1:needs_input', now)).toBe(false);
    // Another session, or the same one's next event later on: its own.
    expect(await claimCue('s2:needs_input', now)).toBe(true);
    // Another tab, the same two events in the same order: neither again (each is remembered, not only the last).
    expect(await claimCue('s1:needs_input', now)).toBe(false);
    expect(await claimCue('s2:needs_input', now)).toBe(false);
    t += 2500;
    expect(await claimCue('s2:needs_input', now)).toBe(true);
  });

  it('cueForNotify: nothing while off; on, the kind’s sound once', async () => {
    const play = vi.fn();
    cueForNotify({ sessionId: 'a', kind: 'needs_input' }, play);
    await new Promise((r) => setTimeout(r, 0));
    expect(play).not.toHaveBeenCalled();
    writeCueOn(true);
    cueForNotify({ sessionId: 'a', kind: 'needs_input' }, play);
    cueForNotify({ sessionId: 'a', kind: 'needs_input' }, play);
    cueForNotify({ sessionId: 'a', kind: 'pr' }, play);
    cueForNotify({ sessionId: 'b', kind: 'idle' }, play);
    await new Promise((r) => setTimeout(r, 0));
    expect(play.mock.calls).toEqual([['needs'], ['done']]);
  });
});
