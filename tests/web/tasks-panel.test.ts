// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TaskItem } from '../../src/web/src/api/panes.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const tasks: TaskItem[] = [
  { id: 1, text: 'first', done: false, createdAt: '' } as TaskItem,
  { id: 2, text: 'second', done: false, createdAt: '' } as TaskItem,
];
vi.mock('../../src/web/src/api/panes.js', () => ({
  fetchTasks: async () => ({ tasks }),
  createTask: vi.fn(),
  deleteTask: vi.fn(),
  updateTask: vi.fn(),
}));
vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => {} }));

const { TasksPanel } = await import('../../src/web/src/components/Dashboard/TasksPanel.js');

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

const key = (k: string) =>
  act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
  });

describe('TasksPanel opened by a key (g t): the keyboard is in it', () => {
  it('starts in the Add field; ↓/↑ and j/k move through the tasks', async () => {
    vi.useFakeTimers();
    await act(async () => root.render(createElement(TasksPanel, { open: true, onOpenChange: () => {}, onPick: () => {} })));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();
    expect(document.activeElement).toBe(container.querySelector('.wd-task-add input'));
    key('j'); // typing in the Add field, not a move
    expect(document.activeElement).toBe(container.querySelector('.wd-task-add input'));
    key('ArrowDown');
    expect(document.activeElement?.textContent).toBe('first');
    key('j');
    expect(document.activeElement?.textContent).toBe('second');
    key('k');
    expect(document.activeElement?.textContent).toBe('first');
    key('ArrowUp');
    expect(document.activeElement).toBe(container.querySelector('.wd-task-add input'));
  });

  it('Esc in the Add field (where it opens) closes it', async () => {
    const onOpenChange = vi.fn();
    vi.useFakeTimers();
    await act(async () => root.render(createElement(TasksPanel, { open: true, onOpenChange, onPick: () => {} })));
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    vi.useRealTimers();
    expect(document.activeElement).toBe(container.querySelector('.wd-task-add input'));
    key('Escape');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
