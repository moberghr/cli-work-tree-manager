// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SetupStateWire } from '../../src/core/api-types.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  state: null as unknown as SetupStateWire,
  actions: [] as string[],
  fail: null as string | null,
  loadError: false,
  loads: 0,
}));
const sse = vi.hoisted(() => ({ events: {} as Record<string, (d?: unknown) => void> }));
vi.mock('../../src/web/src/api/events.js', () => ({
  useSse: (_url: string | null, handlers: { events?: Record<string, (d?: unknown) => void> }) => {
    sse.events = handlers.events ?? {};
  },
}));
vi.mock('../../src/web/src/api/panes.js', async (importActual) => ({
  ...(await importActual<object>()),
  fetchSetupState: async () => {
    h.loads++;
    if (h.loadError) throw new Error('offline');
    return h.state;
  },
  setupAction: async (_id: string, a: string) => {
    h.actions.push(a);
    if (h.fail) throw new Error(h.fail);
  },
}));
import { SetupChip, failureText, useSetupState, type SetupHandle } from '../../src/web/src/components/Dashboard/SetupChip.js';

const started = '2026-12-10T10:00:00.000Z';
const run = (over: Partial<NonNullable<SetupStateWire['run']>>): SetupStateWire['run'] => ({
  state: 'running',
  startedAt: started,
  repos: [],
  waiting: false,
  ...over,
});
let container: HTMLDivElement;
let root: Root;
let handle: SetupHandle;
beforeEach(() => {
  h.state = { configured: true, run: null };
  h.actions = [];
  h.fail = null;
  h.loadError = false;
  h.loads = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
function Header() {
  handle = useSetupState('s1');
  return createElement(SetupChip, { setup: handle, now: Date.parse(started) + 65_000 });
}
const render = async () => {
  await act(async () => root.render(createElement(Header)));
  await act(async () => {});
};
const btn = (text: RegExp) => [...container.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''));

describe('SetupChip', () => {
  it('is hidden with no script and no run', async () => {
    h.state = { configured: false, run: null };
    await render();
    expect(container.textContent).toBe('');
  });

  it('shows a configured script that has not run, with Run again but no log', async () => {
    await render();
    expect(btn(/Run again/)).toBeTruthy();
    expect(container.querySelector('.wd-dev-log')).toBeNull();
    await act(async () => btn(/Run again/)!.click());
    expect(h.actions).toEqual(['run']);
  });

  it('shows a running run with the elapsed time, its log and Stop', async () => {
    h.state = { configured: true, run: run({ state: 'running' }) };
    await render();
    expect(container.textContent).toContain('Setting up · 1m 5s');
    expect(container.querySelector<HTMLAnchorElement>('.wd-dev-log')!.getAttribute('href')).toBe('/api/sessions/s1/setup/log');
    expect(btn(/Run again/)).toBeUndefined();
    await act(async () => btn(/Stop/)!.click());
    expect(h.actions).toEqual(['stop']);
  });

  it('shows a done run with Run again', async () => {
    h.state = { configured: true, run: run({ state: 'done', repos: [{ alias: 'api', command: 'x', exitCode: 0 }] }) };
    await render();
    expect(container.textContent).toContain('Set up');
    expect(btn(/Stop/)).toBeUndefined();
    expect(btn(/Run again/)).toBeTruthy();
  });

  it('names the failing repo of a failed run', async () => {
    h.state = {
      configured: true,
      run: run({
        state: 'failed',
        repos: [
          { alias: 'api', command: 'a', exitCode: 0 },
          { alias: 'web', command: 'b', exitCode: 2 },
        ],
      }),
    };
    await render();
    expect(container.textContent).toContain('Setup failed · web: exit 2');
    expect(container.textContent).not.toContain('api:');
    expect(btn(/Run again/)).toBeTruthy();
  });

  it("a setup-changed event for this session reads the state again; another session's does not", async () => {
    h.state = { configured: true, run: run({ state: 'running' }) };
    await render();
    const before = h.loads;
    await act(async () => sse.events['setup-changed']({ sessionId: 'other' }));
    expect(h.loads).toBe(before);
    h.state = { configured: true, run: run({ state: 'done' }) };
    await act(async () => sse.events['setup-changed']({ sessionId: 's1' }));
    expect(h.loads).toBe(before + 1);
    expect(container.textContent).toContain('Set up');
    expect(container.textContent).not.toContain('Setting up');
  });

  it('a failed first load shows nothing; a later failed load marks what is shown as unavailable, and a good one clears it', async () => {
    h.loadError = true;
    await render();
    expect(container.textContent).toBe('');
    h.loadError = false;
    h.state = { configured: true, run: run({ state: 'running' }) };
    await act(async () => sse.events['setup-changed']({ sessionId: 's1' }));
    const chip = () => container.querySelector('.wd-dev-chip')!;
    expect(chip().getAttribute('title')).toBeNull();
    h.loadError = true;
    await act(async () => sse.events['setup-changed']({ sessionId: 's1' }));
    expect(chip().getAttribute('title')).toBe('state unavailable');
    h.loadError = false;
    await act(async () => sse.events['setup-changed']({ sessionId: 's1' }));
    expect(chip().getAttribute('title')).toBeNull();
  });

  it('the failed tooltip says only what is known', async () => {
    h.state = { configured: true, run: run({ state: 'failed', repos: [{ alias: 'web', command: 'b', exitCode: 2 }] }) };
    await render();
    expect(container.querySelector('.wd-dev-port')!.getAttribute('title')).toBe('Setup failed: web: exit 2. See the log.');
  });

  it('keeps showing the last run when the script was since removed from config', async () => {
    h.state = { configured: false, run: run({ state: 'done' }) };
    await render();
    expect(container.textContent).toContain('Set up');
    expect(btn(/Run again/)).toBeUndefined();
  });

  it('says why a repo has no exit code, and shows a refused action', async () => {
    expect(failureText(run({ state: 'failed', repos: [{ alias: 'a', command: '', exitCode: 1, timedOut: true }] })!)).toBe('a: timed out');
    expect(failureText(run({ state: 'failed', interrupted: true, repos: [{ alias: 'a', command: '', exitCode: null }] })!)).toBe(
      'a: interrupted',
    );
    expect(failureText(run({ state: 'failed', stopped: true, repos: [{ alias: 'a', command: '', exitCode: null }] })!)).toBe('a: stopped');
    h.fail = 'its setup script is already running';
    await render();
    await act(async () => btn(/Run again/)!.click());
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('its setup script is already running');
  });
});
