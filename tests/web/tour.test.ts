import { describe, expect, it } from 'vitest';
import { firstStop, moveFrom, nextLabel, placeCard, tourKey, tourParam, tourStops, type TourStop } from '../../src/web/src/state/tour.js';

const stops: TourStop[] = ['a', 'b', 'c', 'd'].map((id) => ({ id, anchor: id, title: id, text: id }));
const all = () => true;

describe('the tour’s stops', () => {
  it('tell one story in 6–9 stops, each anchored by a data attribute name, the sessions ones with their route', () => {
    const s = tourStops(true);
    expect(s.length).toBeGreaterThanOrEqual(6);
    expect(s.length).toBeLessThanOrEqual(9);
    expect(s.map((x) => x.id)).toEqual(['intro', 'rail', 'inbox', 'terminal', 'dictate', 'diff', 'pr', 'ask', 'help']);
    for (const x of s.slice(1)) expect(x.anchor).toMatch(/^[a-z-]+$/);
    // The keys as this keyboard has them.
    expect(s.find((x) => x.id === 'ask')!.text).toContain('⌘K');
    expect(tourStops(false).find((x) => x.id === 'ask')!.text).toContain('Ctrl+K');
  });
});

describe('moving between stops', () => {
  it('next and back go one stop; back from the first stays; next past the last ends', () => {
    expect(moveFrom(stops, 0, 1, all)).toEqual({ to: 1 });
    expect(moveFrom(stops, 2, -1, all)).toEqual({ to: 1 });
    expect(moveFrom(stops, 0, -1, all)).toEqual({ to: 0 });
    expect(moveFrom(stops, 3, 1, all)).toEqual({ end: true });
    expect(firstStop(stops, all)).toEqual({ to: 0 });
  });

  it('a stop whose anchor is missing is skipped, in the direction you were going', () => {
    const missing = (s: TourStop) => s.id !== 'b';
    expect(moveFrom(stops, 0, 1, missing)).toEqual({ to: 2 });
    expect(moveFrom(stops, 2, -1, missing)).toEqual({ to: 0 });
    expect(firstStop(stops, (s) => s.id === 'c')).toEqual({ to: 2 });
    expect(moveFrom(stops, 2, 1, (s) => s.id !== 'd')).toEqual({ end: true });
    expect(firstStop(stops, () => false)).toEqual({ end: true });
  });

  it('Next (n/N), Done on the last', () => {
    expect(nextLabel(0, 9)).toBe('Next (2/9)');
    expect(nextLabel(7, 9)).toBe('Next (9/9)');
    expect(nextLabel(8, 9)).toBe('Done');
  });

  it('keys for one hand: Enter and → next, ← back, Esc leaves; others are the page’s', () => {
    expect(tourKey('Enter')).toBe('next');
    expect(tourKey('ArrowRight')).toBe('next');
    expect(tourKey('ArrowLeft')).toBe('back');
    expect(tourKey('Escape')).toBe('skip');
    expect(tourKey('a')).toBeNull();
    expect(tourKey('ArrowDown')).toBeNull();
  });

  it('?tour=1 starts it, ?tour=done is back from it', () => {
    expect(tourParam('?tour=1')).toBe('start');
    expect(tourParam('?x=2&tour=done')).toBe('done');
    expect(tourParam('')).toBeNull();
    expect(tourParam('?tour=evil')).toBeNull();
  });
});

describe('where the card goes', () => {
  const view = { width: 1000, height: 800 };
  const card = { width: 300, height: 150 };
  it('below its anchor when it fits, else above, else beside; always inside the window', () => {
    expect(placeCard({ top: 10, left: 900, width: 80, height: 30 }, card, view)).toEqual({ top: 52, left: 688, side: 'below' });
    expect(placeCard({ top: 700, left: 100, width: 80, height: 60 }, card, view)).toMatchObject({ top: 538, side: 'above' });
    // The rail: tall, at the left: to its right.
    expect(placeCard({ top: 0, left: 0, width: 250, height: 800 }, card, view)).toMatchObject({ left: 262, side: 'right' });
    // The terminal: fills the window — over it, inside the window.
    const over = placeCard({ top: 0, left: 0, width: 1000, height: 800 }, card, view);
    expect(over.side).toBe('center');
    expect(over.left + card.width).toBeLessThanOrEqual(view.width);
    expect(over.top + card.height).toBeLessThanOrEqual(view.height);
  });
  it('no anchor: in the middle', () => {
    expect(placeCard(null, card, view)).toEqual({ top: 325, left: 350, side: 'center' });
  });
});
