// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { AccountsWire, AccountSwitchWire, AccountWire, UsageWire } from '../../src/core/api-types.js';
import type { SessionSummary } from '../../src/web/src/api/client.js';
import { resetKeyboard, takeKeysConfig } from '../../src/web/src/state/keyboard.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({ createWorktree: vi.fn() }));
vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => undefined }));
vi.mock('../../src/web/src/api/panes.js', () => ({
  fetchProjects: async () => ({ groups: [], singles: [{ name: 'jobly', kind: 'single', path: 'C:/repos/jobly' }] }),
  createWorktree: (req: unknown) => api.createWorktree(req),
  fetchBranchCheck: async (_t: string, b: string) => ({ branch: b, valid: true, exists: false, session: null, free: b }),
  lookupPr: () => Promise.reject(new Error('unused')),
}));

const {
  accountAction,
  accountLabel,
  accountName,
  accountRow,
  canSwitchAccount,
  COPY_NOTE,
  copyNote,
  currentAccount,
  hasMultipleAccounts,
  loggedInAsText,
  loginText,
  moveAllCopies,
  noSwitchText,
  sameLoginNote,
  showsAccountChip,
  switchText,
  whoText,
} = await import('../../src/web/src/state/accounts.js');
const { dashboardDialogOpen } = await import('../../src/web/src/state/modal-open.js');
const { useAccounts } = await import('../../src/web/src/hooks/use-accounts.js');
const { sessionHeaderItems } = await import('../../src/web/src/state/session-header-menu.js');
const { sessionMenuItems } = await import('../../src/web/src/state/session-menu.js');
const { AccountDialog } = await import('../../src/web/src/components/Dashboard/AccountDialog.js');
const { AccountChip } = await import('../../src/web/src/components/Dashboard/SessionBits.js');
const { railDetails } = await import('../../src/web/src/components/Dashboard/SessionRail.js');
const { NewWorktreeModal, moreLabel } = await import('../../src/web/src/components/Sidebar/NewWorktreeModal.js');
const { UsageMeter } = await import('../../src/web/src/components/Dashboard/UsageMeter.js');

const ACCOUNTS: AccountsWire = {
  accounts: [
    { name: 'default', dir: '~/.claude', isDefault: true, loggedIn: true },
    { name: 'work', dir: '~/.claude-work', isDefault: false, loggedIn: true },
    { name: 'spare', dir: '~/.claude-spare', isDefault: false, loggedIn: false },
    { name: 'mac', dir: '~/.claude-mac', isDefault: false, loggedIn: null },
  ],
  default: 'default',
};

const session = (over: Partial<SessionSummary> = {}): SessionSummary =>
  ({
    id: 's1',
    target: 'api',
    branch: 'feat/x',
    isGroup: false,
    paths: ['C:\\wt\\api\\feat-x'],
    createdAt: '',
    lastAccessedAt: '',
    archivedAt: null,
    ...over,
  }) as SessionSummary;
const codex = { id: 'codex', name: 'Codex', can: { read: true, hooks: true, live: true, answer: true } };

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.createWorktree.mockReset().mockResolvedValue({ sessionId: 's1', launchDir: 'x', paths: ['x'] });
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

