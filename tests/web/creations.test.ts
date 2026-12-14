// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import { creationFraction, creationTitle, logMark, progressLabel, useCreations, type Creation } from '../../src/web/src/state/creations.js';
import { SessionRail } from '../../src/web/src/components/Dashboard/SessionRail.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('what a creation row says', () => {
  it('names it by project and branch; the project alone for its own checkout', () => {
    expect(creationTitle({ target: 'mobile', branch: 'feat/csv' })).toBe('mobile · feat/csv');
    expect(creationTitle({ target: 'mobile', branch: '' })).toBe('mobile');
  });

  it('words the headline: the repo and its place once its turn has come; no count before; generic with nothing known', () => {
    expect(progressLabel({ text: 'Creating worktree for api', current: 'api', done: 0, total: 12 })).toBe(
      'Creating worktree for api (0 of 12 done)',
    );
    expect(progressLabel({ text: 'Finishing up', done: 12, total: 12 })).toBe('Finishing up (12 of 12 done)');
    // The fetch has its own count in the text and none for the bar (setup-progress.ts).
    expect(progressLabel({ text: 'Fetching repos from their remotes (4 of 12)' })).toBe('Fetching repos from their remotes (4 of 12)');
    expect(progressLabel(null)).toBe('Creating the worktree');
    expect(progressLabel({})).toBe('Creating the worktree');
  });

  it('fills the bar by the repos made, one Nth each (10 repos: 10% a repo); a repo under way adds nothing', () => {
    expect(creationFraction(null)).toBeNull();
    expect(creationFraction({ total: 10, done: 0, current: 'a' })).toBe(0);
    expect(creationFraction({ total: 10, done: 1, current: 'b' })).toBe(0.1);
    expect(creationFraction({ total: 10, done: 7 })).toBe(0.7);
    expect(creationFraction({ total: 10, done: 10 })).toBe(1);
  });

  it('has no bar value (it just moves) for one repo, or before the first repo: the fetch and the preparing', () => {
    expect(creationFraction({ total: 1, done: 0 })).toBeNull();
    expect(creationFraction({ text: 'Fetching repos from their remotes (2 of 10)' })).toBeNull();
    expect(creationFraction({ total: 10 })).toBeNull();
  });

  it('marks a log line by what it is', () => {
    expect([logMark('done'), logMark('step'), logMark('warn'), logMark('info')]).toEqual(['✓', '▸', '!', '·']);
  });
});

describe('useCreations', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  function mount(seams: Parameters<typeof useCreations>[1]) {
    const onDone = vi.fn();
    const onFail = vi.fn();
    const out = {} as ReturnType<typeof useCreations>;
    const Probe = () => {
      Object.assign(out, useCreations({ onDone, onFail }, seams));
      return null;
    };
    act(() => root.render(createElement(Probe)));
    return { out, onDone, onFail };
  }

  it('a started creation is listed with its id at once, shows what the server says as it runs, and is gone when done', async () => {
    let finish!: (v: unknown) => void;
    const create = vi.fn(() => new Promise((r) => (finish = r)));
    const load = vi.fn(async () => ({ text: 'Creating worktree for api', current: 'api', done: 1, total: 3, log: [] }));
    const { out, onDone } = mount({ create: create as never, load: load as never, pollMs: 100 });
    let opId = '';
    act(() => void (opId = out.start({ target: 'big', branch: 'feat/x' })));
    expect(out.creations).toMatchObject([{ opId, target: 'big', branch: 'feat/x', progress: null }]);
    expect(create).toHaveBeenCalledWith({ target: 'big', branch: 'feat/x', opId });
    await act(async () => void (await vi.advanceTimersByTimeAsync(150)));
    expect(load).toHaveBeenCalledWith(opId);
    expect(out.creations[0].progress).toMatchObject({ current: 'api', done: 1 });
    const res = { sessionId: 's1', launchDir: 'x', paths: ['x'] };
    await act(async () => {
      finish(res);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(out.creations).toEqual([]);
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ opId }), res);
    load.mockClear();
    await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
    expect(load).not.toHaveBeenCalled(); // nothing left to ask about
  });

  it('a creation the server refuses is gone and says why; others keep going', async () => {
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error('Base branch not found'))
      .mockReturnValue(new Promise(() => {}));
    const { out, onFail } = mount({ create: create as never, load: (async () => ({})) as never });
    await act(async () => {
      out.start({ target: 'big', branch: 'a' });
      out.start({ target: 'big', branch: 'b' });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onFail).toHaveBeenCalledWith(expect.objectContaining({ branch: 'a' }), 'Base branch not found');
    expect(out.creations.map((c) => c.branch)).toEqual(['b']);
  });
});

describe('the rail shows what is being created', () => {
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
  const renderRail = (creating: Creation[], sessions: SessionSummary[] = []) =>
    act(() =>
      root.render(createElement(SessionRail, { sessions, creating, activeSessionId: null, onSelect: vi.fn(), onNewWorktree: vi.fn() })),
    );

  it('a row under the heading with its name, headline, latest line and a bar — instead of the empty-rail text', () => {
    renderRail([
      {
        opId: 'o1',
        target: 'big',
        branch: 'feat/x',
        progress: {
          text: 'Creating worktree for api',
          current: 'api',
          done: 1,
          total: 4,
          log: [
            { kind: 'done', text: 'Fetched web (1 of 4)' },
            { kind: 'info', text: 'Pulling latest changes' },
          ],
        },
      },
    ]);
    const row = container.querySelector('.wd-rail-creating-row')!;
    expect(row.querySelector('.wd-rail-creating-name')!.textContent).toBe('big · feat/x');
    expect(row.querySelector('.wd-rail-creating-what')!.textContent).toBe('Creating worktree for api (1 of 4 done)');
    expect(row.querySelector('.wd-rail-creating-last')!.textContent).toBe('· Pulling latest changes');
    expect(row.getAttribute('title')).toBe('✓ Fetched web (1 of 4)\n· Pulling latest changes');
    expect(row.querySelector('progress')!.getAttribute('value')).toBe('0.25');
    expect(container.textContent).not.toContain('No worktrees yet');
  });

  it('with nothing known yet, an indeterminate bar (no value) and the generic headline', () => {
    renderRail([{ opId: 'o1', target: 'big', branch: 'b', progress: null }]);
    const bar = container.querySelector('progress')!;
    expect(bar.hasAttribute('value')).toBe(false);
    expect(container.querySelector('.wd-rail-creating-what')!.textContent).toBe('Creating the worktree');
  });

  it('no creations: no rows', () => {
    renderRail([]);
    expect(container.querySelector('.wd-rail-creating')).toBeNull();
  });
});
