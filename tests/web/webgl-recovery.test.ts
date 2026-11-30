import { describe, expect, it } from 'vitest';
import { GlyphCacheReset, WEBGL_LOSS_WINDOW_MS, WEBGL_RETRY_MS, WebglRecovery } from '../../src/web/src/state/webgl-recovery.js';

describe('WebglRecovery', () => {
  it('tries again after a pause, longer each time, and gives up when it keeps losing the context', () => {
    const r = new WebglRecovery();
    expect(r.lost(0)).toBe(WEBGL_RETRY_MS[0]);
    expect(r.lost(5_000)).toBe(WEBGL_RETRY_MS[1]);
    expect(r.lost(20_000)).toBe(WEBGL_RETRY_MS[2]);
    expect(r.lost(90_000)).toBeNull();
  });

  it('forgets old losses: a GPU reset now and then always recovers', () => {
    const r = new WebglRecovery();
    r.lost(0);
    r.lost(1_000);
    r.lost(2_000);
    expect(r.lost(2_000 + WEBGL_LOSS_WINDOW_MS)).toBe(WEBGL_RETRY_MS[0]);
  });
});

describe('GlyphCacheReset', () => {
  const setup = () => {
    const queued: (() => void)[] = [];
    const reset = new GlyphCacheReset((run) => queued.push(run));
    const flush = () => queued.splice(0).forEach((run) => run());
    return { reset, queued, flush };
  };

  it('clears every open terminal in one go, after the event that said so', () => {
    const { reset, flush } = setup();
    const cleared: string[] = [];
    reset.add(() => cleared.push('a'));
    reset.add(() => cleared.push('b'));
    reset.gpuReset();
    expect(cleared).toEqual([]); // xterm rebuilds its renderer first
    flush();
    expect(cleared).toEqual(['a', 'b']);
  });

  it('runs once for a reset that reaches each terminal by itself, and again for the next reset', () => {
    const { reset, queued, flush } = setup();
    let clears = 0;
    reset.add(() => clears++);
    reset.gpuReset();
    reset.gpuReset();
    reset.gpuReset();
    expect(queued).toHaveLength(1);
    flush();
    expect(clears).toBe(1);
    reset.gpuReset();
    flush();
    expect(clears).toBe(2);
  });

  it('leaves out a terminal that has gone, and one that throws does not stop the others', () => {
    const { reset, flush } = setup();
    const cleared: string[] = [];
    const leave = reset.add(() => cleared.push('gone'));
    reset.add(() => {
      throw new Error('disposed');
    });
    reset.add(() => cleared.push('open'));
    leave();
    reset.gpuReset();
    flush();
    expect(cleared).toEqual(['open']);
  });
});
