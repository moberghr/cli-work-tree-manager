import { tx, withDb } from '../platform/db.js';
import type { TourAnswer, TourWire } from '../api-types.js';

/**
 * The guided tour's one remembered fact (guided-tour.md): whether you were offered it and what you said — `later`
 * (Not now), `taken` (you started it), `done` (you went through or left it). Kept in state.db's `meta`, so it holds
 * for this user on every browser and in the desktop app, not per page like localStorage. Once anything is recorded
 * the dashboard doesn't offer the tour again; the Help menu always has it.
 */
const KEY = 'tour';
const ANSWERS: readonly TourAnswer[] = ['later', 'taken', 'done'];

/** A stored row, shape-checked (never cast): null when absent or not ours. */
export function parseTourRow(value: string | undefined): { answer: TourAnswer; at: string } | null {
  if (!value) return null;
  let o: unknown;
  try {
    o = JSON.parse(value);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object') return null;
  const { answer, at } = o as Record<string, unknown>;
  return typeof answer === 'string' && (ANSWERS as readonly string[]).includes(answer) && typeof at === 'string'
    ? { answer: answer as TourAnswer, at }
    : null;
}

/** Whether to offer the tour, and what was said last. */
export function readTour(): TourWire {
  const row = withDb((d) => d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined);
  const rec = parseTourRow(row?.value);
  return rec ? { offer: false, answer: rec.answer, at: rec.at } : { offer: true };
}

/** Record an answer. `taken` never overwrites `done` (starting the tour again after finishing it). */
export function answerTour(answer: TourAnswer, now: Date = new Date()): TourWire {
  return tx((d) => {
    const prev = parseTourRow((d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined)?.value);
    const keep = prev?.answer === 'done' && answer !== 'done';
    const rec = keep ? prev : { answer, at: now.toISOString() };
    if (!keep) d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(KEY, JSON.stringify(rec));
    return { offer: false, answer: rec.answer, at: rec.at };
  });
}

export function isTourAnswer(v: unknown): v is TourAnswer {
  return typeof v === 'string' && (ANSWERS as readonly string[]).includes(v);
}
