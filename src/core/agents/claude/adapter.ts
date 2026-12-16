import { checkQuestionMenu, questionMenuKeys } from './questions.js';
import { keepClaudeUpdated, updateCheckText } from './tool-update.js';
import { claudeStartupQuestion } from './startup-question.js';
import { claudeOwnerQuestion } from './owner-question.js';
import { claudePromptState } from './prompt-state.js';
import { sessionTempFolders } from './temp-folders.js';
import { trustSessionFolder } from './folder-trust.js';
import { claudeToolShell } from './tool-shell.js';
import path from 'node:path';
import { backgroundWorkSince, listTranscripts, listUsageFiles } from './files.js';
import { backgroundCommandNames, backgroundCommandsRunning } from './background-commands.js';
import { claudePrLinks } from './pr-links.js';
import { getAiTool } from '../../platform/ai-launcher.js';
import {
  claudeProjectsRoots,
  encodeProjectDir,
  getClaudeActivityMs,
  hasClaudeConversation,
  projectsRootOf,
  resolveResumeLaunch,
} from './activity.js';
import { withoutParentSession } from './env.js';
import { accountDir, accountEnv, configDirEnv, defaultAccountName, sessionAccount } from './accounts.js';
import { readTranscriptTail } from './transcript.js';
import { claudeContextWindow, claudeEntries } from './entries.js';
import { claudeEvents } from './hooks.js';
import { sessionSettingsFile, startedWithSessionSettings, withSessionSettings } from './session-settings.js';
import { claudeSessionsDirs, readLiveClaudes } from './live.js';
import { ANSWER_KEYS, checkDialog } from './permission.js';
import { typeThenEnter } from '../typing.js';
import {
  CLAUDE_READ_ONLY_LINES,
  CLAUDE_READ_ONLY_LOCAL_LINES,
  claudeReadDenyRules,
  claudeSettingsFile,
  internalClaudeReadOnlySpawn,
  internalClaudeSpawn,
} from './internal.js';
import { claudeWorkspace } from './workspace.js';
import { claudeSkills } from './skills.js';
import { claudeUsage } from './usage.js';
import { claudeAccountSwitch } from './account-move.js';

/** A few words (checkpoint names, once per changed turn): a small model does. */
export const CLAUDE_SMALL_MODEL = 'haiku';
import type { AgentAdapter, ConversationEntry } from '../types.js';

export { claudeEntries } from './entries.js';

/**
 * Claude Code as an agent (types.ts): its conversations are the JSONL
 * transcripts under ~/.claude/projects/<folder>/ (claude-entries.ts reads
 * their lines). Reading the latest messages reads from the end — the newest
 * transcripts, a tail of each — since a transcript runs to many megabytes of
 * tool output.
 */

/** How much of each transcript's end `read` takes, and how many transcripts at most. */
const TAIL_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 3;

/** What `read` shows: your prompts, its messages, its tool calls — not results, empty lines or a subagent's. */
const shown = (e: ConversationEntry) => !e.sidechain && (e.role === 'you' || e.role === 'tool' || (e.role === 'agent' && e.text !== ''));

