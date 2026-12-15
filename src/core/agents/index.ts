import path from 'node:path';
import { isAgentId } from '../platform/config.js';
import { configView } from '../platform/config-cache.js';
import { getAiTool, type AiToolSpec } from '../platform/ai-launcher.js';
import { logSwallowed } from '../platform/best-effort.js';
import type { WorkConfig } from '../platform/config.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { SessionAgentWire } from '../api-types.js';
import { claudeAgent } from './claude/adapter.js';
import type { AgentAdapter, AgentConversation, LiveAgent } from './types.js';
import { typeThenEnter } from './typing.js';

export type { AgentAdapter, AgentLaunch, AgentUsageSource, ConversationEntry, LiveAgent, ResumeVia, TurnEdge, WorkHook } from './types.js';

type ToolConfig = Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags'> | null;
export type AgentSettings = Pick<WorkConfig, 'aiCommand' | 'aiCommandFlags' | 'internalAgent' | 'assistantAgent'>;

/**
 * The config's agent settings (aiCommand, aiCommandFlags, internalAgent, assistantAgent), read again only when
 * config.json changed (config-cache.ts, shared with the accounts' reader): the agent lookups run per session on every
 * session-list build, and a full loadConfig each time was a read and a parse per row.
 */
const settingsView = configView((p): AgentSettings => {
  if (!p) return {};
  return {
    ...(typeof p.aiCommand === 'string' ? { aiCommand: p.aiCommand } : {}),
    ...(p.aiCommandFlags && typeof p.aiCommandFlags === 'object'
      ? { aiCommandFlags: p.aiCommandFlags as AgentSettings['aiCommandFlags'] }
      : {}),
    ...(isAgentId(p.internalAgent) ? { internalAgent: p.internalAgent } : {}),
    ...(isAgentId(p.assistantAgent) ? { assistantAgent: p.assistantAgent } : {}),
  };
});
export function agentSettings(): AgentSettings {
  return settingsView();
}

/** The agent a session runs, with the config's settings (cached): `agentFor(agentSettings(), session)`. */
export function agentOf(session?: Pick<WorktreeSession, 'agent'> | null): AgentAdapter {
  return agentFor(agentSettings(), session);
}

/** The agents work has an adapter for, by binary name. */
const ADAPTERS = new Map<string, AgentAdapter>([[claudeAgent.id, claudeAgent]]);

/**
 * Add an adapter (another agent — Codex, Copilot CLI — or a test's): from
 * then on sessions created with it record it, and every reader, hook and
 * launch path uses it. Returns a function that takes it out again.
 */
export function registerAgent(a: AgentAdapter): () => void {
  const before = ADAPTERS.get(a.id);
  ADAPTERS.set(a.id, a);
  return () => {
    if (before) ADAPTERS.set(a.id, before);
    else ADAPTERS.delete(a.id);
  };
}

/** work has an adapter for this agent (it can be recorded on a session and read). */
export function isKnownAgent(id: string | undefined): id is string {
  return !!id && ADAPTERS.has(id);
}

/**
 * An agent work has no adapter for (opencode, or whatever `aiCommand`
 * names): it starts — the binary, its preset flags — but nothing else is
 * known about it. It never resumes (a resume flag where there is no
 * conversation can error out), and every other capability reads as "not
 * available for <tool>".
 */
function plainAgent(id: string): AgentAdapter {
  return {
    id,
    name: id,
    launch: {
      tool: (config) => getAiTool(config && getAiTool(config).cmd === id ? config : { aiCommand: id }),
      canResume: () => false,
      resumeLaunch: (s) => ({ launchPath: s.isGroup ? path.dirname(s.paths[0] ?? '') : (s.paths[0] ?? ''), hasConversation: false }),
      cleanEnv: (env) => ({ ...env }),
    },
    // Text, a pause, Enter — and no dialog to answer by keystroke (its screen is unknown).
    input: { submit: typeThenEnter },
    // The shared convention (Codex, Copilot CLI, opencode read it).
    instructionsFile: 'AGENTS.md',
  };
}

/** Every agent work has an adapter for (whose hooks dirigent web installs, whose running processes it reads). */
export function knownAgents(): AgentAdapter[] {
  return [...ADAPTERS.values()];
}

