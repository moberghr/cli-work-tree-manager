import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

/**
 * `dirigent web --demo` end to end: the built binary, the real SPA, the
 * simulated API. Run under an EMPTY home and assert afterwards that it
 * created no state there — the demo touches no repos, agents or ~/.work.
 */

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'bin.js');
let home: string;
let child: ChildProcess;
let url: string;

/** Ship lives in the session header's ⋯ menu. */
/** Runs a command from the palette (Ctrl+Shift+P): the way to one with no key by default (only the leader's). */
// A `Mod+` key (core/settings/keymap.ts) is ⌘ on a Mac, where Ctrl is a key of its own: press it as ControlOrMeta.
async function runCommand(page: Page, title: string) {
  await page.keyboard.press('ControlOrMeta+Shift+KeyP');
  const palette = page.getByRole('dialog', { name: 'Run a command' });
  await palette.getByRole('combobox').fill(`>${title}`);
  await expect(palette.getByRole('option').first()).toContainText(title);
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
}

async function shipFromMenu(page: Page) {
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Ship/ }).click();
}

test.beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-demo-'));
  child = spawn(process.execPath, [BIN, 'web', '--demo', '--no-open'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  url = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`demo did not start: ${out}`)), 20_000);
    const onData = (d: Buffer) => {
      out += d.toString();
      const m = out.match(/DEMO at (http:\/\/127\.0\.0\.1:\d+\/)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    };
    child.stderr!.on('data', onData);
    child.stdout!.on('data', onData);
  });
});
test.afterEach(async () => {
  child.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('the real dashboard runs on simulated data, and nothing real is touched', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  await expect(page.locator('.wd-inbox-rank-0 .wd-inbox-row')).toContainText('feat/invoice-export');
  await expect(page).toHaveTitle(/\(\d+\) Dirigent/);

  // Answer the blocked agent in its (simulated) terminal.
  await page.locator('.wd-inbox-rank-0 .wd-inbox-row', { hasText: 'feat/invoice-export' }).click();
  await expect(page).toHaveURL(/\/term$/);
  await page.locator('.wd-pty-host .xterm').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await expect(page.locator('.wd-session-status, .wd-session-detail')).toContainText(/Working/);

  // Ship half of the group.
  const shopRow = page.locator('.wd-dash-rail-item', { hasText: 'feat/checkout-v2' });
  await shopRow.click();
  await shipFromMenu(page);
  const panel = page.getByRole('dialog', { name: 'Ship session' });
  await panel.getByRole('button', { name: 'Create PR' }).click();
  await expect(panel.locator('.wd-ship-results')).toContainText('PR opened');
  await expect(panel).toContainText('checks still running');
  // Simulated checks go green after a few seconds; reopen to re-check.
  await page.waitForTimeout(7_000);
  await page.keyboard.press('Escape');
  await shipFromMenu(page);
  await panel.getByLabel('Merge frontend').uncheck();
  await panel.getByRole('button', { name: 'Merge 1…' }).click();
  await panel.getByRole('alertdialog', { name: 'Confirm merge' }).getByRole('button', { name: 'Confirm merge' }).click();
  await expect(panel).toContainText('✓ merged');

  // Nothing but the startup debug log was written into this HOME.
  const created = fs.existsSync(path.join(home, '.work')) ? fs.readdirSync(path.join(home, '.work')) : [];
  expect(created.filter((f) => !f.startsWith('debug.log'))).toEqual([]);
  expect(fs.existsSync(path.join(home, '.claude'))).toBe(false);
});

test('the Changes picker narrows the diff to a turn: the last, or any one of them', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('tab', { name: /^Diff/ }).click();
  const files = page.locator('.wd-web-review-main article');
  await expect(files).toHaveCount(2);

  const picker = page.locator('.wd-history-btn');
  await picker.click();
  await page.locator('.wd-checkpoint-pop-preset', { hasText: 'Last turn' }).click();
  await expect(picker).toContainText('Last turn');
  await expect(files).toHaveCount(1);
  await expect(files).toContainText('src/auth.test.ts');

  await picker.click();
  await page.locator('.wd-history-row', { hasText: 'Implemented the change' }).click();
  await expect(picker).toContainText('Turn 1 · Implemented the change');
  await expect(files).toHaveCount(1);
  await expect(files).not.toContainText('auth.test.ts');
  await expect(files).toContainText('src/auth.ts');

  await page.getByRole('tab', { name: 'Uncommitted' }).click();
  await expect(files).toHaveCount(2);
});

