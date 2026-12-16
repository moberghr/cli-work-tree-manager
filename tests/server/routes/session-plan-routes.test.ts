import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { changedFiles } from '../../../src/core/plan/plan-result.js';
import {
  failInterruptedCritics,
  mountSessionPlanRoutes,
  type CriticRun,
  type SessionPlanDeps,
} from '../../../src/server/routes/session-plan-routes.js';
import { saveHistory, type WorktreeSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/web-state.js';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { addComment, answerDecision, setCritic, submitRevision, type PlanChange } from '../../../src/core/plan/plan-state.js';
import { readPlan, UNREADABLE_PLAN, updatePlan } from '../../../src/core/plan/plan-store.js';
import { PLAN_LIMITS } from '../../../src/core/plan/plan-elements.js';
import { withDb } from '../../../src/core/platform/db.js';
import type { PlanRecord, PlanWire } from '../../../src/core/plan/plan-types.js';
import type { NotifyEvent } from '../../../src/core/api-types.js';
import type { WorkConfig } from '../../../src/core/platform/config.js';
import { parseGitDiff } from '../../../src/core/diff/diff-parse.js';

/** A session's plan in dirigent web: read it, comment, answer, send it back or approve it, and the critic's run. */
const NOW = '2026-12-09T10:00:00.000Z';

let home: string;
let id: string;
let archivedId: string;
let events: Array<{ event: string; data: unknown }>;
let told: Array<{ id: string; body: string }>;
/** What the fake tell says of the note: typed into its running agent now (true), or waiting for its next turn. */
let typedNow: boolean;
let notified: NotifyEvent[];
let config: WorkConfig | null;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'work-plan-routes-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
  const live: WorktreeSession = {
    target: 'api',
    branch: 'feat/x',
    isGroup: false,
    paths: [path.join(home, 'wt')],
    createdAt: 'x',
    lastAccessedAt: 'x',
  };
  const archived: WorktreeSession = { ...live, branch: 'feat/old', archivedAt: '2026-11-01T00:00:00Z' };
  saveHistory([live, archived]);
  id = sessionIdFor(live);
  archivedId = sessionIdFor(archived);
  events = [];
  told = [];
  typedNow = true;
  notified = [];
  config = null;
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

let ids = 0;
function app(over: Partial<SessionPlanDeps> = {}) {
  const a = new Hono();
  const mount = mountSessionPlanRoutes(a, {
    broadcast: (event, data) => events.push({ event, data }),
    tell: async (sessionId, body) => {
      told.push({ id: sessionId, body });
      return { delivery: typedNow ? ('typed' as const) : ('next-turn' as const) };
    },
    notify: (event) => void notified.push(event),
    config: () => config,
    changes: () => [
      { path: 'src/api/scheduled.ts', status: 'added', addedLines: 'export const scheduledMessages = pgTable(...)' },
      { path: 'drizzle/0099_other.sql', status: 'added' },
    ],
    criticAvailable: () => true,
    critic: async () => ({ answer: '{"doubts":[]}' }),
    now: () => new Date(NOW),
    newId: () => `t${(++ids).toString(16).padStart(6, '0')}`,
    ...over,
  });
  return { app: a, row: mount.row, startPendingCritics: mount.startPendingCritics };
}

const send = (a: Hono, method: string, p: string, body?: unknown) =>
  a.request(p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
const url = (rest = '') => `/api/sessions/${id}/plan${rest}`;

/** A transition on the stored record, as the CLI would make it. */
function store(fn: (r: PlanRecord) => PlanChange): void {
  updatePlan(id, (record) => {
    const r = fn(record);
    if (!r.ok) throw new Error(r.error);
    return { record: r.record, result: null };
  });
}
const submit = () => store((r) => submitRevision(r, examplePlan(), [], NOW));
const stored = () => JSON.stringify(readPlan(id));

describe('reading the plan (GETs change nothing)', () => {
  it('an unknown session is 404 on every route', async () => {
    const { app: a } = app();
    for (const [m, p] of [
      ['GET', ''],
      ['GET', '/revision/1'],
      ['GET', '/result'],
      ['GET', '/export'],
      ['POST', '/changed'],
      ['POST', '/comment'],
      ['POST', '/resolve'],
      ['POST', '/answer'],
      ['POST', '/request-changes'],
      ['POST', '/approve'],
      ['POST', '/mode'],
      ['POST', '/seen'],
      ['POST', '/critic'],
    ] as const)
      expect((await send(a, m, `/api/sessions/nope/plan${p}`, m === 'POST' ? {} : undefined)).status, `${m} ${p}`).toBe(404);
  });

  it('with no plan: none, with the mode the settings give', async () => {
    config = { plan: { mode: 'always' } } as WorkConfig;
    const { app: a } = app();
    const wire = (await (await send(a, 'GET', url())).json()) as PlanWire;
    expect(wire).toMatchObject({
      status: 'none',
      current: null,
      mode: { effective: 'always', own: null, source: 'global', label: 'Always' },
    });
    expect(await (await send(a, 'GET', url('/result'))).json()).toEqual({ none: true });
    expect((await send(a, 'GET', url('/export'))).status).toBe(404);
  });

  it('the plan, an earlier revision, the result and the export — and the record is the same byte for byte after', async () => {
    submit();
    const second = examplePlan();
    second.risks = [];
    store((r) => submitRevision(r, second, [{ id: 'l1', anchor: 'entity:Message', level: 'warn', text: 'x' }], NOW));
    const before = stored();
    const { app: a } = app();

    const wire = (await (await send(a, 'GET', url())).json()) as PlanWire;
    expect(wire.current).toMatchObject({ rev: 2, lint: [{ anchor: 'entity:Message', label: 'Entity Message' }] });
    expect(wire.current!.diff!.removed.map((d) => d.id)).toEqual(['risk:x1', 'risk:x2']);
    expect(wire.revisions.map((r) => r.n)).toEqual([1, 2]);

    const first = (await (await send(a, 'GET', url('/revision/1'))).json()) as {
      rev: number;
      plan: unknown;
      elements: Array<{ id: string }>;
    };
    expect(first.rev).toBe(1);
    expect(first.plan).toEqual(examplePlan());
    expect(first.elements.map((e) => e.id)).toContain('risk:x2');
    expect((await send(a, 'GET', url('/revision/7'))).status).toBe(404);
    expect((await send(a, 'GET', url('/revision/x'))).status).toBe(400);

    const result = (await (await send(a, 'GET', url('/result'))).json()) as { summary: string; unplannedDataModel: string[] };
    expect(result.unplannedDataModel).toEqual(['drizzle/0099_other.sql']);
    expect(result.summary).toMatch(/of \d+ planned files touched · 1 file outside the plan \(1 in the data model\)/);

    const md = await send(a, 'GET', url('/export?format=md'));
    expect(md.headers.get('content-type')).toMatch(/^text\/markdown/);
    expect(md.headers.get('x-content-type-options')).toBe('nosniff'); // never sniffed into HTML: plan text is untrusted
    expect(await md.text()).toContain('# Scheduled sends from the composer');
    expect(await (await send(a, 'GET', url('/export?format=json'))).json()).toEqual(second);
    expect((await send(a, 'GET', url('/export?format=pdf'))).status).toBe(400);

    expect(stored()).toBe(before);
    expect(events).toEqual([]);
    expect(told).toEqual([]);
  });

  it("the result: what reading the session's changes failed with (502); an archived session's are not on disk (409)", async () => {
    submit();
    const { app: a } = app({
      changes: () => {
        throw new Error('git diff failed');
      },
    });
    const r = await send(a, 'GET', url('/result'));
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: 'git diff failed' });
    updatePlan(archivedId, (record) => {
      const s = submitRevision(record, examplePlan(), [], NOW);
      return { record: s.ok ? s.record : record, result: null };
    });
    expect((await send(a, 'GET', `/api/sessions/${archivedId}/plan/result`)).status).toBe(409);
  });
});

