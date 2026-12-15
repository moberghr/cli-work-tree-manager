import { useEffect, useRef, type RefObject } from 'react';
import { revealInScroller } from '../utils/scroll.js';
import { dispatcherMounted, useKeyCommand } from '../state/keyboard.js';

/** Every inline comment thread in the diff, in document order. */
const THREAD = '.wd-comment-row';

/**
 * Next / previous comment thread in the diff, flashed. In dirigent web its keys are the keymap's (`diff.next-comment`,
 * Alt+] / Alt+[ by default — physical keys, Alt+Đ / Alt+Š on a Croatian layout); in `wd`, which has no keymap, the
 * bare `]` / `[` it always had. Walks from the last thread jumped to while it is still on screen, else from the top.
 */
export function useCommentJump(containerRef: RefObject<HTMLElement | null>): void {
  const current = useRef<Element | null>(null);
  /** False when there is nothing to jump to (the key goes on). */
  const jump = (forward: boolean): boolean => {
    const root = containerRef.current;
    if (!root) return false;
    const threads = [...root.querySelectorAll(THREAD)];
    if (threads.length === 0) return false;
    const at = current.current ? threads.indexOf(current.current) : -1;
    const next = forward
      ? threads[at < 0 ? 0 : (at + 1) % threads.length]
      : threads[at < 0 ? threads.length - 1 : (at - 1 + threads.length) % threads.length];
    current.current = next;
    revealInScroller(next, { behavior: 'smooth', block: 'center' });
    next.classList.add('wd-row-flash');
    setTimeout(() => next.classList.remove('wd-row-flash'), 1200);
    return true;
  };
  useKeyCommand('diff.next-comment', () => jump(true));
  useKeyCommand('diff.prev-comment', () => jump(false));
  const jumpRef = useRef(jump);
  jumpRef.current = jump;
  // `wd`: no dispatcher on the page, so the bare keys, outside fields.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dispatcherMounted()) return;
      if (e.key !== ']' && e.key !== '[') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (jumpRef.current(e.key === ']')) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
