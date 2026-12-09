// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, Fragment, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { examplePlan } from '../../src/core/plan/plan-example.js';
import { lintPlan } from '../../src/core/plan/plan-lint.js';
import { DEFAULT_DATA_MODEL_PATTERNS } from '../../src/core/plan/plan-mode.js';
import { planResult } from '../../src/core/plan/plan-result.js';
import { addComment, answerDecision, emptyRecord, submitRevision } from '../../src/core/plan/plan-state.js';
import { planWire } from '../../src/core/plan/plan-wire.js';
import type { PlanRecord, PlanResult, PlanWire } from '../../src/core/plan/plan-types.js';
import { CALL_MARKS } from '../../src/web/src/state/plan/code.js';
import { planDomId, type PlanSectionProps } from '../../src/web/src/state/plan/common.js';
import { ANSWER_SETTLE_MS } from '../../src/web/src/state/plan/decisions.js';
import { RESULT_DATA_MODEL_WARNING, RESULT_EMPTY } from '../../src/web/src/state/plan/result.js';
import { threadsByAnchor } from '../../src/web/src/state/plan/threads.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The Plan tab's sections as drawn: the data model, the decisions, the code, the plan against the result. */
const h = vi.hoisted(() => ({ fetchPlanResult: vi.fn() }));
vi.mock('../../src/web/src/api/client.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/src/api/client.js')>()),
  fetchPlanResult: (id: string) => h.fetchPlanResult(id),
}));
vi.mock('../../src/web/src/api/events.js', () => ({ useSse: () => undefined }));

const { PlanDataModel } = await import('../../src/web/src/components/Plan/PlanDataModel.js');
const { PlanDecisions } = await import('../../src/web/src/components/Plan/PlanDecisions.js');
const { PlanCode } = await import('../../src/web/src/components/Plan/PlanCode.js');
const { PlanDiagram } = await import('../../src/web/src/components/Plan/PlanDiagram.js');
const { PlanThreadsProvider, ElementThreads } = await import('../../src/web/src/components/Plan/PlanThreads.js');
const { ThreadList } = await import('../../src/web/src/components/Plan/PlanThreadList.js');
const { Markdown } = await import('../../src/web/src/components/Markdown.js');
const { PlanResultSection } = await import('../../src/web/src/components/Plan/PlanResult.js');

const AT = '2026-12-08T10:00:00.000Z';
const MODE: PlanWire['mode'] = { effective: 'data-model', own: null, source: 'repo', label: 'When the data model is touched' };

function ok(change: { ok: true; record: PlanRecord } | { ok: false; error: string }): PlanRecord {
  if (!change.ok) throw new Error(change.error);
  return change.record;
}
const Threads = () => null;
let sessions = 0;
/** A section's props over the example plan, submitted (nothing answered), each call under a session of its own. */
function props(record?: PlanRecord, over: Partial<PlanSectionProps> = {}): PlanSectionProps {
  const plan = examplePlan();
  const r = record ?? ok(submitRevision(emptyRecord(), plan, lintPlan(plan), AT));
  return {
    sessionId: `s${++sessions}`,
    wire: planWire(r, MODE),
    plan,
    readOnly: false,
    marks: new Map(),
    threads: new Map(),
    onComment: vi.fn(async () => undefined),
    onResolve: vi.fn(async () => undefined),
    onAnswer: vi.fn(async () => undefined),
    focus: vi.fn(),
    ...over,
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
const $ = (sel: string) => container.querySelector<HTMLElement>(sel);
const $$ = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)];
const radios = (decision: string) => $$(`input[name="plan-decision-${decision}"]`) as HTMLInputElement[];

describe('PlanDataModel', () => {
  it('draws every entity and every field, each with the id a check or the diagram brings into view', () => {
    const p = props();
    act(() => root.render(createElement(PlanDataModel, { ...p, Threads })));
    for (const e of p.plan.dataModel.entities) {
      const el = document.getElementById(planDomId(`entity:${e.name}`));
      expect(el, e.name).not.toBeNull();
      expect(el!.textContent).toContain(e.name);
      for (const f of e.fields) {
        const row = document.getElementById(planDomId(`field:${e.name}.${f.name}`));
        expect(row, `${e.name}.${f.name}`).not.toBeNull();
        expect(row!.textContent).toContain(f.name);
      }
    }
  });
});

