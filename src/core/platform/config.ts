import { projectColorsOf } from '../rail/rail-layout.js';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from './fs-safe.js';
import { validatePrompts } from '../sessions/saved-prompts.js';
import { isIssueKey } from '../time/allocate.js';
import { getConfigDir } from './config-dir.js';
import type { SavedPrompt } from '../api-types.js';
import type { PlanMode } from '../plan/plan-types.js';

/**
 * An opt-in shell command that runs when a session changes status. The command
 * runs with the session's directory as its cwd (passed as the spawn `cwd`
 * option, never interpolated into the command string).
 */
export interface StatusHook {
  on: 'idle' | 'needs_input';
  command: string;
}

export interface WorkConfig {
  worktreesRoot: string;
  repos: Record<string, string>;
  groups: Record<string, string[]>;
  copyFiles: string[];
  /** Folders the Repos page scans for git repos (repo-scan.ts); default: the one the worktrees root sits in. */
  scanRoots?: string[];
  /** Repos you chose not to enrol (paths), so the Repos page stops offering them. */
  ignoredRepos?: string[];
  /** The Jira watch (jira-watch.ts; turned on and off in the Jira tab): at most this many automatic starts a day (default 5). */
  jiraWatch?: { maxPerDay?: number };
  /** Where issues start (core/issues/issue-place.ts): your rules, a line each (`jira:PAY -> api`). */
  issues?: { rules?: string[] };
  /** The Time tab's rules (core/time/allocate.ts, defaults in DEFAULT_TIME_SETTINGS), and the Jira
   *  projects whose keys count in commit subjects (default: the projects of your sessions' keys). */
  time?: Partial<import('../time/allocate.js').TimeSettings> & {
    projects?: string[];
    /** How many days back the Time tab gathers (default 14, at most 92; Claude's own transcripts go back about 30). */
    catchUpDays?: number;
    /** Tickets a workstream maps to when nothing names them (the timesheet tool's TICKET_HINTS), by key. */
    hints?: Record<string, import('../time/hints.js').TicketHint>;
    /** Posting to Tempo: the env variable with the token (default TEMPO_API_TOKEN) and your Jira account id (else JIRA_ACCOUNT_ID). */
    tempo?: { tokenEnv?: string; accountId?: string };
    /** Outlook and Teams through Microsoft Graph: the app registration to sign in with (else GRAPH_CLIENT_ID / GRAPH_TENANT_ID). */
    graph?: { clientId?: string; tenantId?: string };
    /** The Jira field holding story points (`customfield_…`, each site its own): read for tasks, they weigh the day's split. */
    storyPointsField?: string;
  };
  /** Plugins of the moberg-plugins marketplace installed with work's own, into every Claude account (agents/claude/skills.ts; default `['mtk']`; `[]`: only work's). */
  claudePlugins?: string[];
  /** Claude Code kept up to date by work (agents/claude/tool-update.ts): `autoUpdate: false` turns it off (default on). */
  claudeCode?: { autoUpdate?: boolean };
  /** A repo's own checkout may coordinate sessions of its own without `dirigent coordinate --on` (session-children.ts `mayCoordinate`). */
  coordinateOwnCheckout?: boolean;
  /**
   * A coordinator answers its sessions' question menus and permission prompts (`dirigent child answer`): they never come to
   * you, and its sessions are kept from opening question menus (they report the question instead). Default off.
   */
  childPromptsToCoordinator?: boolean;
  /** Stacked sessions (stack-sync.ts): bring a parent's new commits into the sessions stacked on it (default true). */
  stacks?: { autoUpdate?: boolean };
  /** Usage meters: `statusLine: false` leaves Claude's status line alone (work otherwise wraps it to read the rate limits). */
  usage?: { statusLine?: boolean };
  /** Claude Code accounts besides the default `~/.claude`: name → its config folder (`CLAUDE_CONFIG_DIR`), as written; agents/claude/accounts.ts checks them. */
  claudeAccounts?: Record<string, string>;
  /** The account new sessions and work's own Claude runs use: `default` or a key of `claudeAccounts`. */
  claudeAccount?: string;
  /** The status line under the Claudes work starts: `dirigent`'s own (work-line.ts) or the user's (`own`); unset: never asked, the user's. */
  claudeStatusLine?: 'work' | 'own';
  /** The agent that writes work's own summaries — checkpoint names, catch-up, archive summaries, the Jira watch's choice (default `claude`; one without one-shot runs writes none). */
  internalAgent?: string;
  /** The agent the Ctrl+K assistant runs (an adapter's id; Claude Code by default). */
  assistantAgent?: string;
  /**
   * PR reviews prepared in the background (#64, core/review/): per project (a repo alias or a group) `all` open PRs
   * (the default), only those `asked` of you, or `off`; the day's cap and the size above which a review waits for a
   * click; and kind-of-change rules before the defaults (change-kinds.ts).
   */
  reviews?: {
    projects?: Record<string, 'all' | 'asked' | 'off'>;
    maxPerDay?: number;
    maxLines?: number;
    /**
     * What the Reviews tab does with your own open PRs, drafts, and (in a project that reviews only those asking
     * you) the PRs that don't: `hide` (the default), `list` (shown, prepared on your click) or `review` (prepared
     * by themselves, as the rest). review-config.ts `reviewShown`.
     */
    own?: 'hide' | 'list' | 'review';
    drafts?: 'hide' | 'list' | 'review';
    notAsked?: 'hide' | 'list' | 'review';
    rules?: unknown[];
    /** What every review's AI step is told to pay attention to (your words: instructions to it), and per repo alias besides. */
    focus?: string[];
    focusFor?: Record<string, string[]>;
  };
  /**
   * Plan review (`plan.*`): whether a session's agent must get a plan approved in the Plan tab before it edits files.
   * `mode` is the global default (off), `critic` whether a second agent reads each plan first (default on), `modes`
   * and `paths` a repo's own (by alias): its mode, and extra data-model path patterns (globs).
   */
  plan?: {
    mode?: PlanMode;
    critic?: boolean;
    modes?: Record<string, PlanMode>;
    paths?: Record<string, string[]>;
  };
  /**
   * The git host of an origin whose URL no adapter claims (core/hosts/index.ts): its hostname (lower case) → a host
   * id. Only a host that can work with such a server needs it (one registered at run time); GitHub Enterprise needs
   * no entry — an unclaimed origin is asked as GitHub already, and gh finds its server from the repo's folder. The
   * registry reads it from the raw config.
   */
  gitHosts?: Record<string, string>;
  /** Environment variable names to keep for a session restored after a reboot (the launching shell's values; secret-looking names are never kept). */
  hostEnv?: string[];
  /** Writing session time to Jira as worklogs (jira-worklog.ts): the site, your email, and the API token (from the env var `tokenEnv`, default JIRA_API_TOKEN, or `token`). */
  jiraWorklog?: { site: string; email: string; tokenEnv?: string; token?: string };
  /**
   * AI tool command to launch in worktrees. May include extra args, e.g.
   * "claude" (default), "gemini", "codex", or "my-tool --some-flag".
   */
  aiCommand?: string;
  /**
   * Launch `dirigent tree`'s AI session inside the PTY host and attach this
   * terminal to it (like `dirigent attach`), so it survives closing the tab and
   * the dashboard shows the same screen. Default on; `false` launches
   * directly in the terminal. Per call: `--host` / `--no-host`.
   */
  launchViaHost?: boolean;
  /**
   * Experimental, off by default: NEW sessions are made as a folder with one
   * subfolder per repo — a single repo too (`<root>/<branch>-<id6>/<repo>/`, session-folder.ts) —
   * and the agent runs in the folder, whose instructions file imports each
   * repo's own. Existing sessions keep the layout they were made with.
   */
  sessionFolders?: boolean;
  /**
   * Per-tool flag overrides. Defaults come from the preset matching the
   * binary in `aiCommand` (see AI_TOOL_PRESETS in core/ai-launcher.ts).
   * Set any value to an empty string to disable that flag for the configured tool.
   */
  aiCommandFlags?: {
    /** Flag for resuming the most recent session. */
    resume?: string;
    /** Flag for passing an initial prompt as a file path. */
    promptFile?: string;
    /** Flag for passing an inline prompt; empty string = positional arg. */
    prompt?: string;
  };
  /** Editor command for opening worktrees. Default: "code" */
  editor?: string;
  /**
   * The terminal app Open in terminal starts (not `terminal`, which is how work's own terminals look) (`core/platform/terminal-launch.ts`): `wt` or `conhost` on Windows,
   * `Terminal` or `iTerm` on macOS, or a terminal by name (kitty, wezterm, ghostty, konsole, ptyxis, …).
   * Default: Windows Terminal (a console window without it), Terminal.app, the first known one on PATH on Linux.
   */
  terminalApp?: string;
  /**
   * Range of dev-server ports to allocate to worktrees (inclusive).
   * Each worktree gets a stable port exposed as $PORT to the launched process.
   * Default when unset: { start: 3000, end: 3099 }.
   */
  portRange?: { start: number; end: number };
  /**
   * Dev-server command per repo alias, run from the dashboard with this
   * worktree's $PORT (e.g. `{ "web": "npm run dev -- --port $PORT" }`).
   */
  devCommands?: Record<string, string>;
  /** A script per repo alias that runs in each worktree work newly makes for it, after copyFiles. Only from here, never from a file in the repo. */
  setupScripts?: Record<string, string>;
  /** A script per repo alias that runs in a worktree before work removes it. */
  archiveScripts?: Record<string, string>;
  /** A project's colour (a repo alias or a group's name → red, orange, yellow, green, blue or purple): its sessions' colour in the rail and the lists unless one has its own (rail-layout.ts sessionColor). */
  colors?: Record<string, import('../rail/rail-layout.js').RailColor>;
  /**
   * Stop a session's Claude in the PTY host after this many minutes idle with
   * no window attached; opening the session resumes its conversation. Frees
   * memory (each Claude holds a few hundred MB). Default 10, at least 5; 0 = never.
   * Only a truly idle one: never working, waiting on you, or with background work still running (idle-sleep.ts).
   */
  sleepIdleAfterMinutes?: number;
  /**
   * Windows: start terminals on the ConPTY node-pty ships (`conpty.dll` + `OpenConsole.exe`, the one Windows Terminal
   * uses) instead of the one built into Windows, whose console start can hang — and with it the PTY host. Read at
   * each terminal start; nothing restarts. Default off (node-pty calls it experimental).
   */
  useBundledConpty?: boolean;
  /**
   * Start each session's agent below normal priority, so the builds and tests it runs take the idle cores and give way
   * to what you look at (the dashboard, your editor). Read at each agent start; a running one keeps what it has.
   * Default off.
   */
  agentsLowPriority?: boolean;
  /**
   * Archived conversations (archive-retention.ts): gzip them once this many
   * days old (default 30; 0 = never; lossless), and delete them after this
   * many (default 0 = never; the summary and prompts stay).
   */
  archive?: { compressAfterDays?: number; dropTranscriptsAfterDays?: number };
  /**
   * Background PR watch in `dirigent web` (both default on): archive a session
   * once all its PRs merged, and tell its Claude when CI fails or reviewers
   * leave feedback.
   */
  prWatch?: {
    autoArchive?: boolean;
    fixCi?: boolean;
    /** A PR of the session's that turns conflicting: its Claude is asked to merge the base in and
     *  resolve it (DECISION NEEDED when it isn't clear-cut). Default on. */
    fixConflicts?: boolean;
    reviewComments?: boolean;
    /** Review bots whose comments go to Claude like a colleague's (logins,
     *  e.g. "copilot-pull-request-reviewer"). Default: Copilot and
     *  github-actions (pr-review.ts DEFAULT_TRUSTED_BOTS); [] = none. */
    trustedBots?: string[];
    /** Start a session's Claude (resuming its conversation) when feedback
     *  arrives and it isn't running, so it works on it at once. Default on. */
    wakeClaude?: boolean;
    /**
     * The checks that count, per repo (its alias, or the host's `owner/name`), for a repo whose host requires none
     * (GitHub's branch protection or rulesets list no required checks): a failed check not named here doesn't make
     * the PR's checks fail — shown grey as "not required", never asked of Claude. The host's own list, when it has
     * one, wins; a repo with neither counts every check.
     */
    requiredChecks?: Record<string, string[]>;
  };
  /**
   * Opt-in desktop notifications. When true, the dashboard fires an OS
   * notification when a session goes idle or needs input. Default: off.
   */
  notifications?: boolean;
  /**
   * Opt-in shell commands run when a session changes status (idle /
   * needs_input). Each command runs with the session dir as its cwd.
   * Generalizes `notifications`; both paths work independently. Default: none.
   */
  statusHooks?: StatusHook[];
  /**
   * One-click instructions in a session's "Prompts ▾" menu, replacing the
   * built-in ones: `[{ "label": "Add tests", "prompt": "…", "repos": ["api"] }]`
   * (`repos` optional: only for those repo aliases / group names).
   */
  prompts?: SavedPrompt[];
}

