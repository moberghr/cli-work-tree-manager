import http from 'node:http';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * The browser ↔ PTY-host relay. Reviewed bug: if the browser left while
 * ensurePty() was still starting the host, the upstream opened afterwards
 * was never closed — a leaked host connection with a live subscriber.
 */

let hostUrl = '';
let ensureDelay = 0;
let spawns = 0;
/** What each ensurePty was asked with (the grid a start takes). */
const ensured: unknown[][] = [];
/** What the next start throws (a refused one), once. */
let ensureError: Error | null = null;
vi.mock('../../src/core/pty/pty-pool.js', () => ({
  ensurePty: async (...args: unknown[]) => {
    ensured.push(args);
    spawns++;
    await new Promise((r) => setTimeout(r, ensureDelay));
    const err = ensureError;
    ensureError = null;
    if (err) throw err;
    return hostUrl;
  },
  peekPty: () => false,
}));

import {
  attachTerminalWs,
  claudeElsewhere,
  elsewhereStatus,
  ELSEWHERE_ACTIVE_MS,
  ELSEWHERE_IDLE_MS,
  lastStop,
} from '../../src/server/terminal-ws.js';
import type { TerminalElsewhere } from '../../src/core/api-types.js';
import { ackFrame } from '../../src/core/pty/flow-control.js';
import { StartRefusedError } from '../../src/core/pty/start-refused.js';
let elsewhere: TerminalElsewhere | null = null;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

