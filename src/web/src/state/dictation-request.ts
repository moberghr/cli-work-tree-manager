/**
 * The Terminal tab's Dictate button (SessionDetail) asks, the session's terminal (PtyView, its own lazily loaded
 * chunk) opens its dictation box — or, open, turns its microphone on or off. The shortcut is PtyView's own.
 */
export const DICTATE_EVENT = 'work:dictate';

export function requestDictation(sessionId: string): void {
  window.dispatchEvent(new CustomEvent<{ id: string }>(DICTATE_EVENT, { detail: { id: sessionId } }));
}

/** Call `open` when this session's terminal is asked to dictate; returns the unsubscribe. */
export function onDictationRequest(sessionId: string, open: () => void): () => void {
  const on = (e: Event) => {
    if ((e as CustomEvent<{ id: string }>).detail?.id === sessionId) open();
  };
  window.addEventListener(DICTATE_EVENT, on);
  return () => window.removeEventListener(DICTATE_EVENT, on);
}
