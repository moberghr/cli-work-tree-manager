import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { answeringCoordinator, questionOpens } from '../../src/commands/hook.js';
import { agentById } from '../../src/core/agents/index.js';
import { upsertSession } from '../../src/core/sessions/history.js';
import { sessionIdFor } from '../../src/core/sessions/session-id.js';
import { CHILD_ASKS_BY_REPORT, childPromptMessage } from '../../src/core/sessions/session-children.js';
import { attentionRank } from '../../src/core/status/session-status.js';

async function session(branch: string) {
  const wt = path.join(os.homedir(), 'wt', branch);
  fs.mkdirSync(wt, { recursive: true });
  await upsertSession('api', false, branch, [wt]);
  return { wt, id: sessionIdFor({ target: 'api', branch }) };
}

const colour = { question: 'Pick a colour', header: 'Colour', multiSelect: false, options: [{ label: 'Red' }, { label: 'Green' }] };
const payload = { tool_name: 'AskUserQuestion', tool_input: { questions: [colour] } };

describe('a question menu about to open (PreToolUse on AskUserQuestion)', () => {
  it('recorded as waiting on you with what it asks, dirigent web nudged; nothing said to the agent', async () => {
    const { wt, id } = await session('feat/ask');
    const record = vi.fn(async () => {});
    const post = vi.fn(async () => {});
    const out = await questionOpens(payload, wt, agentById('claude'), { record, post, coordinator: () => null });
    expect(out).toBeNull();
    expect(record).toHaveBeenCalledWith(id, { kind: 'notification', type: 'question', message: 'Pick a colour', questions: [colour] });
    expect(post).toHaveBeenCalledWith('api/status-changed', wt);
  });

  it('in a session its coordinator answers for: kept closed, the agent told to ask by `dirigent report` instead', async () => {
    const { wt } = await session('feat/kid');
    const record = vi.fn(async () => {});
    const out = await questionOpens(payload, wt, agentById('claude'), { record, post: vi.fn(), coordinator: () => 'parent-id' });
    expect(JSON.parse(out!)).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: CHILD_ASKS_BY_REPORT },
    });
    expect(record).not.toHaveBeenCalled();
  });

  it('outside a work session: nothing', async () => {
    expect(await questionOpens(payload, path.join(os.homedir(), 'elsewhere'), agentById('claude'), { coordinator: () => null })).toBeNull();
  });
});

describe('a coordinator answering for its sessions (childPromptsToCoordinator)', () => {
  it('only with the setting on, and only for a session it started', () => {
    const parentOf = (id: string) => (id === 'kid' ? { parentId: 'coord', at: 'x' } : null);
    expect(answeringCoordinator('kid', { parentOf, config: () => ({ childPromptsToCoordinator: true }) })).toBe('coord');
    expect(answeringCoordinator('kid', { parentOf, config: () => ({}) })).toBeNull();
    expect(answeringCoordinator('solo', { parentOf, config: () => ({ childPromptsToCoordinator: true }) })).toBeNull();
  });

  it('it is told what the session waits on and how to answer; you are not asked (out of the Inbox)', () => {
    const perm = childPromptMessage('api · feat/kid', 'api', 'feat/kid', { request: { tool: 'Bash', detail: 'npm test' } });
    expect(perm).toContain('Bash: npm test');
    expect(perm).toContain('dirigent child answer api feat/kid --allow');
    const q = childPromptMessage('api · feat/kid', 'api', 'feat/kid', { questions: 'Pick a colour\n   1. Red' });
    expect(q).toContain('dirigent child answer api feat/kid --choose');
    expect(attentionRank({ state: 'needs_input', seen: true, forCoordinator: true })).toBe(2);
    expect(attentionRank({ state: 'needs_input', seen: true })).toBe(0);
  });
});
