import { useEffect, useMemo, useState } from 'react';
import type { AccountSetupWire, AccountsWire } from '../../../../../core/api-types.js';
import {
  AccountChangeError,
  addAccount,
  copyAccountSetup,
  fetchAccountSetupPlan,
  makeDefaultAccount,
  moveAllSessionsToAccount,
  removeAccount,
} from '../../../api/client.js';
import { restartAgents } from '../../../api/panes.js';
import { restartAllNote } from '../../../state/agent-restart-view.js';
import { useAccounts } from '../../../hooks/use-accounts.js';
import {
  type AccountPageRow,
  accountPageRows,
  addAccountProblem,
  DEFAULT_ACCOUNT,
  defaultAccountFolder,
  removeRefusal,
  sessionsElsewhere,
  moveAllCopies,
  COPY_NOTE,
  setupItemLine,
  setupSources,
} from '../../../state/accounts.js';
import { AccountLoginPanel } from '../AccountLoginPanel.js';
import { Badge, type BadgeTone, Button, Input, Menu, type MenuItem, PageHeader } from '../../../ui/index.js';

const LOGIN_TONE: Record<AccountPageRow['loginState'], BadgeTone> = { ok: 'ok', bad: 'danger', unknown: 'neutral' };

/** "3 live · 1 archived": the live count first and strongest. */
function SessionCounts({ live, archived }: { live: number; archived: number }) {
  return (
    <>
      <strong className="wd-accounts-live">{live}</strong> live
      {archived > 0 && <span className="wd-accounts-archived"> · {archived} archived</span>}
    </>
  );
}

/** The calls the page makes (tests swap them). */
export interface AccountsApi {
  load?: () => Promise<AccountsWire>;
  add: (name: string, folder?: string) => Promise<{ dir: string }>;
  makeDefault: (name: string) => Promise<unknown>;
  remove: (name: string, force?: boolean) => Promise<unknown>;
  /** Move every session on another account to this one; resolves with what happened, in a line. */
  moveAll: (name: string) => Promise<{ summary: string }>;
  /** What copying `from`'s setup to `to` would do, and doing it. */
  setupPlan: (to: string, from: string) => Promise<AccountSetupWire>;
  copySetup: (to: string, from: string) => Promise<AccountSetupWire>;
  /** Restart every session's agent on its own conversation; resolves with what happened, in a line. */
  restartAll: () => Promise<{ text: string; error?: boolean }>;
}

const httpAccounts: AccountsApi = {
  add: addAccount,
  makeDefault: makeDefaultAccount,
  remove: removeAccount,
  moveAll: moveAllSessionsToAccount,
  setupPlan: fetchAccountSetupPlan,
  copySetup: copyAccountSetup,
  restartAll: () => restartAgents({ all: true }).then(restartAllNote),
};

interface Props {
  api?: AccountsApi;
  /** Open with the Add form showing (Claude account…'s "Add another account…", New worktree's link). */
  startAdding?: boolean;
  /** The Add form was shown for that ask (so a later visit doesn't open it again). */
  onAddingShown?: () => void;
  /** The login terminal; a test passes a stand-in. */
  LoginPanel?: typeof AccountLoginPanel;
  /** "now" for the usage line's ages. */
  now?: () => number;
}

/** A removal waiting for "Remove anyway" (archived sessions on it). */
interface Pending {
  name: string;
  text: string;
}

/**
 * Claude accounts (`#/accounts`): every login work knows — its folder, whether it is logged in,
 * its last usage reading, which one new sessions use, who runs on it — and Add account…, Log in,
 * Make default and Remove, with the same core as `dirigent account` (account-admin.ts). Logging in
 * happens in a terminal on this page (AccountLoginPanel), not in yours.
 */
