import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let configDir: string;
vi.mock('../../src/core/platform/config.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/platform/config.js')>()),
  getConfigDir: () => configDir,
}));

import { stopHost } from '../../src/commands/pty-host.js';
import { looksLikeHost } from '../../src/core/pty/host-control.js';
import { PROTOCOL_VERSION } from '../../src/core/pty/pty-host-protocol.js';
import { pendingInterrupted, recordInterrupted } from '../../src/core/pty/restart-carry-on.js';

let server: http.Server | null = null;
async function fakeHost(reportPid: number, token = 'tok'): Promise<number> {
  server = http.createServer((req, res) => {
    if (req.headers['x-work-token'] !== token) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: PROTOCOL_VERSION, pid: reportPid }));
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return (server.address() as { port: number }).port;
}
const infoFile = () => path.join(configDir, 'pty-host.json');
const writeInfo = (pid: number, port: number, token = 'tok') =>
  fs.writeFileSync(infoFile(), JSON.stringify({ pid, port, token, version: PROTOCOL_VERSION }));

beforeEach(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-stop-'));
});
afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = null;
  fs.rmSync(configDir, { recursive: true, force: true });
});

describe('dirigent pty-host --stop only kills a verified host (reviewed bug)', () => {
  it('kills the host that answers with the recorded pid, and removes the file', async () => {
    const kill = vi.fn(() => true);
    writeInfo(4242, await fakeHost(4242));
    expect(await stopHost(kill)).toBe('stopped');
    expect(kill).toHaveBeenCalledWith(4242);
    expect(fs.existsSync(infoFile())).toBe(false);
  });

  it('notes which of its sessions it interrupts BEFORE the kill, from the host itself (restart-carry-on.ts); a stale file notes nothing', async () => {
    const order: string[] = [];
    const kill = vi.fn((pid: number) => {
      order.push(`kill ${pid}`);
      return true;
    });
    const noteInterrupted = vi.fn(async (info: { pid: number }) => (order.push(`note ${info.pid}`), [] as string[]));
    writeInfo(4242, await fakeHost(4242));
    expect(await stopHost(kill, 5000, { noteInterrupted })).toBe('stopped');
    expect(order).toEqual(['note 4242', 'kill 4242']);
    await new Promise<void>((r) => server!.close(() => r()));
    const port = await fakeHost(1);
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    writeInfo(4242, port);
    const note2 = vi.fn(async () => [] as string[]);
    expect(
      await stopHost(
        vi.fn(() => true),
        5000,
        { noteInterrupted: note2 },
      ),
    ).toBe('stale-file');
    expect(note2).not.toHaveBeenCalled();
  });

  it('review: a kill that fails takes what it noted out again — those sessions were never interrupted', async () => {
    writeInfo(4242, await fakeHost(4242));
    const noteInterrupted = vi.fn(async () => {
      recordInterrupted(['s1', 's2']);
      return ['s1', 's2'];
    });
    expect(
      await stopHost(
        vi.fn(() => false),
        5000,
        { noteInterrupted },
      ),
    ).toBe('failed');
    expect(pendingInterrupted()).toEqual([]);
  });

  it('a stale file (nothing listening — e.g. after a reboot, pid reused) kills NOTHING', async () => {
    const kill = vi.fn(() => true);
    const port = await fakeHost(1);
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
    writeInfo(4242, port);
    expect(await stopHost(kill)).toBe('stale-file');
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(infoFile())).toBe(false);
  });

  it('a listener that is not our host (wrong token) or reports another pid kills nothing', async () => {
    const kill = vi.fn(() => true);
    writeInfo(4242, await fakeHost(4242, 'someone-else'));
    expect(await stopHost(kill)).toBe('stale-file');
    await new Promise<void>((r) => server!.close(() => r()));
    writeInfo(4242, await fakeHost(9999));
    expect(await stopHost(kill)).toBe('stale-file');
    expect(kill).not.toHaveBeenCalled();
  });

  it('no discovery file → not running', async () => {
    expect(await stopHost(vi.fn())).toBe('not-running');
  });
});

describe('a busy host is not mistaken for a stale file (reviewed bug)', () => {
  it('no answer in time → unresponsive: the file is KEPT and nothing is killed', async () => {
    const kill = vi.fn(() => true);
    // Accepts the connection but never answers (a host busy restoring).
    const hung: http.ServerResponse[] = [];
    server = http.createServer((_req, res) => {
      hung.push(res);
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    writeInfo(4242, (server.address() as { port: number }).port);
    expect(await stopHost(kill, 300)).toBe('unresponsive');
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(infoFile())).toBe(true);
    for (const res of hung) res.destroy();
  });
});

describe('stopHost --force: a hung host', () => {
  const hungHost = async () => {
    const hung: http.ServerResponse[] = [];
    server = http.createServer((_req, res) => void hung.push(res));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
    writeInfo(4242, (server.address() as { port: number }).port);
    return () => hung.forEach((r) => r.destroy());
  };

  it("is stopped when its process proves to be work's PTY host; the file goes", async () => {
    const release = await hungHost();
    const kill = vi.fn(() => true);
    const isOurHost = vi.fn(async (pid: number) => pid === 4242);
    expect(await stopHost(kill, 300, { force: true, isOurHost })).toBe('stopped');
    expect(kill).toHaveBeenCalledWith(4242);
    expect(fs.existsSync(infoFile())).toBe(false);
    release();
  });

  it('is left alone when its pid now belongs to something else, and without --force', async () => {
    const release = await hungHost();
    const kill = vi.fn(() => true);
    expect(await stopHost(kill, 300, { force: true, isOurHost: async () => false })).toBe('unresponsive');
    expect(await stopHost(kill, 300, { isOurHost: async () => true })).toBe('unresponsive');
    expect(kill).not.toHaveBeenCalled();
    expect(fs.existsSync(infoFile())).toBe(true);
    release();
  });
});

describe('looksLikeHost: the recorded pid runs `dirigent pty-host`', () => {
  it('a host, from the runtime copy or a checkout; not a --stop / --restart / --status call, nor anything else', () => {
    expect(
      looksLikeHost('"C:\\Users\\me\\.work\\runtime\\2.8.0\\node.exe" C:\\Users\\me\\.work\\runtime\\2.8.0\\dist\\bin.js pty-host'),
    ).toBe(true);
    expect(looksLikeHost('node /usr/lib/node_modules/@moberg_hr/work-tree/dist/bin.js pty-host')).toBe(true);
    expect(looksLikeHost('node dist/bin.js pty-host --restart --force')).toBe(false);
    expect(looksLikeHost('node dist/bin.js pty-host --status')).toBe(false);
    expect(looksLikeHost('node dist/bin.js web --no-open')).toBe(false);
    expect(looksLikeHost('node my-pty-host-thing.js')).toBe(false);
    expect(looksLikeHost(null)).toBe(false);
  });
});
