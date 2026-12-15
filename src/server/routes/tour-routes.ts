import type { Hono } from 'hono';
import { answerTour, isTourAnswer, readTour } from '../../core/setup/tour.js';
import type { TourStartWire, TourWire } from '../../core/api-types.js';
import { report } from '../../core/platform/report.js';

/** A running demo world: its page and how to stop it. */
export interface TourWorld {
  url: string;
  stop: () => Promise<void>;
}

/** Starts a demo world whose page goes back to `returnTo` when the tour ends (the demo server, guided-tour.md). */
export type StartTourWorld = (returnTo: string) => Promise<TourWorld>;

/** A demo world nobody stopped (a tab closed mid-tour) goes on its own after this long. */
export const TOUR_WORLD_MAX_MS = 60 * 60_000;

/**
 * The guided tour (guided-tour.md):
 *
 *   GET  /api/tour             offer it? (nothing said yet), else what was said and when
 *   POST /api/tour {answer}    later | taken | done — remembered in state.db, for this user
 *   POST /api/tour/start       a fresh demo world on its own loopback port: {url} of its page, the tour starting there
 *   POST /api/tour/stop        stop it (the dashboard, back from the tour)
 *
 * The demo world is the `dirigent web --demo` server, in this process: the same in-memory scenario, its own port behind
 * the same `refuseReason` guard, nothing of yours read or written (demo-separation.test.ts). One at a time: a new start
 * replaces the last; it stops with dirigent web, on stop, or after `TOUR_WORLD_MAX_MS`.
 */
export function mountTourRoutes(app: Hono, opts: { startWorld: StartTourWorld; maxMs?: number }): { stop: () => Promise<void> } {
  let world: TourWorld | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    const w = world;
    world = null;
    if (w) await w.stop().catch((err: Error) => report('detail', `[tour] stopping the demo world: ${err.message}`));
  };

  app.get('/api/tour', (c) => c.json(readTour() satisfies TourWire));
  app.post('/api/tour', async (c) => {
    const b = (await c.req.json().catch(() => null)) as { answer?: unknown } | null;
    if (!isTourAnswer(b?.answer)) return c.json({ error: 'answer must be later, taken or done' }, 400);
    return c.json(answerTour(b.answer) satisfies TourWire);
  });
  app.post('/api/tour/start', async (c) => {
    await stop();
    // Back to this very dashboard (its Host was checked by refuseReason), saying the tour ended.
    const returnTo = `${new URL(c.req.url).origin}/?tour=done`;
    try {
      world = await opts.startWorld(returnTo);
    } catch (err) {
      return c.json({ error: `The demo world didn't start: ${(err as Error).message}` }, 500);
    }
    timer = setTimeout(() => void stop(), opts.maxMs ?? TOUR_WORLD_MAX_MS);
    timer.unref?.();
    answerTour('taken');
    return c.json({ url: `${world.url.replace(/\/$/, '')}/?tour=1` } satisfies TourStartWire);
  });
  app.post('/api/tour/stop', async (c) => {
    await stop();
    return c.json({ ok: true });
  });
  return { stop };
}