describe('account helpers', () => {
  it('a live session whose agent can have accounts may switch — with one account too (its dialog offers to add another)', () => {
    expect(canSwitchAccount(session())).toBe(true);
    expect(canSwitchAccount(session({ archivedAt: '2026-10-01' }))).toBe(false);
    expect(canSwitchAccount(session({ agent: codex }))).toBe(false);
    // The capability decides (agentWire's can.accounts), not the agent's name (A1).
    expect(canSwitchAccount(session({ agent: { ...codex, id: 'claude' } }))).toBe(false);
    expect(canSwitchAccount(session({ agent: { ...codex, can: { ...codex.can, accounts: true } } }))).toBe(true);
  });

  it('Claude account…: always opens for a live session with accounts; says why not otherwise', () => {
    expect(hasMultipleAccounts(ACCOUNTS)).toBe(true);
    expect(hasMultipleAccounts({ accounts: [ACCOUNTS.accounts[0]!] })).toBe(false);
    expect(hasMultipleAccounts(null)).toBe(false);
    expect(accountAction(session())).toEqual({ kind: 'open' });
    expect(accountAction(session({ archivedAt: '2026-10-01' }))).toEqual({
      kind: 'toast',
      text: 'Only a live session of an agent with accounts can change its account',
    });
    expect(accountAction(session({ agent: codex })).kind).toBe('toast');
  });

  it('the toast after a switch (T4)', () => {
    expect(switchText('recorded', 'work')).toBe('Its next start uses work');
    // Its turn had stopped on the usage limit: carried on, now or at its next start.
    expect(switchText('switched', 'work', false, true, 'the usage limit')).toBe(
      'Moved to work: its turn had stopped on the usage limit, so it is told to continue',
    );
    expect(switchText('recorded', 'work', false, true, 'the usage limit')).toBe(
      'Its next start uses work, and tells it to continue (its turn had stopped on the usage limit)',
    );
  });

  it('the account dialog counts as an open dialog: the shortcuts stop meanwhile (T4)', () => {
    const none = {
      newOpen: false,
      deleting: null,
      forking: null,
      addingRepo: null,
      switchingAccount: null,
      snoozingUntil: null,
      blocking: null,
    };
    expect(dashboardDialogOpen(none)).toBe(false);
    expect(dashboardDialogOpen({ ...none, switchingAccount: session() })).toBe(true);
    expect(dashboardDialogOpen({ ...none, newOpen: true })).toBe(true);
  });

  it('a session with no account runs on the default one', () => {
    expect(currentAccount(session())).toBe('default');
    expect(currentAccount(session({ account: 'work' }))).toBe('work');
  });

  it('rows: the current and the not-logged-in are not pickable, an unknown login is', () => {
    expect(accountRow(ACCOUNTS.accounts[0], 'default')).toEqual({ disabled: true, hint: 'current' });
    expect(accountRow(ACCOUNTS.accounts[1], 'default')).toEqual({ disabled: false, hint: '' });
    const bad = accountRow(ACCOUNTS.accounts[2], 'default');
    expect(bad.disabled).toBe(true);
    expect(bad.hint).toContain('Accounts page');
    expect(accountRow(ACCOUNTS.accounts[3], 'default').disabled).toBe(false);
  });

  it('what each outcome says', () => {
    expect(switchText('switched', 'work')).toBe('Moved to work');
    expect(switchText('switched', 'work', true)).toBe('Moved to work: its turn was interrupted, tell it to continue');
    // work continues the interrupted turn itself (asked for): the toast says so, not "tell it".
    expect(switchText('switched', 'work', true, true)).toBe('Moved to work: its turn was interrupted, so it is told to continue');
    expect(switchText('recorded', 'work')).toBe('Its next start uses work');
  });

  it('only a non-default account is named', () => {
    expect(accountLabel(undefined)).toBe('');
    expect(accountLabel('default')).toBe('');
    expect(accountLabel('work')).toBe('account work');
  });

  it('with several accounts the default one is named too, each with its organisation when known', () => {
    expect(accountLabel(undefined, true)).toBe('account default');
    expect(accountLabel('default', true)).toBe('account default');
    expect(accountLabel('default', true, { email: 'ana@example.com', organization: 'Acme' })).toBe('account default (Acme)');
    expect(accountLabel('default', true, { email: 'ana@example.com' })).toBe('account default');
    expect(accountLabel('work', false, { organization: 'Acme' })).toBe('account work (Acme)');
    // One account: nothing to tell apart, whatever is known of it.
    expect(accountLabel('default', false, { organization: 'Acme' })).toBe('');
  });

  it('the chip rule: a non-default account, or — with several accounts — the default one', () => {
    expect(showsAccountChip('default', false)).toBe(false);
    expect(showsAccountChip('default', true)).toBe(true);
    expect(showsAccountChip('work', false)).toBe(true);
  });

  it('the login word: an unknown login reads "logged in" once it is known who — and the row rules do not move', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const mac = ACCOUNTS.accounts[3]!;
    const spare = ACCOUNTS.accounts[2]!;
    expect(loginText(mac)).toBe('unknown');
    expect(loginText({ ...mac, identity: who })).toBe('logged in');
    expect(loginText({ ...spare, identity: who })).toBe('not logged in');
    // Inferred, never a check: what can be picked is the same with or without an identity.
    expect(accountRow({ ...mac, identity: who }, 'default')).toEqual(accountRow(mac, 'default'));
    expect(accountRow({ ...spare, identity: who }, 'default')).toEqual(accountRow(spare, 'default'));
    expect(accountRow({ ...spare, identity: who }, 'default').disabled).toBe(true);
  });

  it('a switch between two different logins says Claude Code asks to copy, and Dirigent answers Copy', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const list = [
      { name: 'default', identity: who },
      { name: 'kvika', identity: { email: 'ANA@example.com', organization: 'acme' } },
      { name: 'admin', identity: { email: 'adm@example.com', organization: 'Acme' } },
      { name: 'new' },
    ];
    expect(copyNote('default', 'admin', list)).toBe(COPY_NOTE);
    expect(COPY_NOTE).toMatch(/Claude Code asks whether to copy the conversation.*Dirigent answers "Copy … and continue" for you/);
    // The same login, an unknown one, or nothing picked: nothing said.
    expect(copyNote('default', 'kvika', list)).toBe('');
    expect(copyNote('default', 'new', list)).toBe('');
    expect(copyNote('default', null, list)).toBe('');
    const data = (live: Record<string, number>) =>
      ({
        accounts: list.map((a) => ({ ...a, liveSessions: Array.from({ length: live[a.name] ?? 0 }, (_, i) => `s${i}`) })),
      }) as unknown as AccountsWire;
    expect(moveAllCopies(data({ default: 2 }), 'admin')).toBe(true);
    expect(moveAllCopies(data({ kvika: 2 }), 'default')).toBe(false);
    expect(moveAllCopies(data({ admin: 1 }), 'admin')).toBe(false);
  });

  it('who an account is, and the note for two accounts that are one login', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const list = [
      { name: 'default', identity: who },
      { name: 'kvika', identity: { ...who } },
      { name: 'admin', identity: { email: 'ana@admin.example', organization: 'Admin' } },
      { name: 'new' },
    ];
    expect(whoText(list[0]!)).toBe('ana@example.com · Acme');
    expect(whoText(list[3]!)).toBe('');
    expect(sameLoginNote(list[0]!, list)).toBe('same login as kvika');
    expect(sameLoginNote(list[1]!, list)).toBe('same login as default');
    expect(sameLoginNote(list[2]!, list)).toBe('');
    expect(sameLoginNote(list[3]!, list)).toBe('');
    expect(loggedInAsText(who)).toBe('Logged in as ana@example.com (Acme).');
    expect(loggedInAsText({ email: 'ana@example.com' })).toBe('Logged in as ana@example.com.');
    expect(loggedInAsText({ organization: 'Acme' })).toBe('Logged in to Acme.');
    expect(loggedInAsText(undefined)).toBe('');
  });
});

