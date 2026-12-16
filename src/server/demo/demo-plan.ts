import type { Context, Hono } from 'hono';
import { elementIds } from '../../core/plan/plan-elements.js';
import { examplePlan } from '../../core/plan/plan-example.js';
import { lintPlan } from '../../core/plan/plan-lint.js';
import { DEFAULT_DATA_MODEL_PATTERNS, planModeFrom } from '../../core/plan/plan-mode.js';
import { currentRevision } from '../../core/plan/plan-record.js';
import {
  parseActBody,
  parseAnswerBody,
  parseChangedBody,
  parseCommentBody,
  parseExportFormat,
  parsePlanModeBody,
  parseResolveBody,
  parseRevisionNumber,
  planExport,
  staleRevision,
} from '../../core/plan/plan-requests.js';
import { planResult, type ChangedFile } from '../../core/plan/plan-result.js';
import {
  addComment,
  addCriticDoubts,
  answerDecision,
  approve,
  emptyRecord,
  markSeen,
  requestChanges,
  resolveThread,
  setCritic,
  setMode,
  submitRevision,
  type CriticDoubt,
  type PlanChange,
} from '../../core/plan/plan-state.js';
import type { Plan, PlanMode, PlanRecord, PlanWire, SessionPlanWire } from '../../core/plan/plan-types.js';
import { planRevisionWire, planWire, sessionPlanWire } from '../../core/plan/plan-wire.js';

/**
 * The demo's plans (core/plan/, the Plan tab): two sessions' records in memory, made and changed by the real pure
 * transitions (`plan-state.ts`), so the tab works as in dirigent web and nothing is written, run or read.
 *
 *   feat/invoice-pdf — revision 2 in review: the first sent back with a comment the agent answered, the critic's two
 *                      doubts on the second, one decision answered and two not (so Approve waits on them).
 *   feat/tax-report  — approved and built: its Result section holds the plan against canned changes.
 *
 * The critic is canned (its doubts arrive a moment after you ask); Approve and Request changes hand nothing to anyone.
 */

/** The session in review, and the one approved (scenario.ts's ids). */
export const DEMO_PLAN_REVIEW = 'demo-api-feat-invoice-pdf';
export const DEMO_PLAN_APPROVED = 'demo-api-feat-tax-report';

/** What the demo knows of a session, for its plan. */
interface DemoPlanSession {
  id: string;
  archivedAt?: string | null;
}

interface DemoPlanDeps {
  session: (id: string) => DemoPlanSession | null;
  /** The mode the settings give the session (the demo's settings in memory). */
  modeInputs: (id: string) => { repoModes: Array<PlanMode | undefined>; global: PlanMode | undefined };
  broadcast: (event: string, data: unknown) => void;
  clockMs: () => number;
}

/** Revision 1 of the scheduled sends: no attempts counter or due index, no step for the old drafts, one decision fewer. */
function firstDraft(): Plan {
  const p = examplePlan();
  p.decisions = p.decisions.filter((d) => d.id !== 'd3');
  p.risks = p.risks.filter((r) => r.id !== 'x2');
  p.dataModel.migration = p.dataModel.migration.filter((s) => s.id !== 'm3');
  for (const e of p.dataModel.entities) {
    if (e.name !== 'ScheduledMessage') continue;
    e.fields = e.fields.filter((f) => f.name !== 'attempts');
    e.indexes = [];
  }
  return p;
}

