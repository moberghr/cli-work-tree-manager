// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DiffFile } from '../../src/web/src/components/Diff/DiffFile.js';
import { ExpandProvider } from '../../src/web/src/state/ExpandProvider.js';
import { overBudget } from '../../src/web/src/utils/diff-budget.js';
import type { ParsedFile } from '../../src/web/src/api/client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Sized = Pick<ParsedFile, 'path' | 'added' | 'deleted' | 'status'>;
const f = (path: string, added: number, status: ParsedFile['status'] = 'modified', deleted = 0): Sized => ({
  path,
  added,
  deleted,
  status,
});

describe('overBudget', () => {
  it('nothing waits while the whole diff fits', () => {
    expect(overBudget([f('a', 100), f('b', 200)], 1000).size).toBe(0);
  });

  it('past the budget, the file that would cross it and every one after it wait — no holes in what is drawn', () => {
    expect([...overBudget([f('a', 400), f('b', 400), f('c', 400), f('d', 1)], 1000)]).toEqual(['c', 'd']);
  });

  it("deleted and large files don't spend it (they wait or fold already) and aren't listed", () => {
    const waiting = overBudget([f('big', 5000), f('gone', 0, 'deleted', 900), f('a', 400), f('b', 400)], 1000);
    expect(waiting.size).toBe(0);
  });

  it('the reported diff: 2,482 files of 145 lines draw ~20k lines, not 360k', () => {
    const files = Array.from({ length: 2482 }, (_, i) => f(`f${i}`, 145));
    const drawn = files.length - overBudget(files).size;
    expect(drawn * 145).toBeLessThanOrEqual(20_000);
    expect(drawn).toBeGreaterThan(100);
  });
});

describe('DiffFile reads its context only while its table is drawn', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    fetchMock = vi.fn(() => new Promise<Response>(() => {})); // never answers: only whether it was asked matters
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const file = (over: Partial<ParsedFile> = {}): ParsedFile => ({
    path: 'src/a.ts',
    oldPath: 'src/a.ts',
    newPath: 'src/a.ts',
    status: 'modified',
    isBinary: false,
    added: 1,
    deleted: 0,
    hunks: [
      {
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: 1,
        context: '',
        lines: [{ kind: 'add', content: 'const a = 1;', oldNum: null, newNum: 1 }],
      },
    ],
    ...over,
  });

  const render = (props: Partial<Parameters<typeof DiffFile>[0]>) =>
    act(() => {
      root.render(
        createElement(ExpandProvider, {
          scopeHash: 'h',
          children: createElement(DiffFile, { file: file(), anchor: 'a', repo: 'repo', ...props }),
        }),
      );
    });

  it('a drawn modified file reads it', () => {
    render({});
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a file waiting for "Load diff" (over the budget) reads nothing — until it is loaded', () => {
    render({ deferred: 'Not drawn' });
    expect(fetchMock).not.toHaveBeenCalled();
    const load = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Load diff')!;
    act(() => load.click());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a folded (viewed) file reads nothing', () => {
    render({ viewed: true, onToggleViewed: () => {} });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a new file reads nothing (NewFileView highlights its own lines)', () => {
    render({ file: file({ status: 'added' }) });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