describe('the menus offer Claude account…', () => {
  const header = (account?: () => void) => ({
    openTerminal: vi.fn(),
    reconnectTerminal: vi.fn(),
    ship: vi.fn(),
    catchUp: vi.fn(),
    copyReply: vi.fn(),
    timeline: vi.fn(),
    sendPrompt: vi.fn(),
    notes: vi.fn(),
    devStart: vi.fn(),
    devStop: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
    ...(account ? { account } : {}),
  });
  const rail = (account?: (s: SessionSummary) => void) => ({
    setArchived: vi.fn(),
    openTerminal: vi.fn(),
    openEditor: vi.fn(),
    copyBranch: vi.fn(),
    remove: vi.fn(),
    snooze: vi.fn(),
    unsnooze: vi.fn(),
    ...(account ? { account } : {}),
  });
  const labels = (items: Array<{ label: string }>) => items.map((i) => i.label);

  it('in the header menu, with its key, when the dashboard gives the action', () => {
    const run = vi.fn();
    takeKeysConfig({ leader: null, labels: 'auto', bind: { 'session.account': ['Alt+Shift+KeyC'] } });
    const items = sessionHeaderItems(session(), null, header(run));
    const item = items.find((i) => i.label === 'Claude account…')!;
    resetKeyboard();
    expect(item.hint).toBe('Alt+Shift+C');
    item.run();
    expect(run).toHaveBeenCalled();
  });

  it('in the rail menu, with its key', () => {
    const run = vi.fn();
    const s = session();
    takeKeysConfig({ leader: null, labels: 'auto', bind: { 'session.account': ['Alt+Shift+KeyC'] } });
    const item = sessionMenuItems(s, rail(run)).find((i) => i.label === 'Claude account…')!;
    resetKeyboard();
    expect(item.hint).toBe('Alt+Shift+C');
    item.run();
    expect(run).toHaveBeenCalledWith(s);
  });

  it('not with one account (the dashboard gives no action)', () => {
    expect(labels(sessionHeaderItems(session(), null, header()))).not.toContain('Claude account…');
    expect(labels(sessionMenuItems(session(), rail()))).not.toContain('Claude account…');
  });

  it('not for another agent’s session, nor an archived one', () => {
    const run = vi.fn();
    for (const s of [session({ agent: codex }), session({ archivedAt: '2026-10-01' })]) {
      expect(labels(sessionHeaderItems(s, null, header(run)))).not.toContain('Claude account…');
      expect(labels(sessionMenuItems(s, rail(run)))).not.toContain('Claude account…');
    }
  });
});