/** A small plan, approved and built: the tax report. */
function taxReportPlan(): Plan {
  return {
    version: 1,
    title: 'Monthly tax report',
    intent: {
      ask: 'Finance wants the tax collected per rate for a month, as JSON for the dashboard and CSV for the accountants.',
      approach:
        'A report endpoint sums the invoice lines of a period per tax rate. Each run is kept as a snapshot, so a month ' +
        'once reported keeps its figures when a rate changes later.',
      alternatives: [{ id: 'a1', title: 'Compute it on every request', whyNot: 'A rate changed later would change a closed month.' }],
      outOfScope: ['PDF output', 'Quarterly reports'],
      confidence: { level: 'high', why: 'The tax rates branch already gives every invoice line its rate.' },
    },
    dataModel: {
      entities: [
        {
          name: 'TaxReportSnapshot',
          change: 'new',
          table: 'tax_report_snapshots',
          source: 'src/Api/Reports/TaxReportSnapshot.cs:1',
          summary: "One month's totals per rate, as reported.",
          fields: [
            { name: 'Id', type: 'uuid', change: 'new', nullable: false, key: 'pk' },
            { name: 'Period', type: 'char(7)', change: 'new', nullable: false, note: '2026-11' },
            { name: 'TaxRateId', type: 'uuid', change: 'new', nullable: false, key: 'fk' },
            { name: 'Net', type: 'numeric(14,2)', change: 'new', nullable: false },
            { name: 'Tax', type: 'numeric(14,2)', change: 'new', nullable: false },
            { name: 'CreatedAt', type: 'timestamptz', change: 'new', nullable: false, default: 'now()' },
          ],
          indexes: [{ name: 'ux_tax_report_period_rate', fields: ['Period', 'TaxRateId'], unique: true, change: 'new' }],
          readBy: [{ where: 'TaxReport.ForPeriod()', file: 'src/Api/Reports/TaxReport.cs' }],
          writtenBy: [{ where: 'TaxReport.Snapshot()', file: 'src/Api/Reports/TaxReport.cs' }],
        },
        {
          name: 'TaxRate',
          change: 'existing',
          table: 'tax_rates',
          source: 'src/Api/Tax/TaxRate.cs:5',
          fields: [
            { name: 'Id', type: 'uuid', nullable: false, key: 'pk' },
            { name: 'Percent', type: 'numeric(5,2)', nullable: false },
          ],
          indexes: [],
          readBy: [],
          writtenBy: [],
        },
      ],
      relations: [
        { id: 'r1', from: 'TaxReportSnapshot', to: 'TaxRate', kind: 'n-1', via: 'TaxRateId', onDelete: 'restrict', change: 'new' },
      ],
      migration: [
        {
          id: 'm1',
          title: 'Add tax_report_snapshots',
          file: 'src/Api/Migrations/20261201_TaxReportSnapshots.cs',
          destructive: false,
          rollback: 'Drop the table.',
        },
      ],
    },
    code: {
      behaviours: [
        {
          id: 'b1',
          claim: "GET /api/reports/tax?period=2026-11 answers the month's totals per rate, from its snapshot when there is one.",
          calls: [
            { id: 'c1', depth: 0, mark: 'new', text: 'GET /api/reports/tax', file: 'src/Api/Controllers/TaxReportController.cs', line: 14 },
            { id: 'c2', depth: 1, mark: 'new', text: 'TaxReport.ForPeriod(period)', file: 'src/Api/Reports/TaxReport.cs' },
            { id: 'c3', depth: 2, mark: 'context', text: 'db.InvoiceLines.Where(l => l.Invoice.IssuedIn(period))' },
            { id: 'c4', depth: 2, mark: 'new', text: 'TaxReport.Snapshot(period, totals)', file: 'src/Api/Reports/TaxReport.cs' },
          ],
          files: [
            { path: 'src/Api/Controllers/TaxReportController.cs', change: 'new' },
            { path: 'src/Api/Reports/TaxReport.cs', change: 'new' },
            { path: 'src/Api/Reports/TaxReportSnapshot.cs', change: 'new' },
            { path: 'src/Api/Data/AppDbContext.cs', change: 'changed' },
          ],
        },
      ],
      contracts: [{ id: 'k1', kind: 'endpoint', signature: 'GET /api/reports/tax?period=YYYY-MM[&format=csv] → TaxReport', change: 'new' }],
      tests: [{ path: 'tests/Api.Tests/Reports/TaxReportTests.cs', covers: 'totals per rate; a closed month keeps its figures' }],
    },
    decisions: [
      {
        id: 'd1',
        question: 'Round the tax per invoice line, or once per rate total?',
        options: [
          { id: 'o1', label: 'Per invoice line', detail: 'As the invoices show it.' },
          { id: 'o2', label: 'Once per total' },
        ],
        default: 'o1',
        why: 'The report then adds up to the invoices sent.',
      },
    ],
    risks: [],
  };
}

