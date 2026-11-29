// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import { pointParam, type DiffPoint } from '../../src/core/diff/diff-points.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Every diff fetch is recorded (with its range) and answered with one
// file named after the request, so the test can see which scope loaded.
const h = vi.hoisted(() => {
  const calls: Array<{ sessionId: string; base: string; range?: { from: string; to: string } }> = [];
  let seen: { checkpointId: number; at: string } | null = null;
  const marked: Array<{ sessionId: string; checkpointId: number }> = [];
  let checkpoints: Array<{ id: number; ts: string; label?: string; repos: Record<string, string | null> }> = [];
  // The requests answered with no files: `uncommitted`, `branch` or `<from>..<to>`.
  const empty = new Set<string>();
  const diffFor = (sessionId: string, file: string) => ({
    sessionId,
    base: 'uncommitted',
    resolvedBase: 'main',
    repos: [
      {
        name: 'repo',
        root: '/tmp/repo',
        files: [
          {
            path: file,
            oldPath: file,
            newPath: file,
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
                lines: [{ kind: 'add', content: `in ${sessionId}`, oldNum: null, newNum: 1 }],
              },
            ],
          },
        ],
      },
    ],
  });
  return {
    calls,
    empty,
    diffFor,
    marked,
    get seen() {
      return seen;
    },
    set seen(v) {
      seen = v;
    },
    get checkpoints() {
      return checkpoints;
    },
    set checkpoints(v) {
      checkpoints = v;
    },
  };
});

vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => {} }));
vi.mock('../../src/web/src/api/review-api.js', () => ({
  sessionReviewApi: () => ({
    fetch: () => Promise.resolve([]),
    post: () => Promise.resolve({ comments: [] }),
    delete: () => Promise.resolve({ comments: [] }),
    resolve: () => Promise.resolve({ comments: [] }),
    submit: () => Promise.resolve({ comments: [], count: 0 }),
    discard: () => Promise.resolve({ comments: [], discarded: 0 }),
    done: () => Promise.resolve(),
    ssePath: '/events',
  }),
}));
vi.mock('../../src/web/src/api/client.js', async (importActual) => {
  const actual = await importActual<typeof import('../../src/web/src/api/client.js')>();
  return {
    ...actual,
    fetchDiffSeen: () => Promise.resolve(h.seen),
    markDiffSeen: (sessionId: string, checkpointId: number) => {
      h.marked.push({ sessionId, checkpointId });
      return Promise.resolve();
    },
    fetchSessionDiff: (sessionId: string, base: string, range?: { from: DiffPoint; to: DiffPoint }) => {
      const r = range && { from: pointParam(range.from), to: pointParam(range.to) };
      h.calls.push({ sessionId, base, range: r });
      const key = r ? `${r.from}..${r.to}` : base;
      const d = h.diffFor(sessionId, `${key}.txt`);
      return Promise.resolve(h.empty.has(key) ? { ...d, base, repos: [{ ...d.repos[0], files: [] }] } : { ...d, base });
    },
    fetchSessionHistory: () => Promise.resolve({ entries: h.checkpoints, commits: [] }),
    fetchCheckpoints: () => Promise.resolve([]),
  };
});

import { DiffView } from '../../src/web/src/components/Diff/DiffView.js';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  h.calls.length = 0;
  h.checkpoints = [];
  h.marked.length = 0;
  h.seen = null;
  h.empty.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const session = (id: string): SessionSummary => ({
  id,
  target: 'repo',
  branch: 'feat/x',
  isGroup: false,
  paths: ['/tmp/repo'],
  createdAt: '2026-09-01T00:00:00Z',
  lastAccessedAt: '2026-09-01T00:00:00Z',
});
const entry = (id: number, label?: string) => ({ id, ts: `2026-09-01T00:0${id}:00Z`, label, repos: { repo: null } });
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const tab = (name: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.trim() === name)!;

async function render(id = 's1', startOnLastTurn = false) {
  await act(async () => {
    root.render(createElement(DiffView, { session: session(id), startOnLastTurn }));
  });
  await flush();
}

const fellBack = () => container.querySelector('.wd-diff-fellback')?.textContent ?? null;

describe('DiffView: an empty pick of its own shows what there is (reported: "the diff tab appears empty most of the time")', () => {
  it('nothing uncommitted (Claude committed it): everything on the branch, and it says so', async () => {
    h.empty.add('uncommitted');
    await render();
    await flush();
    expect(h.calls.map((c) => c.base)).toEqual(['uncommitted', 'branch']);
    expect(container.textContent).toContain('branch.txt');
    expect(fellBack()).toBe('Nothing uncommitted: showing everything on the branch');
    expect(tab('Since branch').getAttribute('aria-selected')).toBe('true');
  });

  it('nothing on the branch either (your checkout on main, a merged branch): the last turn', async () => {
    h.empty.add('uncommitted');
    h.empty.add('branch');
    h.checkpoints = [entry(0, 'Initial'), entry(1, 'Wrote it')];
    await render();
    await flush();
    await flush();
    expect(h.calls.at(-1)?.range).toEqual({ from: 'cp:0', to: 'cp:1' });
    expect(fellBack()).toBe('Nothing on the branch: showing the last turn');
  });

  it('the last turn changed nothing: every turn', async () => {
    h.empty.add('uncommitted');
    h.empty.add('branch');
    h.empty.add('cp:1..cp:2');
    h.checkpoints = [entry(0, 'Initial'), entry(1, 'Wrote it'), entry(2, 'Asked a question')];
    await render();
    for (let i = 0; i < 4; i++) await flush();
    expect(h.calls.at(-1)?.range).toEqual({ from: 'cp:0', to: 'cp:2' });
    expect(fellBack()).toBe('The last turn changed nothing: showing every turn');
  });

  it('empty only when everything it could show was: it says the session changed nothing, and stops', async () => {
    h.empty.add('uncommitted');
    h.empty.add('branch');
    h.empty.add('cp:0..cp:1');
    h.checkpoints = [entry(0, 'Initial'), entry(1, 'Read the code')];
    await render();
    for (let i = 0; i < 4; i++) await flush();
    const n = h.calls.length;
    expect(container.textContent).toContain('This session hasn’t changed anything yet.');
    await flush();
    expect(h.calls.length).toBe(n); // no loop
  });

  it('no turns at all and nothing on the branch: that message, after the branch', async () => {
    h.empty.add('uncommitted');
    h.empty.add('branch');
    await render();
    await flush();
    expect(h.calls.map((c) => c.base)).toEqual(['uncommitted', 'branch']);
    expect(container.textContent).toContain('This session hasn’t changed anything yet.');
  });

  it('uncommitted changes there: shown as before, nothing said', async () => {
    await render();
    expect(h.calls.map((c) => c.base)).toEqual(['uncommitted']);
    expect(container.textContent).toContain('uncommitted.txt');
    expect(fellBack()).toBeNull();
  });

  it('a pick of yours stays, empty or not', async () => {
    await render();
    h.empty.add('uncommitted');
    await act(async () => tab('Since branch').click());
    await flush();
    await act(async () => tab('Uncommitted').click());
    await flush();
    expect(h.calls.at(-1)?.base).toBe('uncommitted');
    expect(container.textContent).toContain('No uncommitted changes.');
    expect(fellBack()).toBeNull();
  });
});