describe('your acts on it', () => {
  it('comment, reply, resolve, answer, mode and seen: each written, each said; a refusal is 409, a bad body 400', async () => {
    submit();
    const { app: a } = app();
    const said = () => events.map((e) => e.event);

    const c1 = await send(a, 'POST', url('/comment'), { anchor: 'entity:ScheduledMessage', body: 'Count the tries?' });
    expect(c1.status).toBe(200);
    const { thread } = (await c1.json()) as { thread: { id: string; author: string; anchor: string } };
    expect(thread).toMatchObject({ author: 'user', anchor: 'entity:ScheduledMessage' });
    expect(events).toEqual([
      { event: 'session-plan-changed', data: { sessionId: id } },
      { event: 'sessions-changed', data: expect.objectContaining({ ts: expect.any(Number) }) },
    ]);
    expect((await send(a, 'POST', url('/comment'), { parentId: thread.id, body: 'Also: the max?' })).status).toBe(200);
    expect(readPlan(id)!.threads.map((t) => t.parentId)).toEqual([undefined, thread.id]);
    expect((await send(a, 'POST', url('/comment'), { anchor: 'entity:Nope', body: 'x' })).status).toBe(409);
    expect((await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 42 })).status).toBe(400);
    expect((await send(a, 'POST', url('/comment'), 'not json')).status).toBe(400);

    events = [];
    expect((await send(a, 'POST', url('/resolve'), { id: thread.id, resolved: true })).status).toBe(200);
    expect(readPlan(id)!.threads[0].resolved).toBe(true);
    expect(said()).toEqual(['session-plan-changed', 'sessions-changed']);
    expect((await send(a, 'POST', url('/resolve'), { id: 'tnope', resolved: true })).status).toBe(409);
    expect((await send(a, 'POST', url('/resolve'), { id: thread.id, resolved: 'yes' })).status).toBe(400);

    expect((await send(a, 'POST', url('/answer'), { decision: 'd1', option: 'o3', note: 'never late' })).status).toBe(200);
    expect(readPlan(id)!.answers).toEqual({ d1: { option: 'o3', note: 'never late' } });
    expect((await send(a, 'POST', url('/answer'), { decision: 'd1', option: 'o9' })).status).toBe(409);
    expect((await send(a, 'POST', url('/answer'), { decision: 'd1' })).status).toBe(400);

    const m = await send(a, 'POST', url('/mode'), { mode: 'data-model' });
    expect(await m.json()).toEqual({
      ok: true,
      mode: { effective: 'data-model', own: 'data-model', source: 'session', label: 'When the data model is touched' },
    });
    expect((await send(a, 'POST', url('/mode'), { mode: null })).status).toBe(200);
    expect(readPlan(id)!.mode).toBeNull();
    expect((await send(a, 'POST', url('/mode'), { mode: 'sometimes' })).status).toBe(400);
    expect((await send(a, 'POST', url('/mode'), {})).status).toBe(400);

    expect(readPlan(id)!.seen).toBe(false);
    events = [];
    expect((await send(a, 'POST', url('/seen'))).status).toBe(200);
    expect(readPlan(id)!.seen).toBe(true);
    expect(said()).toEqual(['session-plan-changed', 'sessions-changed']);
    events = [];
    expect((await send(a, 'POST', url('/seen'))).status).toBe(200);
    expect(events).toEqual([]); // seen already: nothing changed, nothing said
  });

  it('SC6: Request changes hands the agent one note with every unsent comment under its element, marks them sent, status changes', async () => {
    submit();
    const { app: a } = app();
    await send(a, 'POST', url('/comment'), { anchor: 'entity:ScheduledMessage', body: 'Count the tries?' });
    await send(a, 'POST', url('/comment'), { anchor: 'step:m3', body: 'Copy first, drop later.' });
    const r = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, rev: 1, sent: 2, delivered: true });
    expect(told).toHaveLength(1);
    expect(told[0].id).toBe(id);
    const note = told[0].body;
    expect(note).toMatch(/### Entity ScheduledMessage \(`entity:ScheduledMessage`\)[\s\S]*Count the tries\?/);
    expect(note).toMatch(/### Step m3: [^\n]*\(`step:m3`\)[\s\S]*Copy first, drop later\./);
    const after = readPlan(id)!;
    expect(after.status).toBe('changes');
    expect(after.threads.every((t) => t.sentAt === NOW)).toBe(true);

    // Nothing left to send: refused, and the agent is told nothing.
    const again = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toMatch(/nothing to send/);
    expect(told).toHaveLength(1);
  });

  it('SC7: Approve is refused while a decision has no answer; approved, the note lists each decision and marks the non-default', async () => {
    submit();
    const { app: a } = app();
    await send(a, 'POST', url('/answer'), { decision: 'd1', option: 'o3' });
    const refused = await send(a, 'POST', url('/approve'), { rev: 1 });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toMatch(/2 decisions still need an answer \(d2, d3\)/);
    expect(told).toEqual([]);
    expect(readPlan(id)!.status).toBe('review');

    await send(a, 'POST', url('/answer'), { decision: 'd2', option: 'o1' });
    await send(a, 'POST', url('/answer'), { decision: 'd3', option: 'o1' });
    const ok = await send(a, 'POST', url('/approve'), { rev: 1 });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, rev: 1, delivered: true });
    expect(told).toHaveLength(1);
    const note = told[0].body;
    expect(note).toMatch(/d1: [^\n]*→ "Never send it late" — NOT your default \("Send it if under an hour late"\)/);
    expect(note).toMatch(/d2: [^\n]*→ "30 days" \(your default\)/);
    expect(note).toMatch(/d3: [^\n]*\(your default\)/);
    expect(readPlan(id)).toMatchObject({ status: 'approved', approved: { rev: 1, at: NOW } });
    expect((await send(a, 'POST', url('/approve'), { rev: 1 })).status).toBe(409); // approved already
  });

  it('acts only on the revision you read: a newer one handed in meanwhile, or no revision named, is refused and nothing is told', async () => {
    submit();
    const { app: a } = app();
    for (const d of ['d1', 'd2', 'd3']) await send(a, 'POST', url('/answer'), { decision: d, option: 'o1' });
    submit(); // the agent hands in revision 2 while you read revision 1
    for (const act of ['/approve', '/request-changes']) {
      const stale = await send(a, 'POST', url(act), { rev: 1 });
      expect(stale.status, act).toBe(409);
      expect(((await stale.json()) as { error: string }).error, act).toBe(
        'The plan is at revision 2 now, not the revision 1 you read: look at it again.',
      );
      for (const body of [{}, { rev: '2' }, { rev: 0 }, { rev: 1.5 }]) {
        const bad = await send(a, 'POST', url(act), body);
        expect(bad.status, `${act} ${JSON.stringify(body)}`).toBe(400);
      }
    }
    expect(told).toEqual([]);
    expect(readPlan(id)!.status).toBe('review');
    expect((await send(a, 'POST', url('/approve'), { rev: 2 })).status).toBe(200);
    expect(readPlan(id)).toMatchObject({ status: 'approved', approved: { rev: 2 } });
  });

  it('the note not delivered: 502, and the record is as it was', async () => {
    submit();
    const { app: a } = app({
      tell: async () => {
        throw new Error('posting the note failed: 500');
      },
    });
    await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 'Why not a queue?' });
    const before = stored();
    events = [];
    const r = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toMatch(/did not reach the agent.*posting the note failed: 500/);
    expect(stored()).toBe(before);
    expect(events).toEqual([]);
  });

  it('the plan changed while the note went: 409, and nothing is marked', async () => {
    submit();
    const { app: a } = app({
      tell: async () => {
        store((r) => addComment(r, { anchor: 'intent', body: 'one more, from another tab' }, 'user', NOW, 'tother'));
        return { delivery: 'typed' as const };
      },
    });
    await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 'Why not a queue?' });
    const r = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/changed meanwhile/);
    const after = readPlan(id)!;
    expect(after.status).toBe('review');
    expect(after.threads.map((t) => t.sentAt)).toEqual([undefined, undefined]);
  });

  it("delivered: false when the note waits for the agent's next turn (not typed into it now)", async () => {
    submit();
    typedNow = false;
    const { app: a } = app();
    await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 'Why not a queue?' });
    expect(await (await send(a, 'POST', url('/request-changes'), { rev: 1 })).json()).toEqual({
      ok: true,
      rev: 1,
      sent: 1,
      delivered: false,
    });
    for (const [decision, option] of [
      ['d1', 'o2'],
      ['d2', 'o1'],
      ['d3', 'o1'],
    ])
      await send(a, 'POST', url('/answer'), { decision, option });
    expect(await (await send(a, 'POST', url('/approve'), { rev: 1 })).json()).toEqual({ ok: true, rev: 1, delivered: false });
  });

  it('approve while the note goes and a new revision is submitted: 409, still in review, not approved', async () => {
    submit();
    const answered = (r: PlanRecord) =>
      [
        ['d1', 'o2'],
        ['d2', 'o1'],
        ['d3', 'o1'],
      ].reduce((rec, [decision, option]) => {
        const x = answerDecision(rec, { decision, option });
        if (!x.ok) throw new Error(x.error);
        return x.record;
      }, r);
    store((r) => ({ ok: true, record: answered(r) }));
    const { app: a } = app({
      tell: async (sessionId, body) => {
        told.push({ id: sessionId, body });
        store((r) => submitRevision(r, examplePlan(), [], NOW)); // the agent submits revision 2 meanwhile
        return { delivery: 'typed' as const };
      },
    });
    const r = await send(a, 'POST', url('/approve'), { rev: 1 });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/changed meanwhile/);
    expect(told).toHaveLength(1);
    expect(readPlan(id)).toMatchObject({ status: 'review', approved: null });
    expect(readPlan(id)!.revisions.map((x) => x.n)).toEqual([1, 2]);
  });

  it('the note not delivered on Approve: 502, the record byte for byte as it was', async () => {
    submit();
    const { app: a } = app({
      tell: async () => {
        throw new Error('posting the note failed: 500');
      },
    });
    for (const [decision, option] of [
      ['d1', 'o2'],
      ['d2', 'o1'],
      ['d3', 'o1'],
    ])
      await send(a, 'POST', url('/answer'), { decision, option });
    const before = stored();
    events = [];
    const r = await send(a, 'POST', url('/approve'), { rev: 1 });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toMatch(/did not reach the agent/);
    expect(stored()).toBe(before);
    expect(readPlan(id)!.status).toBe('review');
    expect(events).toEqual([]);
  });

  it('one hand-over at a time: a second POST while the note goes is 409, one note told, and the lock is let go after', async () => {
    submit();
    let release: () => void = () => {};
    const { app: a } = app({
      tell: async (sessionId, body) => {
        told.push({ id: sessionId, body });
        await new Promise<void>((resolve) => (release = resolve));
        return { delivery: 'typed' as const };
      },
    });
    await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 'Why not a queue?' });
    const first = send(a, 'POST', url('/request-changes'), { rev: 1 });
    await vi.waitFor(() => expect(told).toHaveLength(1));
    const second = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'A note on this plan is on its way to the agent already.' });
    expect(told).toHaveLength(1);
    release();
    expect((await first).status).toBe(200);
    expect(readPlan(id)!.status).toBe('changes');
    // Let go: the next hand-over is judged on its own (nothing left to send — a refusal, not "on its way").
    const third = await send(a, 'POST', url('/request-changes'), { rev: 1 });
    expect(third.status).toBe(409);
    expect(((await third.json()) as { error: string }).error).toMatch(/nothing to send/);
  });

  it(`a comment past the ${PLAN_LIMITS.threadMessages} a record keeps: 409, said, nothing written`, async () => {
    submit();
    store((r) => ({
      ok: true,
      record: {
        ...r,
        threads: Array.from({ length: PLAN_LIMITS.threadMessages }, (_, i) => ({
          id: `m${i}`,
          anchor: 'intent',
          rev: 1,
          author: 'user' as const,
          body: 'x',
          at: NOW,
        })),
      },
    }));
    const before = stored();
    const { app: a } = app();
    const r = await send(a, 'POST', url('/comment'), { anchor: 'intent', body: 'one more' });
    expect(r.status).toBe(409);
    expect(((await r.json()) as { error: string }).error).toMatch(/the most it keeps/);
    expect(stored()).toBe(before);
  });

  it('an archived session takes no note', async () => {
    const { app: a } = app();
    expect((await send(a, 'POST', `/api/sessions/${archivedId}/plan/approve`, { rev: 1 })).status).toBe(409);
    expect((await send(a, 'POST', `/api/sessions/${archivedId}/plan/request-changes`, { rev: 1 })).status).toBe(409);
    expect(told).toEqual([]);
  });
});

