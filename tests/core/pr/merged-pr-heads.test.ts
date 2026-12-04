import { describe, expect, it } from 'vitest';
import { mergedHeadsOf, mergedPrAt } from '../../../src/core/pr/merged-pr-heads.js';
import type { SessionCi, ShipPr } from '../../../src/core/api-types.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const pr = (number: number, state: ShipPr['state'], headSha: string): ShipPr => ({
  number,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  isDraft: false,
  mergeStateStatus: 'UNKNOWN',
  checks: 'none',
  headSha,
});

describe('merged PR heads', () => {
  it('only merged PRs with a full commit as head, once each, from the PR list and the PR watch', () => {
    const ci: SessionCi = {
      checkedAt: 'x',
      repos: [{ name: 'api', pr: pr(1, 'MERGED', A), done: true, otherPrs: [{ branch: 'feat/b', pr: pr(2, 'MERGED', B) }] }],
    };
    const heads = mergedHeadsOf(
      [{ pr: pr(1, 'MERGED', A), branch: 'feat/a' }, { pr: pr(3, 'CLOSED', B) }, { pr: pr(4, 'MERGED', 'abc123') }],
      ci,
    );
    expect(heads).toEqual([
      { number: 1, url: pr(1, 'MERGED', A).url, headSha: A, branch: 'feat/a' },
      { number: 2, url: pr(2, 'MERGED', B).url, headSha: B, branch: 'feat/b' },
    ]);
  });

  it('a branch is at a merged PR only when its tip is that head, and the PR is for that branch (when known)', () => {
    const heads = mergedHeadsOf([{ pr: pr(1, 'MERGED', A), branch: 'feat/a' }, { pr: pr(2, 'MERGED', B) }], null);
    expect(mergedPrAt(heads, 'feat/a', A)?.number).toBe(1);
    expect(mergedPrAt(heads, 'feat/other', A)).toBeUndefined();
    expect(mergedPrAt(heads, 'feat/any', B)?.number).toBe(2);
    expect(mergedPrAt(heads, 'feat/a', 'c'.repeat(40))).toBeUndefined();
    expect(mergedPrAt(heads, 'feat/a', '')).toBeUndefined();
  });
});
