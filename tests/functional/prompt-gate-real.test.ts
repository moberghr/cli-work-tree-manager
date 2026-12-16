import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { killTree, runAll } from './fixtures/processes.js';
import { PtyRegistry } from '../../src/core/pty/pty-registry.js';
import { startPtyHost } from '../../src/core/pty/pty-host.js';
import { PtyHostClient } from '../../src/core/pty/pty-host-client.js';
import { AFTER_TYPED_MS, QUIET_MS } from '../../src/core/pty/prompt-gate.js';
import type { AiToolSpec } from '../../src/core/platform/ai-launcher.js';

/**
 * Dirigent's own typing through the real PTY host (prompt-gate.ts): its HTTP `/type`, a person typing over the attach
 * WebSocket, a real pty and its line discipline, with a line-echo script as the agent. It has no screen reader, so the
 * host follows the keys (`DraftRecord`). Nothing mocked but which program runs.
 */
const ECHO_AI = path.resolve(__dirname, 'fixtures/echo-ai.cjs');
const tool = { cmd: 'node', baseArgs: [ECHO_AI], resumeFlag: '--continue', promptFileFlag: '', promptFlag: '' } as unknown as AiToolSpec;

let dir: string;
const cleanup: Array<() => void | Promise<void>> = [];
const pids = new Set<number>();
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-func-'));
  fs.mkdirSync(path.join(dir, 'wt'));
});
afterEach(async () => {
  try {
    await runAll(cleanup.splice(0).reverse());
  } finally {
    for (const pid of pids) killTree(pid);
    pids.clear();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 15_000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}

describe('Dirigent typing into a terminal someone types in (real PTY host)', () => {
  it('never over a draft or while you type; your keys during its typing go after its Enter', async () => {
    const registry = new PtyRegistry({ sessionsPath: path.join(dir, 'pty-sessions.json'), hasConversation: () => false });
    const host = await startPtyHost({ registry, restore: false, writeInfo: false });
    cleanup.push(() => host.stop());
    cleanup.push(async () => {
      for (const p of registry.list()) pids.add(p.pid);
      await Promise.all(registry.list().map((p) => registry.kill(p.id)));
    });
    const client = new PtyHostClient(host.info);
    expect(await client.features()).toContain('type');
    await client.spawn('s', { cwd: path.join(dir, 'wt'), tool });

    let out = '';
    const ws = new WebSocket(client.attachUrl('s'));
    cleanup.push(() => ws.close());
    ws.on('message', (data, binary) => {
      if (binary) out += data.toString();
    });
    await new Promise((r) => ws.once('open', r));
    await waitFor(() => out.includes('fake-ai ready'), 15_000, 'banner');
    const type = (text: string) => ws.send(JSON.stringify({ type: 'input', data: text }));

    // Nobody typed: typed in, submitted.
    expect(await client.typeIn('s', 'first note')).toEqual({ typed: true });
    await waitFor(() => out.includes('echo:first note'), 10_000, 'first note');
    await sleep(AFTER_TYPED_MS + 400);

    // You start a message: refused while you type, then because a draft is there.
    type('half a mess');
    await waitFor(() => out.includes('half a mess'), 10_000, 'your keys echoed');
    expect(await client.typeIn('s', 'NOTE')).toEqual({ typed: false, why: 'typing' });
    await sleep(QUIET_MS + 100);
    expect(await client.typeIn('s', 'NOTE')).toEqual({ typed: false, why: 'draft' });
    // You send it: the draft is gone, it's yours alone, and nothing of Dirigent's was joined to it.
    type('age\r');
    await waitFor(() => out.includes('echo:half a message'), 10_000, 'your message');
    await sleep(QUIET_MS + 100);
    expect(await client.typeIn('s', 'NOTE')).toEqual({ typed: true });
    await waitFor(() => out.includes('echo:NOTE'), 10_000, 'the note');
    await sleep(AFTER_TYPED_MS + 400);

    // The race: a key the moment after the check lands after Dirigent's Enter, as a line of its own.
    const typing = client.typeIn('s', 'raced note');
    await sleep(20);
    type('zz\r');
    expect(await typing).toEqual({ typed: true });
    await waitFor(() => out.includes('echo:zz'), 10_000, 'your keys after');
    expect(out).toContain('echo:raced note');
    expect(out).not.toMatch(/echo:raced notezz|echo:zzraced/);
    expect(out.indexOf('echo:raced note')).toBeLessThan(out.indexOf('echo:zz'));
  }, 60_000);

  it('an answer from the dashboard goes through the same gate: refused while you type, then by its agent’s own reading', async () => {
    const registry = new PtyRegistry({ sessionsPath: path.join(dir, 'pty-sessions.json'), hasConversation: () => false });
    const host = await startPtyHost({ registry, restore: false, writeInfo: false });
    cleanup.push(() => host.stop());
    cleanup.push(async () => {
      for (const p of registry.list()) pids.add(p.pid);
      await Promise.all(registry.list().map((p) => registry.kill(p.id)));
    });
    const client = new PtyHostClient(host.info);
    expect(await client.features()).toContain('answer');
    await client.spawn('s', { cwd: path.join(dir, 'wt'), tool });
    let out = '';
    const ws = new WebSocket(client.attachUrl('s'));
    cleanup.push(() => ws.close());
    ws.on('message', (data, binary) => {
      if (binary) out += data.toString();
    });
    await new Promise((r) => ws.once('open', r));
    await waitFor(() => out.includes('fake-ai ready'), 15_000, 'banner');
    const spec = { request: { tool: 'Bash', detail: 'x' }, keys: ['\r'] };
    ws.send(JSON.stringify({ type: 'input', data: 'hal' }));
    await waitFor(() => out.includes('hal'), 10_000, 'your keys echoed');
    expect(await client.answer('s', spec)).toEqual({ answered: false, why: 'typing' });
    await sleep(QUIET_MS + 100);
    // The stand-in has no permission prompt Dirigent can read: never answered by keys, nothing written.
    expect(await client.answer('s', spec)).toEqual({ answered: false, why: 'no-reader' });
    await sleep(300);
    expect(out).not.toContain('echo:hal');
  }, 60_000);
});
