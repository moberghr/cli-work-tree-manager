import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { startPtyHost, type PtyHostHandle } from '../../../src/core/pty/pty-host.js';
import { PtyRegistry, type PtyLike } from '../../../src/core/pty/pty-registry.js';
import { replyParts } from '../../../src/core/pty/terminal-replies.js';
import { ScreenMirror, type SnapshotOptions } from '../../../src/core/pty/screen-mirror.js';
import type { TerminalColors } from '../../../src/core/pty/terminal-colors.js';
import { PtyHostClient } from '../../../src/core/pty/pty-host-client.js';
import { VERSION } from '../../../src/version.js';
import { HIGH_WATERMARK, LOW_WATERMARK, ackFrame, withFlow } from '../../../src/core/pty/flow-control.js';
import { withGrid, type Grid } from '../../../src/core/pty/terminal-size.js';
import { withResume, type ResumePoint } from '../../../src/core/pty/resume.js';

class EchoPty implements PtyLike {
  readonly pty = { pid: 1 };
  exited = false;
  /** What reached it, in order: writes and resizes. */
  readonly log: string[] = [];
  onExit?: (code: number) => void;
  private out?: (d: string) => void;
  setOutputHandler(h?: (d: string) => void) {
    this.out = h;
  }
  write(d: string) {
    this.log.push(`write ${d}`);
    if (d === 'quit') {
      this.exited = true;
      this.onExit?.(3);
      return;
    }
    this.out?.(`echo:${d}`);
  }
  resize(cols: number, rows: number) {
    this.log.push(`resize ${cols}x${rows}`);
  }
  dispose() {
    if (this.exited) return;
    this.exited = true;
    this.onExit?.(0);
  }
}

/** A PTY with a real copy of its screen (ScreenMirror), passing the agent's output on as PtySession does. */
class MirrorPty implements PtyLike {
  readonly pty = { pid: 2 };
  exited = false;
  /** What reached the agent, in order. */
  readonly got: string[] = [];
  onExit?: (code: number) => void;
  readonly mirror = new ScreenMirror(120, 32);
  private out?: (d: string) => void;
  setOutputHandler(h?: (d: string) => void) {
    this.out = h;
  }
  write(d: string) {
    this.got.push(d);
  }
  resize(cols: number, rows: number) {
    this.mirror.resize(cols, rows);
  }
  dispose() {
    if (this.exited) return;
    this.exited = true;
    this.mirror.dispose();
    this.onExit?.(0);
  }
  serialize(opts?: SnapshotOptions) {
    return this.mirror.snapshot(opts);
  }
  serializeSettled(opts?: SnapshotOptions) {
    return this.mirror.snapshotSettled(opts);
  }
  /** The agent exited by itself: its screen stays (PtySession drops it only when disposed). */
  end(code = 0) {
    this.exited = true;
    this.onExit?.(code);
  }
  answerQueries(now: () => boolean, colors: Pick<TerminalColors, 'reply'>) {
    this.mirror.answerQueries({ now, colors, send: (reply) => this.write(reply) });
  }
  /** The agent printed `data`: to the screen's copy, then to the host (PtySession's onData). */
  print(data: string) {
    this.mirror.write(data);
    this.out?.(data);
  }
}

/** A MirrorPty that can stop being read, as PtySession can off Windows (flow control). */
class FlowPty extends MirrorPty {
  paused = false;
  pauses = 0;
  resumes = 0;
  pause() {
    this.paused = true;
    this.pauses++;
  }
  resume() {
    this.paused = false;
    this.resumes++;
  }
}

