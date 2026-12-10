// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
vi.mock('../../src/web/src/api/client.js', () => ({ connectTempo: h.connect, disconnectTempo: h.disconnect }));

import { TempoSetup } from '../../src/web/src/components/Dashboard/tabs/TempoSetup.js';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  h.connect.mockReset();
  h.disconnect.mockReset();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (posting: Parameters<typeof TempoSetup>[0]['posting']) => act(() => root.render(createElement(TempoSetup, { posting })));
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text)!;
const type = (label: string, value: string) => {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = () =>
  act(async () => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

describe('Set up Tempo on the Time tab (asked for: onboard it through the app)', () => {
  it('posting off: says why, and Set up Tempo opens a token field; Save hands it over; the form closes', async () => {
    h.connect.mockResolvedValue({ accountId: 'me' });
    render({ ready: false, why: "Tempo isn't set up" });
    expect(container.textContent).toContain("Tempo isn't set up");
    act(() => button('Set up Tempo').click());
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.textContent).toContain('API Integration');
    type('Tempo API token', 'tok');
    await submit();
    expect(h.connect).toHaveBeenCalledWith('tok', undefined);
    expect(container.querySelector('form')).toBeNull();
  });

  it("work can't find your account id: says so, asks for it, and sends both", async () => {
    h.connect.mockRejectedValueOnce(Object.assign(new Error("couldn't find your Jira account id"), { needsAccountId: true }));
    h.connect.mockResolvedValueOnce({ accountId: 'typed' });
    render({ ready: false, why: 'x' });
    act(() => button('Set up Tempo').click());
    type('Tempo API token', 'tok');
    await submit();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('account id');
    type('Your Jira account id', '557058:typed');
    await submit();
    expect(h.connect).toHaveBeenLastCalledWith('tok', '557058:typed');
  });

  it('set up from the app: Disconnect; set up by the environment, or nothing known: nothing shown', () => {
    render({ ready: true, why: null, fromApp: true });
    expect(button('Disconnect')).toBeTruthy();
    render({ ready: true, why: null });
    expect(container.textContent).toBe('');
    render(undefined);
    expect(container.textContent).toBe('');
  });
});
