import { useCallback, useEffect, useRef, useState } from 'react';
import { CoachMark } from './CoachMark.js';
import { moveFrom, tourKey, type Rect, type TourStop } from '../../state/tour.js';

export interface TourProps {
  stops: readonly TourStop[];
  /** The tour ended: `done` past the last stop, `skipped` by Skip or Esc. */
  onEnd: (how: 'done' | 'skipped') => void;
  /** Show a route (default: set the hash, the dashboard follows). */
  navigate?: (hash: string) => void;
  /** The element a stop points at (default: `[data-tour="…"]` in the page). */
  find?: (anchor: string) => Element | null;
  /** How long a stop's anchor may take to appear after its route is shown before the stop is skipped. */
  waitMs?: number;
}

/** Anchor names are ours (state/tour.ts: lower-case words); anything else finds nothing. */
const findInPage = (anchor: string) => (/^[a-z-]+$/.test(anchor) ? document.querySelector(`[data-tour="${anchor}"]`) : null);
const POLL_MS = 100;

/** A usable rect: on screen and not empty (a display:none element has none). */
function rectOf(el: Element | null): Rect | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

/**
 * The guided tour over the real dashboard (guided-tour.md): one stop at a time. A stop whose anchor is on another
 * page is navigated to first; one whose anchor doesn't appear within `waitMs` is skipped, in the direction you were
 * going — a stop never points at nothing. While it shows, the anchor is followed (it can move, re-render, or go:
 * then the card stands in the middle). Keys: Enter / → next, ← back, Esc skips; taken before the page sees them.
 */
export function Tour({ stops, onEnd, navigate = (h) => void (window.location.hash = h), find = findInPage, waitMs = 2500 }: TourProps) {
  const [index, setIndex] = useState<number | null>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  // The move under way: a newer one (a key pressed again) cancels it.
  const moveId = useRef(0);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  /** Show the stop at `i`: its route, then wait for its anchor. Resolves whether it could be shown. */
  const show = useCallback(
    (stop: TourStop, id: number): Promise<boolean> => {
      if (stop.route && window.location.hash !== stop.route) navigate(stop.route);
      if (!stop.anchor) return Promise.resolve(true);
      const anchor = stop.anchor;
      const started = Date.now();
      return new Promise((resolve) => {
        const look = () => {
          if (id !== moveId.current) return resolve(false);
          if (rectOf(find(anchor))) return resolve(true);
          if (Date.now() - started >= waitMs) return resolve(false);
          setTimeout(look, POLL_MS);
        };
        look();
      });
    },
    [navigate, find, waitMs],
  );

  const go = useCallback(
    async (from: number, dir: 1 | -1) => {
      const id = ++moveId.current;
      const failed = new Set<string>();
      let at = from;
      for (;;) {
        const m = moveFrom(stops, at, dir, (s) => !failed.has(s.id));
        if ('end' in m) {
          if (id === moveId.current) onEndRef.current('done');
          return;
        }
        if (m.to === at) {
          // Back with nothing usable before: stay — on the page of the stop you were on, if a skipped one moved it.
          if (index !== null && at !== index && id === moveId.current) await show(stops[index], id);
          return;
        }
        if (await show(stops[m.to], id)) {
          if (id === moveId.current) setIndex(m.to);
          return;
        }
        if (id !== moveId.current) return;
        failed.add(stops[m.to].id);
        at = m.to;
      }
    },
    [stops, show, index],
  );

  // Start at the first stop that can be shown.
  useEffect(() => {
    void go(-1, 1);
    return () => {
      // A move under way when the tour goes ends there: bumping the counter is the point, not reading a node.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      moveId.current++;
    };
    // Once, when the tour starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow the anchor while the stop shows.
  const stop = index === null ? null : stops[index];
  useEffect(() => {
    if (!stop?.anchor) {
      setRect(null);
      return;
    }
    const anchor = stop.anchor;
    const update = () =>
      setRect((prev) => {
        const r = rectOf(find(anchor));
        if (!r || !prev) return r;
        return r.top === prev.top && r.left === prev.left && r.width === prev.width && r.height === prev.height ? prev : r;
      });
    update();
    const t = setInterval(update, 200);
    window.addEventListener('resize', update);
    return () => {
      clearInterval(t);
      window.removeEventListener('resize', update);
    };
  }, [stop, find]);

  const next = useCallback(() => index !== null && void go(index, 1), [go, index]);
  const back = useCallback(() => index !== null && void go(index, -1), [go, index]);
  const skip = useCallback(() => {
    moveId.current++;
    onEndRef.current('skipped');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const what = tourKey(e.key);
      if (!what || e.altKey || e.ctrlKey || e.metaKey) return;
      // Enter on the card's own Back or Skip is that button's.
      if (what === 'next' && e.key === 'Enter' && e.target instanceof HTMLElement && e.target.closest('.wd-tour-card button')) {
        if (!e.target.closest('.wd-btn-primary')) return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (what === 'next') next();
      else if (what === 'back') back();
      else skip();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [next, back, skip]);

  if (!stop || index === null) return null;
  return <CoachMark stop={stop} index={index} total={stops.length} rect={rect} onNext={next} onBack={back} onSkip={skip} />;
}
