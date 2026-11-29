import { describe, expect, it, vi } from 'vitest';
import {
  backgroundProcesses,
  backgroundRunsLong,
  LONG_BACKGROUND_MS,
  stopBackgroundWork,
} from '../../../src/core/sessions/background-work.js';
import { claudeToolShell } from '../../../src/core/agents/claude/tool-shell.js';
import { summarizeAgents } from '../../../src/core/sessions/live-agents.js';
import type { LiveAgent } from '../../../src/core/agents/types.js';
import type { ProcessRow } from '../../../src/core/platform/process-tree.js';

const shell = (cmd: string) => `/bin/zsh -c source /u/.claude/shell-snapshots/snapshot-zsh-1.sh && eval '${cmd}' < /dev/null`;
const r = (pid: number, ppid: number, command: string): ProcessRow => ({ pid, ppid, command, startedAt: 1000 + pid });
// 20 claude: 30 a background shell running dotnet (40), 50 an MCP server, 60 another shell
const rows = [
  r(20, 1, 'claude'),
  r(30, 20, shell('dotnet run')),
  r(40, 30, 'dotnet'),
  r(50, 20, 'node mcp-server'),
  r(60, 20, shell('sleep 100')),
];

describe('background commands left running at its prompt', () => {
  it('are flagged after 30 min of Claude Code’s `shell` state, never before, never another state', () => {
    const now = 10 * LONG_BACKGROUND_MS;
    expect(backgroundRunsLong({ state: 'shell', stateAt: now - LONG_BACKGROUND_MS }, now)).toBe(true);
    expect(backgroundRunsLong({ state: 'shell', stateAt: now - LONG_BACKGROUND_MS + 1 }, now)).toBe(false);
    expect(backgroundRunsLong({ state: 'idle', stateAt: 0 }, now)).toBe(false);
    expect(backgroundRunsLong({ state: 'shell', stateAt: null }, now)).toBe(false);
  });

  it('the dashboard is told so with the session’s agents', () => {
    const agent = (o: Partial<LiveAgent>): LiveAgent => ({
      pid: 20,
      conversationId: 'c',
      cwd: '/w',
      busy: false,
      state: 'shell',
      stateAt: 0,
      waitingFor: null,
      startedAt: 0,
      ...o,
    });
    expect(summarizeAgents([agent({})], new Set([20]), LONG_BACKGROUND_MS)?.backgroundLong).toBe(true);
    expect(summarizeAgents([agent({})], new Set([20]), LONG_BACKGROUND_MS - 1)).not.toHaveProperty('backgroundLong');
    expect(summarizeAgents([agent({ state: 'idle' })], new Set([20]), LONG_BACKGROUND_MS)).not.toHaveProperty('backgroundLong');
  });

  it('are its own tool shells and what runs under them, never an MCP server it started', () => {
    expect(backgroundProcesses(20, rows, claudeToolShell)).toEqual([
      { pid: 30, what: 'dotnet run', tree: [rows[1], rows[2]] },
      { pid: 60, what: 'sleep 100', tree: [rows[4]] },
    ]);
  });

  it('Stop stops each with what it started, and says which', async () => {
    const stop = vi.fn(async (found: readonly ProcessRow[]) => found.filter((p) => p.pid !== 60));
    const r1 = await stopBackgroundWork([{ pid: 20, state: 'shell' }], claudeToolShell, { tree: async () => rows, stop });
    expect(stop.mock.calls[0][0].map((p) => p.pid)).toEqual([30, 40, 60]);
    expect(r1).toEqual({ stopped: [{ pid: 30, what: 'dotnet run' }] });
  });

  it('never mid-turn or while it waits on you: a command under it may be what its turn waits on', async () => {
    const io = { tree: vi.fn(async () => rows), stop: vi.fn(async () => []) };
    expect(await stopBackgroundWork([{ pid: 20, state: 'busy' }], claudeToolShell, io)).toHaveProperty('error');
    expect(await stopBackgroundWork([{ pid: 20, state: 'waiting' }], claudeToolShell, io)).toHaveProperty('error');
    expect(await stopBackgroundWork([], claudeToolShell, io)).toHaveProperty('error');
    expect(io.stop).not.toHaveBeenCalled();
  });
});
