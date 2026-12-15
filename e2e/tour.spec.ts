import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test, expect, type Page } from '@playwright/test';

/**
 * The guided tour end to end (guided-tour.md): the real `dirigent web` under an empty HOME, the tour taken from the
 * Welcome page, its demo world on its own port, every stop walked with the keys, and back. Afterwards the real
 * dirigent web knows the tour was done, the demo world is gone, and nothing of the demo reached its state.
 *
 * `TOUR_SHOTS=<folder>` saves a screenshot of each stop there.
 */

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'bin.js');
let home: string;
let child: ChildProcess;
let url: string;
const env = () => ({ ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', PORT: '' });

test.beforeEach(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-tour-'));
  child = spawn(process.execPath, [BIN, 'web', '--no-open'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  url = await new Promise<string>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`dirigent web did not start: ${out}`)), 30_000);
    const onData = (d: Buffer) => {
      out += d.toString();
      const m = out.match(/running at (http:\/\/127\.0\.0\.1:\d+\/)/);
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
  await new Promise((r) => setTimeout(r, 500));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

async function shot(page: Page, name: string) {
  const dir = process.env.TOUR_SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

const TITLES = [
  'A two-minute tour',
  'Your sessions',
  'What waits on you',
  'An agent asks',
  'Speak instead of typing',
  'Review what it changed',
  'Ship it, and watch the PR',
  'Ask about your work',
  'Settings and help',
];

test('the tour runs on a demo world of its own, and leaves your work as it was', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto(url);
  // Nothing set up: the Welcome page, which offers the tour.
  await page.getByRole('button', { name: 'Take a 2-minute tour' }).click();

  // Another page, on another port: the demo world.
  await expect(page.locator('.wd-tour-banner')).toContainText('nothing here is real');
  const demoUrl = new URL(page.url()).origin;
  expect(demoUrl).not.toBe(new URL(url).origin);
  expect(new URL(page.url()).search).toBe(''); // ?tour=1 cleaned

  const card = page.locator('.wd-tour-card');
  for (const [i, title] of TITLES.entries()) {
    await expect(card.locator('.wd-tour-title')).toHaveText(title);
    await expect(card.locator('.wd-tour-count')).toHaveText(`${i + 1} / ${TITLES.length}`);
    if (i > 0) {
      // A stop with an anchor has its spotlight on the real element.
      await expect(page.locator('.wd-tour-spot')).toBeVisible();
    }
    await page.waitForTimeout(400); // the spotlight's move
    await shot(page, `${String(i + 1).padStart(2, '0')}-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`);
    if (i === 3) {
      // ← goes back a stop, → forward again.
      await page.keyboard.press('ArrowLeft');
      await expect(card.locator('.wd-tour-title')).toHaveText(TITLES[2]);
      await page.keyboard.press('ArrowRight');
      await expect(card.locator('.wd-tour-title')).toHaveText(TITLES[3]);
    }
    if (i < TITLES.length - 1) await page.keyboard.press(i % 2 ? 'Enter' : 'ArrowRight');
  }
  await expect(card.getByRole('button', { name: 'Done' })).toBeVisible();
  await page.keyboard.press('Enter');

  // Back on the real dashboard, the tour remembered as done, the demo world stopped.
  await expect(page).toHaveURL(new RegExp(`^${url.replace(/\/$/, '')}`));
  await expect(page.getByRole('button', { name: 'Take a 2-minute tour' })).toBeVisible();
  await expect.poll(async () => (await (await fetch(`${url}api/tour`)).json()).answer).toBe('done');
  await expect
    .poll(async () =>
      fetch(`${demoUrl}/api/context`).then(
        () => 'up',
        () => 'gone',
      ),
    )
    .toBe('gone');

  // Nothing of the demo reached your state: no sessions, no repos.
  const out = spawnSync(process.execPath, [BIN, 'sessions', '--json', '--all'], { env: env(), encoding: 'utf8' });
  expect(JSON.parse(out.stdout)).toEqual([]);
});

test('Esc leaves the tour at any stop; the help menu starts it again', async ({ page }) => {
  await page.goto(url);
  await page.getByRole('button', { name: 'Take a 2-minute tour' }).click();
  await expect(page.locator('.wd-tour-card')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('.wd-tour-title')).toHaveText('Your sessions');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`^${url.replace(/\/$/, '')}`));
  await page.locator('.wd-help-btn').click();
  await page.getByRole('button', { name: /Take the tour/ }).click();
  await expect(page.locator('.wd-tour-banner')).toBeVisible();
  await expect(page.locator('.wd-tour-title')).toHaveText('A two-minute tour');
  // The banner's Leave tour goes back too.
  await page.getByRole('button', { name: 'Leave tour' }).click();
  await expect(page).toHaveURL(new RegExp(`^${url.replace(/\/$/, '')}`));
});

test('dirigent web --demo --tour opens the demo with the tour running, in place', async ({ page }) => {
  const demo = spawn(process.execPath, [BIN, 'web', '--demo', '--tour', '--no-open'], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const demoUrl = await new Promise<string>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`demo did not start: ${out}`)), 20_000);
      const onData = (d: Buffer) => {
        out += d.toString();
        const m = out.match(/DEMO at (http:\/\/127\.0\.0\.1:\d+\/\?tour=1)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      };
      demo.stderr!.on('data', onData);
      demo.stdout!.on('data', onData);
    });
    await page.goto(demoUrl);
    await expect(page.locator('.wd-tour-title')).toHaveText('A two-minute tour');
    // Not started from your dashboard: no banner, and the end stays here.
    await expect(page.locator('.wd-tour-banner')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.wd-tour-card')).toHaveCount(0);
    expect(new URL(page.url()).origin).toBe(new URL(demoUrl).origin);
  } finally {
    demo.kill();
  }
});
