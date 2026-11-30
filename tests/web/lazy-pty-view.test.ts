// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/web/src/components/Terminal/PtyView.js', () => ({
  PtyView: ({ sessionId }: { sessionId: string }) => createElement('div', { 'data-pty': sessionId }),
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.resetModules();
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
});

const lazyView = () => import('../../src/web/src/components/Terminal/LazyPtyView.js');
const props = { sessionId: 's1', target: 'api', branch: 'b' };
const shown = () => container.querySelector('[data-pty]')?.getAttribute('data-pty') ?? null;
const loading = () => container.querySelector('.wd-term-loading') !== null;

describe('LazyPtyView', () => {
  it('shows the placeholder while the terminal loads, then the terminal', async () => {
    const { PtyView } = await lazyView();
    act(() => root.render(createElement(PtyView, props)));
    expect(loading()).toBe(true);
    expect(shown()).toBe(null);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(shown()).toBe('s1');
    expect(loading()).toBe(false);
  });

  it('once its code is loaded (the preload), a terminal mounts in its first render: no placeholder, nothing to wait for', async () => {
    const { PtyView, preloadTerminal } = await lazyView();
    preloadTerminal();
    await new Promise((r) => setTimeout(r, 0));
    // One synchronous render, no timers run: a placeholder shown here is what React held for 300 ms.
    act(() => root.render(createElement(PtyView, props)));
    expect(shown()).toBe('s1');
    expect(loading()).toBe(false);
  });
});