test('revert a file from the diff, and Claude is told', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('tab', { name: /^Diff/ }).click();
  const files = page.locator('.wd-web-review-main article');
  await expect(files).toHaveCount(2);

  await page.getByRole('button', { name: 'Revert file: src/auth.test.ts' }).click();
  // Asked in the page (state/ask.ts), never the browser's own pop-up.
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revert' }).click();
  await expect(files).toHaveCount(1);
  await expect(files).not.toContainText('auth.test.ts');
  await expect(page.locator('.wd-web-review-sidebar, .wd-comments-panel').first()).toContainText('I reverted your uncommitted change');

  // Not offered where it would mean rewriting history.
  await page.getByRole('tab', { name: 'Since branch' }).click();
  await expect(page.getByRole('button', { name: /^Revert/ })).toHaveCount(0);
});

test('a finished session notifies only when you are not looking, and the click jumps to it', async ({ page }) => {
  // Record notifications instead of showing real ones.
  await page.addInitScript(() => {
    const w = window as unknown as { __notes: Array<{ title: string; click: () => void }> };
    w.__notes = [];
    class N {
      static permission = 'granted';
      static requestPermission = async () => 'granted';
      onclick: (() => void) | null = null;
      constructor(public title: string) {
        w.__notes.push({ title, click: () => this.onclick?.() });
      }
      close() {}
    }
    (window as unknown as { Notification: unknown }).Notification = N;
  });
  await page.goto(`${url}#/inbox`);
  // Granted: nothing left to offer (the Inbox says nothing about it then).
  await expect(page.locator('.wd-tab-inbox h1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enable notifications' })).toHaveCount(0);

  // Answer the blocked agent, then look elsewhere while it works.
  await page.locator('.wd-inbox-rank-0 .wd-inbox-row', { hasText: 'feat/invoice-export' }).click();
  await page.locator('.wd-pty-host .xterm').click();
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __notes: Array<{ title: string }> }).__notes.map((n) => n.title)), {
      timeout: 20_000,
    })
    .toContain('Finished — api · feat/invoice-export');
  await page.evaluate(() =>
    (window as unknown as { __notes: Array<{ title: string; click: () => void }> }).__notes
      .find((n) => n.title.startsWith('Finished'))!
      .click(),
  );
  await expect(page.locator('.wd-dash-rail-item[aria-current], .wd-dash-rail-item-active').first()).toContainText('feat/invoice-export');
});

test('start a worktree dev server and get a preview link on its port', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  // Nothing runs yet: no chip; ⋯ starts it on the worktree's port.
  const chip = page.locator('.wd-dev-chip');
  await expect(chip).toHaveCount(0);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Start dev server/ }).click();
  await expect(chip).toContainText(/:\d+/);
  await expect(chip.getByRole('link', { name: 'Preview ↗' })).toHaveAttribute('href', /^http:\/\/localhost:\d+\/$/, { timeout: 10_000 });
  await chip.getByRole('button', { name: /Stop/ }).click();
  await expect(chip.getByRole('link', { name: 'Preview ↗' })).toHaveCount(0);
});

test('failing CI is one line under the header; the PR tab has the rest, and Claude fixes it on request', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'chore/deps-update' }).click();
  const bar = page.locator('.wd-needs-you');
  await expect(bar).toContainText('#212 checks failing');
  await bar.getByRole('button', { name: 'PR tab ▸' }).click();
  await expect(page).toHaveURL(/\/pr$/);
  const pr = page.locator('.wd-pr-section', { hasText: '#212' });
  await expect(pr).toContainText('Checks failing: test (node 22), typecheck');
  await pr.getByRole('button', { name: 'Ask Claude to fix' }).click();
  await expect(pr).toContainText('Sent to Claude ✓');
  await expect(pr).toContainText('Checks running', { timeout: 10_000 });
  await expect(pr).toContainText('Checks passing', { timeout: 15_000 });
  // The reply Claude drafted waits under its PR, to post.
  await expect(pr).toContainText('reply to post');
});