describe('AccountDialog', () => {
  const mount = async (over: Record<string, unknown> = {}, s: SessionSummary = session()) => {
    const props = {
      session: s,
      onSwitched: vi.fn(),
      onClose: vi.fn(),
      load: () => Promise.resolve(ACCOUNTS),
      switchTo: vi.fn().mockResolvedValue({ ok: true, outcome: 'switched' } satisfies AccountSwitchWire),
      ...over,
    };
    act(() => root.render(createElement(AccountDialog, props)));
    await flush();
    return props;
  };
  const radio = (name: string) => container.querySelector<HTMLInputElement>(`input[value="${name}"]`)!;
  const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!;

  it('lists the accounts with folder and login state; the current and the not-logged-in are disabled', async () => {
    await mount({}, session({ account: 'work' }));
    const text = container.textContent!;
    expect(text).toContain('~/.claude-work');
    expect(text).toContain('logged in');
    expect(text).toContain('not logged in');
    expect(text).toContain('unknown');
    // The default account's name says it already: not "default (default)".
    expect(text).not.toContain('(default)');
    expect(text).toContain('current');
    expect(radio('work').disabled).toBe(true); // the session's own
    expect(radio('spare').disabled).toBe(true);
    expect(text).toContain('log in on the Accounts page');
    expect(radio('default').disabled).toBe(false);
    expect(radio('mac').disabled).toBe(false);
    expect(container.textContent).toContain('conversation moves with it and the terminal stays');
    expect(submit().disabled).toBe(true); // nothing picked
    // Nothing is known of who they are: no such line, no note.
    expect(container.querySelector('.wd-account-who')).toBeNull();
    expect(container.querySelector('.wd-account-same')).toBeNull();
  });

  it('says who each account is logged in as, and when two are the same login; an unknown login that is known reads "logged in" and stays pickable', async () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const [def, work, spare, mac] = ACCOUNTS.accounts as [AccountWire, AccountWire, AccountWire, AccountWire];
    const load = () =>
      Promise.resolve({
        ...ACCOUNTS,
        accounts: [
          { ...def, loggedIn: null, identity: who },
          { ...work, identity: { email: 'ana@work.example', organization: 'Work Ltd' } },
          { ...spare, identity: who },
          { ...mac, identity: { ...who } },
        ],
      } satisfies AccountsWire);
    await mount({ load });
    const row = (name: string) => radio(name).closest('label')!;
    expect(row('default').querySelector('.wd-account-who')!.textContent).toBe('ana@example.com · Acme');
    expect(row('work').querySelector('.wd-account-who')!.textContent).toBe('ana@work.example · Work Ltd');
    // The session's own account (default) and the two that share its login name each other.
    expect(row('default').querySelector('.wd-account-same')!.textContent).toBe('same login as spare');
    expect(row('mac').querySelector('.wd-account-same')!.textContent).toBe('same login as default');
    expect(row('work').querySelector('.wd-account-same')).toBeNull();
    // The login word is inferred where it couldn't be checked; a checked "no" stays, and still blocks.
    expect(row('default').querySelector('.wd-account-login')!.textContent).toBe('logged in');
    expect(row('mac').querySelector('.wd-account-login')!.textContent).toBe('logged in');
    expect(row('spare').querySelector('.wd-account-login')!.textContent).toBe('not logged in');
    expect(radio('spare').disabled).toBe(true);
    expect(radio('mac').disabled).toBe(false);
    expect(radio('default').disabled).toBe(true); // current, as before
  });

  it('switching shows progress at once, then reports the outcome', async () => {
    let finish!: (w: AccountSwitchWire) => void;
    const switchTo = vi.fn().mockReturnValue(new Promise<AccountSwitchWire>((r) => (finish = r)));
    const props = await mount({ switchTo });
    await click(radio('work'));
    await click(submit());
    expect(switchTo).toHaveBeenCalledWith('s1', 'work');
    expect(container.querySelector('.wd-spinner')).not.toBeNull();
    expect(submit().disabled).toBe(true);
    await act(async () => finish({ ok: true, outcome: 'switched', interrupted: true }));
    expect(props.onSwitched).toHaveBeenCalledWith('work', { ok: true, outcome: 'switched', interrupted: true });
  });

  it('a refusal stays in the dialog and lets you try again', async () => {
    const switchTo = vi.fn().mockRejectedValue(new Error('it is archived: restore it first'));
    const props = await mount({ switchTo });
    await click(radio('work'));
    await click(submit());
    await flush();
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('it is archived: restore it first');
    expect(props.onSwitched).not.toHaveBeenCalled();
    expect(container.querySelector('.wd-spinner')).toBeNull();
    expect(submit().disabled).toBe(false);
  });

  it('says so when the accounts can’t be listed', async () => {
    await mount({ load: () => Promise.reject(new Error('503 down')) });
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('503 down');
  });
});

