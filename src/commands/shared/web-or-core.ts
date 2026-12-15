import { callWorkWeb } from '../../core/platform/web-discovery.js';
import type { PlacePatch, RailLayout, SectionOp } from '../../core/rail/rail-layout.js';
import { changeRailSections, placeSession } from '../../core/rail/rail-store.js';

export type WebOrCoreAnswer<T> = { ok: true; body: T; via: 'web' | 'core' } | { ok: false; error: string };

/**
 * A change the dashboard makes through a route whose state is local (config.json, state.db): through the running work
 * web's route when there is one, so every open window is told at once (the route broadcasts), else straight through the
 * same core function the route calls (`local`). A dirigent web that didn't answer in time may still be at it: that is an
 * error, never done again here.
 */
export async function viaWorkWebOrCore<T>(
  method: 'POST' | 'PUT',
  route: string,
  body: unknown,
  local: () => { ok: true; body: T } | { ok: false; error: string } | Promise<{ ok: true; body: T } | { ok: false; error: string }>,
): Promise<WebOrCoreAnswer<T>> {
  const r = await callWorkWeb<T>(method, route, body);
  if (r.ok) return { ok: true, body: r.body, via: 'web' };
  if (r.status !== 0) return { ok: false, error: r.error };
  const l = await local();
  return l.ok ? { ok: true, body: l.body, via: 'core' } : l;
}

/** Pin, color or move a session on the rail (`PUT /api/sessions/:id/rail`): open windows see it at once. */
export function placeViaWorkWeb(sessionId: string, patch: PlacePatch): Promise<WebOrCoreAnswer<RailLayout>> {
  return viaWorkWebOrCore<RailLayout>('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/rail`, patch, () => {
    const r = placeSession(sessionId, patch);
    return r.ok ? { ok: true, body: r.layout } : r;
  });
}

/** Add, rename, move or remove a rail section (`POST /api/rail/sections`): open windows see it at once. */
export function sectionsViaWorkWeb(op: SectionOp): Promise<WebOrCoreAnswer<RailLayout>> {
  return viaWorkWebOrCore<RailLayout>('POST', '/api/rail/sections', op, () => {
    const r = changeRailSections(op);
    return r.ok ? { ok: true, body: r.layout } : r;
  });
}
