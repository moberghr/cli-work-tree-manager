import { useSyncExternalStore } from 'react';

/**
 * Focus mode (Alt+H, the session header's corner button, ⋯ → Focus mode): no top bar and no rail, so the open
 * session's page — its terminal, its diff — has the whole window. Only a session page takes it; other pages ignore it.
 * Remembered per browser (localStorage) like the rail's width.
 */

export const FOCUS_MODE_KEY = 'work-web:focus-mode';

const store = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const read = (): boolean => {
  try {
    return store()?.getItem(FOCUS_MODE_KEY) === '1';
  } catch {
    return false;
  }
};

let on = read();
const listeners = new Set<() => void>();

export function focusMode(): boolean {
  return on;
}

export function setFocusMode(next: boolean): void {
  if (next === on) return;
  on = next;
  try {
    store()?.setItem(FOCUS_MODE_KEY, next ? '1' : '0');
  } catch {
    /* per browser, best effort: kept for this page */
  }
  for (const l of listeners) l();
}

export const toggleFocusMode = (): void => setFocusMode(!on);

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Whether focus mode is on (re-renders when it changes). */
export function useFocusMode(): boolean {
  return useSyncExternalStore(subscribe, focusMode, focusMode);
}

/** For tests: read the storage again. */
export function resetFocusMode(): void {
  on = read();
}
