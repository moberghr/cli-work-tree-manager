// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import type { PrInfo } from '../../src/web/src/api/panes.js';
import { PrStageChip, RailPrMarks } from '../../src/web/src/components/Dashboard/SessionBits.js';
import { railPrMarks } from '../../src/web/src/state/rail-row.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const url = (n: number) => `https://github.com/acme/acme-backend/pull/${n}`;
const listed = (n: number, isDraft = false): PrInfo => ({
  number: n,
  title: `PR ${n}`,
  branch: 'fix/hosted-kortalan-duration',
  url: url(n),
  isDraft,
  checksStatus: 'PENDING',
  reviewDecision: 'REVIEW_REQUIRED',
  myReview: 'NONE',
  isMine: true,
  repoAlias: 'acme-backend',
});
// One branch, two PRs (into main and into dev): the PR watch holds only #3530.
const session = {
  id: 's1',
  prStage: {
    kind: 'in_review',
    text: 'PR #3530 · waiting for review',
    prs: [{ repo: 'acme-backend', number: 3530, url: url(3530), kind: 'in_review' }],
    key: 'k',
  },
} as unknown as SessionSummary;
const pills = () => [...container.querySelectorAll('.wd-pr-chip')].map((e) => e.textContent);
/** The rail's dots, by what each says on hover. */
const marks = () => [...container.querySelectorAll('.wd-rail-pr-mark')].map((e) => e.getAttribute('aria-label'));

describe('PR pills with two PRs from one branch', () => {
  it("the rail shows both: the watch's with its stage, the other from the PR list", () => {
    act(() => root.render(createElement(RailPrMarks, { marks: railPrMarks(session, [listed(3529, true), listed(3530)]) })));
    expect(marks()).toEqual(['acme-backend #3530 · waiting for review', 'acme-backend #3529 · draft']);
    expect(container.querySelectorAll('.wd-rail-pr-mark-draft')).toHaveLength(1);
  });

  it('the session header shows both, each linked to its PR', () => {
    act(() => root.render(createElement(PrStageChip, { session, prs: [listed(3529), listed(3530)] })));
    expect(pills()).toEqual(['#3530 · waiting for review', '#3529']);
    expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([url(3530), url(3529)]);
  });

  it('before the watch has looked, the rail shows the list', () => {
    act(() =>
      root.render(createElement(RailPrMarks, { marks: railPrMarks({ id: 's1' } as SessionSummary, [listed(3529), listed(3530)]) })),
    );
    expect(marks()).toEqual(['acme-backend #3529 · open', 'acme-backend #3530 · open']);
  });
});

describe('a merged PR beside an open one (a group whose backend merged)', () => {
  const group = {
    ...session,
    isGroup: true,
    prStage: {
      kind: 'in_review',
      text: 'PR #1927 · waiting for review',
      key: 'k',
      prs: [
        { repo: 'frontend', number: 1927, url: url(1927), kind: 'in_review' },
        { repo: 'backend', number: 3509, url: url(3509), kind: 'merged' },
      ],
    },
  } as unknown as typeof session;

  it('both show, the merged one in its own colour — a dot in the rail, a pill in the header', () => {
    act(() => root.render(createElement(RailPrMarks, { marks: railPrMarks(group, []) })));
    expect(marks()).toEqual(['frontend #1927 · waiting for review', 'backend #3509 · merged']);
    expect(container.querySelectorAll('.wd-rail-pr-mark-merged')).toHaveLength(1);
    act(() => root.render(createElement(PrStageChip, { session: group, prs: [] })));
    expect(pills()).toEqual(['frontend #1927 · waiting for review', 'backend #3509 · merged']);
    expect(container.querySelector('.wd-pr-stage-merged')!.textContent).toBe('backend #3509 · merged');
  });
});

describe('the rail shows pills when every PR fits, else dots', () => {
  /** A rail row's line: its text (data-rail-fill) and the marks, laid out as given (jsdom has no layout). */
  const layout = (w: { fill: number; text: number; dots: number; pills: number }) => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-rail-fill') ? w.fill : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.classList.contains('wd-rail-pr-measure')
        ? w.pills
        : this.classList.contains('wd-rail-pr-marks')
          ? this.classList.contains('wd-rail-pr-marks-pills')
            ? w.pills
            : w.dots
          : 0;
      return { width } as DOMRect;
    });
    (Range.prototype as { getBoundingClientRect?: () => DOMRect }).getBoundingClientRect = () => ({ width: w.text }) as DOMRect;
  };
  afterEach(() => {
    vi.restoreAllMocks();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
  });
  const row = () =>
    createElement(
      'span',
      { className: 'wd-dash-rail-line' },
      createElement('span', { 'data-rail-fill': true }, 'acme-backend'),
      createElement(RailPrMarks, { marks: railPrMarks(session, [listed(3529, true), listed(3530)]) }),
    );
  /** The pills shown (not the unseen copy that measures them). */
  const shownPills = () =>
    [...container.querySelectorAll('.wd-rail-pr-marks > .wd-rail-pr-pill')].map((e) => [e.textContent, e.getAttribute('aria-label')]);

  it('room for both: numbered pills, each saying its PR on hover, no dots', () => {
    layout({ fill: 200, text: 90, dots: 20, pills: 80 });
    act(() => root.render(row()));
    expect(shownPills()).toEqual([
      ['#3530', 'acme-backend #3530 · waiting for review'],
      ['#3529', 'acme-backend #3529 · draft'],
    ]);
    expect(marks()).toEqual([]);
    expect(container.querySelector('.wd-rail-pr-marks > .wd-pr-chip-draft')?.textContent).toBe('#3529');
  });

  it('not room for all of them without cutting the project: dots, never some pills', () => {
    layout({ fill: 100, text: 90, dots: 20, pills: 80 });
    act(() => root.render(row()));
    expect(shownPills()).toEqual([]);
    expect(marks()).toEqual(['acme-backend #3530 · waiting for review', 'acme-backend #3529 · draft']);
  });

  it('a click on a pill opens its PR', () => {
    layout({ fill: 200, text: 90, dots: 20, pills: 80 });
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    act(() => root.render(row()));
    act(() => (container.querySelector('.wd-rail-pr-marks > .wd-rail-pr-pill') as HTMLElement).click());
    expect(open).toHaveBeenCalledWith(url(3530), '_blank', 'noopener');
  });
});