test('j/k never navigate while the Ship dialog is open, and a session switch closes it', async ({ page }) => {
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'feat/checkout-v2' }).click();
  await expect(page).toHaveURL(/#\/s\//);
  const before = page.url();
  await shipFromMenu(page);
  const panel = page.getByRole('dialog', { name: 'Ship session' });
  await expect(panel).toBeVisible();

  // Out of habit, j while the confirm is up: nothing moves.
  await page.keyboard.press('j');
  await page.keyboard.press('k');
  await expect(page).toHaveURL(before);
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('feat/checkout-v2');
  await expect(panel).toBeVisible();

  // The backdrop blocks the rail; what CAN switch session under an open
  // dialog is a notification click or the browser (back, a pasted link).
  // That must close the dialog, not carry it over to the other session.
  const sessions = (await (await page.request.get(`${url}api/sessions`)).json()).sessions as Array<{ id: string; branch: string }>;
  const other = sessions.find((s) => s.branch === 'fix/login-redirect')!;
  await page.evaluate((id) => (location.hash = `#/s/${id}`), other.id);
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('fix/login-redirect');
  await expect(page.getByRole('dialog', { name: 'Ship session' })).toHaveCount(0);
});

test('Alt+J/K walk the rail in the order it shows', async ({ page }) => {
  await page.goto(url);
  const rail = page.locator('.wd-dash-rail-item .wd-dash-rail-name');
  await expect(rail.first()).toBeVisible();
  const order = await rail.allTextContents();
  await page.locator('.wd-dash-rail-item').first().click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText(order[0]);
  // From the diff (which Alt+J/K keep).
  await page.getByRole('tab', { name: /^Diff/ }).click();
  await page.locator('body').click({ position: { x: 5, y: 5 } }); // keys go to the page, not a field
  for (const expected of order.slice(1, 4)) {
    await page.keyboard.press('Alt+j');
    await expect(page.locator('.wd-session-detail-branch')).toHaveText(expected);
  }
  await page.keyboard.press('Alt+k');
  await expect(page.locator('.wd-session-detail-branch')).toHaveText(order[2]);
});

test('a permission prompt is answered from the inbox, showing the command it allows', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  const item = page.locator('.wd-inbox-rank-0 .wd-inbox-item', { hasText: 'feat/invoice-export' });
  await expect(item.locator('.wd-inbox-request')).toHaveText('Bash npm test -- invoices');
  await item.getByRole('button', { name: 'Allow' }).click();
  // It leaves the Inbox (working is the rail's), which says what was allowed.
  await expect(page.locator('.wd-inbox-rank-0', { hasText: 'feat/invoice-export' })).toHaveCount(0);
  await expect(page.locator('.wd-inbox-rest')).toContainText(/\d+ working/);
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' })).toHaveAccessibleDescription(
    /Allowed Bash: npm test -- invoices/,
  );
});

test('"Review all" walks the finished sessions, each on its last turn, and Alt+I moves on', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  const done = page.locator('.wd-inbox-rank-1 .wd-inbox-item');
  await expect(done.first()).toBeVisible();
  const total = await done.count();
  expect(total).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Review all' }).click();

  const bar = page.locator('.wd-review-queue-bar');
  for (let i = 1; i <= total; i++) {
    await expect(bar).toContainText(`${i} of ${total}`);
    await expect(page.locator('.wd-history-btn')).toContainText('Last turn');
    await page.locator('body').press('Alt+i');
  }
  // Past the last one: back to the inbox, nothing left unseen.
  await expect(page).toHaveURL(/#\/inbox$/);
  await expect(page.locator('.wd-inbox-rank-1')).toHaveCount(0);
});

test('two sessions changing the same file are flagged, and the warning links to the other one', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' }).click();
  const chip = page.locator('.wd-session-strip .wd-overlap');
  await expect(chip).toContainText('Same files as chore/deps-update (1 file)');
  await expect(chip).toHaveAttribute('title', /api\/package\.json/);
  await chip.getByRole('button', { name: 'chore/deps-update' }).click();
  await expect(page.locator('.wd-session-strip .wd-overlap')).toContainText('Same files as feat/invoice-export');
});

