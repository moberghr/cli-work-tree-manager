/**
 * Why a key's echo comes a frame late on a page that animates: a bare page, an echoing socket, and one thing varied.
 * After a key press Chromium runs the next frame before it hands the page the socket's message, whenever a frame
 * is on its way: a requestAnimationFrame loop, or any CSS animation, the compositor's own included. A worker's
 * socket doesn't help: its message to the page waits the same way.
 *
 *   npx tsx scripts/terminal-bench/frame-deferral.ts        (opens a browser window)
 */
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { chromium } from '@playwright/test';

const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]! * 10) / 10;
  return `p50=${at(0.5)} p90=${at(0.9)} max=${at(1)}`;
};
const WORKER = `let ws; onmessage = (e) => { if (e.data.port) { ws = new WebSocket('ws://127.0.0.1:' + e.data.port + '/'); ws.binaryType='arraybuffer'; ws.onopen = () => postMessage('open'); ws.onmessage = (m) => postMessage(m.data, [m.data]); } else ws.send(e.data); };`;
const server = http.createServer((q, r) => {
  if (q.url === '/w.js') {
    r.setHeader('content-type', 'text/javascript');
    return r.end(WORKER);
  }
  r.setHeader('content-type', 'text/html');
  r.end(
    '<!doctype html><style>@keyframes sp{to{transform:rotate(360deg)}} .sp{animation:sp 1s linear infinite;width:20px;height:20px;background:red} @keyframes op{50%{opacity:.3}} .op{animation:op 1s infinite;width:20px;height:20px;background:blue} @keyframes bg{50%{background:green}} .bg{animation:bg 1s infinite;width:20px;height:20px;background:blue}</style><body><textarea id=t></textarea><div id=d>x</div><div id=a></div></body>',
  );
});
const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => ws.on('message', (d) => ws.send(d, { binary: true })));
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as { port: number }).port;

const browser = await chromium.launch({ headless: false, channel: 'chromium', args: ['--use-angle=metal', '--enable-gpu'] });
for (const variant of ['plain', 'loop', 'css-transform', 'css-opacity', 'css-background', 'svg-transform', 'css-transform+worker']) {
  const page = await browser.newPage();
  await page.addInitScript('window.__name = (f) => f');
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.evaluate(
    async ({ port, variant }) => {
      const w = window as unknown as Record<string, any>;
      w.msg = [];
      w.shown = [];
      w.framesBefore = [];
      let sent = 0;
      let frames = 0;
      const tick = () => {
        frames++;
        requestAnimationFrame(tick);
      };
      if (variant === 'loop') requestAnimationFrame(tick);
      const A = document.getElementById('a')!;
      if (variant.startsWith('css-transform')) A.className = 'sp';
      if (variant === 'css-opacity') A.className = 'op';
      if (variant === 'css-background') A.className = 'bg';
      if (variant === 'svg-transform')
        A.innerHTML =
          '<svg class="sp" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="none" stroke="red" stroke-dasharray="20 40"/></svg>';
      let framesAtSend = 0;
      const got = () => {
        if (!sent) return;
        const s = sent;
        sent = 0;
        w.msg.push(performance.now() - s);
        w.framesBefore.push(frames - framesAtSend);
        // Shown: the next frame after it arrived.
        requestAnimationFrame(() => w.shown.push(performance.now() - s));
      };
      let send: (d: string) => void;
      if (variant.includes('worker')) {
        const worker = new Worker('/w.js');
        await new Promise<void>((r) => {
          worker.onmessage = () => r();
          worker.postMessage({ port });
        });
        worker.onmessage = got;
        send = (d) => worker.postMessage(d);
      } else {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
        ws.binaryType = 'arraybuffer';
        await new Promise((r) => (ws.onopen = r));
        ws.onmessage = got;
        send = (d) => ws.send(d);
      }
      document.getElementById('t')!.addEventListener('keydown', () => {
        sent = performance.now();
        framesAtSend = frames;
        if (variant.includes('defer-send')) queueMicrotask(() => send('x'));
        else send('x');
        if (variant.includes('raf')) requestAnimationFrame(() => {});
        if (variant === 'dom') document.getElementById('d')!.textContent = String(sent);
      });
    },
    { port, variant },
  );
  await page.click('#t');
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('a');
    await page.waitForTimeout(37);
  }
  const r = await page.evaluate(() => ({ msg: (window as any).msg, shown: (window as any).shown, fb: (window as any).framesBefore }));
  const late = r.fb.filter((n: number) => n > 0).length;
  console.log(
    variant.padEnd(16),
    '| key→msg',
    stat(r.msg),
    '| key→next frame after msg',
    stat(r.shown),
    `| msg came after a frame: ${late}/${r.fb.length}`,
  );
  await page.close();
}
await browser.close();
server.close();
process.exit(0);
