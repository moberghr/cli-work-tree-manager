import { describe, expect, it } from 'vitest';
import { TYPING_CLASS, TYPING_QUIET_MS, TypingQuiet } from '../../src/web/src/state/typing-quiet.js';

/** Timers the test moves by hand, and a root whose classes it can read. */
function setup() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const classes = new Set<string>();
  const changes: string[] = [];
  const quiet = new TypingQuiet(
    {
      classList: {
        add: (name) => void (classes.add(name), changes.push(`+${name}`)),
        remove: (name) => void (classes.delete(name), changes.push(`-${name}`)),
      },
    },
    {
      set: (fn, ms) => {
        const id = next++;
        pending.set(id, { at: now + ms, fn });
        return id;
      },
      clear: (id) => void pending.delete(id as number),
    },
  );
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...pending]) {
      if (t.at > now) continue;
      pending.delete(id);
      t.fn();
    }
  };
  return { quiet, classes, changes, advance, pending };
}

describe('TypingQuiet', () => {
  it('pauses on the first key and goes on TYPING_QUIET_MS after the last', () => {
    const t = setup();
    t.quiet.key();
    expect(t.classes.has(TYPING_CLASS)).toBe(true);
    t.advance(TYPING_QUIET_MS - 1);
    expect(t.classes.has(TYPING_CLASS)).toBe(true);
    t.advance(1);
    expect(t.classes.has(TYPING_CLASS)).toBe(false);
  });

  it('a key within the pause keeps it, without touching the class again (a change of it is a frame)', () => {
    const t = setup();
    t.quiet.key();
    for (let i = 0; i < 5; i++) {
      t.advance(TYPING_QUIET_MS - 100);
      t.quiet.key();
    }
    expect(t.changes).toEqual([`+${TYPING_CLASS}`]);
    expect(t.pending.size).toBe(1);
    t.advance(TYPING_QUIET_MS);
    expect(t.changes).toEqual([`+${TYPING_CLASS}`, `-${TYPING_CLASS}`]);
    expect(t.pending.size).toBe(0);
  });

  it('end() goes on at once and leaves no timer; with nothing paused it does nothing', () => {
    const t = setup();
    t.quiet.end();
    expect(t.changes).toEqual([]);
    t.quiet.key();
    t.quiet.end();
    expect(t.classes.has(TYPING_CLASS)).toBe(false);
    expect(t.pending.size).toBe(0);
    t.advance(TYPING_QUIET_MS * 2);
    expect(t.changes).toEqual([`+${TYPING_CLASS}`, `-${TYPING_CLASS}`]);
  });

  it('pauses again on the next burst', () => {
    const t = setup();
    t.quiet.key();
    t.advance(TYPING_QUIET_MS);
    t.quiet.key();
    expect(t.classes.has(TYPING_CLASS)).toBe(true);
  });
});