export function AccountsTab({ api = httpAccounts, startAdding, onAddingShown, LoginPanel = AccountLoginPanel, now = Date.now }: Props) {
  const { data, error, reload } = useAccounts(api.load);
  const [adding, setAdding] = useState(!!startAdding);
  const [name, setName] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [loggingIn, setLoggingIn] = useState<string | null>(null);
  /** What the last "Restart all Claudes" did. */
  const [restarted, setRestarted] = useState<{ text: string; error?: boolean } | null>(null);
  /** A setup copy shown before it is done (its plan), then with how each thing went. */
  const [setup, setSetup] = useState<(AccountSetupWire & { done?: boolean }) | null>(null);
  /** What the last "Move all sessions here" did, by account. */
  const [movedNote, setMovedNote] = useState<Record<string, string>>({});
  /** The ⋯ menu open, and on which account's row. */
  const [menu, setMenu] = useState<{ name: string; x: number; y: number } | null>(null);
  /** The rows whose sessions are listed (a click on their count). */
  const [showSessions, setShowSessions] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!startAdding) return;
    setAdding(true);
    onAddingShown?.();
  }, [startAdding, onAddingShown]);

  const rows = useMemo(() => (data ? accountPageRows(data, now()) : []), [data, now]);
  const menuRow = menu ? rows.find((r) => r.name === menu.name) : undefined;
  const problem = addAccountProblem(name, data);
  const canManage = data?.canManage !== false;

  const act = (key: string, fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(key);
    setRowError(({ [key]: _, ...rest }) => rest);
    fn()
      .then(
        () => {
          after?.();
          reload();
        },
        (e: Error) => {
          if (key.startsWith('remove:') && e instanceof AccountChangeError && e.sessions.length) {
            const r = removeRefusal(e);
            if (r.canForce) return setPending({ name: key.slice('remove:'.length), text: r.text });
            return setRowError((m) => ({ ...m, [key]: r.text }));
          }
          setRowError((m) => ({ ...m, [key]: e.message }));
        },
      )
      .finally(() => setBusy(null));
  };

  const submitAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || problem || busy) return;
    act(
      'add',
      () => api.add(n, folder.trim() || undefined),
      () => {
        setAdding(false);
        setName('');
        setFolder('');
        // Straight into its login: an account nobody logged in to is of no use yet.
        setLoggingIn(n);
      },
    );
  };

  /** A row's ⋯: what isn't its one main action — log in again, make default (when logging in comes first), copy setup, and Remove last. */
  const menuItems = (r: AccountPageRow): MenuItem[] => {
    const items: MenuItem[] = [];
    if (!r.needsLogin) items.push({ label: 'Log in again', run: () => setLoggingIn(r.name) });
    if (r.needsLogin && r.canMakeDefault)
      items.push({ label: 'Make default', run: () => act(`default:${r.name}`, () => api.makeDefault(r.name)) });
    for (const from of data ? setupSources(data, r.name) : [])
      items.push({ label: `Copy setup from ${from}…`, run: () => act(`plan:${r.name}`, () => api.setupPlan(r.name, from).then(setSetup)) });
    if (r.name !== DEFAULT_ACCOUNT)
      items.push({
        label: 'Remove',
        danger: true,
        separated: items.length > 0,
        run: () =>
          r.canRemove
            ? act(`remove:${r.name}`, () => api.remove(r.name))
            : setRowError((m) => ({ ...m, [`remove:${r.name}`]: `Can't remove it: ${r.removeWhy}.` })),
      });
    return items;
  };

  if (error && !data) return <div className="wd-tab-empty wd-tab-error">Couldn&apos;t load the Claude accounts: {error}</div>;
  if (!data) return <div className="wd-tab-empty">Loading…</div>;

  return (
    <div className="wd-dash-tab-pane wd-tab-accounts">
      <PageHeader title="Claude accounts" meta={rows.length}>
        <Button
          onClick={() => act('restart-all', () => api.restartAll().then(setRestarted))}
          disabled={busy !== null}
          title="Restarts every session's Claude on its own conversation, so each reads its settings, plugins and MCP servers again: an idle one at once, a working one when its turn ends. Use it after you turn a plugin on or off, or change Claude's setup."
        >
          {busy === 'restart-all' ? 'Restarting…' : 'Restart all Claudes'}
        </Button>
        {canManage && !adding && (
          <Button variant="primary" onClick={() => setAdding(true)}>
            Add account…
          </Button>
        )}
      </PageHeader>

      {(restarted ?? (rowError['restart-all'] ? { text: rowError['restart-all'], error: true } : null)) && (
        <p className={'wd-start-note' + ((restarted?.error ?? !!rowError['restart-all']) ? ' wd-accounts-error' : '')} role="status">
          {restarted?.text ?? rowError['restart-all']}
        </p>
      )}
      <p className="wd-accounts-intro">
        Each account is a Claude Code login with its own folder, limits and conversations. When one runs out, move a session to another with
        Claude account… (<kbd>⇧C</kbd>) — its conversation goes with it.
        {!canManage && data.manageNote ? ` Here they can only be looked at: ${data.manageNote}.` : ''}
      </p>

      {adding && (
        <form className="wd-accounts-add" onSubmit={submitAdd} aria-label="Add an account">
          <label>
            <span>Name</span>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="work"
              aria-label="Account name"
              aria-invalid={!!problem}
            />
          </label>
          <label>
            <span>Folder</span>
            <Input
              value={folder}
              onChange={(e) => setFolder(e.target.value)}
              placeholder={defaultAccountFolder(name)}
              aria-label="Account folder (optional)"
            />
          </label>
          <Button type="submit" variant="primary" disabled={!name.trim() || !!problem || busy === 'add'}>
            {busy === 'add' ? 'Adding…' : 'Add and log in'}
          </Button>
          <Button onClick={() => setAdding(false)} disabled={busy === 'add'}>
            Cancel
          </Button>
          {(problem || rowError.add) && (
            <span className="wd-accounts-error" role="alert">
              {problem ?? rowError.add}
            </span>
          )}
        </form>
      )}

      {setup && (
        <div className="wd-accounts-setup" role="dialog" aria-label="Copy setup">
          <p>
            <strong>{setup.summary}</strong>
          </p>
          {setup.items.length > 0 && (
            <ul>
              {setup.items.map((i) => (
                <li key={`${i.kind}:${i.name}`} className={i.ok === false ? 'wd-accounts-error' : undefined}>
                  {setupItemLine(i)}
                </li>
              ))}
            </ul>
          )}
          {!setup.done && setup.items.length > 0 && (
            <p className="wd-start-note">
              Logins and tokens are never copied, nor conversations. Nothing on {setup.to} is deleted. Plugins are installed from their
              marketplaces, which can take a minute.
            </p>
          )}
          {!setup.done && setup.items.length > 0 && (
            <Button
              variant="primary"
              disabled={busy !== null}
              onClick={() =>
                act(`setup:${setup.to}`, () => api.copySetup(setup.to, setup.from).then((r) => setSetup({ ...r, done: true })))
              }
            >
              {busy === `setup:${setup.to}` ? 'Copying…' : `Copy to ${setup.to}`}
            </Button>
          )}
          <Button onClick={() => setSetup(null)} disabled={busy === `setup:${setup.to}`}>
            {setup.done || setup.items.length === 0 ? 'Close' : 'Cancel'}
          </Button>
          {rowError[`setup:${setup.to}`] && (
            <span className="wd-accounts-error" role="alert">
              {rowError[`setup:${setup.to}`]}
            </span>
          )}
        </div>
      )}

      {pending && (
        <div className="wd-repos-confirm wd-accounts-confirm" role="alertdialog" aria-label="Confirm">
          <span>{pending.text}</span>
          <Button
            variant="danger"
            onClick={() => {
              const n = pending.name;
              setPending(null);
              act(`remove:${n}`, () => api.remove(n, true));
            }}
          >
            Remove anyway
          </Button>
          <Button onClick={() => setPending(null)}>Cancel</Button>
        </div>
      )}

      <ul className="wd-accounts-list">
        {rows.map((r) => {
          const elsewhere = sessionsElsewhere(data, r.name);
          const error =
            rowError[`remove:${r.name}`] ?? rowError[`default:${r.name}`] ?? rowError[`moveall:${r.name}`] ?? rowError[`plan:${r.name}`];
          const open = showSessions[r.name] && r.sessionNames.length > 0;
          return (
            <li key={r.name} className={'wd-accounts-row' + (r.isDefault ? ' wd-accounts-default' : '')}>
              <div className="wd-accounts-facts">
                <div className="wd-accounts-title">
                  <span className="wd-account-name">{r.name}</span>
                  {r.isDefault && (
                    <Badge kind="tag" tone="accent" className="wd-accounts-default-badge" title="New sessions start on this account">
                      Default
                    </Badge>
                  )}
                  <Badge kind="status" tone={LOGIN_TONE[r.loginState]} className="wd-accounts-login">
                    {r.login}
                  </Badge>
                </div>
                {r.live !== null && (
                  <div className="wd-accounts-sessions">
                    {r.sessionNames.length > 0 ? (
                      <Button
                        variant="link"
                        tone="inherit"
                        className="wd-accounts-count"
                        aria-expanded={!!open}
                        title={open ? 'Hide the sessions' : 'Show the sessions on it'}
                        onClick={() => setShowSessions((m) => ({ ...m, [r.name]: !m[r.name] }))}
                      >
                        <SessionCounts live={r.live} archived={r.archived ?? 0} />
                      </Button>
                    ) : (
                      <span className="wd-accounts-count wd-accounts-none">no sessions</span>
                    )}
                  </div>
                )}
                {r.usage && <span className="wd-accounts-usage">{r.usage}</span>}
                <span className="wd-account-dir" title={r.dir}>
                  {r.dir}
                </span>
                {open && (
                  <ul className="wd-accounts-session-list" aria-label={`Sessions on ${r.name}`}>
                    {r.sessionNames.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                )}
              </div>
              {canManage && (
                <div className="wd-accounts-actions">
                  {r.needsLogin ? (
                    <Button variant="primary" onClick={() => setLoggingIn(r.name)} disabled={busy !== null}>
                      Log in
                    </Button>
                  ) : (
                    r.canMakeDefault && (
                      <Button
                        onClick={() => act(`default:${r.name}`, () => api.makeDefault(r.name))}
                        disabled={busy !== null}
                        title="New sessions start on this account"
                      >
                        Make default
                      </Button>
                    )
                  )}
                  {elsewhere > 0 && (
                    <Button
                      onClick={() =>
                        act(`moveall:${r.name}`, () =>
                          api.moveAll(r.name).then((x) => setMovedNote((m) => ({ ...m, [r.name]: x.summary }))),
                        )
                      }
                      disabled={busy !== null}
                      title={`Moves the ${elsewhere} session(s) on other accounts to this one, with their conversations: a running Claude restarts on it at once (a working one's turn is interrupted)${moveAllCopies(data, r.name) ? `. ${COPY_NOTE}` : ''}`}
                    >
                      {busy === `moveall:${r.name}` ? 'Moving…' : 'Move all sessions here'}
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    icon
                    className="wd-accounts-more"
                    aria-label={`More for ${r.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menu?.name === r.name}
                    title="More"
                    disabled={busy !== null}
                    // A click on ⋯ while its menu is open closes it (the menu's own outside-click would close it and this reopen it).
                    onMouseDown={(e) => {
                      if (menu?.name === r.name) e.stopPropagation();
                    }}
                    onClick={(e) => {
                      if (menu?.name === r.name) return setMenu(null);
                      const b = e.currentTarget.getBoundingClientRect();
                      setMenu({ name: r.name, x: b.right, y: b.bottom + 4 });
                    }}
                  >
                    ⋯
                  </Button>
                </div>
              )}
              {error && (
                <span className="wd-accounts-error" role="alert">
                  {error}
                </span>
              )}
              {movedNote[r.name] && (
                <span className="wd-start-note wd-accounts-moved" role="status">
                  {movedNote[r.name]}
                </span>
              )}
            </li>
          );
        })}
      </ul>

      {menuRow && menu && <Menu x={menu.x} y={menu.y} anchor="right" items={menuItems(menuRow)} onClose={() => setMenu(null)} />}

      {loggingIn && (
        <LoginPanel
          name={loggingIn}
          onClose={() => {
            setLoggingIn(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
