/**
 * A dictation box's text kept while another session is shown (in memory only, per session): its terminal closes the
 * box — a hidden terminal never listens — and opens it again with this text, the mic off, when it is shown again.
 * Sent, inserted or discarded, it goes.
 */
const drafts = new Map<string, string>();

export function keepDraft(sessionId: string, text: string): void {
  drafts.set(sessionId, text);
}

/** The kept text, taken (null when none was kept). */
export function takeDraft(sessionId: string): string | null {
  const t = drafts.get(sessionId);
  drafts.delete(sessionId);
  return t ?? null;
}

export function dropDraft(sessionId: string): void {
  drafts.delete(sessionId);
}