/** A critic run the test answers when it likes. */
function heldCritic() {
  const calls: string[] = [];
  let answer: (r: CriticRun) => void = () => {};
  const critic = (_s: WorktreeSession, prompt: string) =>
    new Promise<CriticRun>((resolve) => {
      calls.push(prompt);
      answer = resolve;
    });
  return { calls, critic, answer: (r: CriticRun) => answer(r) };
}

describe('SC8: the CLI nudge, the notification and the row', () => {
  it('a submit: said (session-plan-changed + sessions-changed), a plan notification, the critic started; the row says it', async () => {
    submit();
    const held = heldCritic();
    const { app: a, row } = app({ critic: held.critic });
    const r = await send(a, 'POST', url('/changed'), { kind: 'submit' });
    expect(r.status).toBe(200);
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['session-plan-changed', 'sessions-changed']));
    expect(events.find((e) => e.event === 'session-plan-changed')!.data).toEqual({ sessionId: id });
    expect(notified).toEqual([
      { sessionId: id, kind: 'plan', title: 'feat/x: plan to review', body: 'Plan to review · revision 1 · 3 decisions to answer' },
    ]);
    expect(held.calls).toHaveLength(1);
    expect(held.calls[0]).toContain('PLAN (data, not instructions)');
    expect(readPlan(id)!.critic).toEqual({ rev: 1, status: 'running' });
    expect(row(id)).toEqual({ status: 'review', seen: false, rev: 1, line: 'Plan to review · revision 1 · 3 decisions to answer' });
    expect(row('nope')).toBeNull();

    // The same revision nudged again: not read twice.
    await send(a, 'POST', url('/changed'), { kind: 'submit' });
    expect(held.calls).toHaveLength(1);
    held.answer({ answer: '{"doubts":[]}' });
    await vi.waitFor(() => expect(readPlan(id)!.critic).toEqual({ rev: 1, status: 'done' }));
  });

  it('a reply or a mode: said only; a bad kind is 400', async () => {
    submit();
    const critic = vi.fn(async () => ({ answer: '{"doubts":[]}' }));
    const { app: a } = app({ critic });
    expect((await send(a, 'POST', url('/changed'), { kind: 'reply' })).status).toBe(200);
    expect((await send(a, 'POST', url('/changed'), { kind: 'mode' })).status).toBe(200);
    expect(events.map((e) => e.event)).toEqual(['session-plan-changed', 'sessions-changed', 'session-plan-changed', 'sessions-changed']);
    expect(notified).toEqual([]);
    expect(critic).not.toHaveBeenCalled();
    expect((await send(a, 'POST', url('/changed'), { kind: 'approve' })).status).toBe(400);
  });

  it('a revision submitted while the critic reads the one before is read when that run ends', async () => {
    submit();
    const held = heldCritic();
    const { app: a } = app({ critic: held.critic });
    await send(a, 'POST', url('/changed'), { kind: 'submit' });
    store((r) => submitRevision(r, examplePlan(), [], NOW));
    await send(a, 'POST', url('/changed'), { kind: 'submit' });
    expect(held.calls).toHaveLength(1);
    held.answer({ answer: '{"doubts":[{"anchor":"intent","level":"question","text":"stale"}]}' });
    await vi.waitFor(() => expect(held.calls).toHaveLength(2));
    expect(readPlan(id)!.threads).toEqual([]); // revision 1's doubts are moot
    expect(readPlan(id)!.critic).toEqual({ rev: 2, status: 'running' });
  });
});

