import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESTINATIONS, recognizerOf, webSpeechEngine, type DictationCallbacks } from '../../src/web/src/state/dictation-engine.js';
import { FakeRecognition } from './dictation-fake.js';

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const EDGE = CHROME + ' Edg/142.0.0.0';
const MAC_APP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

afterEach(() => FakeRecognition.reset());

function callbacks() {
  return {
    onInterim: vi.fn(),
    onFinal: vi.fn(),
    onError: vi.fn(),
    onStart: vi.fn(),
    onEnd: vi.fn(),
  } satisfies DictationCallbacks;
}

describe('dictation engine: the Web Speech API', () => {
  it('there or not: SpeechRecognition, or the prefixed one (the macOS app’s WebKit has only that)', () => {
    expect(webSpeechEngine({}, CHROME).available()).toBe(false);
    expect(webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP).available()).toBe(true);
    expect(webSpeechEngine({ SpeechRecognition: FakeRecognition }, CHROME).available()).toBe(true);
  });

  it('who hears the audio: Apple in the macOS app and Safari, Google in Chrome, Microsoft in Edge', () => {
    expect(recognizerOf(MAC_APP)).toBe('apple');
    expect(recognizerOf(CHROME)).toBe('google');
    expect(recognizerOf(EDGE)).toBe('microsoft');
    expect(recognizerOf(CHROME.replace('Chrome/', 'HeadlessChrome/'))).toBe('google');
  });

  it('Chrome with its on-device model: on this computer, and it asks for local recognition', async () => {
    FakeRecognition.available = vi.fn().mockResolvedValue('available');
    const e = webSpeechEngine({ SpeechRecognition: FakeRecognition }, CHROME);
    expect(await e.destination('en-US')).toBe(DESTINATIONS.device);
    expect(FakeRecognition.available).toHaveBeenCalledWith({ langs: ['en-US'], processLocally: true });
    e.start('en-US', callbacks());
    expect(FakeRecognition.last.processLocally).toBe(true);
  });

  it('Chrome without it (or an older Chrome): Google, said as leaving the machine', async () => {
    FakeRecognition.available = vi.fn().mockResolvedValue('downloadable');
    expect(await webSpeechEngine({ SpeechRecognition: FakeRecognition }, CHROME).destination('en-US')).toBe(DESTINATIONS.google);
    FakeRecognition.available = vi.fn().mockRejectedValue(new Error('no'));
    const d = await webSpeechEngine({ SpeechRecognition: FakeRecognition }, CHROME).destination('en-US');
    expect(d.who).toBe('google');
    expect(d.leaves).toBe(true);
    expect(await webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP).destination('en-US')).toBe(DESTINATIONS.apple);
  });

  it('continuous, interim results, the language; interim and final phrases reach the box', () => {
    const e = webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP);
    const cb = callbacks();
    e.start('en-US', cb);
    const r = FakeRecognition.last;
    expect([r.lang, r.continuous, r.interimResults, r.starts]).toEqual(['en-US', true, true, 1]);
    r.hear('run the', false);
    expect(cb.onInterim).toHaveBeenLastCalledWith('run the');
    r.hear('run the tests', true);
    expect(cb.onFinal).toHaveBeenCalledWith('run the tests');
    expect(cb.onInterim).toHaveBeenLastCalledWith('');
  });

  it('restarts across its own end of speech; stop() ends it for good', () => {
    const e = webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP);
    const cb = callbacks();
    vi.useFakeTimers();
    try {
      e.start('en-US', cb);
      const r = FakeRecognition.last;
      vi.advanceTimersByTime(5000);
      r.onend?.();
      expect(r.starts).toBe(2);
      expect(cb.onEnd).not.toHaveBeenCalled();
      e.stop();
      expect(r.aborted).toBe(true);
      r.onend?.();
      expect(r.starts).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('no speech is not a failure; no permission or no service is (fatal: the box falls back to typing)', () => {
    const e = webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP);
    const cb = callbacks();
    e.start('en-US', cb);
    const r = FakeRecognition.last;
    r.onerror?.({ error: 'no-speech' });
    expect(cb.onError).not.toHaveBeenCalled();
    r.fail('not-allowed');
    expect(cb.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'not-allowed', fatal: true }));
    expect(r.starts).toBe(1);
    expect(cb.onEnd).toHaveBeenCalled();
  });

  it('ending at once, over and over, is a loop: it stops instead of restarting forever', () => {
    const e = webSpeechEngine({ webkitSpeechRecognition: FakeRecognition }, MAC_APP);
    const cb = callbacks();
    e.start('en-US', cb);
    const r = FakeRecognition.last;
    for (let i = 0; i < 10; i++) r.onend?.();
    expect(r.starts).toBeLessThanOrEqual(6);
    expect(cb.onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'restart-loop' }));
    expect(cb.onEnd).toHaveBeenCalled();
  });
});
