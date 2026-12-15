import { describe, expect, it } from 'vitest';
import { AGENT_SHELL_VARS, runByAgent, userOnlyRefusal } from '../../../src/core/platform/agent-shell.js';
import { PARENT_SESSION_VARS } from '../../../src/core/agents/claude/env.js';

/** SC5's check: a user-only command (`dirigent plan approve`, …) refuses when an agent's shell runs it. */
describe('run by an agent', () => {
  it("Claude Code's shells (CLAUDECODE=1): yes", () => {
    expect(runByAgent({ PATH: '/bin', CLAUDECODE: '1' })).toBe(true);
  });

  it('your own terminal: no; an empty value is none', () => {
    expect(runByAgent({ PATH: '/bin', HOME: '/Users/me' })).toBe(false);
    expect(runByAgent({ CLAUDECODE: '' })).toBe(false);
    expect(runByAgent({})).toBe(false);
  });

  it("Windows' variable names are case-blind", () => {
    expect(runByAgent({ ClaudeCode: '1' })).toBe(true);
  });

  it("Claude's other markers alone (CLAUDE_CONFIG_DIR is a user setting) don't count", () => {
    expect(runByAgent({ CLAUDE_CONFIG_DIR: '/Users/me/.claude-admin' })).toBe(false);
  });

  it('reads the process environment by default', () => {
    const saved = process.env.CLAUDECODE;
    try {
      process.env.CLAUDECODE = '1';
      expect(runByAgent()).toBe(true);
      delete process.env.CLAUDECODE;
      expect(runByAgent()).toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CLAUDECODE;
      else process.env.CLAUDECODE = saved;
    }
  });

  it('each variable is one work strips when it starts an agent, so a terminal work opens never carries it', () => {
    for (const v of AGENT_SHELL_VARS) expect(PARENT_SESSION_VARS as readonly string[]).toContain(v);
  });
});

describe('the refusal', () => {
  it('names the command, says nothing was done, and where the user does it', () => {
    const text = userOnlyRefusal('dirigent plan approve');
    expect(text).toBe(
      `"dirigent plan approve" is the user's to run: it was not done. Ask them to do it in Dirigent's Plan tab or their own terminal.`,
    );
  });
});
