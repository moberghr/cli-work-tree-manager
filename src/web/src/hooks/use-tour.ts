import { useCallback, useEffect, useMemo, useState } from 'react';
import { answerTour, fetchSetup, fetchTour, startTour, stopTour } from '../api/panes.js';
import { needsSetup } from '../state/setup.js';
import { tourParam, tourStops } from '../state/tour.js';
import { platformOf } from '../state/terminal-links.js';

export interface TourApi {
  /** Not now / Take the tour, in the corner: nothing said to the tour yet, and set up (else the Welcome page has it). */
  offer: boolean;
  /** The coach marks are showing (only ever on a demo world). */
  touring: boolean;
  /** This page is a demo world started for the tour: the banner, and where its Leave goes. */
  returnTo: string | null;
  stops: ReturnType<typeof tourStops>;
  /** Start the tour: here when this is a demo, else on a fresh demo world dirigent web starts (the page goes there). */
  begin: () => Promise<void>;
  /** Not now: remembered, not asked again. */
  later: () => void;
  /** The tour ended (or Leave): back to your dashboard when it was started from there. */
  end: () => void;
}

/** Drop `?tour=…` from the address, keeping the route. */
function clearParam(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('tour');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
}

/**
 * The guided tour on the dashboard (guided-tour.md). On your dashboard: the one-time offer, and coming back from a
 * tour (`?tour=done`: remembered as done, its demo world stopped). On a demo world: `?tour=1` starts the coach marks.
 */
export function useGuidedTour(
  ctx: { demo?: boolean; tour?: { returnTo: string } },
  go: (url: string) => void = (u) => window.location.assign(u),
): TourApi {
  const demo = ctx.demo === true;
  const returnTo = ctx.tour?.returnTo ?? null;
  // Read once, at load: the address is cleaned right after.
  const [param] = useState(() => tourParam(window.location.search));
  const [touring, setTouring] = useState(() => demo && param === 'start');
  const [offer, setOffer] = useState(false);
  const stops = useMemo(() => tourStops(platformOf(navigator.userAgent) === 'mac'), []);

  useEffect(() => {
    if (param) clearParam();
    if (demo) return;
    if (param === 'done') {
      // Back from the tour: it's done, and its world can go.
      void answerTour('done').catch(() => {});
      void stopTour().catch(() => {});
      return;
    }
    let live = true;
    void Promise.all([fetchTour(), fetchSetup()])
      .then(([t, s]) => live && setOffer(t.offer && !needsSetup(s)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [demo, param]);

  const begin = useCallback(async () => {
    setOffer(false);
    if (demo) {
      setTouring(true);
      return;
    }
    go(await startTour());
  }, [demo, go]);
  const later = useCallback(() => {
    setOffer(false);
    void answerTour('later').catch(() => {});
  }, []);
  const end = useCallback(() => {
    setTouring(false);
    if (returnTo) go(returnTo);
  }, [returnTo, go]);
  return { offer, touring, returnTo, stops, begin, later, end };
}
