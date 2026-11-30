/**
 * What the Terminal tab costs, measured in the real app: work web and a PTY host from dist/ in a throwaway HOME
 * (e2e/fixtures.ts), a scripted agent (bench-ai.cjs), Chromium driven by Playwright. Run `npm run build` first.
 *
 *   npx tsx scripts/terminal-bench/bench.ts [--runs 3] [--only echo,stream,flood,open,scroll] [--headed]
 *           [--throttle 4] [--out file.json] [--label name] [--quiet-page] [--flood-lines 200000]
 *           [--browser webkit]   (the macOS desktop app's engine; no --throttle there)
 *
 * Times are taken in the page by wrapping what the app uses, not by the app's own meter, so two builds compare:
 *   sent     the socket's `input` frame leaves
 *   arrived  the first binary frame after it
 *   drawn    the first WebGL draw call after that (or, on the DOM renderer, the first frame)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, type Page } from '@playwright/test';
import { WorkEnv } from '../../e2e/fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const RUNS = Number(arg('runs', '3'));
const ONLY = new Set(arg('only', 'echo,stream,flood,open,scroll').split(','));
const THROTTLE = Number(arg('throttle', '1'));
const FLOOD_LINES = Number(arg('flood-lines', '200000'));

interface Bench {
  sends: number[];
  echo: { sent: number; arrived: number; drawn: number }[];
  draws: number;
  lastDraw: number;
  frames: number[];
  long: number[];
  bytes: number;
  done: number[];
  firstMessage: number;
  firstScreen: number;
  firstDraw: number;
  recording: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
const pct = (xs: number[], p: number) => {
  const s = sorted(xs);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))]! : NaN;
};
const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const stat = (xs: number[]) => ({ n: xs.length, p50: round(pct(xs, 0.5)), p90: round(pct(xs, 0.9)), max: round(Math.max(...xs)) });

const bench = (page: Page) => page.evaluate(() => (window as unknown as { __bench: Bench }).__bench);
/** Start a measurement; `countFrames` keeps a frame loop running in the page (see instrument.js: it costs the echo). */
const reset = (page: Page, countFrames: boolean) =>
  page.evaluate((frames) => {
    const b = (window as unknown as { __bench: Bench & { countFrames(on: boolean): void } }).__bench;
    Object.assign(b, { sends: [], echo: [], frames: [], long: [], bytes: 0, done: [], recording: true });
    b.countFrames(frames);
  }, countFrames);

/** Frame intervals of a recording: how many, and how many were late. */
function frames(ts: number[]) {
  const gaps = ts.slice(1).map((t, i) => t - ts[i]!);
  return {
    fps: round(gaps.length / ((ts.at(-1)! - ts[0]!) / 1000)),
    p50: round(pct(gaps, 0.5)),
    p99: round(pct(gaps, 0.99)),
    over33: gaps.filter((g) => g > 33).length,
    over100: gaps.filter((g) => g > 100).length,
    worst: round(Math.max(...gaps)),
  };
}

async function waitDone(page: Page, timeoutMs: number): Promise<number> {
  await page.waitForFunction(() => (window as unknown as { __bench: Bench }).__bench.done.length > 0, null, { timeout: timeoutMs });
  return (await bench(page)).done[0]!;
}

/** Type `n` keys, one every `gapMs`, and wait for their echoes. */
async function typeKeys(page: Page, n: number, gapMs: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('abcdefghijklmnopqrstuvwxyz'[i % 26]!);
    await sleep(gapMs);
  }
}

const echoStats = (b: Bench) => ({
  arrived: stat(b.echo.map((e) => e.arrived - e.sent)),
  drawn: stat(b.echo.map((e) => e.drawn - e.sent)),
});

