import { describe, expect, it } from 'vitest';
import { claudeEvents } from '../../../../src/core/agents/claude/hooks.js';

/** Claude Code's side of the plan gate: the file an Edit / Write / NotebookEdit would write, and the refusal. */
describe("Claude's edit gate (PreToolUse on Edit, Write, NotebookEdit)", () => {
  const gate = claudeEvents.editGate!;

  it('Edit and Write: tool_input.file_path', () => {
    const edit = {
      hook_event_name: 'PreToolUse',
      tool_name: 'Edit',
      cwd: '/w',
      tool_input: { file_path: '/w/a.ts', old_string: 'x', new_string: 'y' },
    };
    const write = { tool_name: 'Write', tool_input: { file_path: '/w/b.ts', content: '' } };
    expect(gate.read(edit)).toEqual({ filePath: '/w/a.ts' });
    expect(gate.read(write)).toEqual({ filePath: '/w/b.ts' });
  });

  it('NotebookEdit: tool_input.notebook_path', () => {
    expect(gate.read({ tool_name: 'NotebookEdit', tool_input: { notebook_path: '/w/n.ipynb', new_source: '' } })).toEqual({
      filePath: '/w/n.ipynb',
    });
  });

  it('anything else is no path: no input, a path that is no string, an empty one, garbage', () => {
    for (const payload of [
      null,
      undefined,
      'Edit',
      42,
      [],
      {},
      { tool_input: null },
      { tool_input: 'file_path' },
      { tool_input: { file_path: 42 } },
      { tool_input: { file_path: ['/w/a.ts'] } },
      { tool_input: { file_path: '' } },
      { tool_input: { notebook_path: { p: '/w/n.ipynb' } } },
      { file_path: '/w/a.ts' },
    ])
      expect(gate.read(payload)).toEqual({ filePath: null });
  });

  it('a file_path that is no string falls to notebook_path', () => {
    expect(gate.read({ tool_input: { file_path: 1, notebook_path: '/w/n.ipynb' } })).toEqual({ filePath: '/w/n.ipynb' });
  });

  it('the refusal denies the call, its reason going to Claude (one line of JSON)', () => {
    const out = gate.refuse('Write your plan first.');
    expect(out.endsWith('\n')).toBe(true);
    expect(out.trim().includes('\n')).toBe(false);
    expect(JSON.parse(out)).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Write your plan first.' },
    });
  });

  it("the same output as the question menu's refusal", () => {
    expect(gate.refuse('why')).toBe(claudeEvents.question!.refuse('why'));
  });
});
