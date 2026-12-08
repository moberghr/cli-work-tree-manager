import { describe, expect, it } from 'vitest';
import { backgroundChipText, backgroundStopQuestion } from '../../src/web/src/components/Dashboard/BackgroundChip.js';

describe('the background chip on a session’s page', () => {
  const now = 3 * 3_600_000;
  it('says what has run how long with no turn, only when flagged', () => {
    const claudes = {
      inTerminal: 0,
      inApp: 1,
      busy: false,
      duplicate: false,
      state: 'shell' as const,
      stateAt: now - 45 * 60_000,
      backgroundLong: true as const,
    };
    expect(backgroundChipText({ claudes, attention: { background: { what: 'dotnet run', command: true } } } as never, now)).toBe(
      'Background command running 45m: dotnet run',
    );
    expect(backgroundChipText({ claudes: { ...claudes, backgroundLong: undefined } } as never, now)).toBeNull();
    expect(backgroundChipText({ claudes: { ...claudes, state: 'idle' } } as never, now)).toBeNull();
    expect(backgroundChipText({} as never, now)).toBeNull();
  });

  it('Stop asks first, and says a dev server it started on purpose stops too', () => {
    expect(backgroundStopQuestion('feat/x')).toMatch(/feat\/x's agent started/);
    expect(backgroundStopQuestion('feat/x')).toMatch(/dev server/);
  });
});