describe('the account chip and the rail tooltip', () => {
  it('a non-default account shows in the header strip, styled as the other status-line chips; a click opens the dialog', () => {
    const onOpen = vi.fn();
    act(() => root.render(createElement(AccountChip, { session: session({ account: 'work' }), onOpen })));
    const chip = container.querySelector<HTMLElement>('.wd-account-chip')!;
    expect(chip.classList.contains('wd-stack')).toBe(true); // the stack chip's pill style
    expect(chip.textContent).toBe('account: work');
    container.querySelector<HTMLButtonElement>('.wd-account-chip button.wd-overlap-link')!.click();
    expect(onOpen).toHaveBeenCalled();
  });

  it('is plain text without the action, and absent for the default account', () => {
    act(() => root.render(createElement(AccountChip, { session: session({ account: 'work' }) })));
    expect(container.querySelector('.wd-account-chip')!.textContent).toBe('account: work');
    expect(container.querySelector('.wd-account-chip button')).toBeNull();
    act(() => root.render(createElement(AccountChip, { session: session() })));
    expect(container.querySelector('.wd-account-chip')).toBeNull();
  });

  it('with several accounts the default one shows too, with its organisation; the tooltip says who it is', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const several: AccountsWire = { ...ACCOUNTS, accounts: [{ ...ACCOUNTS.accounts[0]!, identity: who }, ACCOUNTS.accounts[1]!] };
    act(() => root.render(createElement(AccountChip, { session: session(), accounts: several })));
    const chip = container.querySelector<HTMLElement>('.wd-account-chip')!;
    expect(chip.textContent).toBe('account: default · Acme');
    expect(chip.title).toContain('Logged in as ana@example.com (Acme).');
    // An account nothing is known of: its name alone, as before.
    act(() => root.render(createElement(AccountChip, { session: session({ account: 'work' }), accounts: several })));
    expect(container.querySelector<HTMLElement>('.wd-account-chip')!.textContent).toBe('account: work');
    expect(container.querySelector<HTMLElement>('.wd-account-chip')!.title).not.toContain('Logged in');
  });

  it('with one account nothing new shows: no chip for the default account, whoever it is', () => {
    const one: AccountsWire = {
      ...ACCOUNTS,
      accounts: [{ ...ACCOUNTS.accounts[0]!, identity: { email: 'ana@example.com', organization: 'Acme' } }],
    };
    act(() => root.render(createElement(AccountChip, { session: session(), accounts: one })));
    expect(container.querySelector('.wd-account-chip')).toBeNull();
    act(() => root.render(createElement(AccountChip, { session: session(), accounts: null })));
    expect(container.querySelector('.wd-account-chip')).toBeNull();
    expect(railDetails(session(), undefined, undefined, one)).toBe('');
    expect(railDetails(session(), undefined, undefined, null)).toBe('');
  });

  it('a session of an agent without accounts is on none of them: no chip, nothing in the tooltip, however many there are', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const several: AccountsWire = { ...ACCOUNTS, accounts: [{ ...ACCOUNTS.accounts[0]!, identity: who }, ACCOUNTS.accounts[1]!] };
    act(() => root.render(createElement(AccountChip, { session: session({ agent: codex }), accounts: several })));
    expect(container.querySelector('.wd-account-chip')).toBeNull();
    expect(railDetails(session({ agent: codex }), undefined, undefined, several)).toBe('');
  });

  it('the rail tooltip names the default account too once there are several, with its organisation', () => {
    const who = { email: 'ana@example.com', organization: 'Acme' };
    const several: AccountsWire = { ...ACCOUNTS, accounts: [{ ...ACCOUNTS.accounts[0]!, identity: who }, ACCOUNTS.accounts[1]!] };
    expect(railDetails(session(), undefined, undefined, several)).toBe('\naccount default (Acme)');
    expect(railDetails(session({ account: 'work' }), undefined, undefined, several)).toBe('\naccount work');
    expect(railDetails(session({ keepAfterMerge: true }), undefined, undefined, several)).toBe(
      '\nkept after its PR merges · account default (Acme)',
    );
  });

  it('the rail tooltip mentions only a non-default account', () => {
    expect(railDetails(session({ account: 'work' }))).toBe('\naccount work');
    expect(railDetails(session())).toBe('');
    expect(railDetails(session({ keepAfterMerge: true }))).toBe('\nkept after its PR merges');
  });
});