/** Lowest port we allow to be configured (avoid privileged ports < 1024). */
const MIN_PORT = 1024;
/** Highest valid TCP port. */
const MAX_PORT = 65535;

/**
 * Validate a configured port range. Returns the normalized range when it is a
 * pair of integers with `MIN_PORT <= start <= end <= MAX_PORT`, otherwise
 * undefined (callers then fall back to the default range). Rejects non-integers,
 * privileged/out-of-bounds ports, and reversed ranges.
 */
export function validatePortRange(value: unknown): { start: number; end: number } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { start, end } = value as { start?: unknown; end?: unknown };
  if (typeof start !== 'number' || typeof end !== 'number') return undefined;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return undefined;
  if (start < MIN_PORT || end > MAX_PORT) return undefined;
  if (start > end) return undefined;
  return { start, end };
}

export { getConfigDir };

/** An agent named in config (`internalAgent`, `assistantAgent`): an adapter's id, a plain word — never a path or a command line. */
export function isAgentId(v: unknown): v is string {
  return typeof v === 'string' && /^[\w.-]+$/.test(v);
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.json');
}

function validateDevCommands(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [alias, cmd] of Object.entries(raw)) if (typeof cmd === 'string' && cmd.trim()) out[alias] = cmd;
  return out;
}

