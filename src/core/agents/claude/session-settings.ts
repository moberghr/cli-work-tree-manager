import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from '../../platform/config-dir.js';
import { atomicWriteFile } from '../../platform/fs-safe.js';
import { loadConfig } from '../../platform/config.js';
import { workCommand, type WorkInvocationDeps } from '../../platform/work-command.js';
import type { AiToolSpec } from '../../platform/ai-launcher.js';
import { SESSION_HOOKS } from '../session-hooks.js';
import { CLAUDE_EVENT } from './hooks.js';

/**
 * work's hooks and status line for the Claudes work starts, and only those: a settings file of work's own
 * (`~/.work/claude-settings.json`) handed to each with `claude --settings <it>`. Claude Code adds hooks from it to the
 * user's and the project's (measured: a UserPromptSubmit hook in each ran), and its status line takes the place of the
 * user's for that process — the hook runs the user's own after recording the plan limits (statusline-hook.ts).
 *
 * Before, work web wrote them into `~/.claude/settings.json` (and each account's): every Claude on the machine ran
 * them, with whatever `work` its PATH found first, and the file — often in a dotfiles repo — changed at each start.
 *
 * Each command names the work that wrote the file (work-command.ts), so the hooks run the build that knows their names.
 * Written again at every spawn (the PTY host's, or a launch in a terminal): after an update it names the new one.
 */

export const SESSION_SETTINGS_NAME = 'claude-settings.json';

/** What the Claudes work starts may run without asking: only what work itself confines (see claudeSessionSettings). */
export const SESSION_ALLOW: readonly string[] = ['work', 'dirigent'].flatMap((cli) => [`Bash(${cli} child:*)`, `Bash(${cli} report:*)`]);

export const sessionSettingsPath = (): string => path.join(getConfigDir(), SESSION_SETTINGS_NAME);

/** The settings themselves. `statusLine: false` (config `usage.statusLine: false`): the user's own line, untouched. */
export function claudeSessionSettings(o: { statusLine: boolean; invocation?: WorkInvocationDeps }): Record<string, unknown> {
  const hooks: Record<string, unknown[]> = {};
  for (const h of SESSION_HOOKS) {
    (hooks[CLAUDE_EVENT[h.edge]] ??= []).push({
      hooks: [{ type: 'command', command: workCommand(['hook', h.event], o.invocation), timeout: h.timeoutSec }],
    });
  }
  // Claude's alone (no turn edge): a conversation's start tells it that it runs in work (work-intro.ts).
  hooks.SessionStart = [{ hooks: [{ type: 'command', command: workCommand(['hook', 'session-start'], o.invocation), timeout: 10 }] }];
  // …and its exit: a turn or question it was in is over (session-status.ts markAgentEnded).
  hooks.SessionEnd = [{ hooks: [{ type: 'command', command: workCommand(['hook', 'session-end'], o.invocation), timeout: 10 }] }];
  // …and a turn an API error ended (StopFailure, fired instead of Stop): it isn't working any more (hook.ts turnFailed).
  hooks.StopFailure = [{ hooks: [{ type: 'command', command: workCommand(['hook', 'stop-failure'], o.invocation), timeout: 10 }] }];
  // …and its question menu as it opens and once it's answered (AskUserQuestion), which no notification says: shown as
  // waiting on you, answerable with `work answer` — or, for a coordinator's session, kept closed (hook.ts questionOpens).
  hooks.PreToolUse = [
    {
      matcher: 'AskUserQuestion',
      hooks: [{ type: 'command', command: workCommand(['hook', 'question-open'], o.invocation), timeout: 10 }],
    },
    // …and its file edits, held until its plan is approved when a plan mode holds for it (hook.ts editGateOutput). In
    // every session's file, so a mode turned on later needs no restart. It only refuses or says nothing — never allows,
    // which would skip Claude Code's own permission prompt — and lets the edit through on any error of its own.
    {
      matcher: 'Edit|Write|NotebookEdit',
      hooks: [{ type: 'command', command: workCommand(['hook', 'edit-gate'], o.invocation), timeout: 5 }],
    },
  ];
  hooks.PostToolUse = [
    {
      matcher: 'AskUserQuestion',
      hooks: [{ type: 'command', command: workCommand(['hook', 'question-done'], o.invocation), timeout: 10 }],
    },
  ];
  return {
    hooks,
    // A coordinator's own sessions (session-children.ts): `work child` acts only on the sessions the one running it
    // started, and only once you granted it (`work coordinate --on`, never allowed here: Claude running it asks you);
    // `work report` reaches only the session that started this one. Everything else that drives another session
    // (`work send / stop / answer`) keeps asking.
    permissions: { allow: [...SESSION_ALLOW] },
    ...(o.statusLine ? { statusLine: { type: 'command', command: workCommand(['hook', 'statusline'], o.invocation) } } : {}),
  };
}

/** Write the file when it differs from what's there (a spawn mustn't rewrite it for nothing); its path. */
export function writeSessionSettings(o: { statusLine?: boolean; invocation?: WorkInvocationDeps } = {}): string {
  const file = sessionSettingsPath();
  const config = loadConfig();
  // work's own line, when chosen, needs the hook even with the limits' reading turned off.
  const statusLine = o.statusLine ?? (config?.usage?.statusLine !== false || config?.claudeStatusLine === 'work');
  const text = JSON.stringify(claudeSessionSettings({ statusLine, invocation: o.invocation }), null, 2) + '\n';
  let now: string | null = null;
  try {
    now = fs.readFileSync(file, 'utf-8');
  } catch {
    /* not there yet */
  }
  if (now !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    atomicWriteFile(file, text);
  }
  return file;
}

const isOurs = (p: string | undefined) => !!p && path.basename(p) === SESSION_SETTINGS_NAME;

/** The file to name: written when `write` (the default), or when it isn't there yet (a Claude given a missing file won't start). */
export function sessionSettingsFile(o: { write?: boolean } = {}): string {
  const file = sessionSettingsPath();
  return o.write === false && fs.existsSync(file) ? file : writeSessionSettings();
}

/** A Claude's command line names work's file: it was started with work's hooks. */
export const startedWithSessionSettings = (commandLine: string): boolean => commandLine.includes(SESSION_SETTINGS_NAME);

/**
 * The tool as work starts it for a session: `--settings <work's file>` first, once — an older one (a restore entry
 * written before, or under another home) replaced. `file`: tests.
 */
export function withSessionSettings(tool: AiToolSpec, file: string = sessionSettingsFile()): AiToolSpec {
  const rest: string[] = [];
  for (let i = 0; i < tool.baseArgs.length; i++) {
    if (tool.baseArgs[i] === '--settings' && isOurs(tool.baseArgs[i + 1])) {
      i++;
      continue;
    }
    rest.push(tool.baseArgs[i]!);
  }
  return { ...tool, baseArgs: ['--settings', file, ...rest] };
}
