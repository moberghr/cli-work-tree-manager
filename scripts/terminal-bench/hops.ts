/**
 * A key's echo without a browser: straight through node-pty (the floor), and through the PTY host's socket.
 *   npx tsx scripts/terminal-bench/hops.ts [--samples 200]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pty from 'node-pty';
import { WebSocket } from 'ws';
import { WorkEnv } from '../../e2e/fixtures.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const AGENT = path.join(HERE, 'bench-ai.cjs');
const i = process.argv.indexOf('--samples');
const SAMPLES = i >= 0 ? Number(process.argv[i + 1]) : 200;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (p: number) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]! * 100) / 100;
  return { n: s.length, p50: at(0.5), p90: at(0.9), p99: at(0.99), max: at(1) };
};

async function measure(send: (key: string) => void, onOutput: (cb: () => void) => void): Promise<number[]> {
  const samples: number[] = [];
  let sent = 0;
  let got: (() => void) | null = null;
  onOutput(() => {
    if (!sent) return;
    samples.push(performance.now() - sent);
    sent = 0;
    got?.();
  });
  await sleep(500);
  for (let n = 0; n < SAMPLES; n++) {
    const echoed = new Promise<void>((r) => (got = r));
    sent = performance.now();
    send('abcdefghij'[n % 10]!);
    await Promise.race([echoed, sleep(1000)]);
    await sleep(20 + Math.random() * 20);
  }
  return samples;
}

async function main(): Promise<void> {
  const direct = pty.spawn(process.execPath, [AGENT], { cols: 120, rows: 40, env: process.env as Record<string, string> });
  const floor = await measure(
    (k) => direct.write(k),
    (cb) => void direct.onData(cb),
  );
  direct.kill();
  console.log('node-pty', JSON.stringify(stat(floor)));

  const work = new WorkEnv();
  try {
    work.setup(['bench/a']);
    const config = path.join(work.workDir, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(config, 'utf-8')) as Record<string, unknown>;
    cfg.aiCommand = `node ${AGENT}`;
    fs.writeFileSync(config, JSON.stringify(cfg, null, 2));
    await work.startWeb();
    const id = work.sessionId('app', 'bench/a');
    work.work(['start', 'app', 'bench/a']);
    await work.waitForScreen(id, 'BENCH-AI READY');
    const info = work.hostInfo()!;
    for (const query of ['', '&flow=1']) {
      const ws = new WebSocket(`ws://127.0.0.1:${info.port}/ptys/${id}/attach?token=${info.token}${query}`);
      await new Promise((r) => ws.once('open', r));
      const host = await measure(
        (k) => ws.send(JSON.stringify({ type: 'input', data: k })),
        (cb) =>
          void ws.on('message', (_d, isBinary) => {
            if (isBinary) cb();
          }),
      );
      ws.close();
      console.log(`host${query}`, JSON.stringify(stat(host)));
    }
  } finally {
    await work.dispose();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