/** What the approved session changed (made up): the plan's files, the EF snapshot it didn't name, and a README line. */
const TAX_CHANGES: ChangedFile[] = [
  { path: 'src/Api/Controllers/TaxReportController.cs', status: 'added', addedLines: 'public class TaxReportController' },
  { path: 'src/Api/Reports/TaxReport.cs', status: 'added', addedLines: 'public sealed class TaxReport\nTaxReportSnapshot Snapshot(' },
  {
    path: 'src/Api/Reports/TaxReportSnapshot.cs',
    status: 'added',
    addedLines: 'public Guid Id\npublic string Period\npublic Guid TaxRateId\npublic decimal Net\npublic decimal Tax',
  },
  { path: 'src/Api/Data/AppDbContext.cs', status: 'modified', addedLines: 'public DbSet<TaxReportSnapshot> TaxReportSnapshots' },
  {
    path: 'src/Api/Migrations/20261201_TaxReportSnapshots.cs',
    status: 'added',
    addedLines: 'migrationBuilder.CreateTable("tax_report_snapshots"',
  },
  { path: 'src/Api/Migrations/AppDbContextModelSnapshot.cs', status: 'modified', addedLines: 'b.ToTable("tax_report_snapshots");' },
  { path: 'tests/Api.Tests/Reports/TaxReportTests.cs', status: 'added', addedLines: 'public class TaxReportTests' },
  { path: 'README.md', status: 'modified', addedLines: '- `GET /api/reports/tax`: the monthly tax report' },
];

/** The critic's canned doubts: those on elements the plan has (else one on the plan as a whole). */
const CANNED_DOUBTS: CriticDoubt[] = [
  {
    anchor: 'step:m3',
    level: 'blocking',
    text: "m3 drops messages.send_after in the transaction that copies the drafts: on the 40M-row messages table the DROP takes an ACCESS EXCLUSIVE lock for the copy's whole length. Copy first, drop in a later deploy.",
  },
  {
    anchor: 'behaviour:b2',
    level: 'question',
    text: 'SendWorker.markSent() writes the message id, but src/services/messages.ts:51 also emits message.created: does a scheduled send reach the webhooks twice when a worker retries after the post?',
  },
  {
    anchor: 'entity:TaxReportSnapshot',
    level: 'question',
    text: 'TaxRate.Percent can change mid-month (src/Api/Tax/TaxRate.cs:12): should the snapshot keep the percent it used, not only the rate id?',
  },
];

const cannedDoubts = (plan: Plan): CriticDoubt[] => {
  const ids = elementIds(plan);
  const mine = CANNED_DOUBTS.filter((d) => ids.has(d.anchor));
  return mine.length ? mine : [{ anchor: 'intent', level: 'question', text: 'Nothing in the code contradicts the plan as written.' }];
};

/** Apply a transition that can't be refused here (the seed's own steps). */
function must<X extends object>(r: PlanChange<X>): PlanRecord {
  if (!r.ok) throw new Error(`demo plan seed: ${r.error}`);
  return r.record;
}

/** The two records, built step by step through the real transitions, `clockMs` being now. */
function seed(clockMs: number): Map<string, PlanRecord> {
  const at = (minutesAgo: number) => new Date(clockMs - minutesAgo * 60_000).toISOString();
  let n = 0;
  const id = () => `t${(++n).toString(16).padStart(6, '0')}`;

  // In review: revision 1 sent back with your comment, the agent's reply, revision 2 with the critic's two doubts.
  const draft = firstDraft();
  let review: PlanRecord = { ...emptyRecord(), mode: 'data-model' };
  review = must(submitRevision(review, draft, lintPlan(draft), at(190)));
  review = must(addCriticDoubts(review, 1, [], at(186), id));
  review = must(
    addComment(
      review,
      { anchor: 'entity:ScheduledMessage', body: 'If a send fails, how many times is it tried? Nothing here counts the tries.' },
      'user',
      at(170),
      id(),
    ),
  );
  review = must(requestChanges(review, at(168)));
  const asked = review.threads[0]?.id ?? '';
  review = must(
    addComment(
      review,
      {
        parentId: asked,
        body: 'Added attempts (int, default 0): the worker gives up after 5 and marks it failed. Also added the due index and m3 for the old drafts.',
      },
      'agent',
      at(150),
      id(),
    ),
  );
  const plan = examplePlan();
  review = must(submitRevision(review, plan, lintPlan(plan), at(148)));
  review = must(addCriticDoubts(review, 2, cannedDoubts(plan), at(144), id));
  review = must(answerDecision(review, { decision: 'd2', option: 'o2', note: 'Annual reminders are the main use.' }));

  // Approved and built.
  const tax = taxReportPlan();
  let approved: PlanRecord = { ...emptyRecord(), mode: 'data-model' };
  approved = must(submitRevision(approved, tax, lintPlan(tax), at(60 * 7)));
  approved = must(addCriticDoubts(approved, 1, [], at(60 * 7 - 3), id));
  approved = must(answerDecision(approved, { decision: 'd1', option: 'o1' }));
  approved = must(approve(approved, at(60 * 6)));

  return new Map([
    [DEMO_PLAN_REVIEW, review],
    [DEMO_PLAN_APPROVED, approved],
  ]);
}

