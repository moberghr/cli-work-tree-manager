/**
 * Whether this process was started by a coding agent's shell tool — a command an agent ran, not one you typed.
 *
 * Claude Code sets `CLAUDECODE=1` in the shells it starts (`agents/claude/env.ts` lists it among the markers work
 * strips when IT starts an agent, so a terminal work opens never carries it). No other agent work knows marks its
 * shells; one that does adds its variable here.
 *
 * This is a guard against an agent doing a user's act by habit (approving its own plan), NOT a security boundary: an
 * agent can unset a variable. Claude Code's permission prompt is the other check, which is why the commands that ask
 * this are never on an allow list.
 */

/** The variables an agent sets in the shells it starts. */
export const AGENT_SHELL_VARS: readonly string[] = ['CLAUDECODE'];

/** True when `env` is an agent's shell's: one of `AGENT_SHELL_VARS` is set and not empty (names case-blind, as on Windows). */
export function runByAgent(env: NodeJS.ProcessEnv = process.env): boolean {
  return Object.entries(env).some(([name, value]) => !!value && AGENT_SHELL_VARS.includes(name.toUpperCase()));
}

/** What a user-only command says when an agent's shell runs it: that nothing was done, and where the user does it. */
export function userOnlyRefusal(action: string): string {
  return `"${action}" is the user's to run: it was not done. Ask them to do it in Dirigent's Plan tab or their own terminal.`;
}