/** A stand-in PTY host that counts connections and echoes input. */
async function fakeHost() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((r) => wss.on('listening', () => r()));
  const conns: WebSocket[] = [];
  /** The address each connection asked for, and the frames it sent. */
  const urls: string[] = [];
  const received: string[] = [];
  wss.on('connection', (ws, req) => {
    conns.push(ws);
    urls.push(req.url ?? '');
    ws.send(JSON.stringify({ type: 'replay', data: '', cols: 80, rows: 24 }));
    ws.on('message', (m) => {
      received.push(m.toString());
      ws.send(Buffer.from('echo:' + m.toString()), { binary: true });
    });
  });
  cleanups.push(() => new Promise<void>((r) => wss.close(() => r())));
  hostUrl = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/ptys/s/attach`;
  return { conns, urls, received, open: () => conns.filter((c) => c.readyState === WebSocket.OPEN).length };
}

async function relay() {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const bridge = attachTerminalWs(server, port, { elsewhere: () => elsewhere });
  cleanups.push(() => {
    bridge.close();
    return new Promise<void>((r) => server.close(() => r()));
  });
  return `ws://127.0.0.1:${port}/ws/sessions/s/terminal`;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('claudeElsewhere — is its Claude running outside the host?', () => {
  const now = Date.parse('2026-09-29T12:00:00Z');
  const idle = (agoMs: number) => ({ state: 'idle' as const, updatedAt: new Date(now - agoMs).toISOString() });

  it('a fresh transcript write, a working or blocked status, or a recent Stop means yes', () => {
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: now - 40_000, status: null }, now)).toMatchObject({
      type: 'elsewhere',
      lastActivity: now - 40_000,
    });
    expect(
      claudeElsewhere({ hasPty: false, lastActivityMs: null, status: { state: 'working', updatedAt: idle(0).updatedAt } }, now),
    ).not.toBeNull();
    // Blocked on a permission prompt: silent for hours, still there.
    expect(
      claudeElsewhere(
        { hasPty: false, lastActivityMs: now - 5 * 3_600_000, status: { state: 'needs_input', updatedAt: idle(5 * 3_600_000).updatedAt } },
        now,
      )?.state,
    ).toBe('needs_input');
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: now - 20 * 60_000, status: idle(20 * 60_000) }, now)).not.toBeNull();
  });

  it('opening a finished session (seen) or an idle nudge moves updatedAt, not the turn’s end: not "elsewhere" (reported)', () => {
    // tmp/dispute-email-check: its turn ended yesterday, you opened it a minute ago.
    const opened = {
      state: 'idle' as const,
      updatedAt: new Date(now - 60_000).toISOString(),
      endedAt: new Date(now - 20 * 3_600_000).toISOString(),
    };
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: now - 20 * 3_600_000, status: opened }, now)).toBeNull();
    // A Stop ten minutes ago still counts.
    expect(
      claudeElsewhere(
        { hasPty: false, lastActivityMs: now - 10 * 60_000, status: { ...opened, endedAt: new Date(now - 10 * 60_000).toISOString() } },
        now,
      ),
    ).not.toBeNull();
  });

  it('the status it is given: the Stop’s own time, else when it went idle — never updatedAt alone', () => {
    const shown = { state: 'idle' as const, updatedAt: '2026-10-02T07:57:01Z', since: '2026-10-01T07:59:03Z' };
    expect(elsewhereStatus({ turnEndedAt: '2026-10-01T08:00:00Z' }, shown)).toEqual({
      state: 'idle',
      updatedAt: shown.updatedAt,
      endedAt: '2026-10-01T08:00:00Z',
      since: shown.since, // when it went into its state: what a working / blocked one is judged by
    });
    expect(elsewhereStatus({}, shown)?.endedAt).toBe(shown.since); // a record from before turnEndedAt
    expect(elsewhereStatus(null, null)).toBeNull();
  });

  it('quiet long enough is unknown, so the tab may spawn; a host PTY never counts as elsewhere', () => {
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: now - ELSEWHERE_ACTIVE_MS - 1, status: null }, now)).toBeNull();
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: now - 2 * 3_600_000, status: idle(ELSEWHERE_IDLE_MS + 1) }, now)).toBeNull();
    expect(
      claudeElsewhere({ hasPty: true, lastActivityMs: now, status: { state: 'working', updatedAt: idle(0).updatedAt } }, now),
    ).toBeNull();
  });

  it('a Claude known to run outside the host counts however quiet it is (no second one on its conversation)', () => {
    const quiet = { hasPty: false, lastActivityMs: now - 9 * 3_600_000, status: null };
    expect(claudeElsewhere(quiet, now)).toBeNull();
    expect(claudeElsewhere({ ...quiet, runningOutside: [{ busy: false }] }, now)).toMatchObject({
      type: 'elsewhere',
      state: null,
      confirmed: true,
    });
    expect(claudeElsewhere({ ...quiet, runningOutside: [{ busy: true }] }, now)?.state).toBe('working');
  });

  it('archived since: the Claude that turn was archiving stopped, so a recent Stop or write means nothing (it once said "running in another terminal")', () => {
    // The turn ended 16 min ago, its last write 15 min ago, then it was archived (14 min ago) and restored.
    const seen = {
      hasPty: false,
      lastActivityMs: now - 15 * 60_000,
      status: { ...idle(16 * 60_000), endedAt: idle(16 * 60_000).updatedAt },
    };
    expect(claudeElsewhere(seen, now)).not.toBeNull(); // nothing known: could be open somewhere
    expect(claudeElsewhere({ ...seen, stoppedAtMs: now - 14 * 60_000 }, now)).toBeNull();
    // A Claude started outside after the archive still shows: by its writes, or for sure by its process.
    expect(claudeElsewhere({ ...seen, lastActivityMs: now - 60_000, stoppedAtMs: now - 14 * 60_000 }, now)).not.toBeNull();
    expect(claudeElsewhere({ ...seen, stoppedAtMs: now - 14 * 60_000, runningOutside: [{ busy: false }] }, now)?.confirmed).toBe(true);
  });

  it('slept since its turn ended (idle sleep at 10 min): opening it starts it again, not "running in another terminal"', () => {
    const slept = {
      hasPty: false,
      lastActivityMs: now - 12 * 60_000,
      status: { ...idle(12 * 60_000), endedAt: idle(12 * 60_000).updatedAt },
    };
    expect(claudeElsewhere(slept, now)).not.toBeNull(); // without the record: inside the half hour, taken for one open elsewhere
    expect(claudeElsewhere({ ...slept, stoppedAtMs: lastStop(NaN, now - 60_000) }, now)).toBeNull();
    // lastStop: the later of the archive and the sleep; none known: null.
    expect(lastStop(now - 5, now - 9)).toBe(now - 5);
    expect(lastStop(NaN, NaN)).toBeNull();
  });

  it('a working record from before the archive stays stale when opening the session moves its updatedAt (seen)', () => {
    const stoppedAtMs = now - 14 * 60_000;
    const working = {
      state: 'working' as const,
      since: new Date(now - 20 * 60_000).toISOString(),
      updatedAt: new Date(now - 60_000).toISOString(),
    };
    expect(claudeElsewhere({ hasPty: false, lastActivityMs: null, status: working, stoppedAtMs }, now)).toBeNull();
    // One that started working after the archive: a Claude somewhere.
    expect(
      claudeElsewhere(
        { hasPty: false, lastActivityMs: null, status: { ...working, since: new Date(now - 60_000).toISOString() }, stoppedAtMs },
        now,
      ),
    ).not.toBeNull();
  });
});