/** The plan routes of session-plan-routes.ts, on the records above; returns each session's row. */
export function mountDemoPlans(app: Hono, deps: DemoPlanDeps): { row: (sessionId: string) => SessionPlanWire | undefined } {
  const records = seed(deps.clockMs());
  const now = () => new Date(deps.clockMs()).toISOString();
  let next = 0;
  const idsFor = (record: PlanRecord) => {
    const taken = new Set(record.threads.map((t) => t.id));
    return () => {
      for (;;) {
        const id = `d${(++next).toString(16).padStart(5, '0')}`;
        if (!taken.has(id)) {
          taken.add(id);
          return id;
        }
      }
    };
  };
  const read = (id: string) => records.get(id) ?? emptyRecord();
  const changed = (sessionId: string) => {
    deps.broadcast('session-plan-changed', { sessionId });
    deps.broadcast('sessions-changed', { ts: Date.now() });
  };
  /** A transition on the session's record: kept unless refused. */
  const change = <X extends object>(id: string, fn: (record: PlanRecord) => PlanChange<X>): PlanChange<X> => {
    const r = fn(read(id));
    if (r.ok) records.set(id, r.record);
    return r;
  };
  const modeOf = (id: string, record: PlanRecord): PlanWire['mode'] => {
    const m = planModeFrom(record.mode, { ...deps.modeInputs(id), patterns: DEFAULT_DATA_MODEL_PATTERNS });
    return { effective: m.mode, own: record.mode, source: m.source, label: m.label };
  };
  const unknown = (c: Context) => c.json({ error: 'unknown session' }, 404);
  const bodyOf = (c: Context): Promise<unknown> => c.req.json().catch(() => ({}));
  const reading = new Set<string>();

  app.get('/api/sessions/:id/plan', (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const record = read(id);
    return c.json(planWire(record, modeOf(id, record)) satisfies PlanWire);
  });

  app.get('/api/sessions/:id/plan/revision/:n', (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const n = parseRevisionNumber(c.req.param('n'));
    if (!n.ok) return c.json({ error: n.error }, 400);
    const wire = planRevisionWire(read(id), n.value);
    if (!wire) return c.json({ error: `The plan has no revision ${n.value} kept.` }, 404);
    return c.json(wire);
  });

  app.get('/api/sessions/:id/plan/result', (c) => {
    const id = c.req.param('id');
    const s = deps.session(id);
    if (!s) return unknown(c);
    const plan = currentRevision(read(id))?.plan;
    if (!plan) return c.json({ none: true });
    if (s.archivedAt) return c.json({ error: 'It is archived: its changes are not on disk.' }, 409);
    return c.json(planResult(plan, id === DEMO_PLAN_APPROVED ? TAX_CHANGES : [], { patterns: DEFAULT_DATA_MODEL_PATTERNS }));
  });

  app.get('/api/sessions/:id/plan/export', (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const format = parseExportFormat(c.req.query('format'));
    if (!format.ok) return c.json({ error: format.error }, 400);
    const out = planExport(read(id), format.value);
    if (!out.ok) return c.json({ error: 'No plan submitted yet.' }, 404);
    if (out.format === 'json') return c.json(out.plan);
    return c.body(out.markdown, 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
  });

  // No CLI writes the demo's records: the nudge is only said on.
  app.post('/api/sessions/:id/plan/changed', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const kind = parseChangedBody(await bodyOf(c));
    if (!kind.ok) return c.json({ error: kind.error }, 400);
    changed(id);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/plan/comment', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const input = parseCommentBody(await bodyOf(c));
    if (!input.ok) return c.json({ error: input.error }, 400);
    const r = change(id, (record) => addComment(record, input.value, 'user', now(), idsFor(record)()));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, thread: r.thread });
  });

  app.post('/api/sessions/:id/plan/resolve', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const body = parseResolveBody(await bodyOf(c));
    if (!body.ok) return c.json({ error: body.error }, 400);
    const { id: thread, resolved } = body.value;
    const r = change(id, (record) => resolveThread(record, thread, resolved));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/plan/answer', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const input = parseAnswerBody(await bodyOf(c));
    if (!input.ok) return c.json({ error: input.error }, 400);
    const r = change(id, (record) => answerDecision(record, input.value));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true });
  });

  // The demo hands the note to nobody: the record changes as the real route's does once the note went.
  app.post('/api/sessions/:id/plan/request-changes', async (c) => {
    const id = c.req.param('id');
    const s = deps.session(id);
    if (!s) return unknown(c);
    if (s.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    const asked = parseActBody(await bodyOf(c));
    if (!asked.ok) return c.json({ error: asked.error }, 400);
    const stale = staleRevision(asked.value, currentRevision(read(id))?.n ?? 0);
    if (stale) return c.json({ error: stale }, 409);
    const r = change(id, (record) => requestChanges(record, now()));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, rev: currentRevision(r.record)?.n ?? 0, sent: r.sent.length, delivered: true });
  });

  app.post('/api/sessions/:id/plan/approve', async (c) => {
    const id = c.req.param('id');
    const s = deps.session(id);
    if (!s) return unknown(c);
    if (s.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    const asked = parseActBody(await bodyOf(c));
    if (!asked.ok) return c.json({ error: asked.error }, 400);
    const stale = staleRevision(asked.value, currentRevision(read(id))?.n ?? 0);
    if (stale) return c.json({ error: stale }, 409);
    const r = change(id, (record) => approve(record, now()));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, rev: currentRevision(r.record)?.n ?? 0, delivered: true });
  });

  app.post('/api/sessions/:id/plan/mode', async (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    const mode = parsePlanModeBody(await bodyOf(c));
    if (!mode.ok) return c.json({ error: mode.error }, 400);
    const r = change(id, (record) => setMode(record, mode.value));
    if (!r.ok) return c.json({ error: r.error }, 409);
    changed(id);
    return c.json({ ok: true, mode: modeOf(id, r.record) });
  });

  app.post('/api/sessions/:id/plan/seen', (c) => {
    const id = c.req.param('id');
    if (!deps.session(id)) return unknown(c);
    if (!read(id).seen) {
      change(id, (record) => markSeen(record));
      changed(id);
    }
    return c.json({ ok: true });
  });

  // A canned reading: running for a moment, then its doubts (the ones on elements the plan has).
  app.post('/api/sessions/:id/plan/critic', (c) => {
    const id = c.req.param('id');
    const s = deps.session(id);
    if (!s) return unknown(c);
    if (s.archivedAt) return c.json({ error: 'It is archived: restore it first.' }, 409);
    if (reading.has(id)) return c.json({ error: 'The critic is reading this plan already.' }, 409);
    const cur = currentRevision(read(id));
    if (!cur) return c.json({ error: 'There is no plan for the critic to read.' }, 409);
    const critic = { rev: cur.n, status: 'running' as const };
    change(id, (record) => setCritic(record, critic));
    reading.add(id);
    changed(id);
    const timer = setTimeout(() => {
      reading.delete(id);
      change(id, (record) => addCriticDoubts(record, cur.n, cannedDoubts(cur.plan), now(), idsFor(record)));
      changed(id);
    }, 1500);
    timer.unref?.();
    return c.json({ ok: true, critic });
  });

  return { row: (sessionId) => sessionPlanWire(read(sessionId)) };
}
