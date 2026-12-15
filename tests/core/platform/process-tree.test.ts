import { describe, expect, it, vi } from 'vitest';
import {
  ancestorsOf,
  processesUnder,
  sameProcess,
  startedUnder,
  stopLeftovers,
  type ProcessRow,
} from '../../../src/core/platform/process-tree.js';

const row = (pid: number, ppid: number, command = `p${pid}`, startedAt: number | null = 1000 + pid): ProcessRow => ({
  pid,
  ppid,
  command,
  startedAt,
});

// 1 launchd → 10 host → 20 claude → 30 shell → 40 dotnet → 41 its child; 20 → 50 an MCP server; 60 elsewhere
const rows = [row(10, 1), row(20, 10), row(30, 20), row(40, 30), row(41, 40), row(50, 20), row(60, 1)];

describe('what an agent started', () => {
  it('is everything under it, nearest first, never itself', () => {
    expect(processesUnder(20, rows).map((r) => r.pid)).toEqual([30, 50, 40, 41]);
    expect(processesUnder(60, rows)).toEqual([]);
  });

  it('a process and those above it', () => {
    expect([...ancestorsOf(41, rows)]).toEqual([41, 40, 30, 20, 10, 1]);
  });

  it('never the host itself, nor what the host runs, when an agent started the host (`dirigent pty-host --restart`)', () => {
    // 20 claude → 30 shell → 10' host (pid 70) → 80 another session's claude
    const tree = [row(20, 1), row(30, 20), row(70, 30), row(80, 70), row(90, 20)];
    expect(startedUnder(20, tree, 70).map((r) => r.pid)).toEqual([90]);
    // The usual case: the agent runs under the host, and all of its own goes.
    expect(startedUnder(20, rows, 10).map((r) => r.pid)).toEqual([30, 50, 40, 41]);
  });
});

describe('stopping what it left running', () => {
  it('only the same process: same start time where both say, else the same command line', () => {
    expect(sameProcess(row(40, 30), row(40, 1))).toBe(true); // reparented to launchd: still it
    expect(sameProcess(row(40, 30), { ...row(40, 1), startedAt: 99_999 })).toBe(false); // a new process under that pid
    expect(sameProcess({ ...row(40, 30), startedAt: null }, { ...row(40, 1), startedAt: null })).toBe(true);
    expect(sameProcess({ ...row(40, 30), startedAt: null }, { ...row(40, 1, 'other'), startedAt: null })).toBe(false);
    expect(sameProcess(row(40, 30), undefined)).toBe(false);
  });

  it('deepest first, skipping what is gone or is another process now', async () => {
    const killed: number[] = [];
    const io = {
      alive: (pid: number) => pid !== 50,
      list: async () => [row(30, 1), row(40, 1), { ...row(41, 40), startedAt: 99_999 }],
      kill: vi.fn(async (pid: number) => {
        killed.push(pid);
        return true;
      }),
    };
    const stopped = await stopLeftovers(processesUnder(20, rows), io);
    expect(killed).toEqual([40, 30]); // 41 is another process now, 50 is gone
    expect(stopped.map((r) => r.pid)).toEqual([30, 40]);
  });

  it('nothing alive: the list isn’t even read', async () => {
    const list = vi.fn(async () => []);
    expect(await stopLeftovers([row(1, 0)], { alive: () => false, list, kill: async () => true })).toEqual([]);
    expect(list).not.toHaveBeenCalled();
  });
});
