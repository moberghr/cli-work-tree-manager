// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TourStop } from '../../src/web/src/state/tour.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CoachMark } = await import('../../src/web/src/components/Tour/CoachMark.js');
const { Tour } = await import('../../src/web/src/components/Tour/Tour.js');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
const key = (k: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const title = () => container.querySelector('.wd-tour-title')?.textContent;

const stop: TourStop = { id: 'rail', anchor: 'rail', title: 'Your sessions', text: 'Each piece of work is a session.' };

describe('CoachMark', () => {
  it('a card with its words, n / N, Skip, Back and Next; a spotlight on its anchor', () => {
    const onNext = vi.fn();
    const onBack = vi.fn();
    const onSkip = vi.fn();
    act(() =>
      root.render(
        createElement(CoachMark, { stop, index: 1, total: 9, rect: { top: 50, left: 0, width: 250, height: 600 }, onNext, onBack, onSkip }),
      ),
    );
    const card = container.querySelector('[role="dialog"]')!;
    expect(card.getAttribute('aria-labelledby')).toBe('wd-tour-title');
    expect(title()).toBe('Your sessions');
    expect(container.querySelector('.wd-tour-text')!.textContent).toBe('Each piece of work is a session.');
    expect(container.querySelector('.wd-tour-count')!.textContent).toBe('2 / 9');
    const spot = container.querySelector<HTMLElement>('.wd-tour-spot')!;
    expect([spot.style.top, spot.style.left, spot.style.width, spot.style.height]).toEqual(['46px', '-4px', '258px', '608px']);
    // Next has the focus: Enter from wherever you were goes on.
    expect(document.activeElement).toBe(button('Next (3/9)'));
    act(() => button('Next (3/9)')!.click());
    act(() => button('Back')!.click());
    act(() => button('Skip')!.click());
    expect([onNext.mock.calls.length, onBack.mock.calls.length, onSkip.mock.calls.length]).toEqual([1, 1, 1]);
  });

  it('the first stop has no Back; no anchor: the page dimmed, no spotlight; the last says Done', () => {
    const noop = () => {};
    const props = { onNext: noop, onBack: noop, onSkip: noop };
    act(() => root.render(createElement(CoachMark, { ...props, stop: { ...stop, anchor: undefined }, index: 0, total: 3, rect: null })));
    expect(button('Back')).toBeUndefined();
    expect(container.querySelector('.wd-tour-spot')).toBeNull();
    expect(container.querySelector('.wd-tour-dim')).not.toBeNull();
    act(() => root.render(createElement(CoachMark, { ...props, stop, index: 2, total: 3, rect: null })));
    expect(button('Done')).toBeDefined();
  });
});

/** An anchor in the page, with a size (jsdom lays nothing out). */
function anchor(name: string): HTMLElement {
  const el = document.createElement('div');
  el.dataset.tour = name;
  el.getBoundingClientRect = () => ({
    top: 10,
    left: 10,
    width: 100,
    height: 40,
    right: 110,
    bottom: 50,
    x: 10,
    y: 10,
    toJSON: () => ({}),
  });
  document.body.appendChild(el);
  return el;
}

describe('Tour', () => {
  const stops: TourStop[] = [
    { id: 'intro', title: 'Intro', text: '' },
    { id: 'a', anchor: 'a', route: '#/a', title: 'A', text: '' },
    { id: 'gone', anchor: 'gone', route: '#/gone', title: 'Gone', text: '' },
    { id: 'b', anchor: 'b', title: 'B', text: '' },
  ];
  const flush = (ms = 0) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  it('walks the stops with the keys, shows each stop’s route, skips one whose anchor never shows, ends past the last', async () => {
    vi.useFakeTimers();
    const els = [anchor('a'), anchor('b')];
    const routes: string[] = [];
    const onEnd = vi.fn();
    act(() => root.render(createElement(Tour, { stops, onEnd, navigate: (h: string) => void routes.push(h), waitMs: 500 })));
    await flush();
    expect(title()).toBe('Intro');
    key('Enter');
    await flush();
    expect(title()).toBe('A');
    expect(routes).toEqual(['#/a']);
    key('ArrowRight');
    await flush(600); // "Gone" is looked for, then skipped
    expect(title()).toBe('B');
    expect(routes).toEqual(['#/a', '#/gone']);
    key('ArrowLeft');
    await flush(600); // back skips it too
    expect(title()).toBe('A');
    key('ArrowRight');
    await flush(600);
    key('Enter');
    await flush();
    expect(onEnd).toHaveBeenCalledWith('done');
    els.forEach((e) => e.remove());
  });

  it('Esc leaves at any stop, and the page never sees the key', async () => {
    vi.useFakeTimers();
    const onEnd = vi.fn();
    const pageSaw = vi.fn();
    document.addEventListener('keydown', pageSaw);
    act(() => root.render(createElement(Tour, { stops, onEnd, navigate: () => {} })));
    await flush();
    key('Escape');
    expect(onEnd).toHaveBeenCalledWith('skipped');
    expect(pageSaw).not.toHaveBeenCalled();
    document.removeEventListener('keydown', pageSaw);
  });

  it('a stop whose anchor goes while it shows stands in the middle — never points at nothing', async () => {
    vi.useFakeTimers();
    const el = anchor('a');
    act(() => root.render(createElement(Tour, { stops: [stops[1]], onEnd: () => {}, navigate: () => {} })));
    await flush();
    expect(container.querySelector('.wd-tour-spot')).not.toBeNull();
    el.remove();
    await flush(300);
    expect(container.querySelector('.wd-tour-spot')).toBeNull();
    expect(container.querySelector('.wd-tour-dim')).not.toBeNull();
  });
});
