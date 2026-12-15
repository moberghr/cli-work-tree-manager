import type { Hono } from 'hono';
import { findSession } from '../../core/sessions/web-state.js';
import { loadHistory } from '../../core/sessions/history.js';
import { disposePty, ensurePty, peekPty, ptyPids, readPtyScreen } from '../../core/pty/pty-pool.js';
import { agentsBySession } from '../../core/sessions/live-agents.js';
import { liveAgents } from '../../core/agents/index.js';
import { markAgentStopped, readStatus } from '../../core/status/session-status.js';
import { NOTE_NUDGE } from '../../core/comments/pending-delivery.js';
import { archivedRefusal, sendToSession, type SendDeps } from '../../core/sessions/session-control.js';
import { legacyUnsafeCheck } from '../../core/sessions/legacy-unsafe-io.js';
import type { AgentControlWire, BackgroundStopWire, LastReplyWire, ScreenWire, SendWire } from '../../core/api-types.js';
import { stopBackgroundWork } from '../../core/sessions/background-work.js';
import { agentOf } from '../../core/agents/index.js';
import { lastReplyOf } from '../../core/conversations/last-reply.js';

/**
 * Driving a session from outside its terminal (session-control.ts), for
 * `dirigent send / start / stop / screen` and anything else that asks:
 *
 *   POST /api/sessions/:id/send         {text}         → SendWire
 *   POST /api/sessions/:id/agent/start  {force?}       → AgentControlWire (resumes its conversation)
 *   POST /api/sessions/:id/agent/stop                  → AgentControlWire
 *   POST /api/sessions/:id/background/stop             → BackgroundStopWire (its agent's background commands, at its prompt)
 *   GET  /api/sessions/:id/screen                      → ScreenWire (the terminal as text; nothing started)
 *   GET  /api/sessions/:id/last-reply                  → LastReplyWire (its agent's newest message, as written)
 *
 * Answering a permission prompt is the existing POST …/answer (status-routes.ts).
 */
export interface ControlDeps extends SendDeps {
  /** Start its Claude in the host, resuming its conversation, with no first message. */
  resume: (id: string) => Promise<boolean>;
  stop: (id: string) => Promise<void>;
  screen: (id: string) => Promise<string | null>;
  /** Its agent's newest message as written (null: none yet), or why it can't be read. */
  lastReply: (id: string) => { text: string | null } | { error: string };
  /** Stop its agent's background commands (background-work.ts): what was stopped, or why nothing was. */
  stopBackground: (id: string) => Promise<BackgroundStopWire | { error: string }>;
}

