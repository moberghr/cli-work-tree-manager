// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SetupWire, TourWire } from '../../src/core/api-types.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  tour: { offer: true } as TourWire,
  setup: { configured: true, repos: 2, sessions: 0 } as Partial<SetupWire>,
  answers: [] as string[],
  stops: 0,
  startUrl: 'http://127.0.0.1:5000/?tour=1',
}));
vi.mock('../../src/web/src/api/panes.js', () => ({
  fetchTour: async () => api.tour,
  fetchSetup: async () => api.setup,
  answerTour: async (a: string) => (api.answers.push(a), { offer: false, answer: a }),
  startTour: async () => api.startUrl,
  stopTour: async () => void api.stops++,
}));

const { useGuidedTour } = await import('../../src/web/src/hooks/use-tour.js');
const { TourOffer, TourBanner } = await import('../../src/web/src/components/Tour/TourOffer.js');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  api.tour = { offer: true };
  api.setup = { configured: true, repos: 2, sessions: 0 };
  api.answers = [];
  api.stops = 0;
  window.history.replaceState(null, '', '/');
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);

type Api = ReturnType<typeof useGuidedTour>;
/** The hook in a page: its offer as the dashboard shows it, and the hook's API for the test. */
function mount(ctx: { demo?: boolean; tour?: { returnTo: string } }, go = vi.fn()) {
  const out: { api: Api | null; go: typeof go } = { api: null, go };
  function Page() {
    const t = useGuidedTour(ctx, go);
    out.api = t;
    return t.offer ? createElement(TourOffer, { onTake: t.begin, onLater: t.later }) : null;
  }
  act(() => root.render(createElement(Page)));
  return out;
}

describe('the tour offer on the dashboard', () => {
  it('shows once set up and nothing was said; Not now is remembered (for the user, not this page) and it goes', async () => {
    mount({});
    await flush();
    expect(container.textContent).toContain('Take a 2-minute tour?');
    act(() => button('Not now')!.click());
    await flush();
    expect(api.answers).toEqual(['later']);
    expect(container.textContent).toBe('');
  });

  it('is not shown once something was said, nor while the Welcome page is up (it has its own)', async () => {
    api.tour = { offer: false, answer: 'later', at: 'x' };
    mount({});
    await flush();
    expect(container.textContent).toBe('');
    act(() => root.render(null));
    api.tour = { offer: true };
    api.setup = { configured: false, repos: 0, sessions: 0 };
    mount({});
    await flush();
    expect(container.textContent).toBe('');
  });

  it('Take the tour starts a demo world and goes to it', async () => {
    const t = mount({});
    await flush();
    act(() => button('Take the tour')!.click());
    await flush();
    expect(t.go).toHaveBeenCalledWith(api.startUrl);
  });

  it('back from a tour (?tour=done): remembered as done, its world stopped, nothing offered, the address cleaned', async () => {
    window.history.replaceState(null, '', '/?tour=done#/sessions');
    mount({});
    await flush();
    expect(api.answers).toEqual(['done']);
    expect(api.stops).toBe(1);
    expect(container.textContent).toBe('');
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#/sessions');
  });
});

describe('the tour on a demo world', () => {
  it('?tour=1 starts the coach marks; the end goes back to the dashboard it came from', async () => {
    window.history.replaceState(null, '', '/?tour=1');
    const t = mount({ demo: true, tour: { returnTo: 'http://127.0.0.1:4242/?tour=done' } });
    await flush();
    expect(t.api!.touring).toBe(true);
    expect(t.api!.offer).toBe(false);
    act(() => t.api!.end());
    expect(t.go).toHaveBeenCalledWith('http://127.0.0.1:4242/?tour=done');
  });

  it('the plain demo (dirigent web --demo) runs it in place and stays', async () => {
    const t = mount({ demo: true });
    await flush();
    expect(t.api!.touring).toBe(false);
    await act(() => t.api!.begin());
    expect(t.api!.touring).toBe(true);
    act(() => t.api!.end());
    expect(t.api!.touring).toBe(false);
    expect(t.go).not.toHaveBeenCalled();
  });

  it('the banner says it is not real, and leaves', () => {
    const onLeave = vi.fn();
    act(() => root.render(createElement(TourBanner, { onLeave, touring: true })));
    expect(container.textContent).toContain('nothing here is real');
    act(() => button('Leave tour')!.click());
    expect(onLeave).toHaveBeenCalled();
  });
});
