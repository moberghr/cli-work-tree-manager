// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AccountsWire } from '../../src/core/api-types.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => undefined }));

const { accountPageRows, addAccountProblem, defaultAccountFolder, removeRefusal, sessionsText } =
  await import('../../src/web/src/state/accounts.js');
const { AccountChangeError } = await import('../../src/web/src/api/client.js');
const { AccountsTab } = await import('../../src/web/src/components/Dashboard/tabs/AccountsTab.js');
const { AccountDialog } = await import('../../src/web/src/components/Dashboard/AccountDialog.js');
const { AccountLoginPanel } = await import('../../src/web/src/components/Dashboard/AccountLoginPanel.js');
const { parseHash, toHash } = await import('../../src/web/src/state/dashboard-route.js');
const { shortcutGroups } = await import('../../src/web/src/state/shortcuts.js');

/** The dashboard's Accounts page (#/accounts): its rows, the Add form's rule, a refused removal, the login terminal. */

const NOW = Date.parse('2026-11-04T12:00:00Z');
const WIRE: AccountsWire = {
  accounts: [
    {
      name: 'default',
      dir: '~/.claude',
      isDefault: true,
      loggedIn: true,
      liveSessions: ['api · feat/x'],
      archivedSessions: [],
      usage: {
        account: 'default',
        at: new Date(NOW - 3 * 60_000).toISOString(),
        windows: [{ id: 'five_hour', label: '5-hour limit', usedPercent: 42, resetsAt: null }],
      },
    },
    {
      name: 'work',
      dir: '~/.claude-work',
      isDefault: false,
      loggedIn: true,
      liveSessions: [],
      archivedSessions: ['web · old'],
      usage: null,
    },
    { name: 'spare', dir: '~/.claude-spare', isDefault: false, loggedIn: false, liveSessions: ['api · feat/y'], archivedSessions: [] },
  ],
  default: 'default',
  canManage: true,
};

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
});
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const click = (el: Element) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const button = (text: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === text);
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('the page rows (pure)', () => {
  it('login, usage, who is on it, and what each may do: the default is never removed, nor one live sessions run on', () => {
    const rows = accountPageRows(WIRE, NOW);
    expect(rows.map((r) => [r.name, r.login, r.canMakeDefault, r.canRemove])).toEqual([
      ['default', 'logged in', false, false], // the default first, then by name
      ['spare', 'not logged in', true, false],
      ['work', 'logged in', true, true],
    ]);
    const [, spare, work] = rows;
    expect(rows[0].usage).toBe('5-hour limit 42% · read 3 min ago');
    expect(work.usage).toBe('no usage reading yet');
    expect(spare.usage).toBe(''); // an older server says nothing of it
    expect(spare.needsLogin).toBe(true);
    expect([spare.loginState, work.loginState]).toEqual(['bad', 'ok']);
    expect(spare.removeWhy).toBe('1 live session run on it');
    expect(work.sessions).toBe('1 archived session');
    expect([work.live, work.archived]).toEqual([0, 1]);
    expect(work.sessionNames).toEqual(['web · old (archived)']);
    expect(sessionsText({ liveSessions: [], archivedSessions: [] })).toBe('no sessions');
    // A login that can't be checked (macOS): "logged in" once it is known who, "login unknown" otherwise; a checked
    // "no" stays "no" and still needs a login, whatever its file says.
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const mac = accountPageRows(
      {
        ...WIRE,
        accounts: [
          { ...WIRE.accounts[0]!, loggedIn: null, identity: who },
          { ...WIRE.accounts[1]!, loggedIn: null },
          { ...WIRE.accounts[2]!, identity: who },
        ],
      },
      NOW,
    );
    // The default first, then by name. The pill's colour follows the check alone: an inferred "logged in" stays neutral.
    expect(mac.map((r) => [r.name, r.login, r.needsLogin, r.loginState])).toEqual([
      [WIRE.accounts[0]!.name, 'logged in', false, 'unknown'],
      [WIRE.accounts[2]!.name, 'not logged in', true, 'bad'],
      [WIRE.accounts[1]!.name, 'login unknown', false, 'unknown'],
    ]);
    expect(sessionsText({})).toBe('');
  });

  it("the Add form's name by the server's rule; the folder it gets when none is given", () => {
    expect(addAccountProblem('', WIRE)).toBeNull();
    expect(addAccountProblem('work', WIRE)).toBe('there is already an account “work”');
    expect(addAccountProblem('Team', WIRE)).toContain('not a valid account name');
    expect(addAccountProblem('default', WIRE)).toContain("can't be reused");
    expect(addAccountProblem('team', WIRE)).toBeNull();
    expect(defaultAccountFolder('team')).toBe('~/.claude-team');
    expect(defaultAccountFolder(' ')).toBe('~/.claude-<name>');
  });

  it('a refused removal: archived sessions can be forced past, live ones never', () => {
    expect(removeRefusal(new AccountChangeError('1 archived session on work', ['web · old'], 'archived'))).toEqual({
      text: '1 archived session on work: web · old. Remove it anyway? Their Restore then starts on the default account.',
      canForce: true,
    });
    expect(removeRefusal(new AccountChangeError('1 live session on spare', ['api · feat/y'], 'live'))).toEqual({
      text: '1 live session on spare: api · feat/y.',
      canForce: false,
    });
  });

  it('#/accounts is a page, and `g a` opens it', () => {
    expect(parseHash('#/accounts')).toMatchObject({ tab: 'accounts', sessionId: null });
    expect(toHash({ tab: 'accounts', sessionId: null, sessionSubTab: 'term' })).toBe('#/accounts');
    expect(
      shortcutGroups()
        .flatMap((g) => g.rows)
        .some((k) => k.keys === 'g a'),
    ).toBe(true);
  });
});

