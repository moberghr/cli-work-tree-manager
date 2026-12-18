// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionSummary } from '../../src/web/src/api/client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/web/src/api/client.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/src/api/client.js')>()),
  fetchSessionProcesses: async () => ({ at: 0, processes: [] }),
}));
const { SessionProcesses } = await import('../../src/web/src/components/Dashboard/SessionProcesses.js');

let container: HTMLDivElement;
let root: Root;
let outside: HTMLTextAreaElement;
beforeEach(() => {
  outside = document.createElement('textarea');
  document.body.appendChild(outside);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  outside.remove();
});

describe('SessionProcesses', () => {
  it('opened from the terminal, the keyboard is in it (Done), Esc closes it, and the focus goes back', async () => {
    outside.focus();
    const onClose = vi.fn();
    await act(async () =>
      root.render(createElement(SessionProcesses, { session: { id: 's1', branch: 'feat/x' } as SessionSummary, onClose })),
    );
    expect(document.activeElement?.textContent).toBe('Done');
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
    act(() => root.render(createElement('div')));
    expect(document.activeElement).toBe(outside);
  });
});
