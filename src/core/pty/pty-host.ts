import http from 'node:http';
import { answerSpecFrom } from './answer-keys.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { atomicWriteFile } from '../platform/fs-safe.js';
import { PtyRegistry } from './pty-registry.js';
import { adoptLegacyRestoreList } from './pty-sessions-file.js';
import { bestEffort } from '../platform/best-effort.js';
import { VERSION } from '../../version.js';
import { HOST_FEATURES, PROTOCOL_VERSION, hostInfoPath, type ClientFrame, type HostInfo, type SpawnSpec } from './pty-host-protocol.js';
import { report } from '../platform/report.js';
import { isEnvDelta } from '../platform/env-delta.js';
import { createTicketBook } from './terminal-tickets.js';
import { replyParts } from './terminal-replies.js';
import { CATCH_UP_PARAM, FLOW_PARAM } from './flow-control.js';
import { gridFromParams, validGrid, windowsPtyFor } from './terminal-size.js';
import { resumeFromParams } from './resume.js';
import { carryOn, doneInterrupted, pendingInterrupted, recordCarriedOn } from './restart-carry-on.js';
import { agentById } from '../agents/index.js';
import { typeWhenFree } from './prompt-gate.js';

const ATTACH_PATH = /^\/ptys\/([^/?]+)\/attach(?:\?|$)/;
const PTY_PATH = /^\/ptys\/([^/?]+)(\/write|\/type|\/answer|\/screen|\/restart|\/halt|\/resume)?$/;
const MAX_BODY = 1024 * 1024;

