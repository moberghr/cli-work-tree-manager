import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { CALL_MARKS, callGuides, callWhere } from '../../../src/web/src/state/plan/code.js';

describe('the call trees', () => {
  const tree = (id: string) => examplePlan().code.behaviours.find((b) => b.id === id)!.calls;
  it('callGuides on the example: ├ until a parent’s last child, └ there; a rail where an ancestor carries on', () => {
    // b2: c1 › c2, c3, c4 › c5, c6 — c5 is c4's only child, and c6 comes after it at depth 1.
    expect(callGuides(tree('b2'))).toEqual([
      { rails: [], last: false, kids: true },
      { rails: [], last: false, kids: false },
      { rails: [], last: false, kids: false },
      { rails: [], last: false, kids: true },
      { rails: [true], last: true, kids: false },
      { rails: [], last: true, kids: false },
    ]);
    // b1: c1 › c2, c3 › c4, c5 — c3 is the last at depth 1, so no rail runs past it.
    expect(callGuides(tree('b1')).map((g) => [g.rails, g.last])).toEqual([
      [[], false],
      [[], false],
      [[], true],
      [[false], false],
      [[false], true],
    ]);
  });
  it('callGuides: two roots, a deeper tree, nothing', () => {
    const g = callGuides([0, 1, 2, 2, 0, 1].map((depth) => ({ depth })));
    expect(g.map((x) => x.last)).toEqual([false, true, false, true, false, true]);
    expect(g[2].rails).toEqual([false]);
    expect(g[4].kids).toBe(true);
    // A rail at depth 1 runs past a deep branch to the sibling after it.
    expect(callGuides([0, 1, 2, 3, 1].map((depth) => ({ depth })))[3].rails).toEqual([true, false]);
    expect(callGuides([])).toEqual([]);
  });
  it('callWhere and the marks', () => {
    expect(callWhere({ file: 'src/a.ts', line: 12 })).toBe('src/a.ts:12');
    expect(callWhere({ file: 'src/a.ts' })).toBe('src/a.ts');
    expect(callWhere({})).toBe('');
    expect(CALL_MARKS).toEqual({ new: '+', changed: '~', removed: '−', context: '·' });
  });
});
