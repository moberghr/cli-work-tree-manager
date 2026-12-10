import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { DEMO_PLAN_APPROVED, DEMO_PLAN_REVIEW, mountDemoPlans } from '../../../src/server/demo/demo-plan.js';
import { parsePlan } from '../../../src/core/plan/plan-schema.js';
import type { PlanResult, PlanWire } from '../../../src/core/plan/plan-types.js';

/** The demo's plans: one in review at revision 2, one approved with a result — in memory, by the real transitions. */
function demo() {
  const app = new Hono();
  const events: string[] = [];
  const known = new Set([DEMO_PLAN_REVIEW, DEMO_PLAN_APPROVED, 'demo-web-other']);
  const plans = mountDemoPlans(app, {
    session: (id) => (known.has(id) ? { id } : null),
    modeInputs: () => ({ repoModes: [undefined], global: undefined }),
    broadcast: (event) => events.push(event),
    clockMs: () => Date.parse('2026-12-09T10:00:00Z'),
  });
  const get = async <T>(p: string) => (await app.request(p)).json() as Promise<T>;
  const post = (p: string, body: unknown = {}) =>
    app.request(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { app, plans, events, get, post };
}

describe('the demo plans', () => {
  it('are valid plans, by the real schema', async () => {
    const { get } = demo();
    for (const id of [DEMO_PLAN_REVIEW, DEMO_PLAN_APPROVED]) {
      expect(parsePlan(await get(`/api/sessions/${id}/plan/export?format=json`)).ok, id).toBe(true);
      expect(parsePlan((await get<{ plan: unknown }>(`/api/sessions/${id}/plan/revision/1`)).plan).ok, id).toBe(true);
    }
  });

  it('one in review at revision 2: a diff, two critic doubts, your comment with its reply, Approve waiting on two decisions', async () => {
    const { get, post, plans } = demo();
    const wire = await get<PlanWire>(`/api/sessions/${DEMO_PLAN_REVIEW}/plan`);
    expect(wire).toMatchObject({ status: 'review', current: { rev: 2 }, canApprove: false, unanswered: ['d1', 'd3'] });
    expect(wire.current!.diff!.added.map((d) => d.id)).toEqual(expect.arrayContaining(['step:m3', 'decision:d3']));
    expect(wire.threads.filter((t) => t.author === 'critic')).toHaveLength(2);
    expect(wire.threads.filter((t) => t.author === 'user').map((t) => t.replies.map((r) => r.author))).toEqual([['agent']]);
    expect(plans.row(DEMO_PLAN_REVIEW)).toMatchObject({ status: 'review', rev: 2, seen: false });
    expect((await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/approve`, { rev: 2 })).status).toBe(409);
    // The revision you read is named: an older one, or none, is refused.
    expect((await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/approve`, { rev: 1 })).status).toBe(409);
    expect((await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/approve`)).status).toBe(400);
    await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/answer`, { decision: 'd1', option: 'o2' });
    await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/answer`, { decision: 'd3', option: 'o1' });
    // As the real route answers it (delivered: the demo's agent "takes" it at once).
    expect(await (await post(`/api/sessions/${DEMO_PLAN_REVIEW}/plan/approve`, { rev: 2 })).json()).toEqual({
      ok: true,
      rev: 2,
      delivered: true,
    });
    expect(plans.row(DEMO_PLAN_REVIEW)).toMatchObject({ status: 'approved' });
  });

  it('one approved, with the plan against its changes; a session with none has no row', async () => {
    const { get, plans } = demo();
    expect(plans.row(DEMO_PLAN_APPROVED)).toMatchObject({ status: 'approved', rev: 1 });
    const result = await get<PlanResult>(`/api/sessions/${DEMO_PLAN_APPROVED}/plan/result`);
    expect(result.unplannedDataModel).toEqual(['src/Api/Migrations/AppDbContextModelSnapshot.cs']);
    expect(result.untouched).toEqual([]);
    expect(plans.row('demo-web-other')).toBeUndefined();
    expect(await get('/api/sessions/demo-web-other/plan/result')).toEqual({ none: true });
  });
});