export interface PtyHostHandle {
  info: HostInfo;
  registry: PtyRegistry;
  /** Kill every PTY (state file kept for the next restore) and stop. */
  stop(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf-8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function isSpawnSpec(v: unknown): v is SpawnSpec {
  if (!v || typeof v !== 'object') return false;
  const s = v as Partial<SpawnSpec>;
  return typeof s.cwd === 'string' && s.cwd.length > 0 && !!s.tool && typeof s.tool.cmd === 'string' && Array.isArray(s.tool.baseArgs);
}

/**
 * The PTY host: a small localhost-only server that owns every Claude PTY
 * so they survive `dirigent web` restarts and rebuilds, and so any number of
 * clients (browser terminal via `dirigent web`, a real terminal via
 * `dirigent attach`) can attach to the same session.
 *
 * Auth: a random token written to `~/.work/pty-host.json` (user-only
 * readable location) must accompany every request — `x-work-token` header
 * for HTTP, `?token=` for the WebSocket upgrade. Plus a Host-header check
 * against DNS rebinding, same as the other local servers (§1.3).
 */
export async function startPtyHost(opts: { registry?: PtyRegistry; restore?: boolean; writeInfo?: boolean } = {}): Promise<PtyHostHandle> {
  // On Windows its PTYs are ConPTY's: every screen it sends says so (windowsPty, terminal-size.ts).
  const registry = opts.registry ?? new PtyRegistry({ windowsPty: windowsPtyFor(process.platform, os.release()) });
  const token = crypto.randomBytes(24).toString('hex');
  let allowedHosts = new Set<string>();
  // A dashboard page's Terminal tab connects here directly with one of these (terminal-tickets.ts), never the token.
  const tickets = createTicketBook();

  const authorized = (req: http.IncomingMessage, url: URL): boolean => {
    if (!req.headers.host || !allowedHosts.has(req.headers.host)) return false;
    const given = (req.headers['x-work-token'] as string | undefined) ?? url.searchParams.get('token') ?? '';
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!authorized(req, url)) return send(res, 403, { error: 'forbidden' });

    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        // `dirigent`: the release it runs (additive) — it outlives updates, so the dashboard can say when it's older.
        return send(res, 200, { version: PROTOCOL_VERSION, pid: process.pid, features: HOST_FEATURES, work: VERSION });
      }
      if (req.method === 'GET' && url.pathname === '/ptys') {
        return send(res, 200, registry.list());
      }
      // dirigent web, for a page it checked: a one-time ticket to attach that terminal from that page's origin.
      if (req.method === 'POST' && url.pathname === '/tickets') {
        const body = (await readBody(req).catch(() => ({}))) as { id?: unknown; origin?: unknown };
        const ticket = typeof body.id === 'string' && typeof body.origin === 'string' ? tickets.issue(body.id, body.origin) : null;
        return ticket ? send(res, 200, { ticket }) : send(res, 400, { error: 'a terminal id and a page origin on this machine' });
      }
      const m = url.pathname.match(PTY_PATH);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === '/screen' && req.method === 'GET') {
          const text = registry.screen(id);
          return text === null ? send(res, 404, { error: 'not found' }) : send(res, 200, { text });
        }
        // Additive (no protocol bump): an older host answers 404 "not found", and the pool stops and starts it instead.
        if (m[2] === '/restart' && req.method === 'POST') {
          // The body is optional (a restart for an updated tool has none): `agentEnv`, a session moved to another account.
          const body = (await readBody(req).catch(() => ({}))) as { agentEnv?: unknown };
          const agentEnv = isEnvDelta(body.agentEnv) ? body.agentEnv : undefined;
          const info = await registry.restart(id, undefined, agentEnv);
          // `agentEnvApplied` tells the caller this host took the environment (one from before ignores it).
          return info ? send(res, 200, agentEnv ? { ...info, agentEnvApplied: true } : info) : send(res, 409, { error: 'not running' });
        }
        // Additive too: halt stops the agent and keeps the session (entry, record, attached terminals) until resume starts it
        // again — a switch of account moves its conversation files in between. An older host answers 404 to both.
        if (m[2] === '/halt' && req.method === 'POST') {
          const info = await registry.halt(id);
          return info ? send(res, 200, info) : send(res, 409, { error: 'not running' });
        }
        if (m[2] === '/resume' && req.method === 'POST') {
          const body = (await readBody(req).catch(() => ({}))) as { agentEnv?: unknown };
          const info = await registry.resume(id, isEnvDelta(body.agentEnv) ? body.agentEnv : undefined);
          return info ? send(res, 200, info) : send(res, 409, { error: 'not halted' });
        }
        // Additive (HOST_FEATURES `type`): Dirigent's own typing, refused over your draft or while you type (prompt-gate.ts).
        // Answered once it is decided — typed (the Enter follows within a moment) or why not.
        if (m[2] === '/type' && req.method === 'POST') {
          const body = (await readBody(req)) as { text?: unknown };
          if (typeof body.text !== 'string' || !body.text) return send(res, 400, { error: 'text required' });
          const r = await registry.typeIn(id, body.text);
          return send(res, 200, r.typed ? { typed: true } : { typed: false, why: r.why });
        }
        // Additive (HOST_FEATURES `answer`): its permission prompt / question menu answered, the screen checked and the keys
        // typed as one step behind the prompt gate (answer-keys.ts).
        if (m[2] === '/answer' && req.method === 'POST') {
          const spec = answerSpecFrom(await readBody(req));
          if (!spec) return send(res, 400, { error: 'keys and a request or questions required' });
          return send(res, 200, await registry.answer(id, spec));
        }
        if (m[2] === '/write' && req.method === 'POST') {
          const body = (await readBody(req)) as { data?: unknown };
          if (typeof body.data !== 'string') return send(res, 400, { error: 'data required' });
          return send(res, registry.write(id, body.data) ? 200 : 404, {});
        }
        if (!m[2] && req.method === 'POST') {
          const spec = await readBody(req);
          if (!isSpawnSpec(spec)) return send(res, 400, { error: 'invalid spawn spec' });
          if (!fs.existsSync(spec.cwd)) return send(res, 400, { error: 'cwd does not exist' });
          return send(res, 200, registry.spawn(id, spec));
        }
        if (!m[2] && req.method === 'GET') {
          const info = registry.get(id);
          return info ? send(res, 200, info) : send(res, 404, { error: 'not found' });
        }
        if (!m[2] && req.method === 'DELETE') {
          await registry.kill(id);
          return send(res, 200, {});
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 500, { error: (err as Error).message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const m = (req.url ?? '').match(ATTACH_PATH);
    const id = m ? decodeURIComponent(m[1]) : '';
    // dirigent web's relay and `dirigent attach` bring the token; a dashboard page brings a ticket dirigent web got for it.
    const ticket = url.searchParams.get('ticket');
    const ok =
      !!m &&
      (ticket
        ? !!req.headers.host && allowedHosts.has(req.headers.host) && tickets.redeem(ticket, id, req.headers.origin)
        : authorized(req, url));
    if (!ok) {
      socket.destroy();
      return;
    }
    // A client that acks what it draws (flow-control.ts) is paced: one too far behind is sent the screen once it caught up.
    const metered = url.searchParams.get(FLOW_PARAM) === '1';
    // `dirigent attach`: that screen without the scrollback (its native terminal keeps your history).
    const screenOnlyCatchUp = url.searchParams.get(CATCH_UP_PARAM) === 'screen';
    // Its grid, when it takes the size as it attaches (`?cols=…&rows=…`, terminal-size.ts): the PTY is resized to it
    // before the snapshot. A hidden terminal states none, and changes nothing.
    const grid = gridFromParams(url.searchParams) ?? undefined;
    // A client reconnecting with its screen kept (`?resume=…`, resume.ts): sent only what it missed when that is enough.
    const resume = resumeFromParams(url.searchParams) ?? undefined;
    wss.handleUpgrade(req, socket, head, (ws) => {
      const attached = registry.attach(
        id,
        (data) => {
          try {
            ws.send(Buffer.from(data, 'utf-8'), { binary: true });
          } catch {
            /* */
          }
        },
        (code) => {
          try {
            ws.send(JSON.stringify({ type: 'exit', code }));
            ws.close(1000);
          } catch {
            /* */
          }
        },
        {
          metered,
          screenOnlyCatchUp,
          grid,
          resume,
          onReplay: (replay) => {
            try {
              ws.send(JSON.stringify({ type: 'replay', ...replay }));
            } catch {
              /* the socket closed meanwhile: its close detaches it */
            }
          },
        },
      );
      if (!attached) {
        try {
          ws.send(JSON.stringify({ type: 'error', message: 'no such pty' }));
          ws.close(1011);
        } catch {
          /* */
        }
        return;
      }
      // Always first, even when empty: clients hold input and their own
      // resize until they've drawn it (see HostControlFrame 'replay'). The
      // screen as of the attach, then what came since (registry.attach).
      void attached.ready.then((replay) => {
        try {
          ws.send(JSON.stringify({ type: 'replay', ...replay }));
        } catch {
          /* */
        }
        if (attached.exitedWith !== null) {
          try {
            ws.send(JSON.stringify({ type: 'exit', code: attached.exitedWith }));
            ws.close(1000);
          } catch {
            /* */
          }
          return;
        }
        attached.start();
      });
      if (attached.exitedWith !== null) return;
      // This client's own grid. The PTY has one size for all its clients: the one used last sets it — resized OR typed
      // in (tmux's `window-size latest` counts both). With "last resize" alone, opening the session in the app shrank
      // the PTY to the app's grid, and a terminal attached to it stayed drawn for that size while you typed in it.
      let size: { cols: number; rows: number } | null = grid ?? null;
      ws.on('message', (raw, isBinary) => {
        if (isBinary) return;
        let msg: ClientFrame;
        try {
          msg = JSON.parse(raw.toString('utf-8')) as ClientFrame;
        } catch {
          return;
        }
        if (msg.type === 'input' && typeof msg.data === 'string') {
          const parts = replyParts(msg.data);
          if (parts) {
            // What it sent on its own (terminal-replies.ts): not someone using it, and only one client answers the
            // agent's queries (terminal-rendering.md, "Who answers a query").
            const out = attached.replies(parts);
            if (out) registry.write(id, out);
            return;
          }
          // Someone typed in it (a frame with typing in it goes through whole, any replies in it too): back to this
          // client's grid first (a no-op when it is), and it answers the agent from now on.
          attached.lead();
          if (size) registry.resize(id, size.cols, size.rows);
          registry.input(id, msg.data);
        } else if (msg.type === 'resize') {
          // Only a grid the PTY would take is this client's size, and makes it the one used last.
          const asked = validGrid(msg.cols, msg.rows);
          if (!asked) return;
          size = asked;
          attached.lead();
          registry.resize(id, asked.cols, asked.rows);
        } else if (msg.type === 'ack' && Number.isSafeInteger(msg.chars) && msg.chars > 0) {
          attached.ack(msg.chars);
        } else if (msg.type === 'redraw') {
          // ⋯ → Reconnect terminal: the agent draws its screen again (registry.redraw). Not someone using it: no size taken.
          registry.redraw(id);
        }
      });
      ws.on('close', () => attached.detach());
      ws.on('error', () => attached.detach());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);

  const info: HostInfo = { pid: process.pid, port, token, version: PROTOCOL_VERSION };
  if (opts.writeInfo !== false) {
    atomicWriteFile(hostInfoPath(), JSON.stringify(info));
  }
  if (opts.restore !== false) {
    // An older host that outlived the upgrade kept its list in the old
    // file: take it over before restoring (see adoptLegacyRestoreList).
    if (!opts.registry) {
      const adopted = bestEffort('adopt the old pty-sessions.json', () => adoptLegacyRestoreList(), null);
      if (adopted !== null && adopted !== undefined)
        report('info', `[pty-host] adopted ${adopted} session(s) from an older host's pty-sessions.json`);
    }
    await registry.restore();
    // The turns the last host's stop cut off (restart-carry-on.ts): each told to continue once its agent is ready.
    // Not on a registry a test hands in.
    if (!opts.registry) {
      // Read, not taken: each is taken out once dealt with, so a host stopped again first leaves the rest to the next.
      const interrupted = bestEffort('read the interrupted sessions', () => pendingInterrupted(), []) ?? [];
      if (interrupted.length) {
        report('info', `[pty-host] ${interrupted.length} session(s) were mid-turn when the last host stopped: telling them to continue`);
        const idleIn = (id: string, pid: number) => {
          const tool = registry.get(id)?.tool ?? 'claude';
          return (
            agentById(tool)
              .live?.running()
              .some((a) => a.pid === pid && a.state === 'idle') ?? false
          );
        };
        void carryOn(interrupted, {
          // Not restored, or its terminal ended meanwhile: nothing to wait for.
          pidOf: (id) => {
            const p = registry.get(id);
            return p && !p.exited ? p.pid : null;
          },
          ready: (id, pid) => idleIn(id, pid),
          // Never over what you started typing in it meanwhile (prompt-gate.ts): looked at again until it is free, and
          // not at all once its agent is at work again (you sent something of your own).
          submit: async (id, text) => {
            const how = await typeWhenFree((t) => registry.typeIn(id, t), text, {
              ready: () => {
                const p = registry.get(id);
                return !!p && !p.exited && idleIn(id, p.pid);
              },
            });
            return how === 'left' ? 'left' : how === 'typed';
          },
          done: (id) => bestEffort(`mark ${id} carried on`, () => doneInterrupted(id)),
          outcome: (id, how) => bestEffort(`keep ${id}'s carry-on for Activity`, () => recordCarriedOn(id, how)),
        }).then(
          (out) =>
            report(
              'info',
              `[pty-host] carried on: ${Object.entries(out)
                .map(([id, how]) => `${id} ${how}`)
                .join(', ')}`,
            ),
          () => {},
        );
      }
    }
  }

  return {
    info,
    registry,
    async stop() {
      registry.disposeAllKeepingState();
      // Every attached terminal's connection ends now: server.close() waits for open connections, and a dashboard
      // page connected straight here (a ticket) keeps its WebSocket for as long as the tab is open — the host
      // never stopped (`dirigent pty-host --stop` / `--restart` hung while a Terminal tab was open).
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      if (opts.writeInfo !== false) {
        try {
          const cur = JSON.parse(fs.readFileSync(hostInfoPath(), 'utf-8')) as HostInfo;
          if (cur.pid === process.pid) fs.unlinkSync(hostInfoPath());
        } catch {
          /* */
        }
      }
    },
  };
}
