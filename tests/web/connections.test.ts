// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ConnectionWire, ConnectionsWire } from '../../src/core/connections/connection-types.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => undefined }));
// The terminal itself is xterm's: here a stand-in that says which terminal it shows and can end.
vi.mock('../../src/web/src/components/Terminal/LazyPtyView.js', () => ({
  PtyView: ({ sessionId, onEnded }: { sessionId: string; onEnded?: () => void }) =>
    createElement('button', { 'data-terminal': sessionId, onClick: onEnded }, 'terminal'),
}));

const { ConnectionNotice, ConnectionLoginPanel } = await import('../../src/web/src/components/Dashboard/ConnectionNotice.js');
const { ConnectionsSettings, checkedAgo, matchingConnections } =
  await import('../../src/web/src/components/Dashboard/ConnectionsSettings.js');
const { LoginTerminalPanel } = await import('../../src/web/src/components/Dashboard/LoginTerminalPanel.js');
const { JiraTab } = await import('../../src/web/src/components/Dashboard/tabs/JiraTab.js');

/** Settings → Connections, and the notice where a connection broke (the Issues tab). */
const NOW = Date.parse('2026-12-17T10:00:00Z');
const card = (over: Partial<ConnectionWire> = {}): ConnectionWire => ({
  id: 'jira',
  name: 'Jira',
  usedFor: 'Your issues.',
  state: 'signed-out',
  detail: 'signed out',
  fix: { command: 'acli jira auth login --web', login: true },
  checkedAt: new Date(NOW - 120_000).toISOString(),
  ...over,
});
const up = card({ state: 'connected', account: 'me@example.com', site: 'example.atlassian.net', detail: undefined, fix: undefined });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const flush = () => act(async () => new Promise((r) => setTimeout(r, 0)));
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const click = (el: Element) => act(async () => void (el as HTMLElement).click());
const api = (list: () => ConnectionsWire) => ({
  fetchConnections: vi.fn(async (_fresh?: boolean) => list()),
  startConnectionLogin: vi.fn(async (id: string) => `connection-login:${id}`),
  stopConnectionLogin: vi.fn(async () => undefined),
});

describe('pure', () => {
  it('when it was asked, in words', () => {
    expect(checkedAgo(new Date(NOW - 3000).toISOString(), NOW)).toBe('just now');
    expect(checkedAgo(new Date(NOW - 45_000).toISOString(), NOW)).toBe('45 s ago');
    expect(checkedAgo(new Date(NOW - 120_000).toISOString(), NOW)).toBe('2 min ago');
    expect(checkedAgo('not a date', NOW)).toBe('');
  });
  it('the page’s filter keeps cards by name; the section’s own name keeps them all', () => {
    const all = [card(), card({ id: 'github', name: 'GitHub' })];
    expect(matchingConnections(all, '').map((c) => c.id)).toEqual(['jira', 'github']);
    expect(matchingConnections(all, 'Jir').map((c) => c.id)).toEqual(['jira']);
    expect(matchingConnections(all, 'connect').map((c) => c.id)).toEqual(['jira', 'github']);
    expect(matchingConnections(all, 'zzz')).toEqual([]);
  });
});

describe('the notice', () => {
  it('says which way it is down, shows the command, and Check again asks afresh and tells the page', async () => {
    const a = api(() => ({ connections: [card()] }));
    const onChecked = vi.fn();
    act(() => root.render(createElement(ConnectionNotice, { connection: card(), onChecked, api: a })));
    expect(host.textContent).toContain('Jira: ');
    expect(host.textContent).toContain('signed out');
    expect(host.querySelector('code')!.textContent).toBe('acli jira auth login --web');
    expect(button('Sign in')).toBeTruthy();
    await click(button('Check again')!);
    await flush();
    expect(a.fetchConnections).toHaveBeenCalledWith(true);
    expect(onChecked).toHaveBeenCalledTimes(1);
  });

  it('a git host’s: its own line and a command to copy — no Sign in; an install link opens outside', () => {
    const gh = card({ id: 'github', name: 'GitHub', state: 'failed', detail: 'token invalid', fix: { command: 'gh auth login' } });
    act(() => root.render(createElement(ConnectionNotice, { connection: gh })));
    expect(button('Sign in')).toBeUndefined();
    expect(host.textContent).toContain('token invalid');
    expect(button('Copy')).toBeTruthy();
    const none = card({
      state: 'not-installed',
      detail: 'acli is not installed',
      fix: { link: { label: 'Install acli', href: 'https://example.com/i' } },
    });
    act(() => root.render(createElement(ConnectionNotice, { connection: none })));
    const link = host.querySelector('a')!;
    expect(link.textContent).toBe('Install acli');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer');
  });

  it('what a tool said is shown as text, never as HTML', () => {
    act(() =>
      root.render(createElement(ConnectionNotice, { connection: card({ state: 'failed', detail: '<img src=x onerror=alert(1)>' }) })),
    );
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('<img src=x');
  });
});