/** The Time tab's section as written: only well-formed values (a bad one is left to its default). */
export function validateTime(raw: unknown): WorkConfig['time'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const t = raw as Record<string, unknown>;
  const num = (k: string, min: number) => (typeof t[k] === 'number' && (t[k] as number) >= min ? { [k]: t[k] as number } : {});
  const key = (k: string) => (typeof t[k] === 'string' && isIssueKey(t[k] as string) ? { [k]: t[k] as string } : {});
  const strs = (o: unknown, keys: string[]) => {
    if (!o || typeof o !== 'object') return undefined;
    const out: Record<string, string> = {};
    for (const k of keys) {
      const v = (o as Record<string, unknown>)[k];
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return Object.keys(out).length ? out : undefined;
  };
  const days = stringList(t.holidays)?.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const vacation = stringList(t.vacation)?.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const hints = validateHints(t.hints);
  const catchUp = typeof t.catchUpDays === 'number' && t.catchUpDays >= 1 ? { catchUpDays: Math.min(92, Math.floor(t.catchUpDays)) } : {};
  const projects = stringList(t.projects)?.filter((p) => /^[A-Z][A-Z0-9]{1,9}$/.test(p));
  const desk = stringList(t.deskProjects)?.filter((p) => /^[A-Z][A-Z0-9]{1,9}$/.test(p));
  const tempo = strs(t.tempo, ['tokenEnv', 'accountId']);
  const graph = strs(t.graph, ['clientId', 'tenantId']);
  return {
    ...num('dayHours', 0.25),
    ...num('multiplier', 0),
    ...num('capHours', 0),
    ...num('stepHours', 0.01),
    ...num('minHours', 0),
    ...key('gapTicket'),
    ...key('timeOffTicket'),
    ...(days ? { holidays: days } : {}),
    ...(vacation ? { vacation } : {}),
    ...(typeof t.effort === 'boolean' ? { effort: t.effort } : {}),
    ...(desk ? { deskProjects: desk } : {}),
    ...(t.taskMinHours === null || (typeof t.taskMinHours === 'number' && t.taskMinHours >= 0)
      ? { taskMinHours: t.taskMinHours as number | null }
      : {}),
    ...num('pointsWeight', 0),
    ...(typeof t.storyPointsField === 'string' && /^customfield_\d+$/.test(t.storyPointsField)
      ? { storyPointsField: t.storyPointsField }
      : {}),
    ...catchUp,
    ...(hints ? { hints } : {}),
    ...(projects ? { projects } : {}),
    ...(tempo ? { tempo } : {}),
    ...(graph ? { graph } : {}),
  };
}

/** `time.hints`: each a real issue key with what matches it (text found in a session, commit, meeting or chat). */
function validateHints(raw: unknown): Record<string, import('../time/hints.js').TicketHint> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, import('../time/hints.js').TicketHint> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const h = v as Record<string, unknown> | null;
    const matches = stringList(h?.matches)
      ?.map((m) => m.trim())
      .filter((m) => m.length >= 3);
    if (!isIssueKey(k) || !matches?.length) continue;
    out[k] = {
      matches,
      ...(typeof h?.summary === 'string' && h.summary.trim() ? { summary: h.summary.trim() } : {}),
      ...(h?.placeholder === true ? { placeholder: true } : {}),
    };
  }
  return Object.keys(out).length ? out : undefined;
}

