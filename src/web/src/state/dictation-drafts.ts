/**
 * A dictation box's text kept while another session is shown (in memory only, per session): its terminal closes the
 * box — a hidden terminal never listens — and opens it again with this text, the mic off, when it is shown again.
 * Sent, inserted or discarded, it goes. `spoken`: speech went into it (the agent is told it was dictated: dictation.ts
 * `DICTATED_MARKER`).
 */
export interface DictationDraft {
  text: string;
  spoken: boolean;
}

const drafts = new Map<string, DictationDraft>();

export function keepDraft(sessionId: string, draft: DictationDraft): void {
  drafts.set(sessionId, draft);
}

/** The kept draft, taken (null when none was kept). */
export function takeDraft(sessionId: string): DictationDraft | null {
  const t = drafts.get(sessionId);
  drafts.delete(sessionId);
  return t ?? null;
}

export function dropDraft(sessionId: string): void {
  drafts.delete(sessionId);
}