test('a Jira issue on Start starts a session with a first prompt, opened on its terminal', async ({ page }) => {
  // The old Jira page's link still opens Issues (the address stays as it was).
  await page.goto(`${url}#/jira`);
  await expect(page).toHaveURL(/#\/jira$/);
  const jira = page.getByRole('region', { name: 'Jira issues assigned to you' });
  await jira.getByRole('button', { name: 'Start', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const prompt = dialog.locator('textarea');
  await expect(prompt).toHaveValue(/^Work on [A-Z]+-\d+: /);
  // A pick that names its branch fills the field (the suggestion is only an empty field's placeholder).
  await expect(dialog.locator('input[name="branch"]')).toHaveValue(/^feat\/[A-Z]+-\d+$/);
  // More than one project: it is yours to pick (none is guessed for you).
  await dialog.getByPlaceholder('Type to find a project…').click();
  await dialog.getByRole('option').first().click();
  await prompt.fill('Work on it: add the export button');
  await dialog.getByRole('button', { name: 'Create and start' }).click();
  await expect(page).toHaveURL(/\/term$/);
  // Its Claude got the prompt: its summary says so — in the Sessions table (the session header no longer shows it).
  await page.goto(`${url}#/sessions`);
  await expect(page.locator('.wd-st-summary', { hasText: 'Work on it: add the export button' })).toBeVisible();
});

test('a saved prompt is sent to a session from its ⋯ menu, and shows in its comments on the Diff', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Send a prompt…' }).click();
  await page.getByRole('menuitem', { name: 'Add tests' }).click();
  await expect(page.locator('.wd-prompts-state')).toContainText('"Add tests"');
  await page.getByRole('tab', { name: /Diff/ }).click();
  await expect(page.locator('.wd-comments-panel')).toContainText('Add tests for what changed on this branch');
});

test('Today lists what each session did, and the palette gets there', async ({ page }) => {
  await page.goto(`${url}#/inbox`);
  // The keys are the dashboard's: once it's on screen (pressed while it loads, nothing hears them).
  await expect(page.getByRole('heading', { name: /^Inbox/ })).toBeVisible();
  await runCommand(page, 'Go to Today');
  await expect(page).toHaveURL(/#\/today$/);
  const card = page.locator('.wd-today-card', { hasText: 'feat/invoice-export' });
  await expect(card).toContainText('Add CSV export to the invoices endpoint');
  await expect(card).toContainText('needs your input');
  await card.locator('.wd-today-title').click();
  await expect(page).toHaveURL(/#\/s\/demo-api-feat-invoice-export\/diff$/);
});

test('Today is a view of Sessions, and Tasks is a panel in the top bar', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page).toHaveURL(/#\/today$/);
  await expect(page.getByRole('tab', { name: 'Sessions' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Now', exact: true }).click();
  await expect(page).toHaveURL(/#\/sessions$/);

  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Tasks' });
  await expect(panel).toContainText('Rate-limit the public invoices API');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  // The palette's Tasks opens it, and again closes it (a popover leaves the keys working).
  await runCommand(page, 'Tasks (open / close)');
  await expect(panel).toBeVisible();
  await runCommand(page, 'Tasks (open / close)');
  await expect(panel).toHaveCount(0);
});

test('a split-view diff lays its columns out at full width', async ({ page }) => {
  // A stray `.wd-context { display: inline-flex }` (the diff's own row class)
  // once shrank every cell to 50 px; the demo's data was fine, so only a
  // layout measurement catches it.
  await page.goto(`${url}#/s/demo-api-feat-invoice-export/diff`);
  const cell = page.locator('table.wd-diff-table.wd-side td.wd-content').first();
  await expect(cell).toBeVisible();
  const table = page.locator('table.wd-diff-table.wd-side').first();
  const [cellBox, tableBox] = await Promise.all([cell.boundingBox(), table.boundingBox()]);
  expect(cellBox!.width).toBeGreaterThan(tableBox!.width * 0.35); // ~half the table, minus line numbers
  await expect(cell).toHaveCSS('display', 'table-cell');
});

test('Today and Inbox scroll when their content is taller than the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 360 });
  for (const tab of ['today', 'inbox']) {
    await page.goto(`${url}#/${tab}`);
    const pane = page.locator(`.wd-tab-${tab}`);
    await expect(pane.locator(tab === 'today' ? '.wd-today-card' : '.wd-inbox-item').first()).toBeVisible();
    expect(await pane.evaluate((el) => el.scrollHeight > el.clientHeight), `${tab} is taller than the window`).toBe(true);
    // A real wheel, not scrollTop: script can scroll an overflow:hidden box.
    const box = (await pane.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 40);
    await page.mouse.wheel(0, 600);
    await expect.poll(() => pane.evaluate((el) => el.scrollTop), { message: `${tab} scrolls` }).toBeGreaterThan(0);
    await expect(pane.locator('.wd-tab-header')).toBeInViewport(); // header stays
  }
});

test('an approved, green PR comes back to the Inbox as ready to merge, and leaves once you have looked; one in review stays out', async ({
  page,
}) => {
  await page.goto(`${url}#/inbox`);
  const ready = page.locator('.wd-inbox-rank-2 .wd-inbox-item', { hasText: 'feat/order-history' });
  await expect(ready).toContainText('#209 ready to merge');
  await expect(page.locator('.wd-inbox-item', { hasText: 'feat/tax-report' })).toHaveCount(0);
  await expect(page.locator('.wd-inbox-rest')).toContainText('in review');
  await ready.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('.wd-session-strip .wd-pr-stage')).toHaveText('#209 · ready to merge');
  // Its row on the left carries the PR (its pill when there is room, else a dot), named for a screen reader; the row's
  // card says which on hover.
  await expect(
    page.locator('.wd-dash-rail-item', { hasText: 'feat/order-history' }).locator('.wd-rail-pr-marks > [role="link"]'),
  ).toHaveAttribute('aria-label', /#209 · ready to merge/);
  await page.goto(`${url}#/inbox`);
  await expect(page.locator('.wd-inbox-item', { hasText: 'feat/order-history' })).toHaveCount(0);
  // Seen: out of the Inbox, but the rail still says it's yours to merge (the badge), and the waiting one says in review.
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/order-history' }).locator('.wd-rail-slot-owed')).toHaveText('merge');
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'feat/tax-report' }).locator('.wd-rail-slot-waiting')).toHaveText('in review');
});

test('Welcome walks the first run: folders, repos inline, the tools, then New worktree', async ({ page }) => {
  await page.goto(`${url}#/welcome`);
  await expect(page.getByRole('heading', { name: 'Welcome to Dirigent' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your repos' }).locator('.wd-repos-row').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tools' })).toContainText('Claude Code');
  await page.getByRole('region', { name: 'Start' }).getByRole('button', { name: 'New worktree' }).click();
  await expect(page.locator('.wd-modal')).toBeVisible();
});

test('keyboard: Ctrl+/ lists the shortcuts, Alt+N opens New worktree, and an open session takes Alt+Shift+2, its menu and Archive', async ({
  page,
}) => {
  await page.goto(`${url}#/sessions`);
  await page.locator('body').press('ControlOrMeta+Slash');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Ship (push, PR, merge)…');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+n');
  await expect(page.locator('.wd-modal')).toBeVisible();
  // Esc closes the project field's list first, then the dialog. (The list opens a moment after the dialog: an Esc before it is lost.)
  await expect(page.locator('.wd-modal').getByRole('combobox')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.wd-modal')).toHaveCount(0);

  await page.locator('.wd-dash-rail-item', { hasText: 'feat/tax-report' }).click();
  await page.locator('.wd-session-detail-header h1').click(); // out of the terminal
  await page.keyboard.press('Alt+Shift+Digit2');
  await expect(page).toHaveURL(/\/diff$/);
  await runCommand(page, 'Its ⋯ menu');
  await expect(page.getByRole('menuitem', { name: /Catch me up/ })).toBeVisible();
  await page.keyboard.press('Escape');
  // Archive asks first ("Archive …?", in the page), and archives on yes.
  await runCommand(page, 'Archive / Restore');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toContainText(/^Archive “.+”\?/);
  await ask.getByRole('button', { name: 'Archive' }).click();
  await expect(page.locator('.wd-archived-pill')).toBeVisible();
});

test('Issues has its own tab; Repos goes back to Start; the pages scroll when they are taller than the window', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 420 });
  await page.goto(`${url}#/start`);
  await page.getByRole('tab', { name: 'Issues' }).click();
  await expect(page).toHaveURL(/#\/issues$/);
  await expect(page.getByRole('region', { name: 'Jira issues assigned to you' })).toBeVisible();
  await page.getByRole('tab', { name: 'Start' }).click();
  await page.getByRole('button', { name: 'Repos & groups' }).click();
  const repos = page.locator('.wd-tab-repos');
  await expect(repos.locator('.wd-repos-row').first()).toBeVisible();
  // Taller than the window: it scrolls, its header stays.
  await expect.poll(() => repos.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await repos.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect.poll(() => repos.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', { name: '← Start' }).click();
  await expect(page).toHaveURL(/#\/start$/);
});

test("Help in the top bar says which Dirigent runs, checks for updates, and opens What's new", async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: /^Help: Dirigent v2\.1\.0/ }).click();
  const panel = page.getByRole('dialog', { name: 'Help' });
  await expect(panel).toContainText('Dirigent v2.1.0');
  await panel.getByRole('button', { name: 'Check for updates' }).click();
  await expect(panel).toContainText('You have the newest Dirigent (2.1.0).');
  await panel.getByRole('button', { name: "What's new" }).click();
  const notes = page.getByRole('dialog', { name: "What's new" });
  await expect(notes.getByRole('heading', { name: /Dirigent 2\.1\.0/ })).toBeVisible();
  await expect(notes).toContainText('Jira has its own tab again');
  await notes.getByRole('button', { name: 'Close' }).click();
  await expect(notes).toHaveCount(0);
});

test('archived sessions come only when shown: Archived lists them, and a link to one opens it', async ({ page }) => {
  const all = (await (await fetch(`${url}api/sessions?archived=1`)).json()) as {
    sessions: Array<{ id: string; branch: string; archivedAt: string | null }>;
  };
  const gone = all.sessions.find((s) => s.archivedAt)!;
  await page.goto(`${url}#/sessions`);
  const row = page.locator('tr', { hasText: gone.branch });
  const scope = page.getByRole('group', { name: 'Which sessions' });
  await scope.getByRole('button', { name: /^Live/ }).click();
  await expect(row).toHaveCount(0);
  await scope.getByRole('button', { name: /^Archived/ }).click();
  await expect(row.first()).toBeVisible();
  await expect(row.first().getByRole('button', { name: 'Restore' })).toBeVisible();
  await scope.getByRole('button', { name: /^Live/ }).click();
  // A link straight to an archived session: it is fetched, never "not found".
  await page.goto(`${url}#/s/${gone.id}/timeline`);
  await expect(page.locator('.wd-archived-pill')).toBeVisible();
  await expect(page.getByText('Session not found')).toHaveCount(0);
});

test('Repos: add a found repo from Start, make a group with it, and New worktree offers both', async ({ page }) => {
  await page.goto(`${url}#/start`);
  await page.getByRole('button', { name: 'Repos & groups' }).click();
  await expect(page).toHaveURL(/#\/repos$/);
  const billing = page.locator('.wd-repos-row').filter({ has: page.locator('.wd-repos-folder', { hasText: /^billing$/ }) });
  await expect(billing.getByRole('textbox', { name: 'Alias for billing' })).toHaveValue('billing');
  await billing.getByRole('button', { name: 'Add' }).click();
  await expect(billing).toHaveCount(0);

  const groups = page.getByRole('region', { name: 'Groups' });
  await groups.getByRole('textbox', { name: 'New group name' }).fill('money');
  await groups.getByRole('checkbox', { name: 'api' }).check();
  await groups.getByRole('checkbox', { name: 'billing' }).check();
  await groups.getByRole('button', { name: 'Create group' }).click();
  await expect(groups.locator('.wd-repos-group', { hasText: 'money' })).toContainText('billing');

  await page.getByRole('button', { name: 'New worktree' }).first().click();
  const project = page.locator('.wd-modal').getByRole('combobox');
  await project.fill('mon');
  await expect(page.getByRole('option', { name: /money/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Repos & groups…/ }).click();
  await expect(page).toHaveURL(/#\/repos$/);
});

test('Clean up finds the old merged worktree and removes it after a confirm', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  await page.getByRole('button', { name: 'Clean up', exact: true }).click();
  await expect(page).toHaveURL(/#\/cleanup$/);
  const item = page.locator('.wd-cleanup-safe .wd-cleanup-item', { hasText: 'spike/dark-mode' });
  await expect(item).toContainText("Nothing here that isn't in origin/HEAD");
  await expect(item.getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.getByRole('button', { name: /^Confirm: remove 1/ }).click();
  await expect(page.locator('.wd-cleanup-results')).toContainText('1 done.');
  await expect(page.locator('.wd-dash-rail-item', { hasText: 'spike/dark-mode' })).toHaveCount(0);
});

test('Ctrl+K opens the assistant, which knows the tab you are on', async ({ page }) => {
  await page.goto(`${url}#/sessions`);
  const panel = page.locator('.wd-assistant');
  await expect(panel).toBeHidden();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.wd-assistant-seeing')).toHaveText('sees: the Sessions tab');
  // It tells the server what is on screen (the prompt hook reads that), and
  // again when the view changes. (The terminal draws on a canvas, so its
  // text isn't in the DOM to assert on.)
  const told = page.waitForRequest((r) => r.url().endsWith('/api/assistant/context') && r.postDataJSON()?.tab === 'inbox');
  await page.evaluate(() => {
    location.hash = '#/inbox';
  });
  await told;
  await expect(panel.locator('.wd-assistant-seeing')).toHaveText('sees: the Inbox tab');
  await panel.locator('.xterm').click();
  // Ctrl+K again closes it — even with focus inside its terminal.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(panel).toBeHidden();
});

test('a session opens on its terminal, and going back to one is instant (same connection)', async ({ page }) => {
  const sockets: string[] = [];
  page.on('websocket', (ws) => sockets.push(ws.url()));
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await expect(page).toHaveURL(/\/term$/);
  await expect(page.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.wd-term-deck .xterm').first()).toBeVisible();

  await page.locator('.wd-dash-rail-item', { hasText: 'feat/invoice-export' }).click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('feat/invoice-export');
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  await expect(page.locator('.wd-session-detail-branch')).toHaveText('fix/login-redirect');

  const terminals = sockets.filter((u) => u.includes('/terminal'));
  expect(terminals).toHaveLength(2); // one per session, none reopened
});

test('the terminal follows the window both ways: it grows, and shrinks back', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto(url);
  await page.locator('.wd-dash-rail-item', { hasText: 'fix/login-redirect' }).click();
  // What xterm drew against the box it sits in. `.xterm-screen` is sized to the grid by either renderer: the WebGL
  // canvas is inside it, and a software rasterizer (Playwright's headless shell, CI) gets the DOM renderer and no canvas.
  const term = page.locator('.wd-term-deck .wd-term-deck-item[aria-hidden="false"] .xterm');
  await expect(term).toBeVisible();
  const widths = async () =>
    term.evaluate((el) => {
      const host = el.closest('.wd-pty-host') as HTMLElement;
      const drawn = (el.querySelector('.xterm-screen') as HTMLElement | null)?.getBoundingClientRect().width ?? 0;
      return { screen: drawn, host: host.getBoundingClientRect().width };
    });
  const small = await widths();

  await page.setViewportSize({ width: 1900, height: 700 });
  await expect.poll(async () => (await widths()).screen).toBeGreaterThan(small.screen + 300);

  await page.setViewportSize({ width: 1280, height: 700 });
  await expect.poll(async () => (await widths()).screen).toBeLessThan(small.screen + 30);
  const after = await widths();
  expect(after.screen).toBeLessThanOrEqual(after.host); // nothing drawn past the edge
});

test("Code tab: the session's files, a changed one read with its highlighting; Timeline moved to the ⋯ menu", async ({ page }) => {
  await page.goto(`${url}#/s/demo-web-fix-login-redirect`);
  await page.getByRole('tab', { name: 'Code' }).click();
  await expect(page).toHaveURL(/\/code$/);
  await page.locator('button.wd-code-dir', { hasText: 'src' }).click();
  await page.locator('button.wd-code-file', { hasText: 'auth.ts' }).first().click();
  await expect(page.locator('.wd-code-path')).toHaveText(/auth/);
  await expect(page.locator('.wd-code-table .wd-fileview-row').first()).toBeVisible();
  await page.locator('.wd-code-filter').fill('readme');
  await expect(page.locator('button.wd-code-file')).toHaveText(['README.md']);

  // Search the code (Ctrl+T in the app; the button here): a type by name, then a line of text, opened at its line.
  await page.locator('.wd-code-search-btn').click();
  const box = page.getByRole('dialog', { name: 'Search the code' });
  await box.getByRole('combobox').fill('login');
  await expect(box.locator('.wd-code-search-heading').first()).toHaveText('Types & members');
  await expect(box.getByRole('option').first()).toContainText('afterLogin');
  await box.getByRole('option', { name: /never redirects back/ }).click();
  await expect(page.locator('.wd-code-path')).toHaveText('src/auth.test.ts');
  await expect(page.locator('.wd-code-line-mark')).toHaveAttribute('data-line', '3');

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /^Timeline/ }).click();
  await expect(page).toHaveURL(/\/timeline$/);
  await expect(page.locator('.wd-timeline-title')).toHaveText('Timeline');
});

test('Plan review (SC15): a plan to review from the Inbox, its defaults accepted, approved; an approved one set against its result', async ({
  page,
}) => {
  await page.goto(`${url}#/inbox`);
  const row = page.locator('.wd-inbox-rank-2 .wd-inbox-item', { hasText: 'feat/invoice-pdf' });
  await expect(row.locator('.wd-inbox-owed')).toHaveText(/^Plan to review · .*2 decisions to answer$/);
  await row.locator('.wd-inbox-row').click();
  await expect(page).toHaveURL(/#\/s\/demo-api-feat-invoice-pdf\/plan$/);

  const tab = page.locator('.plan-tab');
  await expect(tab.getByRole('heading', { name: 'Scheduled sends from the composer' })).toBeVisible();
  // The data model: its diagram (SVG built from the plan), and each field with the id a check brings into view.
  const diagram = tab.locator('.plan-diagram svg');
  await expect(
    diagram
      .locator('text')
      .filter({ hasText: /^ScheduledMessage$/ })
      .first(),
  ).toBeVisible();
  await expect(
    diagram
      .locator('text')
      .filter({ hasText: /^Message$/ })
      .first(),
  ).toBeVisible();
  await expect(tab.locator('#plan-el-field_3a_ScheduledMessage_2e_sendAt')).toContainText('sendAt');
  // Two decisions unanswered: Approve waits for them.
  const approve = tab.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeDisabled();
  await tab.locator('.plan-section-decisions .plan-section-toggle').click();
  await expect(tab.locator('.plan-decision-open').first().locator('.plan-decision-q')).not.toBeEmpty();
  await expect(tab.locator('.plan-decision-needs')).toHaveCount(2);

  await tab.getByRole('button', { name: 'Accept all defaults' }).click();
  await tab.getByRole('group', { name: 'Accept all defaults' }).getByRole('button', { name: 'Yes' }).click();
  await expect(tab.locator('.plan-decision-needs')).toHaveCount(0);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(tab.locator('.plan-approved-line')).toHaveText(/^Approved · revision \d+/);
  await expect(approve).toHaveCount(0);
  await expect(tab.getByRole('button', { name: 'Reopen with changes…' })).toBeVisible();

  // An approved plan with changes made: its Result section sets the plan against them.
  await page.evaluate(() => (location.hash = '#/s/demo-api-feat-tax-report/plan'));
  await expect(tab.getByRole('heading', { name: 'Monthly tax report' })).toBeVisible();
  await tab.locator('.plan-section-result .plan-section-toggle').click();
  await expect(tab.locator('.plan-result-summary')).toHaveText(/\d+ of \d+ planned files touched/);
  await expect(tab.locator('.plan-result-file-dm .plan-result-path')).toHaveText('src/Api/Migrations/AppDbContextModelSnapshot.cs');
});

test('Settings starts with Connections: a card for each service, and the filter finds one by name', async ({ page }) => {
  await page.goto(`${url}#/settings`);
  const section = page.getByRole('region', { name: 'Connections' });
  await expect(section.getByRole('heading', { name: 'Connections' })).toBeVisible();
  // Before config.json's settings.
  await expect(page.locator('.wd-settings-section').first()).toHaveAttribute('aria-label', 'Connections');
  const jira = section.locator('[data-connection="jira"]');
  await expect(jira).toContainText('connected');
  await expect(jira).toContainText('you@acme.example at acme.atlassian.net');
  await expect(section.locator('[data-connection="tempo"]')).toContainText('set up');
  // Nothing is down in the demo: no Sign in anywhere.
  await expect(section.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Find a setting' }).fill('jira');
  await expect(section.locator('[data-connection]')).toHaveCount(1);
});