/** A list of non-empty strings, or undefined (not a list). */
function stringList(raw: unknown): string[] | undefined {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : undefined;
}

/** `default` is the account at `~/.claude` (a session that records no account runs on it); it can't be a configured name. */
export const DEFAULT_ACCOUNT = 'default';

/**
 * `claudeAccounts` as written: the entries whose folder is a string. What makes one an account (a name, a folder that
 * can be one) is Claude's to say (agents/claude/accounts.ts), which checks them where they are read.
 */
function stringRecord(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'),
  );
  return Object.keys(out).length ? out : undefined;
}

export function loadConfig(): WorkConfig | null {
  const configPath = getConfigPath();
  if (!fs.existsSync(configPath)) {
    return null;
  }

  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      // What this doesn't model (the Settings page's `theme` and `terminal`, a key written by hand or by a newer work)
      // rides along as written, so a command that saves config.json (`dirigent config remove-repo`) keeps it.
      ...(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}),
      worktreesRoot: parsed.worktreesRoot ?? '',
      repos: parsed.repos ?? {},
      groups: parsed.groups ?? {},
      copyFiles: parsed.copyFiles ?? [],
      scanRoots: stringList(parsed.scanRoots),
      ignoredRepos: stringList(parsed.ignoredRepos),
      aiCommand: parsed.aiCommand,
      aiCommandFlags: parsed.aiCommandFlags,
      editor: parsed.editor,
      terminalApp: typeof parsed.terminalApp === 'string' ? parsed.terminalApp : undefined,
      portRange: validatePortRange(parsed.portRange),
      notifications: parsed.notifications === true,
      statusHooks: Array.isArray(parsed.statusHooks) ? parsed.statusHooks : [],
      launchViaHost: typeof parsed.launchViaHost === 'boolean' ? parsed.launchViaHost : undefined,
      sessionFolders: typeof parsed.sessionFolders === 'boolean' ? parsed.sessionFolders : undefined,
      devCommands: validateDevCommands(parsed.devCommands),
      setupScripts: validateDevCommands(parsed.setupScripts),
      archiveScripts: validateDevCommands(parsed.archiveScripts),
      colors: Object.keys(projectColorsOf(parsed.colors)).length ? projectColorsOf(parsed.colors) : undefined,
      sleepIdleAfterMinutes:
        typeof parsed.sleepIdleAfterMinutes === 'number' && parsed.sleepIdleAfterMinutes >= 0 ? parsed.sleepIdleAfterMinutes : undefined,
      useBundledConpty: typeof parsed.useBundledConpty === 'boolean' ? parsed.useBundledConpty : undefined,
      agentsLowPriority: typeof parsed.agentsLowPriority === 'boolean' ? parsed.agentsLowPriority : undefined,
      prompts: validatePrompts(parsed.prompts),
      time: validateTime(parsed.time),
      archive:
        parsed.archive && typeof parsed.archive === 'object'
          ? {
              ...(typeof parsed.archive.compressAfterDays === 'number' && parsed.archive.compressAfterDays >= 0
                ? { compressAfterDays: parsed.archive.compressAfterDays }
                : {}),
              ...(typeof parsed.archive.dropTranscriptsAfterDays === 'number' && parsed.archive.dropTranscriptsAfterDays >= 0
                ? { dropTranscriptsAfterDays: parsed.archive.dropTranscriptsAfterDays }
                : {}),
            }
          : undefined,
      stacks: parsed.stacks && typeof parsed.stacks === 'object' ? { autoUpdate: parsed.stacks.autoUpdate !== false } : undefined,
      usage: parsed.usage && typeof parsed.usage === 'object' ? { statusLine: parsed.usage.statusLine !== false } : undefined,
      claudeAccounts: stringRecord(parsed.claudeAccounts),
      claudeAccount: typeof parsed.claudeAccount === 'string' ? parsed.claudeAccount : undefined,
      claudeStatusLine: parsed.claudeStatusLine === 'work' || parsed.claudeStatusLine === 'own' ? parsed.claudeStatusLine : undefined,
      internalAgent: isAgentId(parsed.internalAgent) ? parsed.internalAgent : undefined,
      assistantAgent: isAgentId(parsed.assistantAgent) ? parsed.assistantAgent : undefined,
      reviews:
        parsed.reviews && typeof parsed.reviews === 'object' && !Array.isArray(parsed.reviews)
          ? {
              ...(parsed.reviews.projects && typeof parsed.reviews.projects === 'object' && !Array.isArray(parsed.reviews.projects)
                ? {
                    projects: Object.fromEntries(
                      Object.entries(parsed.reviews.projects as Record<string, unknown>).filter(
                        (e): e is [string, 'all' | 'asked' | 'off'] => e[1] === 'all' || e[1] === 'asked' || e[1] === 'off',
                      ),
                    ),
                  }
                : {}),
              ...(typeof parsed.reviews.maxPerDay === 'number' && parsed.reviews.maxPerDay >= 0
                ? { maxPerDay: parsed.reviews.maxPerDay }
                : {}),
              ...(typeof parsed.reviews.maxLines === 'number' && parsed.reviews.maxLines > 0 ? { maxLines: parsed.reviews.maxLines } : {}),
              ...(Array.isArray(parsed.reviews.rules) ? { rules: parsed.reviews.rules as unknown[] } : {}),
              ...Object.fromEntries(
                (['own', 'drafts', 'notAsked'] as const)
                  .map((k) => [k, (parsed.reviews as Record<string, unknown>)[k]] as const)
                  .filter(([, v]) => v === 'hide' || v === 'list' || v === 'review'),
              ),
              ...(Array.isArray(parsed.reviews.focus)
                ? { focus: (parsed.reviews.focus as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) }
                : {}),
              ...(parsed.reviews.focusFor && typeof parsed.reviews.focusFor === 'object' && !Array.isArray(parsed.reviews.focusFor)
                ? {
                    focusFor: Object.fromEntries(
                      Object.entries(parsed.reviews.focusFor as Record<string, unknown>)
                        .filter((e): e is [string, unknown[]] => Array.isArray(e[1]))
                        .map(([alias, list]) => [alias, list.filter((x): x is string => typeof x === 'string' && !!x.trim())]),
                    ),
                  }
                : {}),
            }
          : undefined,
      plan: cleanPlan(parsed.plan),
      gitHosts:
        parsed.gitHosts && typeof parsed.gitHosts === 'object' && !Array.isArray(parsed.gitHosts)
          ? Object.fromEntries(
              Object.entries(parsed.gitHosts as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'),
            )
          : undefined,
      hostEnv: Array.isArray(parsed.hostEnv)
        ? parsed.hostEnv.filter((n: unknown): n is string => typeof n === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(n))
        : undefined,
      issues:
        parsed.issues && typeof parsed.issues === 'object' && Array.isArray(parsed.issues.rules)
          ? { rules: (parsed.issues.rules as unknown[]).filter((x): x is string => typeof x === 'string' && !!x.trim()) }
          : undefined,
      // The Settings page writes it (reported: it saved and nothing read it).
      jiraWatch:
        parsed.jiraWatch && typeof parsed.jiraWatch === 'object' && typeof parsed.jiraWatch.maxPerDay === 'number'
          ? Number.isInteger(parsed.jiraWatch.maxPerDay) && parsed.jiraWatch.maxPerDay >= 0 && parsed.jiraWatch.maxPerDay <= 100
            ? { maxPerDay: parsed.jiraWatch.maxPerDay }
            : undefined
          : undefined,
      jiraWorklog:
        parsed.jiraWorklog &&
        typeof parsed.jiraWorklog === 'object' &&
        typeof parsed.jiraWorklog.site === 'string' &&
        typeof parsed.jiraWorklog.email === 'string'
          ? {
              site: parsed.jiraWorklog.site,
              email: parsed.jiraWorklog.email,
              ...(typeof parsed.jiraWorklog.tokenEnv === 'string' ? { tokenEnv: parsed.jiraWorklog.tokenEnv } : {}),
              ...(typeof parsed.jiraWorklog.token === 'string' ? { token: parsed.jiraWorklog.token } : {}),
            }
          : undefined,
      prWatch:
        parsed.prWatch && typeof parsed.prWatch === 'object'
          ? {
              autoArchive: parsed.prWatch.autoArchive !== false,
              fixCi: parsed.prWatch.fixCi !== false,
              fixConflicts: parsed.prWatch.fixConflicts !== false,
              reviewComments: parsed.prWatch.reviewComments !== false,
              ...(Array.isArray(parsed.prWatch.trustedBots)
                ? {
                    trustedBots: parsed.prWatch.trustedBots.filter(
                      (b: unknown): b is string => typeof b === 'string' && b.trim().length > 0,
                    ),
                  }
                : {}),
              wakeClaude: parsed.prWatch.wakeClaude !== false,
              ...(cleanRequiredChecks(parsed.prWatch.requiredChecks)
                ? { requiredChecks: cleanRequiredChecks(parsed.prWatch.requiredChecks)! }
                : {}),
            }
          : undefined,
    };
  } catch {
    return null;
  }
}

