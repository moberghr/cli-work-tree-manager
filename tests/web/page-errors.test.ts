// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PageErrorWire } from '../../src/core/api-types.js';
import {
  describeThrown,
  installPageErrorReporting,
  MAX_REPORTS,
  pageErrorReporter,
  REPEAT_MS,
  type PageErrorReport,
} from '../../src/web/src/state/page-errors.js';
import { ErrorBoundary } from '../../src/web/src/components/ErrorBoundary.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * The desktop app's window went black during a move of all sessions and left no trace: a render error unmounted the
 * whole page, and nothing reported page errors. Now the page reports them to the debug log, and the top-level boundary
 * says what failed with a Reload button.
 */

describe('pageErrorReporter', () => {
  it('sends the report with the route and the version; the same one again within REPEAT_MS is not sent', () => {
    const sent: PageErrorWire[] = [];
    let now = 0;
    const report = pageErrorReporter(
      (w) => sent.push(w),
      () => now,
      () => '#/accounts',
    );
    expect(report({ kind: 'error', message: 'boom', stack: 'at x' })).toBe(true);
    expect(sent).toEqual([{ kind: 'error', message: 'boom', stack: 'at x', route: '#/accounts', version: expect.any(String) }]);
    expect(report({ kind: 'error', message: 'boom' })).toBe(false);
    // Another terminal's, or another message: sent.
    expect(report({ kind: 'webgl-lost', message: 'lost', sessionId: 'a' })).toBe(true);
    expect(report({ kind: 'webgl-lost', message: 'lost', sessionId: 'b' })).toBe(true);
    now = REPEAT_MS;
    expect(report({ kind: 'error', message: 'boom' })).toBe(true);
    expect(sent.find((w) => w.sessionId === 'b')).toMatchObject({ kind: 'webgl-lost', sessionId: 'b' });
  });

  it('stops after MAX_REPORTS in one page life', () => {
    const send = vi.fn();
    const report = pageErrorReporter(
      send,
      () => 0,
      () => '',
    );
    for (let i = 0; i < MAX_REPORTS + 10; i++) report({ kind: 'error', message: `e${i}` });
    expect(send).toHaveBeenCalledTimes(MAX_REPORTS);
  });

  it('describeThrown: an Error with its name and stack, anything else as text', () => {
    expect(describeThrown(new TypeError('x'))).toMatchObject({ message: 'TypeError: x', stack: expect.any(String) });
    expect(describeThrown('plain')).toEqual({ message: 'plain' });
    expect(describeThrown({ a: 1 })).toEqual({ message: '{"a":1}' });
    expect(describeThrown(undefined)).toEqual({ message: 'undefined' });
  });
});

describe('installPageErrorReporting', () => {
  it('reports an uncaught error (with where) and an unhandled rejection; a ResizeObserver loop is not one', () => {
    const got: PageErrorReport[] = [];
    const remove = installPageErrorReporting(window, (r) => got.push(r));
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'Uncaught boom', error: new Error('boom'), filename: 'app.js', lineno: 3, colno: 4 }),
    );
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }));
    const rejection = new Event('unhandledrejection') as Event & { reason: unknown };
    rejection.reason = new Error('nope');
    window.dispatchEvent(rejection);
    remove();
    window.dispatchEvent(new ErrorEvent('error', { message: 'after removal' }));
    expect(got).toEqual([
      { kind: 'error', message: 'Error: boom (app.js:3:4)', stack: expect.any(String) },
      { kind: 'rejection', message: 'Error: nope', stack: expect.any(String) },
    ]);
  });
});

describe('ErrorBoundary', () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
  });

  it('a render error shows what failed and Reload instead of an empty page, and is reported with its component stack', () => {
    const report = vi.fn();
    const reload = vi.fn();
    const Boom = () => {
      throw new Error('Cannot read properties of undefined (reading "account")');
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    // React logs the caught error to the console: expected here.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => root!.render(createElement(ErrorBoundary, { report, reload }, createElement(Boom))));
    quiet.mockRestore();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('This page stopped working');
    expect(host.querySelector('.wd-page-crash-message')?.textContent).toBe(
      'Error: Cannot read properties of undefined (reading "account")',
    );
    expect(report).toHaveBeenCalledWith({
      kind: 'render',
      message: 'Error: Cannot read properties of undefined (reading "account")',
      stack: expect.stringContaining('component stack:'),
    });
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reload');
    act(() => button!.click());
    expect(reload).toHaveBeenCalled();
  });

  it('a message with markup is shown as text, never as HTML', () => {
    const Boom = () => {
      throw new Error('<img src=x onerror=alert(1)>');
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => root!.render(createElement(ErrorBoundary, { report: vi.fn() }, createElement(Boom))));
    quiet.mockRestore();
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.wd-page-crash-message')?.textContent).toContain('<img src=x');
  });

  it('renders its children when nothing fails', () => {
    host = document.createElement('div');
    root = createRoot(host);
    act(() => root!.render(createElement(ErrorBoundary, { report: vi.fn() }, createElement('p', null, 'fine'))));
    expect(host.textContent).toBe('fine');
  });
});
