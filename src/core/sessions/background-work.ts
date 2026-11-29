import type { LiveAgent } from '../agents/types.js';
import { processesUnder, stopLeftovers, type ProcessRow } from '../platform/process-tree.js';
import { listProcessUsage } from '../platform/process-usage.js';

/**
 * A session's agent at its prompt with background commands still running (Claude Code's `shell` state) for this long
 * is flagged, with a way to stop them (reported: "why is there a shell left running? … kill background work when it
 * was left behind"). Never stopped by itself: a dev server, a watcher or a wait the agent set up on purpose looks the
 * same from outside — the flag says so, and you decide.
 */
export const LONG_BACKGROUND_MS = 30 * 60_000;

/** Whether a live agent's background commands have been running long enough to be flagged. Pure. */
export function backgroundRunsLong(
  agent: Pick<LiveAgent, 'state' | 'stateAt'> | { state?: string | null; stateAt?: number | null },
  now: number = Date.now(),
): boolean {
  return agent.state === 'shell' && typeof agent.stateAt === 'number' && now - agent.stateAt >= LONG_BACKGROUND_MS;
}

/** One background command running under an agent: its shell, and what it runs (`what`, as the agent wrote it). */
export interface BackgroundProcess {
  pid: number;
  what: string;
  /** Its shell and everything under it, the shell first. */
  tree: ProcessRow[];
}

/**
 * The agent's background commands: its children that are its own tool shells (`toolShell` says which, and what each
 * runs — an MCP server or anything else it started otherwise isn't one), each with what runs under it. Pure.
 */
export function backgroundProcesses(
  agentPid: number,
  rows: readonly ProcessRow[],
  toolShell: (command: string) => string | null,
): BackgroundProcess[] {
  const out: BackgroundProcess[] = [];
  for (const r of rows) {
    if (r.ppid !== agentPid || r.pid === agentPid) continue;
    const what = toolShell(r.command);
    if (what !== null) out.push({ pid: r.pid, what, tree: [r, ...processesUnder(r.pid, rows)] });
  }
  return out;
}

export interface BackgroundStopIo {
  tree: () => Promise<ProcessRow[]>;
  stop: (found: readonly ProcessRow[]) => Promise<ProcessRow[]>;
}

const realIo: BackgroundStopIo = { tree: () => listProcessUsage(), stop: (found) => stopLeftovers(found) };

/**
 * Stop a session's background commands: only while its agents are at their prompt (`shell` or `idle`) — mid-turn, a
 * command under it may be the one its turn waits on. Returns what was stopped, or why nothing was.
 */
export async function stopBackgroundWork(
  agents: readonly Pick<LiveAgent, 'pid' | 'state'>[],
  toolShell: (command: string) => string | null,
  io: BackgroundStopIo = realIo,
): Promise<{ stopped: { pid: number; what: string }[] } | { error: string }> {
  if (!agents.length) return { error: 'its agent isn’t running' };
  if (agents.some((a) => a.state !== 'shell' && a.state !== 'idle'))
    return { error: 'its agent is in the middle of a turn or waiting on you: stop them from its terminal, or wait for the turn to end' };
  const rows = await io.tree();
  const found = agents.flatMap((a) => backgroundProcesses(a.pid, rows, toolShell));
  if (!found.length) return { stopped: [] };
  const stopped = new Set((await io.stop(found.flatMap((f) => f.tree))).map((p) => p.pid));
  return { stopped: found.filter((f) => stopped.has(f.pid)).map((f) => ({ pid: f.pid, what: f.what })) };
}