describe('New worktree: the Claude account pick', () => {
  const open = async (accounts: AccountsWire | null) => {
    act(() =>
      root.render(
        createElement(NewWorktreeModal, {
          onCreated: vi.fn(),
          onClose: vi.fn(),
          loadAccounts: () => (accounts ? Promise.resolve(accounts) : Promise.reject(new Error('none'))),
        }),
      ),
    );
    await flush();
  };
  const select = () => container.querySelector<HTMLSelectElement>('select')!;
  const setValue = (el: HTMLSelectElement, v: string) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const create = () =>
    act(async () => void container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  const moreOpen = () => click([...container.querySelectorAll('button')].find((b) => b.textContent!.includes('More options'))!);

  it('moreLabel mentions a non-default pick', () => {
    expect(moreLabel('', '', 'work')).toBe('More options: account work');
    expect(moreLabel('Speed', 'dev', 'work')).toBe('More options: name “Speed” · base dev · account work');
    expect(moreLabel('', '')).toBe('More options: name, base branch');
  });

  it('with one account there is no select, and none is sent', async () => {
    await open({ accounts: [ACCOUNTS.accounts[0]], default: 'default' });
    await moreOpen();
    expect(container.querySelector('select')).toBeNull();
    await create();
    expect(api.createWorktree.mock.calls[0][0].account).toBeUndefined();
  });

  it('with several, the default is preselected; another pick is sent and named in the folded label', async () => {
    await open(ACCOUNTS);
    await moreOpen();
    expect(select().value).toBe('default');
    expect(select().textContent).not.toContain('(default)');
    expect([...select().options].map((o) => o.textContent)).toContain('default');
    expect([...select().options].find((o) => o.value === 'spare')!.disabled).toBe(true); // not logged in
    await act(async () => setValue(select(), 'work'));
    await moreOpen(); // folds
    expect(container.textContent).toContain('More options: account work');
    await create();
    expect(api.createWorktree.mock.calls[0][0].account).toBe('work');
  });

  it('leaving the default sends none (the server uses the configured default)', async () => {
    await open(ACCOUNTS);
    await create();
    expect(api.createWorktree.mock.calls[0][0].account).toBeUndefined();
  });
});

describe('UsageMeter names accounts', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const win = [{ id: 'five_hour', label: '5-hour limit', usedPercent: 42, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }];
  const zero = { input: 0, cached: 0, output: 0 };
  const wire = (accounts: UsageWire['agents'][number]['accounts']): UsageWire => ({
    agents: [{ agent: 'claude', name: 'Claude Code', accounts }],
    tokens: { today: zero, week: zero, byModel: [], topSessions: [] },
    at: ago(0),
  });
  const panelText = async (w: UsageWire) => {
    act(() => root.render(createElement(UsageMeter, { onOpenSession: vi.fn(), load: () => Promise.resolve(w) })));
    await flush();
    await click(container.querySelector('button.wd-usage-meter')!);
    return container.querySelector('.wd-usage-panel')!.textContent!;
  };

  it('with several: each by name, the default marked, one with no reading says so', async () => {
    const text = await panelText(
      wire([
        { account: 'default', isDefault: true, at: ago(60_000), windows: win },
        { account: 'work', at: ago(60_000), windows: win },
        { account: 'spare', at: ago(0), windows: [] },
      ]),
    );
    expect(text).toContain('account default');
    expect(text).not.toContain('(default)');
    expect(text).toContain('account work');
    expect(text).toContain('account spare');
    expect(text).toContain('no reading yet');
  });

  it('with one account, today’s look: no account line', async () => {
    const text = await panelText(wire([{ account: 'default', isDefault: true, at: ago(60_000), windows: win }]));
    expect(text).not.toContain('account default');
    expect(text).toContain('5-hour limit');
  });
});