function realDeps(app: Hono): ControlDeps {
  const outside = (id: string) => {
    const hostPids = ptyPids();
    return (agentsBySession(liveAgents(), loadHistory()).get(id) ?? []).some((c) => !hostPids.has(c.pid));
  };
  return {
    post: async (id, body) => {
      const res = await app.request(`/api/sessions/${encodeURIComponent(id)}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'general', status: 'published', body }),
      });
      if (!res.ok) throw new Error(`queueing the message failed (${res.status})`);
      const delivery = ((await res.json().catch(() => null)) as { delivery?: unknown } | null)?.delivery;
      return delivery === 'typed' || delivery === 'next-turn' ? delivery : null;
    },
    hostRuns: peekPty,
    runningOutside: outside,
    start: async (id) => !!(await ensurePty(id, { initialPrompt: NOTE_NUDGE }).catch(() => null)),
    resume: async (id) => !!(await ensurePty(id).catch(() => null)),
    state: (id) => readStatus(id)?.state ?? null,
    archived: (id) => {
      const s = findSession(id);
      return s?.archivedAt ? { target: s.target, branch: s.branch } : null;
    },
    // From before --unsafe was retired (legacy-unsafe.ts; remove next release).
    stillUnsafe: legacyUnsafeCheck(ptyPids),
    // `dirigent stop`: recorded like a sleep, so the Terminal tab starts it again when opened.
    stop: async (id) => {
      await disposePty(id);
      await markAgentStopped(id).catch(() => {});
    },
    screen: readPtyScreen,
    lastReply: (id) => {
      const s = findSession(id);
      const agent = s ? agentOf(s) : null;
      if (!s || !agent?.conversation) return { error: `Dirigent can't read ${agent?.name ?? 'its agent'}'s conversations yet` };
      return { text: lastReplyOf(agent.conversation.read(s, { last: 40 })) };
    },
    stopBackground: async (id) => {
      const s = findSession(id);
      const toolShell = s ? agentOf(s).live?.toolShell : undefined;
      if (!s || !toolShell) return { error: `Dirigent can't tell ${s ? agentOf(s).name : 'its agent'}'s background commands apart yet` };
      return stopBackgroundWork(agentsBySession(liveAgents(), loadHistory()).get(id) ?? [], toolShell);
    },
  };
}

export function mountSessionControlRoutes(
  app: Hono,
  opts: { broadcast: (event: string, data: unknown) => void; deps?: Partial<ControlDeps> },
): void {
  const deps: ControlDeps = { ...realDeps(app), ...opts.deps };
  const body = async (c: { req: { json: () => Promise<unknown> } }) =>
    ((await c.req.json().catch(() => null)) ?? {}) as { text?: unknown; force?: unknown };

  app.post('/api/sessions/:id/send', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const b = await body(c);
    if (typeof b.text !== 'string') return c.json({ error: 'text is required' }, 400);
    const r = await sendToSession(id, b.text, deps).catch((err: Error) => ({
      ok: false as const,
      status: 502 as const,
      error: err.message,
    }));
    if (!r.ok) return c.json({ error: r.error }, r.status);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: r.how, sentAt: r.sentAt } satisfies SendWire);
  });

  app.post('/api/sessions/:id/agent/start', async (c) => {
    const id = c.req.param('id');
    const s = findSession(id);
    if (!s) return c.json({ error: 'unknown session' }, 404);
    if (s.archivedAt) return c.json({ error: archivedRefusal(s) }, 409);
    if (deps.hostRuns(id)) return c.json({ how: 'running' } satisfies AgentControlWire);
    // A second Claude on the same conversation broke the user's own terminal once (terminal-ws.ts).
    if (deps.runningOutside(id) && (await body(c)).force !== true) {
      return c.json(
        { error: 'its Claude runs in a terminal outside work; a second one would share its conversation (--force to start one anyway)' },
        409,
      );
    }
    if (!(await deps.resume(id))) return c.json({ error: 'its Claude could not be started' }, 502);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: 'started' } satisfies AgentControlWire);
  });

  app.post('/api/sessions/:id/agent/stop', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    if (!deps.hostRuns(id)) {
      if (deps.runningOutside(id)) return c.json({ error: 'its Claude runs in a terminal outside work: stop it there' }, 409);
      return c.json({ how: 'not-running' } satisfies AgentControlWire);
    }
    await deps.stop(id);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ how: 'stopped' } satisfies AgentControlWire);
  });

  // A POST: it stops processes (§1.5).
  app.post('/api/sessions/:id/background/stop', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const r = await deps.stopBackground(id);
    if ('error' in r) return c.json(r, 409);
    if (r.stopped.length) opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json(r satisfies BackgroundStopWire);
  });

  // A read: never starts anything (§1.5).
  app.get('/api/sessions/:id/screen', async (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    return c.json({ text: deps.hostRuns(id) ? await deps.screen(id) : null } satisfies ScreenWire);
  });

  // A read too: "Copy Claude's last reply" — the Markdown it wrote, not the terminal's wrapped drawing of it.
  app.get('/api/sessions/:id/last-reply', (c) => {
    const id = c.req.param('id');
    if (!findSession(id)) return c.json({ error: 'unknown session' }, 404);
    const r = deps.lastReply(id);
    return 'error' in r ? c.json({ error: r.error }, 409) : c.json({ text: r.text } satisfies LastReplyWire);
  });
}