describe('PlanDecisions', () => {
  it('marks the decisions still unanswered, and only those', () => {
    const plan = examplePlan();
    let r = ok(submitRevision(emptyRecord(), plan, lintPlan(plan), AT));
    r = ok(answerDecision(r, { decision: 'd1', option: plan.decisions[0].default }));
    act(() => root.render(createElement(PlanDecisions, { ...props(r), Threads })));
    const card = (id: string) => document.getElementById(planDomId(`decision:${id}`))!;
    expect(card('d1').className).toContain('plan-decision-answered');
    expect(card('d1').textContent).not.toContain('Needs your answer');
    for (const id of ['d2', 'd3']) {
      expect(card(id).className).toContain('plan-decision-open');
      expect(card(id).textContent).toContain('Needs your answer');
    }
  });

  it('shows a choice at once and sends it once it settles: several changes, one answer, the last one', async () => {
    vi.useFakeTimers();
    const p = props();
    act(() => root.render(createElement(PlanDecisions, { ...p, Threads })));
    const [a, b] = radios('d2');
    act(() => a.click());
    act(() => b.click());
    expect(radios('d2')[1].checked).toBe(true);
    expect(p.onAnswer).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(ANSWER_SETTLE_MS);
      await Promise.resolve();
    });
    expect(p.onAnswer).toHaveBeenCalledTimes(1);
    expect(p.onAnswer).toHaveBeenCalledWith('d2', b.value, '');
  });

  it('a choice still settling when the tab goes is sent then', async () => {
    vi.useFakeTimers();
    const p = props();
    act(() => root.render(createElement(PlanDecisions, { ...p, Threads })));
    const first = radios('d3')[0];
    act(() => first.click());
    expect(p.onAnswer).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    expect(p.onAnswer).toHaveBeenCalledWith('d3', first.value, '');
    root = createRoot(container);
  });

  it('a note typed and not saved is still there when the tab is opened again', () => {
    const p = props();
    act(() => root.render(createElement(PlanDecisions, { ...p, Threads })));
    const input = () => document.getElementById(planDomId('decision:d1'))!.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), 'only on weekdays');
      input().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(createElement(PlanDecisions, { ...p, Threads })));
    expect(input().value).toBe('only on weekdays');
    expect(p.onAnswer).not.toHaveBeenCalled();
  });
});

describe('PlanCode', () => {
  it('draws each call with its mark (+ ~ − ·) and the id it is brought into view by', () => {
    const p = props();
    act(() => root.render(createElement(PlanCode, { ...p, Threads })));
    const calls = p.plan.code.behaviours.flatMap((b) => b.calls.map((c) => ({ b: b.id, c })));
    expect($$('.plan-call')).toHaveLength(calls.length);
    for (const { b, c } of calls) {
      const row = document.getElementById(planDomId(`call:${b}/${c.id}`))!;
      expect(row.className).toContain(`plan-call-${c.mark}`);
      expect(row.querySelector('.plan-call-mark')!.textContent).toBe(CALL_MARKS[c.mark]);
    }
    expect(new Set(calls.map((x) => x.c.mark))).toEqual(new Set(['new', 'changed', 'removed', 'context']));
  });
});

