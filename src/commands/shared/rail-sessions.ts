import { loadHistory } from '../../core/sessions/history.js';
import { sessionIdFor } from '../../core/sessions/session-id.js';

/** The live sessions as the rail lists them (every session not archived), for `dirigent rail` and `dirigent order`. */
export function liveRailSessions() {
  return loadHistory()
    .filter((s) => !s.archivedAt)
    .map((s) => ({ id: sessionIdFor(s), target: s.target, branch: s.branch, lastAccessedAt: s.lastAccessedAt, createdAt: s.createdAt }));
}