describe('review fixes: names, a failed load', () => {
  it('accountName marks the default only when its name does not say so already', () => {
    expect(accountName({ name: 'default', isDefault: true })).toBe('default');
    expect(accountName({ name: 'work', isDefault: true })).toBe('work (default)');
    expect(accountName({ name: 'work', isDefault: false })).toBe('work');
  });

  it('the usage panel marks a configured default account', async () => {
    act(() =>
      root.render(
        createElement(UsageMeter, {
          onOpenSession: vi.fn(),
          load: () =>
            Promise.resolve({
              agents: [
                {
                  agent: 'claude',
                  name: 'Claude Code',
                  accounts: [
                    { account: 'default', at: new Date().toISOString(), windows: [] },
                    { account: 'work', isDefault: true, at: new Date().toISOString(), windows: [] },
                  ],
                },
              ],
              tokens: { today: { input: 0, cached: 0, output: 0 }, week: { input: 0, cached: 0, output: 0 }, byModel: [], topSessions: [] },
              at: new Date().toISOString(),
            } as UsageWire),
        }),
      ),
    );
    await flush();
    await click(container.querySelector('button.wd-usage-meter')!);
    expect(container.querySelector('.wd-usage-panel')!.textContent).toContain('account work (default)');
  });

  it('the dialog says a switch is done at once, even mid-turn', async () => {
    act(() =>
      root.render(
        createElement(AccountDialog, {
          session: session(),
          onSwitched: vi.fn(),
          onClose: vi.fn(),
          load: () => Promise.resolve(ACCOUNTS),
        }),
      ),
    );
    await flush();
    expect(container.textContent).toContain('right away, even mid-turn');
    expect(container.textContent).not.toContain('Cancel the switch');
  });

  it('useAccounts says why a read failed (kept until one succeeds); ⇧C says so instead of "only one account"', async () => {
    let fail = true;
    const load = () => (fail ? Promise.reject(new Error('502 Bad Gateway')) : Promise.resolve(ACCOUNTS));
    let seen: ReturnType<typeof useAccounts> | null = null;
    const Probe = () => {
      seen = useAccounts(load);
      return null;
    };
    act(() => root.render(createElement(Probe)));
    await flush();
    expect(seen).toMatchObject({ data: null, error: '502 Bad Gateway' });
    expect(noSwitchText(seen!.error)).toBe("Couldn't load the Claude accounts: 502 Bad Gateway");
    expect(noSwitchText(null)).toContain('Only one Claude account');
    fail = false;
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await flush();
    expect(seen).toMatchObject({ data: ACCOUNTS, error: null });
  });
});