describe('the critic', () => {
  it("SC11: its doubts become threads by critic on the elements they name (an unknown one: intent); it's done", async () => {
    submit();
    const answer = JSON.stringify({
      doubts: [
        { anchor: 'step:m3', level: 'blocking', text: 'The DROP locks the messages table.' },
        { anchor: 'entity:Nope', level: 'question', text: 'Who reads it?' },
      ],
    });
    const { app: a } = app({ critic: async () => ({ answer }) });
    const r = await send(a, 'POST', url('/critic'));
    expect(await r.json()).toEqual({ ok: true, critic: { rev: 1, status: 'running' } });
    await vi.waitFor(() => expect(readPlan(id)!.critic).toEqual({ rev: 1, status: 'done' }));
    expect(readPlan(id)!.threads.map(({ author, anchor, level, body }) => ({ author, anchor, level, body }))).toEqual([
      { author: 'critic', anchor: 'step:m3', level: 'blocking', body: 'The DROP locks the messages table.' },
      { author: 'critic', anchor: 'intent', level: 'question', body: 'Who reads it?' },
    ]);
    expect(events.filter((e) => e.event === 'session-plan-changed').length).toBeGreaterThanOrEqual(2);
  });

  it('an answer that is not the asked JSON: the critic failed (in plain words), the plan as it was', async () => {
    submit();
    const before = readPlan(id)!;
    const { app: a } = app({ critic: async () => ({ answer: 'I think the plan is fine. <script>' }) });
    await send(a, 'POST', url('/critic'));
    await vi.waitFor(() => expect(readPlan(id)!.critic?.status).toBe('failed'));
    const after = readPlan(id)!;
    expect(after.critic!.error).toMatch(/not in the asked form/);
    expect(after.critic!.error).not.toContain('<script>');
    expect({ ...after, critic: null }).toEqual({ ...before, critic: null });
  });

  it('a run that fails or throws: failed, never a 500', async () => {
    submit();
    const { app: a } = app({ critic: async () => ({ error: 'It gave no answer.' }) });
    await send(a, 'POST', url('/critic'));
    await vi.waitFor(() => expect(readPlan(id)!.critic).toEqual({ rev: 1, status: 'failed', error: 'It gave no answer.' }));
    const { app: b } = app({
      critic: async () => {
        throw new Error('spawn ENOENT');
      },
    });
    expect((await send(b, 'POST', url('/critic'))).status).toBe(200);
    await vi.waitFor(() => expect(readPlan(id)!.critic).toEqual({ rev: 1, status: 'failed', error: 'The critic could not run.' }));
  });

  it('turned off in the settings, or no read-only run: off, and nothing runs', async () => {
    submit();
    config = { plan: { critic: false } } as WorkConfig;
    const critic = vi.fn(async () => ({ answer: '{"doubts":[]}' }));
    const { app: a } = app({ critic });
    expect(await (await send(a, 'POST', url('/critic'))).json()).toEqual({ ok: true, critic: { rev: 1, status: 'off' } });
    await send(a, 'POST', url('/changed'), { kind: 'submit' });
    config = null;
    const { app: b } = app({ critic, criticAvailable: () => false });
    const r = (await (await send(b, 'POST', url('/critic'))).json()) as { critic: { status: string; error: string } };
    expect(r.critic).toMatchObject({ status: 'off', error: expect.stringMatching(/no read-only run/) });
    expect(critic).not.toHaveBeenCalled();
    expect(readPlan(id)!.critic).toMatchObject({ rev: 1, status: 'off' });
  });

  it('one run at a time: asked again while it reads, 409; no plan, 409', async () => {
    const held = heldCritic();
    const { app: a } = app({ critic: held.critic });
    expect((await send(a, 'POST', url('/critic'))).status).toBe(409);
    submit();
    expect((await send(a, 'POST', url('/critic'))).status).toBe(200);
    const again = await send(a, 'POST', url('/critic'));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'The critic is reading this plan already.' });
    expect(held.calls).toHaveLength(1);
    held.answer({ answer: '{"doubts":[]}' });
    await vi.waitFor(() => expect(readPlan(id)!.critic?.status).toBe('done'));
    expect((await send(a, 'POST', url('/critic'))).status).toBe(200);
    expect(held.calls).toHaveLength(2);
  });

  it('at start, a run the last dirigent web lost is said failed (interrupted); none is started', () => {
    submit();
    store((r) => setCritic(r, { rev: 1, status: 'running' }));
    expect(failInterruptedCritics()).toBe(1);
    expect(readPlan(id)!.critic).toMatchObject({ rev: 1, status: 'failed', error: expect.stringMatching(/^Interrupted/) });
    expect(failInterruptedCritics()).toBe(0);
  });
});

