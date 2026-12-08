/**
 * A screenshot of the Terminal tab with a busy screen on it, to compare looks between builds or settings.
 *   npx tsx scripts/terminal-bench/shot.ts <out.png> [--config '{"terminal":{"fontSize":14}}'] [--timeline]
 * --timeline also prints when a reload reaches each step (script start, socket, first screen, first draw).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { WorkEnv } from '../../e2e/fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? 'terminal.png';
const ci = process.argv.indexOf('--config');
const extra = ci >= 0 ? (JSON.parse(process.argv[ci + 1]!) as Record<string, unknown>) : {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const work = new WorkEnv();
const browser = await chromium.launch({ headless: false, channel: 'chromium', args: ['--use-angle=metal', '--enable-gpu'] });
try {
  work.setup(['bench/a']);
  const config = path.join(work.workDir, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(config, 'utf-8')) as Record<string, unknown>;
  Object.assign(cfg, { aiCommand: `node ${path.join(HERE, 'bench-ai.cjs')}` }, extra);
  fs.writeFileSync(config, JSON.stringify(cfg, null, 2));
  work.env.BENCH_STREAM_MS = '1500';
  await work.startWeb();
  const id = work.sessionId('app', 'bench/a');
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.addInitScript({ path: path.join(HERE, 'instrument.js') });
  await page.goto(`${work.url}#/s/${id}/term`);
  await work.waitForScreen(id, 'BENCH-AI READY');
  await page.locator('.wd-pty-host .xterm').first().click();
  await page.keyboard.type('The quick brown fox: 0O1lI| {}[]() => != === -> <= ~ "quotes" café 日本語 ✔ ✘ ⏺ ⎿ ▸');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+g');
  await work.waitForScreen(id, 'BENCH-DONE');
  await sleep(400);
  await page.screenshot({ path: out });
  const font = await page.evaluate(() => {
    const rows = document.querySelector('.xterm-helper-textarea');
    return rows ? getComputedStyle(rows).fontFamily : '';
  });
  console.log('saved', out, '| font stack:', font);
  if (process.argv.includes('--timeline')) {
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await page.waitForFunction(() => (window as unknown as { __bench: { firstDraw: number } }).__bench.firstDraw > 0);
      const t = await page.evaluate(async () => {
        const b = (window as unknown as { __bench: Record<string, number> }).__bench;
        const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
        const res = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).map((r) => ({
          name: r.name.replace(location.origin, '').slice(0, 60),
          start: Math.round(r.startTime),
          end: Math.round(r.responseEnd),
          kb: Math.round(r.encodedBodySize / 1024),
        }));
        const marks = performance
          .getEntriesByType('mark')
          .filter((m) => m.name.startsWith('pv:'))
          .map((m) => `${m.name.slice(3)}@${Math.round(m.startTime)}`)
          .join(' ');
        const tasks = await new Promise<string>(
          (r) => (
            setTimeout(() => r('none'), 300),
            new PerformanceObserver((l) =>
              r(
                l
                  .getEntries()
                  .map((e) => `${Math.round(e.startTime)}+${Math.round(e.duration)}`)
                  .join(' '),
              ),
            ).observe({ type: 'longtask', buffered: true })
          ),
        );
        const paints = performance
          .getEntriesByType('paint')
          .map((e) => `${e.name}@${Math.round(e.startTime)}`)
          .join(' ');
        return {
          marks,
          tasks,
          paints,
          domInteractive: Math.round(nav.domInteractive),
          dcl: Math.round(nav.domContentLoadedEventEnd),
          firstMessage: Math.round(b.firstMessage!),
          firstScreen: Math.round(b.firstScreen!),
          firstDraw: Math.round(b.firstDraw!),
          sockets: (b.sockets as unknown as { path: string; made: number; open: number; first: number }[])
            .map((x) => `${x.path} made@${Math.round(x.made)} open@${Math.round(x.open)} first@${Math.round(x.first)}`)
            .join(' | '),
          res,
        };
      });
      console.log(JSON.stringify({ ...t, res: undefined }));
      if (i === 2)
        for (const r of t.res)
          console.log(`   ${String(r.start).padStart(5)} → ${String(r.end).padStart(5)} ms ${String(r.kb).padStart(5)} KB  ${r.name}`);
    }
  }
} finally {
  await browser.close();
  await work.dispose();
}
process.exit(0);