/** The newest write any known agent made to its conversations for work in `cwd` (ms; 0: none). */
export function agentWriteMs(cwd: string): number {
  return Math.max(0, ...knownAgents().map((a) => a.conversation?.lastWriteMs?.(cwd) ?? 0));
}

/** Every known agent's activity folders (`activityRoots`). */
export function activityRoots(): string[] {
  return knownAgents().flatMap((a) => a.activityRoots?.() ?? []);
}

/** A conversation line's time (ms; NaN when it has none), as its agent reads it: what JSON-lines windows are cut by (jsonl.ts). */
export function lineTimeOf(conv: Pick<AgentConversation, 'entries'>): (line: unknown) => number {
  return (line) => {
    const at = conv.entries([line])[0]?.at;
    return at ? Date.parse(at) : NaN;
  };
}

/** Every known agent's running processes, wherever they were started (each agent's `live`). */
export function liveAgents(table?: ReadonlyMap<number, string>): LiveAgent[] {
  return knownAgents().flatMap((a) => a.live?.running(table) ?? []);
}

/** The agent the Ctrl+K assistant runs (config `assistantAgent`; Claude Code by default). */
export function assistantAgent(config: Pick<WorkConfig, 'assistantAgent'> | null): AgentAdapter {
  return agentById(config?.assistantAgent ?? 'claude');
}

/** The agent that writes work's own summaries (config `internalAgent`; Claude Code by default). */
export function internalAgent(config: Pick<WorkConfig, 'internalAgent'> | null): AgentAdapter {
  return agentById(config?.internalAgent ?? 'claude');
}

/** An agent as the dashboard is told about it: its name and which capabilities its adapter has. */
export function agentWire(a: AgentAdapter): SessionAgentWire {
  return {
    id: a.id,
    name: a.name,
    can: {
      read: !!a.conversation,
      hooks: !!a.events,
      live: !!a.live,
      answer: !!a.input.permissionDialog,
      accounts: !!a.accounts,
    },
  };
}

/** The adapter for an agent by its binary name (`claude`; anything else: a plain one). */
export function agentById(id: string): AgentAdapter {
  return ADAPTERS.get(id) ?? plainAgent(id);
}

/**
 * The tool as work starts it for a session (`AgentLaunch.sessionTool`: Claude's carries work's hooks with `--settings`),
 * by the agent its binary names. One that can't be prepared (its settings file can't be written) starts as it is,
 * without hooks — said in the debug log: a session that doesn't start is worse than one the dashboard sees less of.
 */
export function sessionToolFor(tool: AiToolSpec, o: { write?: boolean } = {}): AiToolSpec {
  const prepare = agentById(tool.cmd).launch.sessionTool;
  if (!prepare) return tool;
  try {
    return prepare(tool, o);
  } catch (e) {
    logSwallowed(`prepare ${tool.cmd}'s hooks`, e);
    return tool;
  }
}

/**
 * Before Dirigent starts a session's agent in `cwd`: the folder trusted on its account (`AgentLaunch.trustFolder`). One that
 * can't be written is said in the debug log and the agent starts anyway: at worst it asks, as it would have.
 */
export function trustAgentFolder(agent: AgentAdapter, session: Pick<WorktreeSession, 'account'> | null, cwd: string): void {
  try {
    agent.launch.trustFolder?.(session, cwd);
  } catch (e) {
    logSwallowed(`trust ${cwd} for ${agent.id}`, e);
  }
}

/** The agent a new session records: the configured one, when work has an adapter for it (undefined: it follows `aiCommand`). */
export function agentToRecord(config: ToolConfig): string | undefined {
  const cmd = getAiTool(config ?? {}).cmd;
  return isKnownAgent(cmd) ? cmd : undefined;
}

/**
 * The agent a session runs: the one it recorded when it was created
 * (`WorktreeSession.agent`, an agent work has an adapter for), else the
 * configured default (`aiCommand`, Claude Code when unset). An unknown
 * command is never pinned: a session follows `aiCommand` as it is (a wrapper
 * like `node my-agent.js` would otherwise come back as a bare `node`).
 */
export function agentFor(config: ToolConfig, session?: Pick<WorktreeSession, 'agent'> | null): AgentAdapter {
  return agentById(isKnownAgent(session?.agent) ? session.agent : getAiTool(config ?? {}).cmd);
}

export type { AccountInfo, AccountUsers, AgentAccounts, AgentAccountAdmin } from './types.js';
export { AccountAdminError } from './types.js';