/** Every PTY the host spawned, newest last. */
const spawned: PtyLike[] = [];
/** What the host spawns: an echo, unless a test wants a screen. */
let makePty: () => PtyLike = () => new EchoPty();
let dir: string;
let host: PtyHostHandle;
let client: PtyHostClient;
const tool = { cmd: 'claude', baseArgs: [], resumeFlag: '--continue' };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-host-'));
  const registry = new PtyRegistry({
    spawner: () => {
      const p = makePty();
      spawned.push(p);
      return p;
    },
    hasConversation: () => false,
    sessionsPath: path.join(dir, 'pty-sessions.json'),
  });
  host = await startPtyHost({ registry, restore: false, writeInfo: false });
  client = new PtyHostClient(host.info);
});
afterEach(async () => {
  await host.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

function attach(id: string, opts: { flow?: boolean; screenOnly?: boolean; grid?: Grid; resume?: ResumePoint } = {}) {
  const url = opts.flow ? withFlow(client.attachUrl(id), { screenOnly: opts.screenOnly }) : client.attachUrl(id);
  const ws = new WebSocket(withResume(withGrid(url, opts.grid), opts.resume));
  const binary: string[] = [];
  const control: unknown[] = [];
  ws.on('message', (d, isBinary) => {
    if (isBinary) binary.push((d as Buffer).toString());
    else control.push(JSON.parse(d.toString()));
  });
  const opened = new Promise<void>((r) => ws.on('open', () => r()));
  const closed = new Promise<void>((r) => ws.on('close', () => r()));
  return { ws, binary, control, opened, closed };
}
const tick = () => new Promise((r) => setTimeout(r, 50));
/** The client was sent its first control frame (the replay): the host has finished attaching it. */
const attached = (...cs: Array<{ control: unknown[] }>) => vi.waitFor(() => cs.forEach((c) => expect(c.control.length).toBeGreaterThan(0)));

describe('PTY host', () => {
  it('rejects requests without the token', async () => {
    const res = await fetch(`http://127.0.0.1:${host.info.port}/ptys`);
    expect(res.status).toBe(403);
  });

  it('says what it supports on /health (the accounts agentEnv, halt / resume): clients ask before relying on them', async () => {
    expect(await client.features()).toEqual(['agentEnv', 'halt', 'tickets', 'type', 'answer', 'loginIds']);
  });

  it('says on /health which release it runs (it outlives updates: the dashboard says when it is older)', async () => {
    expect(await client.workVersion()).toBe(VERSION);
  });

  it('spawns, lists, streams input/output and replays to a second client', async () => {
    await client.spawn('s1', { cwd: dir, tool: tool as never });
    expect((await client.list()).map((p) => p.id)).toEqual(['s1']);

    const a = attach('s1');
    await a.opened;
    a.ws.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await tick();
    expect(a.binary.join('')).toBe('echo:hi');

    const b = attach('s1');
    await b.opened;
    await tick();
    // Late attacher gets the screen as a replay control frame first.
    // The stream and the offset it stands at: where its live output starts (resume.ts).
    expect(b.control[0]).toEqual({
      type: 'replay',
      data: 'echo:hi',
      cols: 120,
      rows: 32,
      stream: expect.stringMatching(/^[0-9a-f]{16}$/),
      offset: 7,
    });
    expect(b.binary.join('')).toBe('');
    expect(await client.write('s1', 'x')).toBe(true);
    await tick();
    expect(a.binary.join('')).toBe('echo:hiecho:x');
    expect(b.binary.join('')).toBe('echo:x');
    a.ws.close();
    b.ws.close();
  });

  it('a dashboard page attaches with a one-time ticket dirigent web got for its origin — never the token', async () => {
    await client.spawn('s1', { cwd: dir, tool: tool as never });
    const page = 'http://127.0.0.1:54989';
    const url = (await client.ticketUrl('s1', page))!;
    expect(url).toMatch(/\/ptys\/s1\/attach\?ticket=[0-9a-f]{48}$/);
    expect(url).not.toContain(host.info.token);
    // The page's own origin, as a browser sends it: it attaches and streams like any client.
    const open = (u: string, origin: string) => {
      const ws = new WebSocket(u, { headers: { Origin: origin } });
      const binary: string[] = [];
      ws.on('message', (d, isBinary) => isBinary && binary.push((d as Buffer).toString()));
      return {
        ws,
        binary,
        result: new Promise<'open' | 'refused'>((r) => {
          ws.on('open', () => r('open'));
          ws.on('error', () => r('refused'));
        }),
      };
    };
    const a = open(url, page);
    expect(await a.result).toBe('open');
    await tick();
    a.ws.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await tick();
    expect(a.binary.join('')).toBe('echo:hi');
    a.ws.close();
    // Once: the same ticket again is refused.
    expect(await open(url, page).result).toBe('refused');
    // Another origin, or no ticket and no token: refused.
    expect(await open((await client.ticketUrl('s1', page))!, 'http://127.0.0.1:1').result).toBe('refused');
    expect(await open(`ws://127.0.0.1:${host.info.port}/ptys/s1/attach`, page).result).toBe('refused');
    // A ticket for one terminal doesn't open another.
    await client.spawn('s2', { cwd: dir, tool: tool as never });
    expect(await open((await client.ticketUrl('s1', page))!.replace('/s1/', '/s2/'), page).result).toBe('refused');
    // Only for a page on this machine; and only dirigent web, with the token, can ask for one.
    expect(await client.ticketUrl('s1', 'https://evil.example')).toBeNull();
    const asked = await fetch(`http://127.0.0.1:${host.info.port}/tickets`, {
      method: 'POST',
      body: JSON.stringify({ id: 's1', origin: page }),
    });
    expect(asked.status).toBe(403);
  });

  it('stops with a terminal still attached — a dashboard tab connected straight here never closes on its own', async () => {
    await client.spawn('s1', { cwd: dir, tool: tool as never });
    const page = 'http://127.0.0.1:54989';
    const ws = new WebSocket((await client.ticketUrl('s1', page))!, { headers: { Origin: page } });
    await new Promise<void>((r) => ws.on('open', () => r()));
    const closed = new Promise<void>((r) => ws.on('close', () => r()));
    const stopped = await Promise.race([host.stop().then(() => 'stopped'), new Promise((r) => setTimeout(() => r('hung'), 3000))]);
    expect(stopped).toBe('stopped');
    await closed; // the tab saw its connection end (and reconnects to the next host)
    // afterEach stops it again: a second stop must not throw.
  });

  it('sends an exit control frame and closes when the PTY exits', async () => {
    await client.spawn('s2', { cwd: dir, tool: tool as never });
    const a = attach('s2');
    await a.opened;
    a.ws.send(JSON.stringify({ type: 'input', data: 'quit' }));
    await a.closed;
    expect(a.control.at(-1)).toEqual({ type: 'exit', code: 3 });
  });

  it('the client used last sets the size: typing in a terminal brings the PTY back to its grid after the app resized it', async () => {
    await client.spawn('s4', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const terminal = attach('s4');
    const app = attach('s4');
    await Promise.all([terminal.opened, app.opened]);
    terminal.ws.send(JSON.stringify({ type: 'resize', cols: 200, rows: 50 }));
    await tick();
    app.ws.send(JSON.stringify({ type: 'resize', cols: 90, rows: 30 })); // the session opened in the app
    await tick();
    expect(pty.log.at(-1)).toBe('resize 90x30');
    terminal.ws.send(JSON.stringify({ type: 'input', data: 'k' }));
    await tick();
    // Its grid first, so the agent redraws for the terminal it's typed in, then the keys.
    expect(pty.log.slice(-2)).toEqual(['resize 200x50', 'write k']);
    terminal.ws.send(JSON.stringify({ type: 'input', data: 'j' }));
    await tick();
    expect(pty.log.at(-1)).toBe('write j'); // the same grid: nothing to resize
    app.ws.send(JSON.stringify({ type: 'input', data: 'x' }));
    await tick();
    expect(pty.log.slice(-2)).toEqual(['resize 90x30', 'write x']);
    // The terminal answering a query, or losing focus, isn't someone using it: the grid stays the app's. Its answer
    // doesn't reach the agent either: the app, used last, answers (terminal-rendering.md, "Who answers a query").
    terminal.ws.send(JSON.stringify({ type: 'input', data: '\x1b[O' }));
    terminal.ws.send(JSON.stringify({ type: 'input', data: '\x1b[?62;22c' }));
    await tick();
    expect(pty.log.slice(-2)).toEqual(['write x', 'write \x1b[O']);
    app.ws.send(JSON.stringify({ type: 'input', data: '\x1b[?1;2c' }));
    await vi.waitFor(() => expect(pty.log.slice(-2)).toEqual(['write \x1b[O', 'write \x1b[?1;2c']));
    terminal.ws.close();
    app.ws.close();
  });

  it('a terminal reply is told from typing', () => {
    for (const reply of [
      '\x1b[I',
      '\x1b[O',
      '\x1b[?1;2c',
      '\x1b[>0;276;0c',
      '\x1b[12;40R',
      '\x1b[?12;40R', // DECXCPR
      '\x1b[0n',
      '\x1b[?1u',
      '\x1b[?2004;1$y',
      '\x1b[8;50;200t',
      '\x1b]11;rgb:0000/0000/0000\x1b\\',
      '\x1b]10;rgb:ffff/ffff/ffff\x07',
      '\x1bP>|xterm.js\x1b\\',
      '\x1b[O\x1b[I',
      '\x1b[<35;10;5M', // the mouse moving, no button down (hovering)
      '\x1b[<39;10;5M\x1b[<35;11;5M', // …with Shift, then without
    ])
      expect(replyParts(reply), JSON.stringify(reply)).not.toBeNull();
    for (const typed of [
      'k',
      '\r',
      '\x1b',
      '\x1b[A',
      '\x1b[200~paste\x1b[201~',
      '\x1b[<0;10;5M', // a click
      '\x1b[<32;12;5M', // a drag (left button down)
      '\x1b[1;2R', // Shift+F3, not a cursor report
      '\x1b[1;5R', // Ctrl+F3
      '\x1b[O' + 'k',
      '\x03',
    ])
      expect(replyParts(typed), JSON.stringify(typed)).toBeNull();
  });

  it('restart: a new agent in place, the attached terminals kept and not told the old one ended', async () => {
    await client.spawn('s5', { cwd: dir, tool: tool as never });
    const before = spawned.at(-1) as EchoPty;
    const a = attach('s5');
    await a.opened;
    expect(await client.restart('s5')).toBe('restarted');
    const after = spawned.at(-1) as EchoPty;
    expect(after).not.toBe(before);
    expect(before.exited).toBe(true);
    a.ws.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await tick();
    expect(after.log).toContain('write hi'); // typed into the new one
    expect(a.binary.join('')).toContain('echo:hi');
    expect(a.control.filter((f) => (f as { type: string }).type === 'exit')).toEqual([]);
    expect((await client.list()).find((p) => p.id === 's5')).toMatchObject({ exited: false, clients: 1 });
    expect(await client.restart('nope')).toBe('not-running');
    a.ws.close();
  });

  it('restart with an agent environment: the host takes it (echoes it applied) and restarts in place; a malformed one is ignored', async () => {
    await client.spawn('s6', { cwd: dir, tool: tool as never, agentEnv: { CLAUDE_CONFIG_DIR: '/acc/old' } });
    const before = spawned.at(-1) as EchoPty;
    expect(await client.restart('s6', { agentEnv: { CLAUDE_CONFIG_DIR: '/acc/new' } })).toBe('restarted');
    expect(before.exited).toBe(true);
    expect(spawned.at(-1)).not.toBe(before);
    // Over the wire, not through the client: a body that isn't an environment change is no change at all (and no "applied").
    const res = await fetch(`http://127.0.0.1:${host.info.port}/ptys/s6/restart`, {
      method: 'POST',
      headers: { 'x-work-token': host.info.token, 'content-type': 'application/json' },
      body: JSON.stringify({ agentEnv: { A: 1 } }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty('agentEnvApplied');
  });

  it('halt keeps the session and its terminals; resume starts it again in place; guards answer', async () => {
    await client.spawn('s7', { cwd: dir, tool: tool as never });
    const before = spawned.at(-1) as EchoPty;
    const a = attach('s7');
    await a.opened;
    expect(await client.halt('s7')).toBe('halted');
    expect(before.exited).toBe(true);
    expect(spawned.at(-1)).toBe(before); // nothing started yet
    expect(a.control.filter((f) => (f as { type: string }).type === 'exit')).toEqual([]);
    expect((await client.list()).find((p) => p.id === 's7')).toMatchObject({ clients: 1 });
    await expect(client.halt('s7')).rejects.toThrow(/already/); // a second halt is refused
    expect(await client.resume('s7', { agentEnv: { CLAUDE_CONFIG_DIR: '/acc/new' } })).toBe('resumed');
    const after = spawned.at(-1) as EchoPty;
    expect(after).not.toBe(before);
    a.ws.send(JSON.stringify({ type: 'input', data: 'hi' }));
    await tick();
    expect(after.log).toContain('write hi');
    expect(await client.resume('s7')).toBe('not-halted');
    expect(await client.halt('nope')).toBe('not-running');
    a.ws.close();
  });

  it('refuses a spawn whose cwd does not exist', async () => {
    await expect(client.spawn('s3', { cwd: path.join(dir, 'nope'), tool: tool as never })).rejects.toThrow(/cwd/);
  });
});

describe('attaching at a size (terminal-rendering.md, "Resizing and attaching at a size")', () => {
  afterEach(() => {
    makePty = () => new EchoPty();
  });

  it('a client stating its grid (?cols&rows) has the PTY resized before its replay, which is drawn at that grid', async () => {
    await client.spawn('g1', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const a = attach('g1', { flow: true, grid: { cols: 100, rows: 30 } });
    await a.opened;
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 100x30']));
    await vi.waitFor(() =>
      expect(a.control[0]).toEqual({ type: 'replay', data: '', cols: 100, rows: 30, stream: expect.any(String), offset: 0 }),
    );
    expect((await client.get('g1'))?.cols).toBe(100);
    a.ws.close();
  });

  it('a client stating none (an older one, a hidden tab) attaches as before: nothing resized, the replay at the PTY grid', async () => {
    await client.spawn('g2', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const a = attach('g2', { flow: true });
    await a.opened;
    await attached(a);
    expect(pty.log).toEqual([]);
    expect(a.control[0]).toEqual({ type: 'replay', data: '', cols: 120, rows: 32, stream: expect.any(String), offset: 0 });
    a.ws.close();
  });

  it('the screen copy is reflowed to the stated grid before the snapshot; nothing lost or doubled around it', async () => {
    /** Says the grid its screen copy had when each snapshot was taken (once what was written before it is parsed). */
    class SizedMirrorPty extends MirrorPty {
      readonly shotsAt: string[] = [];
      override async serializeSettled(opts?: SnapshotOptions) {
        const shot = await super.serializeSettled(opts);
        this.shotsAt.push(`${this.mirror.terminal.cols}x${this.mirror.terminal.rows}`);
        return shot;
      }
    }
    makePty = () => new SizedMirrorPty();
    await client.spawn('g3', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as SizedMirrorPty;
    pty.print('before\r\n');
    const a = attach('g3', { flow: true, grid: { cols: 60, rows: 20 } });
    await a.opened;
    pty.print('after'); // the agent repainting for the new grid, while the snapshot is taken
    await attached(a);
    await vi.waitFor(() => expect((a.binary.join('') + (a.control[0] as { data: string }).data).match(/after/g) ?? []).toHaveLength(1));
    const replay = a.control[0] as { type: string; data: string; cols: number; rows: number };
    expect(replay).toMatchObject({ type: 'replay', cols: 60, rows: 20 });
    expect(pty.shotsAt).toEqual(['60x20']);
    expect((replay.data.match(/before/g) ?? []).length + (a.binary.join('').match(/before/g) ?? []).length).toBe(1);
    expect((replay.data.match(/after/g) ?? []).length + (a.binary.join('').match(/after/g) ?? []).length).toBe(1);
    a.ws.close();
  });

  it('typing re-asserts the stated grid after another client resized the PTY (the one used last sets it)', async () => {
    await client.spawn('g4', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const terminal = attach('g4', { grid: { cols: 200, rows: 50 } });
    await terminal.opened;
    const app = attach('g4');
    await app.opened;
    app.ws.send(JSON.stringify({ type: 'resize', cols: 90, rows: 30 }));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 200x50', 'resize 90x30']));
    terminal.ws.send(JSON.stringify({ type: 'input', data: 'k' }));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 200x50', 'resize 90x30', 'resize 200x50', 'write k']));
    terminal.ws.close();
    app.ws.close();
  });

  it('a resize to a grid the PTY would not take changes nothing: not its size, not the one used last', async () => {
    await client.spawn('g6', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const terminal = attach('g6', { grid: { cols: 200, rows: 50 } });
    await terminal.opened;
    const app = attach('g6');
    await app.opened;
    app.ws.send(JSON.stringify({ type: 'resize', cols: 90, rows: 30 }));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 200x50', 'resize 90x30']));
    terminal.ws.send(JSON.stringify({ type: 'resize', cols: 0, rows: 0 })); // a pane not laid out
    terminal.ws.send(JSON.stringify({ type: 'resize', cols: 2.5, rows: 30 }));
    // Typing in it still brings back its own grid: the bad sizes were never taken for its own (its frames arrive in order, so
    // the input comes after them: the log would show a resize to them before the write).
    terminal.ws.send(JSON.stringify({ type: 'input', data: 'k' }));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 200x50', 'resize 90x30', 'resize 200x50', 'write k']));
    terminal.ws.close();
    app.ws.close();
  });

  it('a redraw frame (⋯ → Reconnect terminal) makes the PTY a row smaller and puts it back: the agent repaints', async () => {
    await client.spawn('g5', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as EchoPty;
    const a = attach('g5', { flow: true });
    await a.opened;
    a.ws.send(JSON.stringify({ type: 'redraw' }));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 120x31']));
    await vi.waitFor(() => expect(pty.log).toEqual(['resize 120x31', 'resize 120x32']), { timeout: 3000 });
    a.ws.close();
  });
});

describe('who answers a query (terminal-rendering.md): exactly one, decided as the output arrives', () => {
  beforeEach(() => {
    makePty = () => new MirrorPty();
  });
  afterEach(() => {
    makePty = () => new EchoPty();
  });
  const input = (c: { ws: WebSocket }, data: string) => c.ws.send(JSON.stringify({ type: 'input', data }));
  const ST = '\x1b\\';

  it('no client attached: the host answers what xterm answers, and colour queries with the tab’s colours — once', async () => {
    await client.spawn('q1', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    pty.print(`\x1b[c\x1b[?2026$p\x1b[6n\x1b[?6n\x1b]11;?${ST}\x1b]10;?;?\x07\x1b]4;1;?${ST}`);
    await vi.waitFor(() =>
      expect(pty.got).toEqual([
        '\x1b[?1;2c',
        '\x1b[?2026;2$y',
        '\x1b[1;1R',
        '\x1b[?1;1R',
        `\x1b]11;rgb:1e1e/1e1e/1e1e${ST}`,
        `\x1b]10;rgb:d4d4/d4d4/d4d4${ST}`,
        `\x1b]11;rgb:1e1e/1e1e/1e1e${ST}`,
        `\x1b]4;1;rgb:cccc/0000/0000${ST}`,
      ]),
    );
    // A colour being set is not a query: only the query after it (the marker that it was parsed) is answered.
    pty.print(`\x1b]11;#ffffff${ST}\x1b[c`);
    await vi.waitFor(() => expect(pty.got).toHaveLength(9));
    expect(pty.got.slice(8)).toEqual(['\x1b[?1;2c']);
  });

  it('clients attached: only the client used last answers (else the first attached), and the host stays silent', async () => {
    await client.spawn('q2', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const a = attach('q2');
    await a.opened;
    const b = attach('q2');
    await b.opened;
    await attached(a, b);
    pty.print('\x1b[c');
    await vi.waitFor(() => expect(a.binary.join('') + b.binary.join('')).toBe('\x1b[c\x1b[c')); // both were sent it…
    input(b, '\x1b[?62;22c');
    input(a, '\x1b[?1;2c');
    await vi.waitFor(() => expect(pty.got).toEqual(['\x1b[?1;2c'])); // …the first attached answered, alone; the host didn't
    b.ws.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 })); // b used now
    await vi.waitFor(() => expect(pty.mirror.terminal.cols).toBe(100));
    pty.print(`\x1b]11;?${ST}`);
    await vi.waitFor(() => expect([a, b].map((c) => c.binary.join('').endsWith(`\x1b]11;?${ST}`))).toEqual([true, true]));
    input(a, `\x1b]11;rgb:0000/0000/0000${ST}`);
    input(b, `\x1b]11;rgb:ffff/ffff/ffff${ST}`);
    await vi.waitFor(() => expect(pty.got.slice(1)).toEqual([`\x1b]11;rgb:ffff/ffff/ffff${ST}`]));
    // Its colours are what the host answers with once nobody is attached.
    a.ws.close();
    b.ws.close();
    await Promise.all([a.closed, b.closed]);
    await tick(); // (the host noticing they left is not visible from here)
    pty.print(`\x1b]11;?${ST}`);
    await vi.waitFor(() => expect(pty.got.slice(2)).toEqual([`\x1b]11;rgb:ffff/ffff/ffff${ST}`]));
  });

  it('typing makes a client the one that answers; reports from any client, and typing with replies in it, still go through', async () => {
    await client.spawn('q3', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const a = attach('q3');
    await a.opened;
    const b = attach('q3');
    await b.opened;
    await attached(a, b);
    input(b, '\x1b[O\x1b[<35;3;3M'); // focus out, the mouse hovering: b not used, but sent on
    input(b, '\x1b[?1;2ck'); // an answer and a key in one frame: whole, never dropped — and b was used
    await vi.waitFor(() => expect(pty.got).toEqual(['\x1b[O\x1b[<35;3;3M', '\x1b[?1;2ck']));
    pty.print('\x1b[5n');
    await vi.waitFor(() => expect(a.binary.join('') + b.binary.join('')).toBe('\x1b[5n\x1b[5n'));
    input(a, '\x1b[0n');
    input(b, '\x1b[3n');
    await vi.waitFor(() => expect(pty.got.slice(2)).toEqual(['\x1b[3n']));
  });

  it('the client answering leaves before it did: the next attached answers what it was sent', async () => {
    await client.spawn('q4', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const a = attach('q4');
    await a.opened;
    const b = attach('q4');
    await b.opened;
    await attached(a, b);
    pty.print('\x1b[c');
    await vi.waitFor(() => expect(a.binary.join('') + b.binary.join('')).toBe('\x1b[c\x1b[c'));
    a.ws.close();
    await a.closed;
    await tick(); // (the host noticing a left is not visible from here)
    input(b, '\x1b[?62;22c');
    await vi.waitFor(() => expect(pty.got).toEqual(['\x1b[?62;22c']));
    b.ws.close();
  });

  it('a query that arrived before a client attached (parsed after) is the host’s to answer, not the client’s', async () => {
    await client.spawn('q5', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const sent: string[] = [];
    pty.print('\x1b[c');
    // Attached in the same turn: the screen's copy has not parsed the query yet.
    const late = host.registry.attach(
      'q5',
      (d) => sent.push(d),
      () => {},
    )!;
    await vi.waitFor(() => expect(pty.got).toEqual(['\x1b[?1;2c']));
    expect((await late.ready).data).not.toContain('\x1b[c'); // its screen has no query in it…
    late.start();
    expect(sent).toEqual([]); // …nor was it sent one
    expect(late.replies(replyParts('\x1b[?62;22c')!)).toBe(''); // and an answer from it would not go through
    late.detach();
  });

  it('a client still drawing its screen answers the query held for it', async () => {
    await client.spawn('q6', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const sent: string[] = [];
    const drawing = host.registry.attach(
      'q6',
      (d) => sent.push(d),
      () => {},
    )!;
    pty.print('\x1b[5n'); // held until its screen is drawn
    await drawing.ready; // its screen has parsed it by now: the host would have answered
    expect(pty.got).toEqual([]); // the host leaves it to the client
    drawing.start();
    expect(sent).toEqual(['\x1b[5n']);
    expect(drawing.replies(replyParts('\x1b[0n')!)).toBe('\x1b[0n');
    drawing.detach();
  });

  it('coalesced output: the query is answered by the client chosen as it ARRIVED, not as its frame went out', async () => {
    await client.spawn('q7', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const got = { a: [] as string[], b: [] as string[] };
    const a = host.registry.attach(
      'q7',
      (d) => got.a.push(d),
      () => {},
    )!;
    const b = host.registry.attach(
      'q7',
      (d) => got.b.push(d),
      () => {},
    )!;
    await Promise.all([a.ready, b.ready]);
    a.start();
    b.start();
    b.lead();
    pty.print('x'); // the first of a quiet moment: sent at once
    pty.print('\x1b[c'); // within COALESCE_MS: waits for its frame — and is b's to answer, b being the one used last
    a.lead(); // a typed before the frame went out
    expect(got.a).toEqual(['x']);
    await vi.waitFor(() => expect(got.a).toEqual(['x', '\x1b[c']), { timeout: 3000 });
    await vi.waitFor(() => expect(got.b).toEqual(['x', '\x1b[c']), { timeout: 3000 });
    expect(b.replies(replyParts('\x1b[?62;22c')!)).toBe('\x1b[?62;22c');
    expect(a.replies(replyParts('\x1b[?1;2c')!)).toBe('');
    a.detach();
    b.detach();
  });

  it('a client that fell behind is never chosen to answer (it is sent no output): the next live one is', async () => {
    await client.spawn('q8', { cwd: dir, tool: tool as never }); // a MirrorPty: no pausing, so even the one used last falls behind
    const pty = spawned.at(-1) as MirrorPty;
    const liveGot: string[] = [];
    const live = host.registry.attach(
      'q8',
      (d) => liveGot.push(d),
      () => {},
    )!;
    const slow = host.registry.attach(
      'q8',
      () => {},
      () => {},
      { metered: true },
    )!;
    await Promise.all([live.ready, slow.ready]);
    live.start();
    slow.start();
    slow.lead();
    pty.print('y'.repeat(HIGH_WATERMARK + 1));
    await vi.waitFor(() => expect(liveGot.join('')).toHaveLength(HIGH_WATERMARK + 1));
    pty.print('\x1b[c');
    await vi.waitFor(() => expect(liveGot.join('')).toHaveLength(HIGH_WATERMARK + 1 + 3), { timeout: 3000 });
    await pty.serializeSettled(); // its screen has parsed everything: the host would have answered by now
    expect(slow.replies(replyParts('\x1b[?62;22c')!)).toBe('');
    expect(live.replies(replyParts('\x1b[?1;2c')!)).toBe('\x1b[?1;2c');
    expect(pty.got).toEqual([]); // and the host left it to the client
    live.detach();
    slow.detach();
  });
});

describe('flow control (terminal-rendering.md, "Flow control and coalescing")', () => {
  beforeEach(() => {
    makePty = () => new FlowPty();
  });
  afterEach(() => {
    makePty = () => new EchoPty();
  });
  const chars = (c: { binary: string[] }) => c.binary.join('').length;
  /** The agent prints `n` characters, in chunks as node-pty reads them. */
  const flood = (pty: MirrorPty, n: number, ch = 'y') => {
    for (let left = n; left > 0; left -= 10_000) {
      const size = Math.min(10_000, left);
      pty.print(size > 5 ? `\x1b[3${left % 7}m` + ch.repeat(size - 5) : ch.repeat(size)); // coloured: 5 characters of SGR
    }
  };

  it('a client that acks holds the PTY: paused while it is HIGH_WATERMARK behind, read again once its acks bring it under LOW_WATERMARK', async () => {
    await client.spawn('f1', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    const c = attach('f1', { flow: true });
    await c.opened;
    await attached(c);
    flood(pty, HIGH_WATERMARK + 10_000);
    await vi.waitFor(() => expect(chars(c)).toBe(HIGH_WATERMARK + 10_000)); // all of it was sent…
    expect(pty.paused).toBe(true); // …and the agent waits for it to be drawn
    c.ws.send(ackFrame(HIGH_WATERMARK));
    await tick(); // (nothing to wait for: it must stay paused)
    expect(pty.paused).toBe(true); // 10 000 still to draw: more than LOW_WATERMARK
    c.ws.send(ackFrame(10_000 - LOW_WATERMARK + 1));
    await vi.waitFor(() => expect(pty.paused).toBe(false));
    expect([pty.pauses, pty.resumes]).toEqual([1, 1]);
    pty.print('still live');
    await vi.waitFor(() => expect(c.binary.at(-1)).toBe('still live'));
    c.ws.close();
  });

  it('a client that does not ack (an older one) is sent everything, and never pauses the PTY', async () => {
    await client.spawn('f2', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    const old = attach('f2');
    await old.opened;
    await attached(old);
    flood(pty, HIGH_WATERMARK * 3);
    pty.print('end');
    await vi.waitFor(() => expect(chars(old)).toBe(HIGH_WATERMARK * 3 + 3));
    expect(old.binary.join('').endsWith('end')).toBe(true);
    expect(pty.pauses).toBe(0);
    // Acks it sends anyway are ignored, as an older host ignores a new client's.
    old.ws.send(ackFrame(HIGH_WATERMARK));
    await tick(); // (nothing to wait for: it must stay open)
    expect(old.ws.readyState).toBe(WebSocket.OPEN);
    old.ws.close();
  });

  it('a view that falls behind is sent nothing, then — caught up — the screen as it stands (a replay mid-session), then live output', async () => {
    await client.spawn('f3', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    const holder = attach('f3'); // attached first, never acks: holds nothing back
    await holder.opened;
    const view = attach('f3', { flow: true });
    await view.opened;
    await attached(view);
    expect(view.control.filter((m) => (m as { type: string }).type === 'replay')).toHaveLength(1);
    flood(pty, HIGH_WATERMARK + 10_000);
    await vi.waitFor(() => expect(chars(view)).toBe(HIGH_WATERMARK + 10_000));
    const drawn = chars(view);
    pty.print('\r\nmissed by the view');
    await vi.waitFor(() => expect(holder.binary.join('').endsWith('missed by the view')).toBe(true)); // it had gone out by then
    expect(chars(view)).toBe(drawn); // behind: sent nothing
    expect(pty.pauses).toBe(0);
    view.ws.send(ackFrame(drawn));
    const isReplay = (m: unknown) => (m as { type: string }).type === 'replay';
    await vi.waitFor(() => expect(view.control.filter(isReplay)).toHaveLength(2), { timeout: 3000 });
    const replays = view.control.filter(isReplay) as Array<{
      data: string;
      cols: number;
      rows: number;
    }>;
    expect(replays).toHaveLength(2);
    expect(replays[1].data).toContain('missed by the view');
    expect([replays[1].cols, replays[1].rows]).toEqual([120, 32]);
    pty.print('live again');
    await tick();
    expect(view.binary.at(-1)).toBe('live again');
    expect(holder.binary.at(-1)).toBe('live again');
    holder.ws.close();
    view.ws.close();
  });

  const replays = (c: { control: unknown[] }) =>
    c.control.filter((m) => (m as { type: string }).type === 'replay') as Array<{ data: string; cols: number; rows: number }>;

  it('a view behind when the agent exits is sent the final screen at once, and only then told it ended', async () => {
    await client.spawn('f6', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    const holder = attach('f6'); // never acks: holds nothing back
    await holder.opened;
    const view = attach('f6', { flow: true });
    await view.opened;
    await attached(view);
    flood(pty, HIGH_WATERMARK + 10_000);
    await vi.waitFor(() => expect(chars(view)).toBe(HIGH_WATERMARK + 10_000));
    pty.print('\r\nlast words');
    await vi.waitFor(() => expect(holder.binary.join('').endsWith('last words')).toBe(true)); // it had gone out by then
    expect(view.binary.join('').includes('last words')).toBe(false); // behind
    pty.end(0);
    await view.closed;
    const types = view.control.map((m) => (m as { type: string }).type);
    // The attach's replay, the final screen, the end: no catch-up of its own came between (it was not left waiting for one).
    expect(types).toEqual(['replay', 'replay', 'exit']);
    expect(types.slice(-3)).toEqual(['replay', 'replay', 'exit']);
    expect(replays(view)[1].data).toContain('last words');
    expect(view.control.at(-1)).toEqual({ type: 'exit', code: 0 });
    await holder.closed;
    expect(holder.binary.join('').endsWith('last words')).toBe(true);
    expect(holder.control.at(-1)).toEqual({ type: 'exit', code: 0 });
  });

  it('a client that asks for screen-only catch-ups (dirigent attach) is sent the screen without the scrollback mid-session; its first replay has it', async () => {
    await client.spawn('f7', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    pty.print('first line\r\n' + Array.from({ length: 40 }, (_, i) => `before ${i}`).join('\r\n'));
    const holder = attach('f7');
    await holder.opened;
    const full = attach('f7', { flow: true });
    const screen = attach('f7', { flow: true, screenOnly: true });
    await Promise.all([full.opened, screen.opened]);
    await attached(full, screen);
    expect(replays(screen)[0].data).toContain('first line'); // attaching: the session's history too
    flood(pty, HIGH_WATERMARK + 10_000);
    await vi.waitFor(() => expect([chars(full), chars(screen)]).toEqual([HIGH_WATERMARK + 10_000, HIGH_WATERMARK + 10_000]));
    pty.print('\r\nscrolled off\r\n' + Array.from({ length: 40 }, (_, i) => `after ${i}`).join('\r\n'));
    await vi.waitFor(() => expect(holder.binary.join('')).toContain('after 39')); // it had gone out by then
    for (const c of [full, screen]) c.ws.send(ackFrame(chars(c)));
    await vi.waitFor(() => expect([replays(full).length, replays(screen).length]).toEqual([2, 2]), { timeout: 3000 });
    const [f, s] = [replays(full), replays(screen)];
    expect([f.length, s.length]).toEqual([2, 2]);
    expect(f[1].data).toContain('scrolled off');
    expect(s[1].data).not.toContain('scrolled off');
    expect(s[1].data).toContain('after 39');
    expect(s[1].data).toContain('after 8'); // the top row of its screen (32 rows)
    expect(s[1].data).not.toContain('after 7');
    for (const c of [holder, full, screen]) c.ws.close();
  });

  it('a pause is released when its client disconnects, and when the session is killed', async () => {
    await client.spawn('f4', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as FlowPty;
    const c = attach('f4', { flow: true });
    await c.opened;
    await attached(c);
    flood(pty, HIGH_WATERMARK + 1);
    await vi.waitFor(() => expect(pty.paused).toBe(true));
    c.ws.close();
    await c.closed;
    await vi.waitFor(() => expect(pty.paused).toBe(false));

    await client.spawn('f5', { cwd: dir, tool: tool as never });
    const pty5 = spawned.at(-1) as FlowPty;
    const d = attach('f5', { flow: true });
    await d.opened;
    await attached(d);
    flood(pty5, HIGH_WATERMARK + 1);
    await vi.waitFor(() => expect(pty5.paused).toBe(true));
    await client.kill('f5');
    expect(pty5.paused).toBe(false);
    expect(pty5.exited).toBe(true);
  });
});

describe('startup restore ordering (reviewed bug)', () => {
  it('saved sessions are restored before the host serves anything — a spawn right after start cannot drop them', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-host-restore-'));
    const sessionsPath = path.join(d, 'pty-sessions.json');
    fs.writeFileSync(
      sessionsPath,
      JSON.stringify({
        x: { cwd: d, tool, startedAt: '' },
        z: { cwd: d, tool, startedAt: '' },
      }),
    );
    const registry = new PtyRegistry({ spawner: () => new EchoPty(), hasConversation: () => false, sessionsPath, cwdExists: () => true });
    const h = await startPtyHost({ registry, writeInfo: false }); // restore: default (during startup)
    const c = new PtyHostClient(h.info);
    await c.spawn('y', { cwd: d, tool: tool as never }); // the very first request
    await registry.flush();
    expect(Object.keys(JSON.parse(fs.readFileSync(sessionsPath, 'utf-8'))).sort()).toEqual(['x', 'y', 'z']);
    await h.stop();
    fs.rmSync(d, { recursive: true, force: true });
  });

  it('`dirigent pty-host` restores inside its start lock (not after releasing it)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/commands/pty-host.ts'), 'utf-8');
    expect(src).not.toMatch(/restore:\s*false/);
    expect(src).not.toMatch(/registry\.restore\(\)/);
  });
});

describe('reattaching where it left off (terminal-rendering.md, "Reattach where you left off")', () => {
  beforeEach(() => {
    makePty = () => new MirrorPty();
  });
  afterEach(() => {
    makePty = () => new EchoPty();
  });
  type Replay = { type: 'replay'; data: string; cols: number; rows: number; stream: string; offset: number; resumed?: true };

  /** A client that drew the replay and every frame, then lost its connection: where it stands. */
  async function leave(id: string): Promise<ResumePoint> {
    const a = attach(id, { flow: true });
    await a.opened;
    await attached(a);
    const replay = a.control[0] as Replay;
    expect(replay.stream).toMatch(/^[0-9a-f]{16}$/);
    const pty = spawned.at(-1) as MirrorPty;
    pty.print('drawn ');
    await vi.waitFor(() => expect(a.binary.join('').endsWith('drawn ')).toBe(true));
    const drawn = a.binary.join('');
    a.ws.terminate();
    await a.closed;
    await tick(); // (the host noticing it left is not visible from here)
    return { stream: replay.stream, offset: replay.offset + drawn.length, cols: replay.cols, rows: replay.rows };
  }

  it('the direct path: a client stating ?resume= at its offset is sent only what it missed, then live output', async () => {
    await client.spawn('r1', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    pty.print('before ');
    const at = await leave('r1');
    expect(at.offset).toBe('before drawn '.length);
    pty.print('missed ');
    const b = attach('r1', { flow: true, resume: at });
    await b.opened;
    await vi.waitFor(() =>
      expect(b.control[0]).toEqual({
        type: 'replay',
        data: 'missed ',
        cols: 120,
        rows: 32,
        stream: at.stream,
        offset: at.offset + 7,
        resumed: true,
      }),
    );
    pty.print('live');
    await vi.waitFor(() => expect(b.binary.join('')).toBe('live'));
    b.ws.close();
  });

  it('…and the same through a ticket (a dashboard page connected straight to the host)', async () => {
    await client.spawn('r2', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const at = await leave('r2');
    pty.print('missed');
    const page = 'http://127.0.0.1:54989';
    const ws = new WebSocket(withResume(withFlow((await client.ticketUrl('r2', page))!), at), { headers: { Origin: page } });
    const control: unknown[] = [];
    ws.on('message', (d, isBinary) => !isBinary && control.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on('open', () => r()));
    await vi.waitFor(() => expect(control[0]).toMatchObject({ type: 'replay', data: 'missed', resumed: true, offset: at.offset + 6 }));
    ws.close();
  });

  it('a query in what it missed was answered when it came (by the host, nobody attached): not again', async () => {
    await client.spawn('r3', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    const at = await leave('r3');
    pty.print('\x1b[c');
    await vi.waitFor(() => expect(pty.got).toEqual(['\x1b[?1;2c']));
    const b = attach('r3', { flow: true, resume: at });
    await b.opened;
    await vi.waitFor(() => expect(b.control[0]).toMatchObject({ data: '\x1b[c', resumed: true }));
    await pty.serializeSettled(); // its screen has parsed everything: the host would have answered again by now
    expect(pty.got).toEqual(['\x1b[?1;2c']);
    b.ws.close();
  });

  it('a position it cannot prove (another stream: a host started again) is a screen, as on any attach', async () => {
    await client.spawn('r4', { cwd: dir, tool: tool as never });
    const pty = spawned.at(-1) as MirrorPty;
    pty.print('on screen');
    const at = await leave('r4');
    const b = attach('r4', { flow: true, resume: { ...at, stream: 'ffffffffffffffff' } });
    await b.opened;
    await attached(b);
    const replay = b.control[0] as Replay;
    expect(replay.resumed).toBeUndefined();
    expect(replay.data).toContain('on screen');
    expect(replay.stream).toBe(at.stream);
    b.ws.close();
  });

  it('a malformed position is ignored (a screen); a client stating none attaches as before', async () => {
    await client.spawn('r5', { cwd: dir, tool: tool as never });
    const ws = new WebSocket(`${client.attachUrl('r5')}&resume=nonsense`);
    const control: unknown[] = [];
    ws.on('message', (d, isBinary) => !isBinary && control.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on('open', () => r()));
    await vi.waitFor(() => expect(control).toHaveLength(1));
    expect((control[0] as Replay).resumed).toBeUndefined();
    ws.close();
  });
});