describe('AccountsTab', () => {
  const LoginStandIn = vi.fn(({ name, onClose }: { name: string; onClose: () => void }) =>
    createElement('div', { role: 'dialog', 'data-login': name }, createElement('button', { onClick: onClose }, 'Done')),
  );
  function mount(o: { wire?: AccountsWire; startAdding?: boolean; remove?: (name: string, force?: boolean) => Promise<unknown> } = {}) {
    const api = {
      load: vi.fn(async () => o.wire ?? WIRE),
      add: vi.fn(async (name: string) => ({ dir: `~/.claude-${name}` })),
      makeDefault: vi.fn(async () => ({ ok: true })),
      moveAll: vi.fn(async () => ({ summary: '' })),
      setupPlan: vi.fn(async () => ({ from: 'default', to: 'work', summary: '', items: [] })),
      copySetup: vi.fn(async () => ({ from: 'default', to: 'work', summary: '', items: [] })),
      restartAll: vi.fn(async () => ({ text: '' })),
      remove: o.remove ?? vi.fn(async () => ({ ok: true })),
    };
    act(() =>
      root.render(createElement(AccountsTab, { api, startAdding: o.startAdding, LoginPanel: LoginStandIn as never, now: () => NOW })),
    );
    return api;
  }

  const rowOf = (name: string) =>
    [...container.querySelectorAll('.wd-accounts-row')].find((li) => li.querySelector('.wd-account-name')?.textContent === name)!;
  const inRow = (name: string, text: string) => [...rowOf(name).querySelectorAll('button')].find((b) => b.textContent === text);
  const openMenu = async (name: string) => {
    await click(rowOf(name).querySelector('.wd-accounts-more')!);
    return [...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
  };
  const menuItem = (text: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((i) => i.textContent === text)!;

  it('one card per account, the default first then by name: a Default badge, a login pill, the counts, the usage, the folder', async () => {
    mount({ wire: { ...WIRE, accounts: [WIRE.accounts[1]!, WIRE.accounts[2]!, WIRE.accounts[0]!] } });
    await flush();
    expect([...container.querySelectorAll('.wd-accounts-row .wd-account-name')].map((n) => n.textContent)).toEqual([
      'default',
      'spare',
      'work',
    ]);
    expect(rowOf('default').querySelector('.wd-accounts-default-badge')?.textContent).toBe('Default');
    expect(container.querySelectorAll('.wd-accounts-default-badge')).toHaveLength(1);
    expect(rowOf('spare').querySelector('.wd-accounts-login')!.className).toContain('wd-badge-danger');
    expect(rowOf('spare').querySelector('.wd-accounts-login')!.textContent).toBe('not logged in');
    expect(rowOf('work').querySelector('.wd-accounts-login')!.className).toContain('wd-badge-ok');
    expect(rowOf('default').querySelector('.wd-accounts-live')!.textContent).toBe('1');
    expect(rowOf('work').querySelector('.wd-accounts-count')!.textContent).toBe('0 live · 1 archived');
    expect(rowOf('default').textContent).toContain('5-hour limit 42%');
    expect(rowOf('work').querySelector('.wd-account-dir')!.textContent).toBe('~/.claude-work');
  });

  it('a click on the counts lists the sessions on it', async () => {
    mount();
    await flush();
    const count = rowOf('work').querySelector<HTMLButtonElement>('.wd-accounts-count')!;
    expect(rowOf('work').querySelector('.wd-accounts-session-list')).toBeNull();
    await click(count);
    expect(rowOf('work').querySelector('.wd-accounts-session-list')!.textContent).toBe('web · old (archived)');
    expect(count.getAttribute('aria-expanded')).toBe('true');
    await click(count);
    expect(rowOf('work').querySelector('.wd-accounts-session-list')).toBeNull();
  });

  it('one main action per row for its state; Move all sessions here beside it; the rest in ⋯, Remove last', async () => {
    mount();
    await flush();
    // the default, logged in: nothing to do but what ⋯ has; work is the one Move all is offered on (live sessions elsewhere)
    expect(inRow('default', 'Make default')).toBeUndefined();
    expect(inRow('default', 'Log in')).toBeUndefined();
    expect(inRow('work', 'Make default')).toBeDefined();
    expect(inRow('work', 'Log in again')).toBeUndefined();
    expect(inRow('work', 'Move all sessions here')).toBeDefined();
    expect(inRow('spare', 'Log in')!.className).toContain('wd-btn-primary');
    expect(inRow('spare', 'Make default')).toBeUndefined();
    expect(inRow('spare', 'Move all sessions here')).toBeUndefined(); // not logged in
    expect(await openMenu('default')).toEqual(['Log in again', 'Copy setup from work…', 'Copy setup from spare…']); // never Remove
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(await openMenu('work')).toEqual(['Log in again', 'Copy setup from default…', 'Copy setup from spare…', 'Remove']);
    expect(menuItem('Remove').className).toContain('wd-row-menu-item-danger');
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(await openMenu('spare')).toEqual(['Make default', 'Copy setup from default…', 'Copy setup from work…', 'Remove']);
  });

  it('Remove on one live sessions run on says why and asks the server nothing', async () => {
    const api = mount();
    await flush();
    await openMenu('spare');
    await click(menuItem('Remove'));
    expect(rowOf('spare').querySelector('[role="alert"]')!.textContent).toBe("Can't remove it: 1 live session run on it.");
    expect(api.remove).not.toHaveBeenCalled();
  });

  it('Add: checks the name as you type, records it, then opens its login terminal; closing it reads the accounts again', async () => {
    const api = mount({ startAdding: true });
    await flush();
    const name = container.querySelector<HTMLInputElement>('input[aria-label="Account name"]')!;
    const submit = () => button('Add and log in')!;
    await type(name, 'work');
    expect(container.textContent).toContain('already an account');
    expect(submit().disabled).toBe(true);
    await type(name, 'team');
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Account folder (optional)"]')!.placeholder).toBe('~/.claude-team');
    await click(submit());
    await flush();
    expect(api.add).toHaveBeenCalledWith('team', undefined);
    expect(container.querySelector('[data-login="team"]')).not.toBeNull();
    const loads = api.load.mock.calls.length;
    await click(button('Done')!);
    await flush();
    expect(container.querySelector('[data-login]')).toBeNull();
    expect(api.load.mock.calls.length).toBeGreaterThan(loads);
  });

  it('Remove refused for archived sessions asks first, then forces it; Make default goes through', async () => {
    const remove = vi
      .fn<(name: string, force?: boolean) => Promise<unknown>>()
      .mockRejectedValueOnce(new AccountChangeError('1 archived session on work', ['web · old'], 'archived'))
      .mockResolvedValueOnce({ ok: true });
    const api = mount({ remove });
    await flush();
    await openMenu('work');
    await click(menuItem('Remove'));
    await flush();
    expect(container.querySelector('[role="alertdialog"]')!.textContent).toContain('Remove it anyway?');
    await click(button('Remove anyway')!);
    await flush();
    expect(remove).toHaveBeenLastCalledWith('work', true);
    await click(button('Make default')!);
    await flush();
    expect(api.makeDefault).toHaveBeenCalledWith('work');
  });

  it('a server that only looks (the dev server) shows them with no buttons, and says why', async () => {
    mount({ wire: { ...WIRE, canManage: false, manageNote: 'the dev server changes no account' } });
    await flush();
    expect(button('Add account…')).toBeUndefined();
    expect(button('Log in')).toBeUndefined();
    expect(container.querySelector('.wd-accounts-more')).toBeNull();
    expect(container.textContent).toContain('the dev server changes no account');
  });
});

describe('AccountLoginPanel', () => {
  it('starts the login terminal, shows why it could not, and stops it on Done (not on Esc)', async () => {
    const start = vi.fn().mockRejectedValue(new Error('the PTY host is from before Claude accounts'));
    const stop = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    act(() => root.render(createElement(AccountLoginPanel, { name: 'work', onClose, start, stop })));
    await flush();
    expect(start).toHaveBeenCalledWith('work');
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('from before Claude accounts');
    await act(
      async () =>
        void container.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(onClose).not.toHaveBeenCalled();
    await click(button('Done')!);
    expect(stop).toHaveBeenCalledWith('work');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Claude account… with one account', () => {
  it('says so and offers to add another, which goes to the Accounts page', async () => {
    const onAddAccount = vi.fn();
    const session = { id: 's1', target: 'api', branch: 'feat/x', archivedAt: null } as unknown as SessionSummary;
    act(() =>
      root.render(
        createElement(AccountDialog, {
          session,
          onSwitched: vi.fn(),
          onClose: vi.fn(),
          onAddAccount,
          load: () => Promise.resolve({ accounts: [WIRE.accounts[0]!], default: 'default' }),
        }),
      ),
    );
    await flush();
    expect(container.textContent).toContain('Only one Claude account is set up');
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    await click(button('Add another account…')!);
    expect(onAddAccount).toHaveBeenCalled();
  });
});

describe('Move all sessions here', () => {
  it('is offered with the count of live sessions on the other accounts; never on one that isn’t logged in, or with none elsewhere', async () => {
    const { sessionsElsewhere } = await import('../../src/web/src/state/accounts.js');
    const account = (name: string, liveSessions: number, loggedIn: boolean | null = true) => ({
      name,
      dir: '/' + name,
      isDefault: name === 'default',
      loggedIn,
      liveSessions: Array.from({ length: liveSessions }, (_, i) => `s${i}`),
      archivedSessions: [],
      usage: null,
    });
    const data = { accounts: [account('default', 8), account('admin', 0), account('out', 1, false)], default: 'default', canManage: true };
    expect(sessionsElsewhere(data as never, 'admin')).toBe(9);
    expect(sessionsElsewhere(data as never, 'default')).toBe(1);
    expect(sessionsElsewhere(data as never, 'out')).toBe(0);
    expect(sessionsElsewhere(data as never, 'ghost')).toBe(0);
    expect(sessionsElsewhere({ ...data, accounts: [account('default', 3)] } as never, 'default')).toBe(0);
  });
});

describe('Copy setup from…', () => {
  it('is offered on every account, from each of the others; a line says what each thing does or how it went', async () => {
    const { setupSources, setupItemLine } = await import('../../src/web/src/state/accounts.js');
    const data = { accounts: [{ name: 'default' }, { name: 'admin' }, { name: 'third' }], default: 'admin', canManage: true } as never;
    // Any other account, whichever is the default (found for real: only the default could be copied from).
    expect(setupSources(data, 'admin')).toEqual(['default', 'third']);
    expect(setupSources(data, 'default')).toEqual(['admin', 'third']);
    expect(setupSources(data, 'ghost')).toEqual([]);
    expect(setupSources({ accounts: [{ name: 'default' }], default: 'default' } as never, 'default')).toEqual([]);
    expect(setupItemLine({ kind: 'mcp', name: 'atlassian', does: 'adds', note: 'needs its own sign-in' })).toBe(
      'adds mcp atlassian — needs its own sign-in',
    );
    expect(setupItemLine({ kind: 'file', name: 'CLAUDE.md', does: 'replaces', ok: true })).toBe('✓ replaces file CLAUDE.md');
    expect(setupItemLine({ kind: 'plugin', name: 'x@y', does: 'adds', ok: false, error: 'not found' })).toBe(
      '✗ adds plugin x@y: not found',
    );
  });
});

describe('Restart all Claudes (asked for: a plugin turned off, or any change to Claude’s setup, should reach every session)', () => {
  it('says how many restarted, how many wait for their turn, and the first that couldn’t; all failing is an error', async () => {
    const { restartAllNote } = await import('../../src/web/src/state/agent-restart-view.js');
    expect(restartAllNote({ now: ['a', 'b'], later: ['c'], failed: [] })).toEqual({
      text: '2 sessions restarted · 1 restarts when its turn ends.',
    });
    expect(restartAllNote({ now: ['a'], later: [], failed: [{ id: 'b', error: 'no host' }] }).text).toBe(
      "1 session restarted · 1 couldn't: no host.",
    );
    expect(restartAllNote({ now: [], later: [], failed: [{ id: 'b', error: 'no host' }] })).toEqual({
      text: "1 couldn't: no host.",
      error: true,
    });
    expect(restartAllNote({ now: [], later: [], failed: [] }).text).toBe('Nothing to restart.');
  });
});