async function main(): Promise<void> {
  const work = new WorkEnv();
  const results: Record<string, unknown[]> = {};
  const add = (name: string, value: unknown) => {
    (results[name] ??= []).push(value);
    console.log(name, JSON.stringify(value));
  };
  const WEBKIT = arg('browser', 'chromium') === 'webkit';
  const browser = WEBKIT
    ? await webkit.launch({ headless: !flag('headed') })
    : await chromium.launch({
        headless: !flag('headed'),
        // The full browser's headless mode, not the headless shell: it has the GPU.
        channel: 'chromium',
        // A real GPU in headless too: the app refuses WebGL on a software rasterizer (webgl-gate.ts).
        args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
      });
  try {
    work.setup(['bench/a', 'bench/b', 'bench/c']);
    const config = path.join(work.workDir, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(config, 'utf-8')) as Record<string, unknown>;
    cfg.aiCommand = `node ${path.join(HERE, 'bench-ai.cjs')}`;
    fs.writeFileSync(config, JSON.stringify(cfg, null, 2));
    work.env.BENCH_FLOOD_LINES = String(FLOOD_LINES);
    // --host-prof <dir>: a CPU profile of every node process it starts (the PTY host's is the big one), written as each exits.
    if (arg('host-prof', '')) work.env.NODE_OPTIONS = `--cpu-prof --cpu-prof-dir=${arg('host-prof', '')}`;
    await work.startWeb();
    const a = work.sessionId('app', 'bench/a');
    const b = work.sessionId('app', 'bench/b');
    // A third session is working, as one usually is: its row's spinner turns in the rail (--quiet-page: it doesn't).
    if (!flag('quiet-page')) {
      work.hook('status-prompt', { cwd: work.worktreePath('bench/c'), prompt: 'Run the migration' });
      work.fakeClaude('bench/c', 'busy');
    }

    for (let run = 0; run < RUNS; run++) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
      const page = await context.newPage();
      await page.addInitScript({ path: path.join(HERE, 'instrument.js') });
      page.on('pageerror', (e) => console.error('page error:', e.message));
      if (THROTTLE > 1 && !WEBKIT) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
      }
      const term = page.locator('.wd-pty-host .xterm').first();

      // Open: navigation to the first screen's bytes, and to the first draw after them.
      const t0 = Date.now();
      await page.goto(`${work.url}#/s/${a}/term`);
      await term.waitFor({ state: 'visible' });
      await work.waitForScreen(a, 'BENCH-AI READY');
      await page.waitForFunction(() => (window as unknown as { __bench: Bench }).__bench.firstDraw > 0 || performance.now() > 8000);
      const opened = await bench(page);
      if (ONLY.has('open')) {
        add('open', {
          firstScreen: round(opened.firstScreen),
          firstDraw: round(opened.firstDraw),
          wall: Date.now() - t0,
          webgl: opened.draws > 0,
        });
      }
      await term.click();
      await sleep(300);

      if (ONLY.has('echo')) {
        await reset(page, false);
        await typeKeys(page, 60, 50);
        await sleep(200);
        add('echo-idle', echoStats(await bench(page)));
      }

      if (ONLY.has('stream')) {
        // A key's echo while the agent repaints: every 16 ms, and every 100 ms (a spinner). No frame loop here.
        for (const [name, key] of [
          ['echo-stream-16ms', 'Control+b'],
          ['echo-stream-100ms', 'Control+g'],
        ] as const) {
          await reset(page, false);
          await page.keyboard.press(key);
          await sleep(300);
          await typeKeys(page, 60, 60);
          await waitDone(page, 30_000);
          add(name, echoStats(await bench(page)));
          await sleep(200);
        }
        // The frames it draws, with nobody typing.
        await reset(page, true);
        await page.keyboard.press('Control+b');
        await waitDone(page, 30_000);
        const s = await bench(page);
        add('stream-frames', { frames: frames(s.frames), long: stat(s.long.length ? s.long : [0]) });
        await sleep(200);
      }

      if (ONLY.has('scroll')) {
        await reset(page, false);
        await page.keyboard.press('Control+e');
        await waitDone(page, 30_000);
        await sleep(300);
        await reset(page, true);
        const box = (await term.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        for (let i = 0; i < 120; i++) {
          await page.mouse.wheel(0, i < 60 ? -120 : 120);
          await sleep(16);
        }
        await sleep(200);
        const s = await bench(page);
        add('scroll', { frames: frames(s.frames), long: stat(s.long.length ? s.long : [0]) });
        await page.keyboard.press('Enter');
      }

      if (ONLY.has('flood')) {
        // --profile: where the main thread's time goes during the flood (self time by function, top 25, and idle).
        const prof = flag('profile') && !WEBKIT ? await context.newCDPSession(page) : null;
        if (prof) {
          await prof.send('Profiler.enable');
          await prof.send('Profiler.setSamplingInterval', { interval: 200 });
          await prof.send('Profiler.start');
        }
        await reset(page, !flag('no-frames'));
        const started = await page.evaluate(() => performance.now());
        await page.keyboard.press('Control+a');
        // Type through it: the echo is what a flood costs you.
        const typing = (async () => {
          await sleep(150);
          await typeKeys(page, 20, 100);
        })();
        const doneAt = await waitDone(page, 180_000);
        // Drawn: the first draw after the last frame arrived. (Not "the draws went quiet": the keys typed through the
        // flood are echoed, and drawn, for two seconds, which once read as a flood that took 2.1 s to draw.)
        await page.waitForFunction((t) => (window as unknown as { __bench: Bench }).__bench.lastDraw > t, doneAt);
        const drawnAt = (await bench(page)).lastDraw;
        await typing;
        const s = await bench(page);
        if (prof) {
          const { profile } = (await prof.send('Profiler.stop')) as {
            profile: {
              nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[];
              samples: number[];
              timeDeltas: number[];
            };
          };
          const name = new Map(
            profile.nodes.map((n) => [
              n.id,
              `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop() ?? ''}:${n.callFrame.lineNumber}`,
            ]),
          );
          const self = new Map<string, number>();
          profile.samples.forEach((id, i) => self.set(name.get(id)!, (self.get(name.get(id)!) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000));
          const top = [...self.entries()].sort((x, y) => y[1] - x[1]).slice(0, 25);
          console.log('profile (ms self):\n' + top.map(([k, v]) => `${Math.round(v).toString().padStart(6)}  ${k}`).join('\n'));
        }
        const heap = await page.evaluate(
          () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0,
        );
        add('flood', {
          lines: FLOOD_LINES,
          mb: round(s.bytes / 1e6),
          arrivedMs: round(doneAt - started, 0),
          drawnMs: round(drawnAt - started, 0),
          echo: s.echo.length ? echoStats(s) : null,
          frames: frames(s.frames),
          long: stat(s.long.length ? s.long : [0]),
          heapMb: round(heap / 1e6),
        });
      }

      if (ONLY.has('open')) {
        // Switch to another session and back: how long until the terminal shown draws.
        await page.goto(`${work.url}#/s/${b}/term`);
        await work.waitForScreen(b, 'BENCH-AI READY');
        await sleep(500);
        const before = await page.evaluate(() => performance.now());
        await page.evaluate((id) => (location.hash = `#/s/${id}/term`), a);
        await page.waitForFunction((t) => (window as unknown as { __bench: Bench }).__bench.lastDraw > t, before);
        add('switch', { drawnMs: round((await bench(page)).lastDraw - before) });
        // Reload: the whole page again, with the session's history to replay.
        await reset(page, false);
        const r0 = Date.now();
        await page.reload();
        await page.waitForFunction(() => (window as unknown as { __bench: Bench }).__bench.firstDraw > 0 || performance.now() > 8000);
        const re = await bench(page);
        const sock = (re as unknown as { sockets?: { made: number; open: number; first: number }[] }).sockets?.at(-1);
        add('reload', {
          firstScreen: round(re.firstScreen),
          firstDraw: round(re.firstDraw),
          // The terminal's socket: made, open, its first frame — the gap from open to first is the host taking the screen.
          socket: sock ? [round(sock.made), round(sock.open), round(sock.first)] : null,
          wall: Date.now() - r0,
        });
      }
      await context.close();
      // A fresh agent for the next run.
      work.work(['restart', 'app', 'bench/a']);
      await sleep(500);
    }
  } finally {
    await browser.close();
    await work.dispose();
  }
  const out = arg('out', '');
  if (out) fs.writeFileSync(out, JSON.stringify({ label: arg('label', ''), throttle: THROTTLE, runs: RUNS, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