export const claudeAgent: AgentAdapter = {
  id: 'claude',
  name: 'Claude Code',
  launch: {
    // The configured command when it is Claude (`claude --model opus`); plain `claude` otherwise.
    tool: (config) => getAiTool(config && getAiTool(config).cmd === 'claude' ? config : {}),
    canResume: (cwd, via) =>
      hasClaudeConversation(cwd, via?.env ? via.env.CLAUDE_CONFIG_DIR : configDirEnv(sessionAccount(via?.session)).CLAUDE_CONFIG_DIR),
    resumeLaunch: (s) => resolveResumeLaunch(s),
    cleanEnv: (env) => withoutParentSession(env),
    // The session's account (null: work's own runs, on the configured default).
    env: (session) => accountEnv(session ? sessionAccount(session) : defaultAccountName()),
    // `--settings ~/.work/claude-settings.json`: work's hooks and status line for this Claude alone.
    // (`write: false`: the dev server names the file the installed Dirigent wrote, never its own build.)
    sessionTool: (tool, o) => withSessionSettings(tool, sessionSettingsFile(o)),
    startedWithSessionHooks: startedWithSessionSettings,
    // Its folder marked trusted on the session's account (`projects[<cwd>].hasTrustDialogAccepted`).
    trustFolder: (s, cwd) => void trustSessionFolder(s, cwd),
    // `--add-dir=<folder>` each, one argument, never twice (a restore's stored tool may have them already).
    withFolders: (tool, folders) => claudeWithFolders(tool, folders),
  },
  conversation: {
    files: (s) => listTranscripts(s),
    usageFiles: (s) => listUsageFiles(s),
    entries: claudeEntries,
    contextWindow: claudeContextWindow,
    read(session, { last }) {
      const files = listTranscripts(session).sort((a, b) => b.mtimeMs - a.mtimeMs);
      const got: ConversationEntry[] = [];
      for (const f of files.slice(0, MAX_FILES)) {
        got.push(...claudeEntries(readTranscriptTail(f.file, TAIL_BYTES)).filter(shown));
        if (got.length >= last) break; // the newest file had enough
      }
      return got.sort((a, b) => a.at.localeCompare(b.at)).slice(-last);
    },
    // Its projects folder for the folder Claude runs in (the worktree, or a group's root): `--continue` finds it there.
    lastWriteMs: (cwd) => getClaudeActivityMs(cwd),
    backgroundWorkSince,
    backgroundCommands: backgroundCommandsRunning,
    backgroundCommandNames,
    prLinks: claudePrLinks,
    // In the session's own account's projects folder: that is where its `--continue` looks.
    restoreDir: (s) => {
      const cwd = s.isGroup && s.paths[0] ? path.dirname(s.paths[0]) : s.paths[0];
      return cwd ? path.join(projectsRootOf(accountDir(sessionAccount(s)) ?? undefined), encodeProjectDir(cwd)) : null;
    },
  },
  events: claudeEvents,
  // Its transcripts, and the per-process state files (a Claude opened or closed in a terminal tab shows at once), of every account.
  activityRoots: () => [...new Set([...claudeProjectsRoots(), ...claudeSessionsDirs()])],
  // Its scratch folders for the session (an artifact's HTML before it is published): the pane beside the terminal shows files there.
  tempFolders: (s) => sessionTempFolders(s),
  live: { running: (table) => readLiveClaudes(undefined, undefined, table), toolShell: claudeToolShell },
  input: {
    submit: typeThenEnter,
    // Before its first turn in a folder it wasn't told to trust: its own question, which no hook reports.
    startupQuestion: claudeStartupQuestion,
    // Resumed on another login than the one that started it: "Copy to <login> and continue", answered only after a switch.
    ownerQuestion: claudeOwnerQuestion,
    // Its prompt box: Dirigent types into it by itself only when it is empty (core/pty/prompt-gate.ts).
    promptState: claudePromptState,
    // Its dialog: "Do you want to …?" over a menu with "❯ 1. Yes"; Enter takes Yes, Esc is "No, and tell Claude what to do differently".
    permissionDialog: { check: checkDialog, keys: { allow: ANSWER_KEYS.allow, deny: ANSWER_KEYS.deny } },
    questionMenu: { check: checkQuestionMenu, keys: questionMenuKeys },
  },
  // `claude -p --tools "" --strict-mcp-config [--model haiku]` in a neutral folder, tagged internal.
  // Read-only in a folder (a PR's checkout): `claude -p --restricted --tools Read,Grep,Glob --setting-sources user --add-dir <it> …`.
  oneShot: {
    command: ({ small }) => ({ cmd: 'claude', ...internalClaudeSpawn(small ? { model: CLAUDE_SMALL_MODEL } : {}) }),
    readOnly: {
      command: ({ small, cwd, deny }) => ({
        cmd: 'claude',
        ...internalClaudeReadOnlySpawn({ cwd, ...(small ? { model: CLAUDE_SMALL_MODEL } : {}), ...(deny ? { deny } : {}) }),
      }),
      isSettingsFile: claudeSettingsFile,
      promptLines: CLAUDE_READ_ONLY_LINES,
      localLines: CLAUDE_READ_ONLY_LOCAL_LINES,
      denyRules: (repos) => claudeReadDenyRules(repos),
      // Its flags were measured on one Claude Code (READ_ONLY_MIN_VERSION): an older one gets no checkout run.
      // Loaded when a review asks: the hook processes load this adapter on every turn edge.
      available: async () => (await import('./version.js')).claudeReadOnlyAvailable(),
    },
  },
  instructionsFile: 'CLAUDE.md',
  // CLAUDE.md's own import syntax (Claude Code reads the file it names, relative to this one).
  instructionsImport: (relPath) => `@${relPath}`,
  workspace: claudeWorkspace,
  skills: claudeSkills,
  // Claude Code kept up to date the way it was installed (tool-update.ts).
  selfUpdate: {
    enabled: (config) => (config as { claudeCode?: { autoUpdate?: boolean } } | null)?.claudeCode?.autoUpdate !== false,
    run: async () => {
      const r = await keepClaudeUpdated();
      return {
        text: updateCheckText(r),
        failed: r.kind === 'cannot' || (r.kind === 'not-yet' && r.why.startsWith('the update failed')),
        updated: r.kind === 'updated',
      };
    },
  },
  usage: claudeUsage,
  accounts: claudeAccountSwitch,
};

/**
 * Claude with more folders: `--add-dir=<folder>` each. Never `--add-dir <folder>`: Claude's `--add-dir` takes any
 * number of folders, so the session's first prompt, which comes next on the command line, was taken for another
 * folder and Claude started with no task (reported: every `dirigent child spawn` lost its task; the coordinator re-sent
 * each one by hand, as a note, and the children answered in the review UI instead of `dirigent report`). A pair of ours
 * from before (a restored session's stored tool, a folder we add) becomes the one-argument form; never twice. Pure.
 */
export function claudeWithFolders<T extends { baseArgs: string[] }>(tool: T, folders: readonly string[]): T {
  if (!folders.length) return tool;
  const ours = new Set(folders);
  const args: string[] = [];
  const have = new Set<string>();
  for (let i = 0; i < tool.baseArgs.length; i++) {
    const a = tool.baseArgs[i];
    const next = tool.baseArgs[i + 1];
    if (a === '--add-dir' && next !== undefined && ours.has(next)) {
      args.push(`--add-dir=${next}`);
      have.add(next);
      i++;
      continue;
    }
    if (a.startsWith('--add-dir=')) have.add(a.slice('--add-dir='.length));
    args.push(a);
  }
  const add = folders.filter((f) => !have.has(f));
  const changed = add.length || args.length !== tool.baseArgs.length;
  return changed ? { ...tool, baseArgs: [...args, ...add.map((f) => `--add-dir=${f}`)] } : tool;
}