describe('terminal relay', () => {
  it('when the Claude runs elsewhere: sends the frame, spawns nothing; ?force=1 spawns', async () => {
    await fakeHost();
    ensureDelay = 0;
    spawns = 0;
    elsewhere = { type: 'elsewhere', lastActivity: Date.now() - 10_000, state: 'working' };
    try {
      const url = await relay();
      const browser = new WebSocket(url);
      const frames: string[] = [];
      browser.on('message', (d, bin) => {
        if (!bin) frames.push(d.toString());
      });
      const closed = new Promise<number>((r) => browser.on('close', (code) => r(code)));
      expect(await closed).toBe(1000);
      expect(frames.map((f) => JSON.parse(f))).toEqual([elsewhere]);
      expect(spawns).toBe(0);

      const forced = new WebSocket(url + '?force=1');
      await new Promise((r) => forced.on('open', r));
      await sleep(150);
      expect(spawns).toBe(1);
      forced.close();
      await sleep(100);
    } finally {
      elsewhere = null;
    }
  });

  it('waits for a slow elsewhere check (the host list being re-read), and spawns nothing for a browser that left meanwhile', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    spawns = 0;
    const server = http.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    const bridge = attachTerminalWs(server, port, { elsewhere: () => sleep(150).then(() => null) });
    cleanups.push(() => {
      bridge.close();
      return new Promise<void>((r) => server.close(() => r()));
    });
    const url = `ws://127.0.0.1:${port}/ws/sessions/s/terminal`;

    const ok = new WebSocket(url);
    const got: string[] = [];
    ok.on('message', (d, bin) => {
      if (bin) got.push(d.toString());
    });
    await new Promise((r) => ok.on('open', r));
    await sleep(300);
    ok.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await sleep(150);
    expect(got.join('')).toContain('echo:');
    ok.close();
    await sleep(100);

    const leaver = new WebSocket(url);
    await new Promise((r) => leaver.on('open', r));
    leaver.close(); // before the check resolves
    await sleep(300);
    expect(spawns).toBe(1); // only the first
    expect(host.open()).toBe(0);
  });

  it('relays both ways and closes the upstream when the browser leaves', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    const browser = new WebSocket(await relay());
    const got: string[] = [];
    browser.on('message', (d, bin) => {
      if (bin) got.push(d.toString());
    });
    await new Promise((r) => browser.on('open', r));
    await sleep(100);
    browser.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await sleep(150);
    expect(got.join('')).toContain('echo:');
    expect(host.open()).toBe(1);
    browser.close();
    await sleep(150);
    expect(host.open()).toBe(0);
  });

  it('a browser that acks (?flow=1): the host is told it does, and its acks pass through as they are', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    const browser = new WebSocket((await relay()) + '?flow=1');
    const frames: unknown[] = [];
    browser.on('message', (d, bin) => !bin && frames.push(JSON.parse(d.toString())));
    await new Promise((r) => browser.on('open', r));
    await vi.waitFor(() => expect(frames).toHaveLength(1)); // the host's replay: the relay is connected through
    browser.send(ackFrame(5000));
    await vi.waitFor(() => expect(host.received).toEqual([ackFrame(5000)]));
    expect(new URL(host.urls[0], 'ws://h').searchParams.get('flow')).toBe('1');
    browser.close();
  });

  it('a browser that does not ack: the host is not told it does', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    const browser = new WebSocket(await relay());
    await new Promise((r) => browser.on('open', r));
    await vi.waitFor(() => expect(host.urls).toEqual(['/ptys/s/attach']));
    browser.close();
  });

  it('a browser stating its grid (?cols&rows): the host is told it, and an agent it starts starts at it', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    ensured.length = 0;
    const browser = new WebSocket((await relay()) + '?flow=1&cols=133&rows=41');
    await new Promise((r) => browser.on('open', r));
    await vi.waitFor(() => expect(host.urls).toHaveLength(1));
    const params = new URL(host.urls[0], 'ws://h').searchParams;
    expect([params.get('flow'), params.get('cols'), params.get('rows')]).toEqual(['1', '133', '41']);
    expect(ensured.at(-1)).toEqual(['s', { grid: { cols: 133, rows: 41 } }]);
    browser.close();
  });

  it('a grid that is not one is not passed on: the host attaches and starts as before', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    ensured.length = 0;
    const browser = new WebSocket((await relay()) + '?cols=1&rows=99999');
    await new Promise((r) => browser.on('open', r));
    await vi.waitFor(() => expect(host.urls).toEqual(['/ptys/s/attach']));
    expect(ensured.at(-1)).toEqual(['s', {}]);
    browser.close();
  });

  it('a browser reconnecting with its screen kept (?resume=): the host is told it as it is, nothing is started, no "elsewhere"', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    ensured.length = 0;
    elsewhere = { type: 'elsewhere', lastActivity: Date.now() - 10_000, state: 'working' };
    try {
      const browser = new WebSocket((await relay()) + '?flow=1&cols=80&rows=24&resume=abcdef0123456789-1234-80x24');
      const frames: unknown[] = [];
      browser.on('message', (d, bin) => !bin && frames.push(JSON.parse(d.toString())));
      await new Promise((r) => browser.on('open', r));
      await vi.waitFor(() => expect(frames).toHaveLength(1)); // the host's replay
      const params = new URL(host.urls[0], 'ws://h').searchParams;
      expect([params.get('flow'), params.get('cols'), params.get('rows'), params.get('resume')]).toEqual([
        '1',
        '80',
        '24',
        'abcdef0123456789-1234-80x24',
      ]);
      expect(ensured.at(-1)).toEqual(['s', { grid: { cols: 80, rows: 24 }, attachOnly: true }]);
      // The host's frames, not an "elsewhere" one.
      expect(frames).toEqual([{ type: 'replay', data: '', cols: 80, rows: 24 }]);
      browser.close();
    } finally {
      elsewhere = null;
    }
  });

  it('a position that is not one is not passed on: the browser attaches as before', async () => {
    const host = await fakeHost();
    ensureDelay = 0;
    ensured.length = 0;
    const browser = new WebSocket((await relay()) + '?resume=nonsense');
    await new Promise((r) => browser.on('open', r));
    await vi.waitFor(() => expect(host.urls).toEqual(['/ptys/s/attach']));
    expect(ensured.at(-1)).toEqual(['s', {}]);
    browser.close();
  });

  it('a refused start says why, and whether it is final (its folder is gone: the tab stops trying again)', async () => {
    ensureDelay = 0;
    const url = await relay();
    const said = async (err: Error) => {
      ensureError = err;
      const browser = new WebSocket(url);
      const frames: string[] = [];
      browser.on('message', (d, bin) => {
        if (!bin) frames.push(d.toString());
      });
      expect(await new Promise<number>((r) => browser.on('close', (code) => r(code)))).toBe(1011);
      return frames.map((f) => JSON.parse(f) as unknown);
    };
    expect(await said(new StartRefusedError('its folder is gone (/wt/x)'))).toEqual([
      { type: 'error', message: 'its folder is gone (/wt/x)', final: true },
    ]);
    expect(await said(new Error('the PTY host could not be started'))).toEqual([
      { type: 'error', message: 'the PTY host could not be started' },
    ]);
  });

  it('a browser that leaves while the host is still starting never gets an upstream', async () => {
    const host = await fakeHost();
    ensureDelay = 300;
    const browser = new WebSocket(await relay());
    await new Promise((r) => browser.on('open', r));
    browser.close(); // user switched sessions before the host was ready
    await sleep(600);
    expect(host.conns).toHaveLength(0);
  });
});
