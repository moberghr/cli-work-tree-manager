// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A session whose folder is gone (reported: its Terminal tab said "Couldn't start Claude: cwd does not exist", tried
 * again and again, and the top bar said "Asleep"): its tab says why and offers Forget, which asks first and forgets
 * only the session — there is no worktree left to remove.
 */

const api = vi.hoisted(() => ({ removeWorktree: vi.fn() }));
vi.mock('../../src/web/src/api/panes.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/src/api/panes.js')>()),
  removeWorktree: (id: string, opts: unknown) => api.removeWorktree(id, opts),
}));
const { FolderGone, showsFolderGone } = await import('../../src/web/src/components/Terminal/FolderGone.js');
const { DeleteSessionModal } = await import('../../src/web/src/components/Dashboard/DeleteSessionModal.js');

const session = (over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id: 'work-tree:session-start-ui',
    target: 'work-tree',
    branch: 'session-start-ui',
    isGroup: false,
    paths: ['/wt/work-tree/session-start-ui'],
    createdAt: '',
    lastAccessedAt: '',
    activityState: 'stale',
    ...over,
  }) as SessionSummary;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.removeWorktree.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const buttons = () => [...document.body.querySelectorAll('button')].map((b) => b.textContent);
const button = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent === text)!;

describe('showsFolderGone', () => {
  it('its folder gone and its agent not running; one still running in the removed folder keeps its terminal', () => {
    expect(showsFolderGone(session({ folderGone: true }))).toBe(true);
    expect(showsFolderGone(session({ folderGone: true, ptyStatus: 'idle' }))).toBe(true);
    expect(showsFolderGone(session({ folderGone: true, ptyStatus: 'running' }))).toBe(false);
    expect(showsFolderGone(session())).toBe(false);
  });
});

describe('FolderGone', () => {
  it('says why Claude cannot start, names the folder, and Forget asks (onForget)', () => {
    const onForget = vi.fn();
    act(() => root.render(createElement(FolderGone, { session: session({ folderGone: true }), onForget })));
    expect(container.textContent).toContain("Its folder is gone, so Claude can't start here.");
    expect(container.textContent).toContain('/wt/work-tree/session-start-ui');
    act(() => button('Forget session…').click());
    expect(onForget).toHaveBeenCalledTimes(1);
  });
});

describe('DeleteSessionModal for a session whose folder is gone', () => {
  it('offers only Forget (no worktree to delete), and forgets the session only', async () => {
    api.removeWorktree.mockResolvedValue({ ok: true, worktreeRemoved: false });
    const onDeleted = vi.fn();
    act(() => root.render(createElement(DeleteSessionModal, { session: session({ folderGone: true }), onDeleted, onClose: () => {} })));
    expect(document.body.textContent).toContain('is gone. Forgetting the session');
    expect(buttons()).not.toContain('Delete worktree');
    expect(buttons()).not.toContain('Forget session only');
    await act(async () => button('Forget session').click());
    expect(api.removeWorktree).toHaveBeenCalledWith('work-tree:session-start-ui', { sessionOnly: true, force: false });
    expect(onDeleted).toHaveBeenCalledWith('work-tree:session-start-ui');
  });

  it('a session with its folder keeps both choices, as before', () => {
    act(() => root.render(createElement(DeleteSessionModal, { session: session(), onDeleted: vi.fn(), onClose: () => {} })));
    expect(buttons()).toEqual(expect.arrayContaining(['Cancel', 'Forget session only', 'Delete worktree']));
  });
});
