import type { Hono } from 'hono';
import { outcomeFromWire, type NoteOutcome } from '../core/comments/note-delivery.js';

/**
 * Tell a session's Claude something from inside dirigent web: a published
 * general comment, POSTed to the session's own comments route on this app —
 * so it is delivered like every note (typed into an idle terminal work owns,
 * else on the next turn), never written past that route. Throws when the
 * route refuses it.
 */
export function noteThroughComments(app: Pick<Hono, 'request'>): (sessionId: string, body: string) => Promise<void> {
  const note = noteThroughCommentsDelivered(app);
  return async (sessionId, body) => void (await note(sessionId, body));
}

/**
 * `noteThroughComments`, saying how it went (`NoteOutcome`): typed into its running agent now, held (its prompt isn't
 * free: typed in once it is), left for its turn, or waiting for its next turn.
 */
export function noteThroughCommentsDelivered(app: Pick<Hono, 'request'>): (sessionId: string, body: string) => Promise<NoteOutcome> {
  return async (sessionId, body) => {
    const res = await app.request(`/api/sessions/${encodeURIComponent(sessionId)}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ side: 'general', status: 'published', body }),
    });
    if (!res.ok) throw new Error(`posting the note failed: ${res.status}`);
    return outcomeFromWire(await res.json().catch(() => null));
  };
}