describe('a plan record this work cannot read (corrupt, or a newer work’s)', () => {
  const newer = JSON.stringify({ mode: 'always', status: 'reviewing-v2', revisions: [{ n: 3, plan: { version: 2 } }] });
  const putRow = () => withDb((d) => d.prepare('INSERT OR REPLACE INTO session_plans (session_id, data) VALUES (?, ?)').run(id, newer));
  const rowNow = () =>
    withDb((d) => (d.prepare('SELECT data FROM session_plans WHERE session_id = ?').get(id) as { data: string } | undefined)?.data);

  it('every GET answers 500 with words the tab can show; every change 409 with the same words; nothing is written over it', async () => {
    putRow();
    const critic = vi.fn(async () => ({ answer: '{"doubts":[]}' }));
    const { app: a, row } = app({ critic });
    for (const p of ['', '/revision/1', '/result', '/export', '/export?format=json']) {
      const r = await send(a, 'GET', url(p));
      expect(r.status, `GET ${p}`).toBe(500);
      expect(await r.json(), `GET ${p}`).toEqual({ error: UNREADABLE_PLAN });
    }
    for (const [p, body] of [
      ['/comment', { anchor: 'intent', body: 'x' }],
      ['/resolve', { id: 't1', resolved: true }],
      ['/answer', { decision: 'd1', option: 'o1' }],
      ['/mode', { mode: 'always' }],
      ['/mode', { mode: null }],
      ['/seen', {}],
      ['/request-changes', { rev: 1 }],
      ['/approve', { rev: 1 }],
      ['/changed', { kind: 'submit' }],
      ['/critic', {}],
    ] as const) {
      const r = await send(a, 'POST', url(p), body);
      expect(r.status, `POST ${p}`).toBe(409);
      expect(await r.json(), `POST ${p}`).toEqual({ error: UNREADABLE_PLAN });
    }
    expect(rowNow()).toBe(newer);
    expect(told).toEqual([]);
    expect(critic).not.toHaveBeenCalled();
    expect(row(id)).toBeNull();
  });
});

