import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/** Set to make the session lookup throw (the fail-open case for it). */
const lookup = vi.hoisted(() => ({ broken: false }));
vi.mock('../../src/core/comments/pending-delivery.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/comments/pending-delivery.js')>();
  return {
    ...real,
    findSessionForCwd: (...args: Parameters<typeof real.findSessionForCwd>) => {
      if (lookup.broken) throw new Error('database is locked');
      return real.findSessionForCwd(...args);
    },
  };
});

import { editGateOutput } from '../../src/commands/hook.js';
import { agentById } from '../../src/core/agents/index.js';
import type { AgentAdapter } from '../../src/core/agents/types.js';
import { upsertSession } from '../../src/core/sessions/history.js';
import { sessionIdFor } from '../../src/core/sessions/session-id.js';
import { UnreadablePlanError, updatePlan } from '../../src/core/plan/plan-store.js';
import { emptyRecord, submitRevision } from '../../src/core/plan/plan-state.js';
import { examplePlan } from '../../src/core/plan/plan-example.js';
import { withDb } from '../../src/core/platform/db.js';
import type { PlanMode, PlanRecord } from '../../src/core/plan/plan-types.js';

/** SC2 end to end: the `edit-gate` hook (PreToolUse on Edit/Write/NotebookEdit) over a real session, config and plan row. */

const claude = agentById('claude');