/** `plan` as written: only what fits (a mode that is one of three, a flag, a repo's patterns as strings); undefined when nothing does. */
export function cleanPlan(raw: unknown): WorkConfig['plan'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const isMode = (v: unknown): v is PlanMode => v === 'off' || v === 'always' || v === 'data-model';
  const out: NonNullable<WorkConfig['plan']> = {};
  if (isMode(r.mode)) out.mode = r.mode;
  if (typeof r.critic === 'boolean') out.critic = r.critic;
  if (r.modes && typeof r.modes === 'object' && !Array.isArray(r.modes)) {
    const modes = Object.fromEntries(
      Object.entries(r.modes as Record<string, unknown>).filter((e): e is [string, PlanMode] => isMode(e[1])),
    );
    if (Object.keys(modes).length) out.modes = modes;
  }
  if (r.paths && typeof r.paths === 'object' && !Array.isArray(r.paths)) {
    const paths: Record<string, string[]> = {};
    for (const [alias, list] of Object.entries(r.paths as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      const clean = list.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim());
      if (clean.length) paths[alias] = clean;
    }
    if (Object.keys(paths).length) out.paths = paths;
  }
  return Object.keys(out).length ? out : undefined;
}

/** `prWatch.requiredChecks` as written: repo → check names (strings only, none empty); null when there's none. */
export function cleanRequiredChecks(raw: unknown): Record<string, string[]> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, string[]> = {};
  for (const [repo, names] of Object.entries(raw as Record<string, unknown>)) {
    if (!repo.trim() || !Array.isArray(names)) continue;
    const list = names.filter((n): n is string => typeof n === 'string' && n.trim().length > 0).map((n) => n.trim());
    if (list.length) out[repo] = list;
  }
  return Object.keys(out).length ? out : null;
}

export function saveConfig(config: WorkConfig): void {
  // Atomic (write temp + rename): a crash or a concurrent reader can never
  // see a half-written config (§5.3 — history/tasks already did this).
  atomicWriteFile(getConfigPath(), JSON.stringify(config, null, 2));
}

export function ensureConfig(): WorkConfig {
  const config = loadConfig();
  if (!config) {
    throw new Error('Configuration not found. Run "dirigent init" to set up.');
  }
  return config;
}
