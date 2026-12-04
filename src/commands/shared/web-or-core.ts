import { callWorkWeb } from '../../core/platform/web-discovery.js';

export type WebOrCoreAnswer<T> = { ok: true; body: T; via: 'web' | 'core' } | { ok: false; error: string };

/**
 * A change the dashboard makes through a route whose state is local (config.json, state.db): through the running work
 * web's route when there is one, so every open window is told at once (the route broadcasts), else straight through the
 * same core function the route calls (`local`). A work web that didn't answer in time may still be at it: that is an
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
