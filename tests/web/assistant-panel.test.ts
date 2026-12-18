// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The terminal as the panel uses it: it takes the focus when it is shown (`active`), as PtyView's `shown` does.
const seen = vi.hoisted(() => ({ active: [] as Array<boolean | undefined> }));
vi.mock('../../src/web/src/components/Terminal/LazyPtyView.js', () => ({
  PtyView: ({ active = true }: { sessionId: string; active?: boolean }) => {
    const ref = useRef<HTMLTextAreaElement>(null);
    seen.active.push(active);
    useEffect(() => {
      if (active) ref.current?.focus();
    }, [active]);
    return createElement('textarea', { ref, className: 'fake-term' });
  },
}));
const { AssistantPanel } = await import('../../src/web/src/components/Dashboard/AssistantPanel.js');

let container: HTMLDivElement;
let root: Root;
let outside: HTMLTextAreaElement;
beforeEach(() => {
  seen.active = [];
  outside = document.createElement('textarea'); // the session's terminal, where Ctrl+K was pressed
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
const render = (open: boolean) => act(() => root.render(createElement(AssistantPanel, { open, onClose: () => {}, seeing: 'Inbox' })));
const term = () => container.querySelector<HTMLTextAreaElement>('.fake-term')!;

describe('AssistantPanel focus', () => {
  it('opened again (kept mounted, only hidden), the keyboard moves into its terminal; closed, it goes back', () => {
    outside.focus();
    render(true);
    expect(document.activeElement).toBe(term());
    render(false);
    expect(seen.active.at(-1)).toBe(false);
    expect(document.activeElement).toBe(outside);
    // The reopen is what was broken: the terminal stayed mounted and never took the focus again.
    render(true);
    expect(document.activeElement).toBe(term());
    render(false);
    expect(document.activeElement).toBe(outside);
  });

  it('closed with nowhere to go back to, a hidden terminal does not keep the keys', () => {
    render(true);
    outside.remove();
    render(false);
    expect(document.activeElement).not.toBe(term());
  });
});
