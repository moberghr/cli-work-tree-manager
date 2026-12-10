import { describe, expect, it } from 'vitest';
import { examplePlan, planFormatHelp } from '../../../src/core/plan/plan-example.js';
import { PLAN_LIMITS, parsePlan, parsePlanText } from '../../../src/core/plan/plan-schema.js';

describe('examplePlan', () => {
  it('is a valid plan, already in the form parsePlan gives back', () => {
    expect(parsePlan(examplePlan())).toEqual({ ok: true, plan: examplePlan() });
    expect(parsePlanText(JSON.stringify(examplePlan())).ok).toBe(true);
  });

  it('is a new object on every call', () => {
    const a = examplePlan();
    a.dataModel.entities[0].fields.pop();
    a.title = 'changed';
    expect(examplePlan().dataModel.entities[0].fields).toHaveLength(8);
    expect(examplePlan().title).toBe('Scheduled sends from the composer');
  });

  it('shows a new entity, a changed one and existing neighbours', () => {
    const { entities } = examplePlan().dataModel;
    expect(entities.map((e) => [e.name, e.change])).toEqual([
      ['ScheduledMessage', 'new'],
      ['Message', 'changed'],
      ['User', 'existing'],
      ['Channel', 'existing'],
    ]);
    const message = entities[1].fields;
    expect(message.filter((f) => f.change === 'new' && f.nullable === true)).toHaveLength(1);
    expect(message.filter((f) => f.change === 'changed' && f.was)).toHaveLength(1);
  });

  it('has relations, migration steps with a destructive one that rolls back and a backfill', () => {
    const { relations, migration } = examplePlan().dataModel;
    expect(relations).toHaveLength(3);
    expect(migration).toHaveLength(3);
    expect(migration.filter((s) => s.destructive && s.rollback)).toHaveLength(1);
    expect(migration.filter((s) => s.backfill)).toHaveLength(1);
  });

  it('has three behaviours whose calls use every mark', () => {
    const { behaviours, contracts, tests } = examplePlan().code;
    expect(behaviours).toHaveLength(3);
    expect(new Set(behaviours.flatMap((b) => b.calls.map((c) => c.mark)))).toEqual(new Set(['new', 'changed', 'removed', 'context']));
    expect(contracts.length).toBeGreaterThan(0);
    expect(tests.length).toBeGreaterThan(0);
  });

  it('has decisions with defaults, one on a field, risks and the whole intent', () => {
    const plan = examplePlan();
    expect(plan.decisions).toHaveLength(3);
    expect(plan.decisions.filter((d) => d.anchor?.startsWith('field:'))).toHaveLength(1);
    expect(plan.risks).toHaveLength(2);
    expect(plan.intent.alternatives.length).toBeGreaterThan(0);
    expect(plan.intent.outOfScope.length).toBeGreaterThan(0);
    expect(plan.intent.confidence).toBeDefined();
  });
});

describe('planFormatHelp', () => {
  const help = planFormatHelp();
  const lines = help.split('\n');

  it('runs between 60 and 100 lines that fit a terminal', () => {
    expect(lines.length).toBeGreaterThanOrEqual(60);
    expect(lines.length).toBeLessThanOrEqual(100);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(100);
  });

  it('describes every section', () => {
    for (const key of ['version', 'title', 'intent', 'dataModel', 'code', 'decisions', 'risks'])
      expect(help).toMatch(new RegExp(`^ {2}${key}\\??\\s`, 'm'));
    for (const part of [
      'dataModel.entities[]',
      'dataModel.relations[]',
      'dataModel.migration[]',
      'code.behaviours[]',
      'code.contracts?',
      'code.tests?',
    ]) {
      expect(help).toContain(part);
    }
  });

  it('names every form of element id', () => {
    for (const id of [
      'intent',
      'alternative:<id>',
      'entity:<Name>',
      'field:<Entity>.<field>',
      'index:<Entity>.<name>',
      'relation:<id>',
      'step:<id>',
      'behaviour:<id>',
      'call:<behaviourId>/<callId>',
      'contract:<id>',
      'decision:<id>',
      'risk:<id>',
    ]) {
      expect(help).toContain(id);
    }
  });

  it('states the bounds parsePlan enforces', () => {
    expect(help).toContain(`${PLAN_LIMITS.bytes / 1024} KB of JSON`);
    expect(help).toContain(`${PLAN_LIMITS.entities} entities, ${PLAN_LIMITS.fieldsPerEntity} fields each`);
    expect(help).toContain(`${PLAN_LIMITS.behaviours} behaviours, ${PLAN_LIMITS.callsPerBehaviour} calls each`);
    expect(help).toContain(`${PLAN_LIMITS.decisions} decisions`);
    expect(help).toContain(`${PLAN_LIMITS.optionsMin} to ${PLAN_LIMITS.optionsMax}`);
  });
});