async function session(branch: string) {
  const wt = path.join(os.homedir(), 'wt', 'api', branch.replace(/\//g, '-'));
  fs.mkdirSync(wt, { recursive: true });
  await upsertSession('api', false, branch, [wt]);
  return { wt, id: sessionIdFor({ target: 'api', branch }) };
}

function config(plan: object | null): void {
  fs.mkdirSync(path.join(os.homedir(), '.dirigent'), { recursive: true });
  fs.writeFileSync(
    path.join(os.homedir(), '.dirigent', 'config.json'),
    JSON.stringify({ worktreesRoot: os.homedir(), ...(plan ? { plan } : {}) }),
  );
}

/** The session's own plan record, written to state.db as work writes it. */
function plan(id: string, o: Partial<PlanRecord>): void {
  updatePlan(id, (r) => ({ record: { ...r, ...o }, result: null }));
}

const edit = (filePath: string) => ({ tool_name: 'Edit', tool_input: { file_path: filePath, old_string: 'a', new_string: 'b' } });
const gate = (payload: Record<string, unknown>, cwd: string, agent: AgentAdapter = claude, io: Parameters<typeof editGateOutput>[3] = {}) =>
  editGateOutput(payload, cwd, agent, io);

/** The refusal Claude Code reads: a PreToolUse deny with the reason given to the agent. */
function denial(out: string | null): string {
  expect(out).not.toBeNull();
  const parsed = JSON.parse(out!) as {
    hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };
  };
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  expect(parsed.hookSpecificOutput.permissionDecision).toBe('deny');
  return parsed.hookSpecificOutput.permissionDecisionReason;
}

describe('the edit gate hook (SC2)', () => {
  it('a mode that asks for a plan and none handed in: the edit is refused, the agent told to `dirigent plan submit` one', async () => {
    const { wt } = await session('feat/gate-none');
    config({ mode: 'always' });
    const reason = denial(await gate(edit(path.join(wt, 'src', 'orders.ts')), wt));
    expect(reason).toContain('`dirigent plan submit <file>`');
    expect(reason).toContain('`dirigent plan schema`');
    // Write and NotebookEdit too (the notebook's path is `notebook_path`).
    denial(await gate({ tool_name: 'Write', tool_input: { file_path: path.join(wt, 'new.ts'), content: 'x' } }, wt));
    denial(await gate({ tool_name: 'NotebookEdit', tool_input: { notebook_path: path.join(wt, 'a.ipynb'), new_source: 'x' } }, wt));
  });

  it("the session's own mode holds with no setting, and its folder's relative paths are its own", async () => {
    const { wt, id } = await session('feat/gate-own');
    config(null);
    plan(id, { mode: 'always' });
    denial(await gate(edit('src/orders.ts'), wt));
  });

  it("a file outside the session's folders (its scratch folder, where the plan is written): nothing said", async () => {
    const { wt } = await session('feat/gate-outside');
    config({ mode: 'always' });
    expect(await gate(edit(path.join(os.homedir(), 'scratch', 'plan.json')), wt)).toBeNull();
    // A sibling folder whose name starts with the session's is not inside it.
    expect(await gate(edit(`${wt}-other/src/x.ts`), wt)).toBeNull();
  });

  it('the plan approved: nothing said', async () => {
    const { wt, id } = await session('feat/gate-approved');
    config({ mode: 'always' });
    // (A row with no revision and no mode of its own holds nothing and isn't kept: this one has its own mode.)
    plan(id, { mode: 'always', status: 'approved', approved: { rev: 1, at: '2026-12-09T10:00:00.000Z' } });
    expect(await gate(edit(path.join(wt, 'src', 'orders.ts')), wt)).toBeNull();
  });

  it('mode off — by default, globally, for its repo, or its own choice over a global one — nothing said', async () => {
    const { wt, id } = await session('feat/gate-off');
    const file = path.join(wt, 'src', 'Migrations', '0001_init.cs');
    for (const c of [null, {}, { mode: 'off' }, { modes: { api: 'off' } }]) {
      config(c);
      expect(await gate(edit(file), wt), JSON.stringify(c)).toBeNull();
    }
    config({ mode: 'always' });
    plan(id, { mode: 'off' satisfies PlanMode });
    expect(await gate(edit(file), wt)).toBeNull();
  });

  it('data-model mode: a migration is refused (and said why), plain source is not', async () => {
    const { wt } = await session('feat/gate-dm');
    config({ modes: { api: 'data-model' }, paths: { api: ['*.graphql'] } });
    const reason = denial(await gate(edit(path.join(wt, 'src', 'Data', 'Migrations', '0001_init.cs')), wt));
    expect(reason).toContain('Only data-model files');
    denial(await gate(edit(path.join(wt, 'db', 'views', 'orders.sql')), wt));
    // The repo's own pattern, with no slash: at any depth.
    denial(await gate(edit(path.join(wt, 'api', 'schema', 'orders.graphql')), wt));
    expect(await gate(edit(path.join(wt, 'src', 'Services', 'OrderService.cs')), wt)).toBeNull();
  });

  it('a group session: its own folder (where its agent runs) is held too', async () => {
    const root = path.join(os.homedir(), 'wt', 'shop', 'feat-group');
    const repos = ['api', 'web'].map((r) => path.join(root, r));
    for (const r of repos) fs.mkdirSync(r, { recursive: true });
    await upsertSession('shop', true, 'feat/group', repos);
    config({ mode: 'always' });
    denial(await gate(edit(path.join(root, 'web', 'src', 'App.tsx')), root));
    denial(await gate(edit(path.join(root, 'NOTES.md')), root));
  });

  it("the agent's folder is not its session's (a `cd` into a scratch folder): the file's own session still holds it", async () => {
    const { wt } = await session('feat/gate-cd-scratch');
    config({ mode: 'always' });
    const scratch = path.join(os.homedir(), 'scratch-cd');
    fs.mkdirSync(scratch, { recursive: true });
    denial(await gate(edit(path.join(wt, 'src', 'orders.ts')), scratch));
    // …and a file in that scratch folder is still nobody's.
    expect(await gate(edit(path.join(scratch, 'plan.json')), scratch)).toBeNull();
  });

  it("from another session's folder (a coordinator's): the file's session is asked, not only the folder's", async () => {
    const child = await session('feat/gate-child');
    const coordinator = await session('feat/gate-coordinator');
    // The coordinator's plan is approved, the child's own mode asks for a plan it hasn't handed in.
    plan(coordinator.id, { mode: 'always', status: 'approved', approved: { rev: 1, at: '2026-12-09T10:00:00.000Z' } });
    plan(child.id, { mode: 'always' });
    config(null);
    denial(await gate(edit(path.join(child.wt, 'src', 'orders.ts')), coordinator.wt));
    // The other way round: the folder's session holds its own files whatever the other's plan says.
    expect(await gate(edit(path.join(coordinator.wt, 'src', 'x.ts')), child.wt)).toBeNull();
  });

  it('no work session for the folder, no file in the call, or an agent with no gate: nothing said', async () => {
    config({ mode: 'always' });
    const elsewhere = path.join(os.homedir(), 'elsewhere');
    expect(await gate(edit(path.join(elsewhere, 'x.ts')), elsewhere)).toBeNull();
    const { wt } = await session('feat/gate-nofile');
    expect(await gate({ tool_name: 'Edit', tool_input: {} }, wt)).toBeNull();
    expect(await gate({}, wt)).toBeNull();
    const noGate = { ...claude, events: claude.events ? { ...claude.events, editGate: undefined } : undefined } as AgentAdapter;
    expect(await gate(edit(path.join(wt, 'x.ts')), wt, noGate)).toBeNull();
  });

  it('fails open: an error of its own (the plan row, the config, the payload) lets the edit through, nothing said', async () => {
    const { wt } = await session('feat/gate-broken');
    config({ mode: 'always' });
    const file = path.join(wt, 'src', 'orders.ts');
    const boom = () => {
      throw new Error('database is locked');
    };
    expect(await gate(edit(file), wt, claude, { readPlan: boom })).toBeNull();
    expect(await gate(edit(file), wt, claude, { config: boom })).toBeNull();
    const throwingRead = {
      ...claude,
      events: { ...claude.events!, editGate: { read: boom, refuse: claude.events!.editGate!.refuse } },
    } as AgentAdapter;
    expect(await gate(edit(file), wt, throwingRead)).toBeNull();
    // …and with them working, the same call is refused: the nulls above are the failures, not the gate.
    denial(await gate(edit(file), wt, claude, { readPlan: () => ({ ...emptyRecord() }) }));
  });

  it('fails open when finding the session for the folder throws', async () => {
    const { wt } = await session('feat/gate-lookup');
    config({ mode: 'always' });
    lookup.broken = true;
    try {
      expect(await gate(edit(path.join(wt, 'src', 'orders.ts')), wt)).toBeNull();
    } finally {
      lookup.broken = false;
    }
    denial(await gate(edit(path.join(wt, 'src', 'orders.ts')), wt));
  });

  it('an approved plan, then a new revision submitted: held again', async () => {
    const { wt, id } = await session('feat/gate-reopened');
    config({ mode: 'always' });
    plan(id, { mode: 'always', status: 'approved', approved: { rev: 1, at: '2026-12-09T10:00:00.000Z' } });
    const file = path.join(wt, 'src', 'orders.ts');
    expect(await gate(edit(file), wt)).toBeNull();
    updatePlan(id, (r) => {
      const next = submitRevision(r, examplePlan(), [], '2026-12-09T11:00:00.000Z');
      if (!next.ok) throw new Error(next.error);
      return { record: next.record, result: null };
    });
    expect(denial(await gate(edit(file), wt))).toContain('with the user');
  });

  it('only ever denies: never an "allow" — what it lets through it says nothing about', async () => {
    const { wt, id } = await session('feat/gate-never-allow');
    const inside = edit(path.join(wt, 'src', 'orders.ts'));
    const outputs: Array<string | null> = [];
    config(null);
    outputs.push(await gate(inside, wt)); // off
    config({ mode: 'always' });
    outputs.push(await gate(edit(path.join(os.homedir(), 'scratch', 'plan.json')), wt)); // outside
    outputs.push(await gate(inside, wt, claude, { readPlan: () => ({ ...emptyRecord(), status: 'approved' }) })); // approved
    outputs.push(await gate(inside, wt, claude, { config: () => null })); // nothing set
    const allowed = outputs.length;
    outputs.push(await gate(inside, wt)); // no plan
    plan(id, { status: 'changes' });
    outputs.push(await gate(inside, wt)); // changes asked
    expect(outputs.slice(0, allowed)).toEqual(Array(allowed).fill(null));
    for (const out of outputs.slice(allowed)) denial(out);
    for (const out of outputs) expect(out ?? '').not.toMatch(/\ballow\b/i);
  });
});

describe('a plan record this work cannot read (written by a newer one?)', () => {
  const putUnreadable = (id: string) =>
    withDb((d) => d.prepare('INSERT OR REPLACE INTO session_plans (session_id, data) VALUES (?, ?)').run(id, '{"status":"reviewing-v2"}'));

  it('the repo or global mode holds, as if no plan was handed in, and the agent is told the record cannot be read', async () => {
    const { wt, id } = await session('feat/gate-unreadable');
    putUnreadable(id);
    const file = path.join(wt, 'src', 'orders.ts');
    config({ mode: 'always' });
    const reason = denial(await gate(edit(file), wt));
    expect(reason).toContain('cannot be read by this version of Dirigent');
    expect(reason).toContain('tell the user');
    // Through an injected reader too; and the mode off anywhere it can be seen: nothing said.
    expect(
      denial(
        await gate(edit(file), wt, claude, {
          readPlan: () => {
            throw new UnreadablePlanError(id);
          },
        }),
      ),
    ).toContain('cannot be read');
    config(null);
    expect(await gate(edit(file), wt)).toBeNull();
    config({ mode: 'always', modes: { api: 'off' } });
    expect(await gate(edit(file), wt)).toBeNull();
  });
});

describe('paths through links (macOS /var is /private/var): the session and the file compared as given and real', () => {
  /** A real worktree folder and a link to it, both under the test's home. */
  function linked(name: string) {
    const real = path.join(os.homedir(), 'real', name);
    fs.mkdirSync(path.join(real, 'src'), { recursive: true });
    const link = path.join(os.homedir(), 'links', name);
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(real, link, 'dir');
    return { real: fs.realpathSync.native(real), link };
  }

  it('recorded through the link, written through the real path (a file not there yet): held', async () => {
    const { real, link } = linked('rec-link');
    await upsertSession('api', false, 'feat/link-a', [link]);
    config({ mode: 'always' });
    denial(await gate(edit(path.join(real, 'src', 'new', 'x.ts')), real));
    denial(await gate(edit(path.join(real, 'src', 'orders.ts')), real));
    denial(await gate(edit('src/new/rel.ts'), real)); // relative: from the tool call's own folder
  });

  it('recorded by its real path, written through the link: held', async () => {
    const { real, link } = linked('rec-real');
    await upsertSession('api', false, 'feat/link-b', [real]);
    config({ mode: 'always' });
    denial(await gate(edit(path.join(link, 'src', 'new', 'y.ts')), link));
    denial(await gate(edit('src/y.ts'), link));
  });

  it('a link to a folder outside the session is outside it, however it is written', async () => {
    const { real } = linked('rec-plain');
    const scratch = linked('scratch-elsewhere');
    await upsertSession('api', false, 'feat/link-c', [real]);
    config({ mode: 'always' });
    expect(await gate(edit(path.join(scratch.link, 'plan.json')), real)).toBeNull();
    expect(await gate(edit(path.join(scratch.real, 'plan.json')), real)).toBeNull();
  });
});
