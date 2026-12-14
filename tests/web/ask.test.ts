// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AskHost } from '../../src/web/src/components/AskHost.js';
import { ask, questionText, splitQuestion } from '../../src/web/src/state/ask.js';
import { modalOpen } from '../../src/web/src/state/modal-open.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(createElement(AskHost)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const dialog = () => container.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;

describe('ask: the page asks, never window.confirm (the macOS desktop app has none)', () => {
  it('shows the question in the page and resolves with the answer', async () => {
    const confirm = vi.spyOn(window, 'confirm');
    let yes!: Promise<boolean>;
    act(() => void (yes = ask('Start it here?\n\nBoth would write.', { ok: 'Start it here' })));
    expect(dialog()!.textContent).toContain('Start it here?');
    expect(modalOpen()).toBe(true); // the shortcuts stop while it asks
    expect(document.activeElement).toBe(button('Start it here'));
    act(() => button('Start it here').click());
    await expect(yes).resolves.toBe(true);
    expect(dialog()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Cancel, Esc and a click outside say no', async () => {
    let no!: Promise<boolean>;
    act(() => void (no = ask('Archive?')));
    act(() => button('Cancel').click());
    await expect(no).resolves.toBe(false);

    act(() => void (no = ask('Archive?')));
    act(() => {
      dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await expect(no).resolves.toBe(false);

    act(() => void (no = ask('Archive?')));
    act(() => {
      // Pressed and let go on the backdrop (a drag that ends outside it doesn't close it: useBackdropClose).
      const backdrop = container.querySelector('.wd-modal-backdrop-over')!;
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await expect(no).resolves.toBe(false);
  });

  it("its Esc doesn't reach a modal under it", () => {
    const under = vi.fn();
    document.addEventListener('keydown', under);
    act(() => void ask('Discard all 2 pending comment(s)?'));
    act(() => {
      dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    document.removeEventListener('keydown', under);
    expect(under).not.toHaveBeenCalled();
  });

  it('two questions show one at a time, in order', async () => {
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = ask('First?');
      second = ask('Second?');
    });
    expect(dialog()!.textContent).toContain('First?');
    act(() => button('OK').click());
    expect(dialog()!.textContent).toContain('Second?');
    act(() => button('Cancel').click());
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
  });

  it('OK is the primary button, or the danger one when it throws work away (Revert, Discard, Leave)', () => {
    act(() => void ask('Archive?'));
    expect(button('OK').className).toContain('wd-btn-primary');
    act(() => button('Cancel').click());
    act(() => void ask('Revert src/a.ts back to HEAD?', { ok: 'Revert', danger: true }));
    expect(button('Revert').className).toContain('wd-btn-danger');
    expect(button('Revert').className).not.toContain('wd-btn-primary');
    expect(document.activeElement).toBe(button('Revert'));
    act(() => button('Cancel').click());
  });

  it('over every other dialog, as one: its question the title, the rest under it', () => {
    act(() => void ask("Start this session's Claude here?\n\nIf it is still open in another terminal, both would write."));
    expect(container.querySelector('.wd-modal-backdrop')!.className).toContain('wd-modal-backdrop-over');
    expect(dialog()!.querySelector('h2')!.textContent).toBe("Start this session's Claude here?");
    expect(dialog()!.querySelector('.wd-ask-text')!.textContent).toBe('If it is still open in another terminal, both would write.');
    expect(dialog()!.getAttribute('aria-label')).toBe("Start this session's Claude here?");
    expect(container.querySelector('.wd-modal-close')).toBeNull(); // its Cancel says no
    act(() => button('Cancel').click());
  });

  it('a title of its own, and what it lists one a line (Archive anyway: what still waits)', () => {
    act(
      () =>
        void ask('Still waiting in this session:', {
          title: 'Archive “feat/x” anyway?',
          items: ['2 replies to post', 'its Claude is working'],
          ok: 'Archive anyway',
          danger: true,
        }),
    );
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Archive “feat/x” anyway?');
    expect(dialog()!.querySelector('.wd-ask-text')!.textContent).toBe('Still waiting in this session:');
    expect([...dialog()!.querySelectorAll('.wd-ask-items li')].map((li) => li.textContent)).toEqual([
      '2 replies to post',
      'its Claude is working',
    ]);
    expect(button('Archive anyway').className).toContain('wd-btn-danger');
    act(() => button('Cancel').click());
  });

  it('a question that is all title has no body', () => {
    act(() => void ask('Discard all 2 pending comment(s)?'));
    expect(dialog()!.querySelector('h2')!.textContent).toBe('Discard all 2 pending comment(s)?');
    expect(dialog()!.querySelector('.wd-modal-body')).toBeNull();
    act(() => button('Cancel').click());
  });

  it('with no host, window.confirm gets the whole question: title, text, list', async () => {
    act(() => root.unmount());
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await expect(ask('Still waiting:', { title: 'Archive it anyway?', items: ['a', 'b'] })).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledWith('Archive it anyway?\n\nStill waiting:\n\n• a\n• b');
    root = createRoot(container); // for afterEach
  });

  it('a question left when the host goes is answered no', async () => {
    let q!: Promise<boolean>;
    act(() => void (q = ask('Leave?')));
    act(() => root.unmount());
    await expect(q).resolves.toBe(false);
    root = createRoot(container); // for afterEach
  });
});

describe('splitQuestion: the question that starts the text is the title', () => {
  it('up to its first paragraph break or "?", whichever comes first; a title given keeps the text whole', () => {
    expect(splitQuestion({ text: 'Revert a.ts back to HEAD?\n\nThis discards it.' })).toEqual({
      title: 'Revert a.ts back to HEAD?',
      text: 'This discards it.',
    });
    expect(splitQuestion({ text: 'Reopen the approved plan? Your answers go to the agent.' })).toEqual({
      title: 'Reopen the approved plan?',
      text: 'Your answers go to the agent.',
    });
    expect(splitQuestion({ text: 'Leave this day without saving your changes?' })).toEqual({
      title: 'Leave this day without saving your changes?',
      text: '',
    });
    expect(splitQuestion({ text: 'Conflicts in a.ts\n\nResolve them? Or not.' })).toEqual({
      title: 'Conflicts in a.ts',
      text: 'Resolve them? Or not.',
    });
    expect(splitQuestion({ text: 'What is index.ts?x' })).toEqual({ title: 'Are you sure?', text: 'What is index.ts?x' });
    expect(splitQuestion({ title: 'Archive it anyway?', text: 'Still waiting? Yes.' })).toEqual({
      title: 'Archive it anyway?',
      text: 'Still waiting? Yes.',
    });
    expect(questionText('Sure?')).toBe('Sure?');
  });
});