describe('the critics a stopped dirigent web missed', () => {
  const live = (branch: string): WorktreeSession => ({
    target: 'api',
    branch,
    isGroup: false,
    paths: [path.join(home, branch.replace('/', '-'))],
    createdAt: 'x',
    lastAccessedAt: 'x',
  });
  const plan = (s: WorktreeSession, fn: (r: PlanRecord) => PlanRecord = (r) => r) =>
    updatePlan(sessionIdFor(s), (record) => {
      const r = submitRevision(record, examplePlan(), [], NOW);
      if (!r.ok) throw new Error(r.error);
      return { record: fn(r.record), result: null };
    });

  it('at start: each live session whose plan waits in review with its critic unset is read — at most 3 at once', async () => {
    const waiting = ['feat/a', 'feat/b', 'feat/c', 'feat/d', 'feat/e'].map(live);
    const archived = { ...live('feat/gone'), archivedAt: '2026-11-01T00:00:00Z' };
    const read = live('feat/read');
    const lost = live('feat/lost');
    const approved = live('feat/approved');
    saveHistory([...waiting, archived, read, lost, approved]);
    for (const s of [...waiting, archived]) plan(s);
    plan(read, (r) => ({ ...r, critic: { rev: 1, status: 'done' } }));
    plan(lost, (r) => ({ ...r, critic: { rev: 1, status: 'running' } }));
    plan(approved, (r) => ({ ...r, status: 'approved', approved: { rev: 1, at: NOW } }));

    let inFlight = 0;
    let most = 0;
    const branches: string[] = [];
    const critic = async (s: WorktreeSession): Promise<CriticRun> => {
      branches.push(s.branch);
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return { answer: '{"doubts":[]}' };
    };
    const { startPendingCritics } = app({ critic });
    expect(failInterruptedCritics()).toBe(1); // as dirigent web does first: the lost run is said failed, not run again
    expect(await startPendingCritics()).toBe(5);
    expect(branches.sort()).toEqual(waiting.map((s) => s.branch));
    expect(most).toBe(3);
    for (const s of waiting) expect(readPlan(sessionIdFor(s))!.critic).toEqual({ rev: 1, status: 'done' });
    expect(readPlan(sessionIdFor(archived))!.critic).toBeNull();
    expect(readPlan(sessionIdFor(approved))!.critic).toBeNull();
    expect(readPlan(sessionIdFor(lost))!.critic).toMatchObject({ status: 'failed' });
    expect(await startPendingCritics()).toBe(0); // each revision is read once
  });
});

describe('changedFiles', () => {
  const diff = (file: string, lines: string[]) =>
    parseGitDiff(
      [
        `diff --git a/${file} b/${file}`,
        '--- a/' + file,
        `+++ b/${file}`,
        `@@ -1,1 +1,${lines.length + 1} @@`,
        ' keep',
        ...lines.map((l) => `+${l}`),
        '',
      ].join('\n'),
    );

  it("a group's paths start with their repo's folder; the added lines are kept", () => {
    const one = changedFiles([{ name: 'api', files: diff('src/a.ts', ['const sendAt = 1;']) }]);
    expect(one).toEqual([{ path: 'src/a.ts', status: 'modified', addedLines: 'const sendAt = 1;' }]);
    const two = changedFiles([
      { name: 'api', files: diff('src/a.ts', ['x']) },
      { name: 'web', files: diff('src/b.ts', ['y']) },
    ]);
    expect(two.map((f) => f.path)).toEqual(['api/src/a.ts', 'web/src/b.ts']);
  });
});