describe('Sign in', () => {
  it('starts the login terminal on the click, asks again while open, and closes itself once signed in', async () => {
    let signedIn = false;
    const a = api(() => ({ connections: [signedIn ? up : card()] }));
    const onChecked = vi.fn();
    act(() => root.render(createElement(ConnectionNotice, { connection: card(), onChecked, api: a })));
    expect(a.startConnectionLogin).not.toHaveBeenCalled(); // not before the click
    vi.useFakeTimers();
    await click(button('Sign in')!);
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(a.startConnectionLogin).toHaveBeenCalledWith('jira');
    expect(host.querySelector('[data-terminal]')!.getAttribute('data-terminal')).toBe('connection-login:jira');
    expect(host.querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Sign in to Jira');

    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(a.fetchConnections).toHaveBeenCalledWith(true);
    expect(host.querySelector('[role="dialog"]')).not.toBeNull(); // still signed out: stays

    signedIn = true;
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(a.stopConnectionLogin).toHaveBeenCalledWith('jira');
    expect(onChecked).toHaveBeenCalled();
  });

  it('its command ended and it is still signed out: says so, with the command to run yourself; Done stops it', async () => {
    const a = api(() => ({ connections: [card()] }));
    const onClose = vi.fn();
    act(() => root.render(createElement(ConnectionLoginPanel, { connection: card(), onClose, api: a, recheckMs: 60_000 })));
    await flush();
    await click(host.querySelector('[data-terminal]')!); // the terminal says its command ended
    expect(host.querySelector('[role="status"]')!.textContent).toContain('The sign-in command ended');
    expect(host.querySelector('[role="status"]')!.textContent).toContain('acli jira auth login --web');
    await click(button('Done')!);
    expect(a.stopConnectionLogin).toHaveBeenCalledWith('jira');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('could not be started (an older PTY host): the reason, in the panel', async () => {
    const a = {
      ...api(() => ({ connections: [card()] })),
      startConnectionLogin: vi.fn().mockRejectedValue(new Error('this PTY host is from before sign-in terminals')),
    };
    act(() => root.render(createElement(ConnectionLoginPanel, { connection: card(), onClose: vi.fn(), api: a })));
    await flush();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('from before sign-in terminals');
    expect(host.querySelector('[data-terminal]')).toBeNull();
  });
});

describe('the login panel never leaves its terminal running without a panel', () => {
  const panel = (start: () => Promise<string>, stop: () => Promise<void>, onClose = vi.fn()) =>
    createElement(LoginTerminalPanel, {
      title: 'Sign in to Jira',
      terminal: 'connection-login:jira',
      note: 'n',
      starting: 's',
      start,
      stop,
      onClose,
    });
  const later = () => {
    let resolve!: (id: string) => void;
    const promise = new Promise<string>((r) => (resolve = r));
    return { start: vi.fn(() => promise), resolve };
  };

  it('gone without Done (another page, its card filtered out): its terminal is stopped', async () => {
    const stop = vi.fn(async () => undefined);
    act(() => root.render(panel(async () => 'connection-login:jira', stop)));
    await flush();
    expect(stop).not.toHaveBeenCalled();
    act(() => root.render(createElement('div')));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('closed while it was still starting: stopped once the start answers, not before there is anything to stop', async () => {
    const stop = vi.fn(async () => undefined);
    const pending = later();
    const onClose = vi.fn();
    act(() => root.render(panel(pending.start, stop, onClose)));
    await click(button('Done')!);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    act(() => root.render(createElement('div')));
    pending.resolve('connection-login:jira');
    await flush();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('reopened: the first panel’s late start does not stop the login the second one now shows', async () => {
    const stop = vi.fn(async () => undefined);
    const first = later();
    act(() => root.render(panel(first.start, stop)));
    act(() => root.render(createElement('div'))); // gone while starting
    const second = createRoot(host.appendChild(document.createElement('div')));
    act(() => second.render(panel(async () => 'connection-login:jira', stop)));
    await flush();
    first.resolve('connection-login:jira');
    await flush();
    expect(stop).not.toHaveBeenCalled(); // the terminal is the second panel's now
    act(() => second.unmount());
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('Settings → Connections', () => {
  it('a card each: state, who and where, what it is for, when asked; a down one with its fix; Check all again asks afresh', async () => {
    const tempo = card({
      id: 'tempo',
      name: 'Tempo',
      state: 'set-up',
      account: 'acc-1',
      detail: 'Token kept by Dirigent; checked when you post.',
      fix: undefined,
    });
    const load = vi.fn(async (_fresh?: boolean) => ({
      connections: [up, card({ id: 'github', name: 'GitHub', state: 'failed', detail: 'nope', fix: { command: 'gh auth login' } }), tempo],
    }));
    const shown = vi.fn();
    await act(async () => root.render(createElement(ConnectionsSettings, { load, now: () => NOW, onShown: shown })));
    await flush();
    const cards = [...host.querySelectorAll('[data-connection]')];
    expect(cards.map((c) => c.getAttribute('data-connection'))).toEqual(['jira', 'github', 'tempo']);
    expect(cards[0].textContent).toContain('connected');
    expect(cards[0].textContent).toContain('me@example.com at example.atlassian.net');
    expect(cards[0].textContent).toContain('checked 2 min ago');
    expect(cards[0].querySelector('.wd-connection-notice')).toBeNull();
    expect(cards[1].textContent).toContain('gh auth login');
    expect(cards[2].textContent).toContain('set up');
    expect(cards[2].textContent).toContain('checked when you post');
    expect(shown).toHaveBeenLastCalledWith(3);
    await click(button('Check all again')!);
    await flush();
    expect(load).toHaveBeenLastCalledWith(true);
  });

  it('the filter keeps matching cards; none matching: the section stands aside', async () => {
    const load = async () => ({ connections: [up, card({ id: 'github', name: 'GitHub', state: 'connected', fix: undefined })] });
    await act(async () => root.render(createElement(ConnectionsSettings, { load, filter: 'git' })));
    await flush();
    expect([...host.querySelectorAll('[data-connection]')].map((c) => c.getAttribute('data-connection'))).toEqual(['github']);
    await act(async () => root.render(createElement(ConnectionsSettings, { load, filter: 'idle' })));
    await flush();
    expect(host.querySelector('.wd-connections')).toBeNull();
  });
});

describe('the Issues tab', () => {
  it('no connector could be asked: each one’s reason and fix in place of the old sentence, with the way to Settings', async () => {
    const loadJira = async () => ({
      issues: [],
      available: false,
      error: 'Jira: signed out',
      from: [],
      down: [
        {
          id: 'jira',
          name: 'Jira',
          state: 'signed-out' as const,
          detail: 'signed out',
          fix: { command: 'acli jira auth login --web', login: true as const },
        },
      ],
    });
    await act(async () => root.render(createElement(JiraTab, { sessions: [], onPickIssue: vi.fn(), onOpenSession: vi.fn(), loadJira })));
    await flush();
    expect(host.querySelector('.wd-issues-down')!.textContent).toContain('Jira: signed out');
    expect(button('Sign in')).toBeTruthy();
    expect(button('Check again')).toBeTruthy();
    expect(host.querySelector('a[href="#/settings"]')).not.toBeNull();
    expect(host.textContent).not.toContain('not available or not signed in');
  });
});