describe('PlanResultSection', () => {
  const plan = examplePlan();
  const result: PlanResult = planResult(
    plan,
    [
      { path: 'src/api/scheduled.ts', status: 'added', addedLines: 'export class ScheduledMessage { sendAt }' },
      { path: 'drizzle/0099_extra.sql', status: 'added', addedLines: 'ALTER TABLE x' },
      { path: 'README.md', status: 'modified', addedLines: 'docs' },
    ],
    { patterns: DEFAULT_DATA_MODEL_PATTERNS },
  );

  async function show(answer: PlanResult | { none: true }) {
    h.fetchPlanResult.mockResolvedValue(answer);
    await act(async () => {
      root.render(createElement(PlanResultSection, props()));
      await Promise.resolve();
    });
  }

  it('lists what the plan names and nothing touched, what was touched outside it (data model first), the names and the steps', async () => {
    await show(result);
    expect($('.plan-result-summary')!.textContent).toBe(result.summary);
    const unplanned = $$('.plan-result-files')
      .flatMap((l) => [...l.querySelectorAll('.plan-result-file, .plan-result-file-dm')])
      .map((x) => x.querySelector('.plan-result-path')!.textContent);
    expect(unplanned).toContain('drizzle/0099_extra.sql');
    expect(unplanned).toContain('README.md');
    expect(unplanned.indexOf('drizzle/0099_extra.sql')).toBeLessThan(unplanned.indexOf('README.md'));
    expect(container.textContent).toContain(RESULT_DATA_MODEL_WARNING);
    expect($('.plan-result-dm')!.textContent).toBe('data model');
    for (const u of result.untouched) expect(unplanned).toContain(u.path);
    for (const e of result.entities) expect($('.plan-result-entities')!.textContent).toContain(e.name);
    expect($$('.plan-result-steps li')).toHaveLength(result.steps.length);
  });

  it('nothing changed yet: says so, and no lists', async () => {
    await show(planResult(plan, [], { patterns: DEFAULT_DATA_MODEL_PATTERNS }));
    expect(container.textContent).toContain(RESULT_EMPTY);
    expect($('.plan-result-files')).toBeNull();
  });
});

describe('untrusted plan text is drawn as text', () => {
  const EVIL = '<img src=x onerror=alert(1)> <script>alert(1)</script>';
  /** The plan with the hostile text in every place an agent writes words (entity, field, call, decision, intent). */
  function evilPlan() {
    const plan = examplePlan();
    plan.intent.ask = EVIL;
    plan.intent.approach = EVIL;
    const e = plan.dataModel.entities[0];
    e.name = `E${EVIL}`;
    e.fields[0].name = `f${EVIL}`;
    e.fields[0].type = `t${EVIL}`;
    plan.code.behaviours[0].calls[0].text = EVIL;
    plan.decisions[0].question = EVIL;
    return plan;
  }
  const noElements = () => {
    expect(container.querySelector('img, script, [onerror]')).toBeNull();
    // (An attribute value may hold the text, `aria-label="<img…"`: that is a string, not an element.)
  };
  /** Through the sanitizer: no script and no handler (a plain image, as any Markdown may hold, is kept). */
  const sanitized = () => {
    expect(container.querySelector('script, [onerror]')).toBeNull();
  };
  const evilProps = (): PlanSectionProps => {
    const plan = evilPlan();
    const r = ok(submitRevision(emptyRecord(), plan, lintPlan(plan), AT));
    return { ...props(r), plan };
  };

  it('the data model, the diagram, the code and the decisions', () => {
    const p = evilProps();
    for (const C of [PlanDataModel, PlanCode, PlanDecisions]) {
      act(() => root.render(createElement(C, { ...p, Threads })));
      expect(container.textContent).toContain('<img src=x');
      noElements();
    }
    act(() => root.render(createElement(PlanDiagram, p)));
    expect(container.textContent).toContain('<img src=x');
    noElements();
  });

  it('a thread body, in the list and under its element', () => {
    const p = evilProps();
    const anchor = `entity:${p.plan.dataModel.entities[0].name}`;
    const r = ok(addComment(ok(submitRevision(emptyRecord(), p.plan, lintPlan(p.plan), AT)), { anchor, body: EVIL }, 'user', AT, 't1'));
    const wire = planWire(r, MODE);
    const q = { ...p, wire, threads: threadsByAnchor(wire.threads) };
    act(() =>
      root.render(
        createElement(PlanThreadsProvider, {
          sessionId: q.sessionId,
          wire,
          children: createElement(Fragment, null, createElement(ThreadList, q), createElement(ElementThreads, { ...q, anchor })),
        }),
      ),
    );
    sanitized();
  });

  it('the Markdown the intent’s approach goes through', () => {
    act(() => root.render(createElement(Markdown, { source: EVIL, block: true })));
    sanitized();
  });
});
