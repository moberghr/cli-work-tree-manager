/**
 * The settings work's Settings page and a repo's settings show and change: one list, shared by the server (which
 * checks what it writes to config.json) and the SPA (which draws each one and checks what you type), and the demo.
 * Pure and import-free.
 *
 * Only plain values are here: a switch, a number, a line of text, a list of words, a choice. What has a page of its
 * own isn't (repos and groups: Repos; Claude accounts: Accounts; which PRs are reviewed: Reviews), and neither is
 * what doesn't fit a field (saved prompts, status hooks, the agent's flags, the Time tab's ticket hints, holidays) —
 * the page says those are in config.json. No secret is ever one of them: a token is named by the environment
 * variable that holds it, never shown or written here.
 */

/** A setting that can't be written as asked: why, and the status a route answers with. */
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 = 400,
  ) {
    super(message);
  }
}

export type SettingKind =
  | { type: 'bool' }
  | { type: 'number'; min: number; max: number; /** 0 is allowed besides [min, max] ("off"). */ zeroOff?: boolean }
  | {
      type: 'text';
      placeholder?: string;
      /** It must match this (the rule config.ts reads it by). */ pattern?: string;
      patternError?: string;
    }
  | {
      type: 'list';
      placeholder?: string;
      /** Each entry must match this (an environment variable's name, a project key). */ pattern?: string;
      patternError?: string;
    }
  | { type: 'choice'; options: Array<{ value: string; label: string }> };

export interface SettingField {
  /** Its place in config.json, dotted (`prWatch.autoArchive`). */
  path: string;
  section: SettingSection;
  label: string;
  /** What it does, a sentence or two. */
  help: string;
  kind: SettingKind;
  /** What it is when config.json doesn't say (shown as the value then). */
  default: boolean | number | string | string[] | null;
  /** When it takes effect, when that isn't at once. */
  when?: string;
  /** It can't be taken out (no Reset): work needs it (the worktrees folder). */
  required?: true;
}

/**
 * The rules config.ts reads these values by (loadConfig drops what doesn't match, silently): the page holds to the
 * same, so what it saves is what work uses. `tests/core/settings` checks them against the readers.
 */
export const SETTING_PATTERNS = {
  /** A line of `issues.rules` (issue-place.ts's parseIssueRule reads the same shape; a GitHub scope is owner/repo). */
  issueRule:
    '^\\s*(?:(?:jira|azure)\\s*:\\s*[^/\\s][^/]*(?:/\\s*\\S.*?)?|github\\s*:\\s*[^/\\s]+/[^/\\s]+)\\s*(?:->|→|=>)\\s*[^\\s(][^(]*?(?:\\s*\\(\\s*(?:[Aa][Uu][Tt][Oo]|[Aa][Ss][Kk])\\s*\\))?\\s*$',
  issueKey: '^[A-Z][A-Z0-9]{1,9}-\\d+$',
  project: '^[A-Z][A-Z0-9]{1,9}$',
  customField: '^customfield_\\d+$',
  agentId: '^[\\w.-]+$',
  /** A plugin of the moberg-plugins marketplace (agents/claude/skills.ts PLUGIN_NAME_PATTERN). */
  pluginName: '^[a-z0-9][a-z0-9-]*$',
  envName: '^[A-Za-z_][A-Za-z0-9_]*$',
  /** A font name or several, comma-separated (the terminal's font; it refuses what would end a CSS value). */
  fontFamily: '^[^;{}<>\\\\]+$',
} as const;

export type SettingSection =
  'General' | 'Agents & terminals' | 'Theme' | 'Pull requests' | 'Reviews' | 'Plans' | 'Issues' | 'Time' | 'Archive & usage';

export const SETTING_SECTIONS: readonly SettingSection[] = [
  'General',
  'Agents & terminals',
  'Theme',
  'Pull requests',
  'Reviews',
  'Plans',
  'Issues',
  'Time',
  'Archive & usage',
];

const bool = (path: string, section: SettingSection, label: string, help: string, def: boolean, when?: string): SettingField => ({
  path,
  section,
  label,
  help,
  kind: { type: 'bool' },
  default: def,
  ...(when ? { when } : {}),
});

/** What the Reviews tab does with a kind of PR it leaves out by default (review-config.ts `ShownAs`). */
const SHOWN_OPTIONS = [
  { value: 'hide', label: 'Hidden' },
  { value: 'list', label: 'Listed, reviewed when I click' },
  { value: 'review', label: 'Reviewed automatically' },
];

export const SETTINGS: readonly SettingField[] = [
  // ---- General
  {
    path: 'worktreesRoot',
    section: 'General',
    label: 'Worktrees folder',
    help: 'Where new worktrees are made (a full path; ~ is your home folder). Existing sessions stay where they are.',
    kind: { type: 'text' },
    default: null,
    required: true,
  },
  {
    path: 'editor',
    section: 'General',
    label: 'Editor',
    help: 'The command Open in editor runs (code, cursor, idea, subl…).',
    kind: { type: 'text', placeholder: 'code' },
    default: 'code',
  },
  {
    path: 'terminalApp',
    section: 'General',
    label: 'Terminal app',
    help:
      'The terminal Open in terminal starts: a name (ptyxis, gnome-terminal, konsole, kitty, wezterm, ghostty, alacritty, foot, xterm…; ' +
      'Terminal or iTerm on macOS; wt or conhost on Windows). Empty: Windows Terminal, Terminal.app, or on Linux $TERMINAL, else the first one installed.',
    kind: { type: 'text', placeholder: 'automatic' },
    default: null,
  },
  bool(
    'notifications',
    'General',
    'Desktop notifications',
    'A notification when a session finishes or needs you and no dashboard is looking.',
    false,
  ),
  {
    path: 'copyFiles',
    section: 'General',
    label: 'Files copied into new worktrees',
    help: 'Glob patterns of files git ignores that a new worktree should still have (local settings, .env files).',
    kind: { type: 'list', placeholder: 'appsettings.Development.json' },
    default: [],
  },
  {
    path: 'scanRoots',
    section: 'General',
    label: 'Folders scanned for repos',
    help: 'The Repos page lists the git repos in these folders (full paths; ~ is your home folder). Empty: the folder that holds the worktrees folder.',
    kind: { type: 'list' },
    default: [],
  },
  bool(
    'sessionFolders',
    'General',
    'Every session in a folder of its own (experimental)',
    'A new session, a single repo too, is a folder of repos, so Add a repo works on it. Existing sessions keep their layout.',
    false,
  ),
  // ---- Agents & terminals
  {
    path: 'aiCommand',
    section: 'Agents & terminals',
    label: 'Agent for new sessions',
    help: 'The command a new session runs. An existing session keeps the one it was made with.',
    kind: { type: 'text', placeholder: 'claude' },
    default: 'claude',
  },
  {
    path: 'internalAgent',
    section: 'Agents & terminals',
    label: "Agent for Dirigent's summaries",
    help: 'Writes checkpoint names, catch-ups, archive summaries and the Reviews step.',
    kind: { type: 'text', placeholder: 'claude', pattern: SETTING_PATTERNS.agentId, patternError: "an agent's id: one word (claude)" },
    default: 'claude',
  },
  {
    path: 'assistantAgent',
    section: 'Agents & terminals',
    label: 'Agent for the Ctrl+K assistant',
    help: 'The agent the Ask panel runs.',
    kind: { type: 'text', placeholder: 'claude', pattern: SETTING_PATTERNS.agentId, patternError: "an agent's id: one word (claude)" },
    default: 'claude',
  },
  bool(
    'launchViaHost',
    'Agents & terminals',
    'Run sessions in the PTY host',
    '`dirigent tree` starts its agent in the PTY host, so the dashboard shows the same terminal. Off: in the terminal you ran it from, invisible to the dashboard.',
    true,
  ),
  {
    path: 'sleepIdleAfterMinutes',
    section: 'Agents & terminals',
    label: 'Stop idle agents after (minutes)',
    help: 'An agent nobody is watching that has printed nothing this long, with nothing running, is stopped; opening the session starts it again. 0: never.',
    kind: { type: 'number', min: 5, max: 1440, zeroOff: true },
    default: 10,
  },
  {
    path: 'hostEnv',
    section: 'Agents & terminals',
    label: 'Environment kept for restored sessions',
    help: 'Variables a session restored after a restart keeps from the shell that started it. Names that look like secrets are never kept.',
    kind: { type: 'list', placeholder: 'JAVA_HOME', pattern: SETTING_PATTERNS.envName, patternError: "isn't a variable's name" },
    default: [],
  },
  {
    path: 'claudeStatusLine',
    section: 'Agents & terminals',
    label: 'Status line under each Claude',
    help: "Dirigent's: the model and how full its context is, the account, the folder and the branch, drawn by Dirigent with nothing started. Yours: the one in your Claude settings, run as before. Your settings are never changed.",
    kind: {
      type: 'choice',
      options: [
        { value: 'own', label: 'Yours (from your Claude settings)' },
        { value: 'work', label: "work's" },
      ],
    },
    default: 'own',
    when: 'at the next refresh (on the Claudes Dirigent starts)',
  },
  bool(
    'useBundledConpty',
    'Agents & terminals',
    'Windows: use the terminal node-pty ships',
    "Terminals start on node-pty's own ConPTY instead of Windows' (experimental; try it if a terminal start hangs).",
    false,
    'at the next terminal start',
  ),
  bool(
    'dictation.marker',
    'Agents & terminals',
    'Tell the agent a message was dictated',
    'Text from the dictation box that speech went into reaches an agent with "(dictated: may contain speech-to-text errors)" before it, so it reads a wrong word as what it sounds like. Never into a plain shell; typed text gets nothing.',
    true,
  ),
  bool(
    'agentsLowPriority',
    'Agents & terminals',
    'Run agents below normal priority',
    'What an agent runs (builds, tests) uses the cores nothing else wants and gives way to what you look at. Try it if the computer freezes while sessions build.',
    false,
    'at the next agent start (a running one: restart it)',
  ),
  {
    path: 'claudePlugins',
    section: 'Agents & terminals',
    label: 'Claude plugins installed with Dirigent',
    help: "From Moberg's plugin marketplace (moberg-plugins), one name a line: installed into every Claude account beside Dirigent's own and kept up to date. mtk is the Moberg toolkit. Empty: only Dirigent's.",
    kind: {
      type: 'list',
      placeholder: 'mtk',
      pattern: SETTING_PATTERNS.pluginName,
      patternError: 'a plugin name: lower case, digits and dashes (mtk)',
    },
    default: ['mtk'],
    when: 'when dirigent web next starts',
  },
  bool(
    'claudeCode.autoUpdate',
    'Agents & terminals',
    'Keep Claude Code up to date',
    "Dirigent looks for a newer Claude Code every hour and installs it the way you installed it (Homebrew, Claude's installer or npm). Sessions then restart onto it between turns, conversations kept; one you were typing in waits.",
    true,
  ),
  bool(
    'coordinateOwnCheckout',
    'Agents & terminals',
    "A repo's own checkout may coordinate",
    'Its Claude may start, message and finish sessions of its own (dirigent child) without first asking you for dirigent coordinate --on. Their permission prompts still come to you, and dirigent coordinate --off in one takes it back there.',
    false,
  ),
  bool(
    'childPromptsToCoordinator',
    'Agents & terminals',
    'A coordinator answers for its sessions',
    'The sessions a coordinator started never ask you: their questions go to it as reports, and it answers their permission prompts itself (dirigent child answer), asking you in its own conversation when it wants to. Off: their prompts come to you.',
    false,
  ),
  // ---- Theme
  {
    path: 'theme',
    section: 'Theme',
    label: 'App theme',
    help: "The colours of the whole app; System follows the computer's light or dark mode.",
    kind: {
      type: 'choice',
      options: [
        { value: 'system', label: 'System' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'midnight', label: 'Midnight' },
        { value: 'dracula', label: 'Dracula' },
        { value: 'tokyo-night', label: 'Tokyo Night' },
        { value: 'kanagawa', label: 'Kanagawa' },
      ],
    },
    default: 'system',
  },
  {
    path: 'terminal.theme',
    section: 'Theme',
    label: 'Terminal theme',
    help: "The colours of every terminal in work (sessions, the Ctrl+K assistant, an account's sign-in): they follow the app's theme unless you pick one here. On GitHub Light, switch Claude Code to its light theme (/theme) so its own colours read. Single colours can be changed in config.json (terminal.colors).",
    kind: {
      type: 'choice',
      options: [
        { value: 'app', label: 'Match the app' },
        { value: 'default', label: 'Default dark' },
        { value: 'midnight', label: 'Midnight' },
        { value: 'dracula', label: 'Dracula' },
        { value: 'tokyo-night', label: 'Tokyo Night' },
        { value: 'kanagawa', label: 'Kanagawa' },
        { value: 'github-light', label: 'GitHub Light' },
      ],
    },
    default: 'app',
  },
  {
    path: 'terminal.fontFamily',
    section: 'Theme',
    label: 'Terminal font',
    help: "A font installed on this computer (Dirigent doesn't ship fonts). Several, comma-separated, are tried in order; Dirigent's own list comes after yours, so a name that isn't installed falls back to it.",
    kind: {
      type: 'text',
      placeholder: 'Hack, JetBrains Mono…',
      pattern: SETTING_PATTERNS.fontFamily,
      patternError: "a font's name (Hack), or several separated by commas",
    },
    default: null,
  },
  {
    path: 'terminal.fontSize',
    section: 'Theme',
    label: 'Terminal font size',
    help: 'In pixels.',
    kind: { type: 'number', min: 8, max: 32 },
    default: 13,
  },
  {
    path: 'terminal.lineHeight',
    section: 'Theme',
    label: 'Terminal line height',
    help: '1 is as tight as today; 1.2 gives each line a little more room.',
    kind: { type: 'number', min: 1, max: 2 },
    default: 1,
  },
  // ---- Pull requests
  bool(
    'prWatch.autoArchive',
    'Pull requests',
    'Archive a session once its PRs merge',
    'Its conversation is kept, and Restore brings everything back.',
    true,
  ),
  bool(
    'prWatch.fixCi',
    'Pull requests',
    'Ask Claude to fix failing checks',
    "Once per push, for the checks that count (see a repo's settings).",
    true,
  ),
  bool(
    'prWatch.fixConflicts',
    'Pull requests',
    'Ask Claude to resolve merge conflicts',
    'It merges the base in; a conflict that takes a choice comes to you.',
    true,
  ),
  bool(
    'prWatch.reviewComments',
    'Pull requests',
    'Hand review comments to Claude',
    'From reviewers with write access and the trusted bots. Claude plans and drafts replies; nothing is posted without your yes.',
    true,
  ),
  bool(
    'prWatch.wakeClaude',
    'Pull requests',
    'Start a stopped Claude for them',
    "When feedback comes and the session's Claude isn't running, it's started to work on it.",
    true,
  ),
  {
    path: 'prWatch.trustedBots',
    section: 'Pull requests',
    label: 'Review bots trusted like a colleague',
    help: 'Their comments go to Claude too. Empty list: none.',
    kind: { type: 'list', placeholder: 'copilot-pull-request-reviewer' },
    default: ['copilot-pull-request-reviewer', 'github-actions'],
  },
  bool(
    'stacks.autoUpdate',
    'Pull requests',
    'Keep stacked sessions up to date',
    'A session made from another one is updated from it after a turn, when that goes cleanly.',
    true,
  ),
  // ---- Reviews
  {
    path: 'reviews.focus',
    section: 'Reviews',
    label: 'Reviews pay attention to',
    help: 'Things every review should look for, one a line: "card data is never logged", "a migration has a way back". The AI step applies them in its notes, in each story’s verdict and in its recommendation, and the review says it was asked. A repo can have its own besides (Repos → its Settings).',
    kind: { type: 'list', placeholder: 'e.g. every new endpoint checks permissions' },
    default: [],
    when: 'the next review prepared',
  },
  {
    path: 'reviews.own',
    section: 'Reviews',
    label: 'My own PRs',
    help: 'Listed: on the Reviews tab, prepared only when you click. On GitHub you can only comment on your own PR, not approve it.',
    kind: { type: 'choice', options: SHOWN_OPTIONS },
    default: 'hide',
    when: 'the next look at open PRs',
  },
  {
    path: 'reviews.drafts',
    section: 'Reviews',
    label: 'Draft PRs',
    help: 'A draft of yours goes by the stricter of this and My own PRs.',
    kind: { type: 'choice', options: SHOWN_OPTIONS },
    default: 'hide',
    when: 'the next look at open PRs',
  },
  {
    path: 'reviews.notAsked',
    section: 'Reviews',
    label: 'PRs not asking for me',
    help: 'Only for a project set to review just the PRs asking for you (Which PRs… on the Reviews tab): what happens to the rest.',
    kind: { type: 'choice', options: SHOWN_OPTIONS },
    default: 'hide',
    when: 'the next look at open PRs',
  },
  {
    path: 'reviews.maxPerDay',
    section: 'Reviews',
    label: 'Most reviews prepared a day',
    help: 'Empty: no limit.',
    kind: { type: 'number', min: 1, max: 1000 },
    default: null,
  },
  {
    path: 'reviews.maxLines',
    section: 'Reviews',
    label: 'Bigger PRs wait for a click (changed lines)',
    help: 'A PR changing more lines than this is prepared only when you ask. Generated and mechanical files (a migration’s designer, a lock file, renames) don’t count.',
    kind: { type: 'number', min: 1, max: 1_000_000 },
    default: 3000,
  },
  // ---- Plans
  {
    path: 'plan.mode',
    section: 'Plans',
    label: 'Plan before building',
    help: "A session's agent must get its plan approved in the Plan tab before it may edit files. A repo's own setting and a session's own choice override this.",
    kind: {
      type: 'choice',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'data-model', label: 'When the data model is touched' },
        { value: 'always', label: 'Always' },
      ],
    },
    default: 'off',
    when: "at a session's next start of work (a running one keeps its mode until you change it in its Plan tab)",
  },
  bool(
    'plan.critic',
    'Plans',
    'A second agent reads each plan first',
    'Its doubts appear as comments on the plan before you read it; it only reads.',
    true,
  ),
  // ---- Issues
  {
    path: 'issues.rules',
    section: 'Issues',
    label: 'Issues start in',
    help: 'Which of your projects (a repo or a group) an issue’s work starts in, one rule a line: "jira:PAY -> api" (every issue of the Jira project PAY), "jira:SHOP/checkout -> shop" (issues of SHOP with that component or label; the narrower rule wins), "github:acme/web -> shop" (issues of that GitHub repo). Start on the Issues tab opens with that project filled in. Add "(auto)" after the project — "jira:PAY -> api (auto)" — to let the watch start a newly assigned issue of that rule by itself; nothing starts by itself without it. An issue with no (auto) rule is listed with the project it would go in, for you to start.',
    kind: {
      type: 'list',
      placeholder: 'e.g. jira:PAY -> api',
      pattern: SETTING_PATTERNS.issueRule,
      patternError: 'isn’t a rule: write source:scope -> project, optionally followed by (auto); the source is one of jira, github, azure',
    },
    default: [],
    when: 'the next issue started',
  },
  {
    path: 'jiraWatch.maxPerDay',
    section: 'Issues',
    label: 'Most issues the Jira watch starts a day',
    help: 'Newly assigned issues it starts by itself (when it is on, on the Issues tab).',
    kind: { type: 'number', min: 0, max: 100 },
    default: 5,
  },
  {
    path: 'jiraWorklog.site',
    section: 'Issues',
    label: 'Jira site for worklogs',
    help: 'Where → PAY-12 writes a worklog, e.g. yourcompany.atlassian.net.',
    kind: { type: 'text', placeholder: 'yourcompany.atlassian.net' },
    default: null,
  },
  {
    path: 'jiraWorklog.email',
    section: 'Issues',
    label: 'Your Jira email',
    help: 'Who the worklog is written as.',
    kind: { type: 'text' },
    default: null,
  },
  {
    path: 'jiraWorklog.tokenEnv',
    section: 'Issues',
    label: 'Environment variable with the API token',
    help: 'The token itself is never stored here.',
    kind: { type: 'text', placeholder: 'JIRA_API_TOKEN' },
    default: 'JIRA_API_TOKEN',
  },
  // ---- Time
  {
    path: 'time.dayHours',
    section: 'Time',
    label: 'A workday (hours)',
    help: '',
    kind: { type: 'number', min: 0.5, max: 24 },
    default: 7.5,
  },
  {
    path: 'time.multiplier',
    section: 'Time',
    label: 'Claude minutes × this = your hours',
    help: 'How measured agent time becomes your time on a ticket.',
    kind: { type: 'number', min: 0, max: 100 },
    default: 5,
  },
  {
    path: 'time.capHours',
    section: 'Time',
    label: 'At most this much of a day to tickets',
    help: 'The gap ticket keeps the rest.',
    kind: { type: 'number', min: 0, max: 24 },
    default: 7,
  },
  {
    path: 'time.stepHours',
    section: 'Time',
    label: 'Round to (hours)',
    help: '',
    kind: { type: 'number', min: 0.05, max: 8 },
    default: 0.25,
  },
  {
    path: 'time.minHours',
    section: 'Time',
    label: 'A ticket gets at least (hours)',
    help: '',
    kind: { type: 'number', min: 0, max: 8 },
    default: 0.5,
  },
  {
    path: 'time.gapTicket',
    section: 'Time',
    label: 'Gap ticket',
    help: "Gets what's left of the day. Empty: left unallocated.",
    kind: { type: 'text', placeholder: 'SSD-1', pattern: SETTING_PATTERNS.issueKey, patternError: 'a Jira issue key (SSD-1)' },
    default: null,
  },
  {
    path: 'time.timeOffTicket',
    section: 'Time',
    label: 'Time-off ticket',
    help: 'A day off is booked to it.',
    kind: { type: 'text', placeholder: 'HR-7', pattern: SETTING_PATTERNS.issueKey, patternError: 'a Jira issue key (HR-7)' },
    default: null,
  },
  {
    path: 'time.projects',
    section: 'Time',
    label: 'Your Jira projects',
    help: "Only these projects' keys count. Empty: your sessions' and the issues you moved.",
    kind: { type: 'list', placeholder: 'PAY', pattern: SETTING_PATTERNS.project, patternError: "isn't a Jira project key (PAY)" },
    default: [],
  },
  {
    path: 'time.deskProjects',
    section: 'Time',
    label: 'Service-desk projects',
    help: "Their tickets keep the minimum; any other project's ticket is a task.",
    kind: { type: 'list', placeholder: 'SSD', pattern: SETTING_PATTERNS.project, patternError: "isn't a Jira project key (SSD)" },
    default: [],
  },
  {
    path: 'time.pointsWeight',
    section: 'Time',
    label: 'Story points weight',
    help: "A task's hours × (1 + this × (points − 1)). 0: points don't count.",
    kind: { type: 'number', min: 0, max: 10 },
    default: 0.25,
  },
  {
    path: 'time.storyPointsField',
    section: 'Time',
    label: 'Story points field',
    help: "Your Jira site's field for them (customfield_…).",
    kind: {
      type: 'text',
      placeholder: 'customfield_10016',
      pattern: SETTING_PATTERNS.customField,
      patternError: "a Jira field's id (customfield_10016)",
    },
    default: null,
  },
  {
    path: 'time.catchUpDays',
    section: 'Time',
    label: 'Days the Time tab gathers back',
    help: "Claude's own transcripts go back about 30 days.",
    kind: { type: 'number', min: 1, max: 92 },
    default: 14,
  },
  {
    path: 'time.tempo.accountId',
    section: 'Time',
    label: 'Your Jira account id (Tempo)',
    help: 'Filled in by itself when you set up Tempo on the Time tab; else JIRA_ACCOUNT_ID.',
    kind: { type: 'text' },
    default: null,
  },
  {
    path: 'time.tempo.tokenEnv',
    section: 'Time',
    label: 'Environment variable with the Tempo token',
    help: 'Set up Tempo on the Time tab instead, or set this variable for dirigent web (it wins). The token is never stored in config.',
    kind: { type: 'text', placeholder: 'TEMPO_API_TOKEN' },
    default: 'TEMPO_API_TOKEN',
  },
  // ---- Archive & usage
  {
    path: 'archive.compressAfterDays',
    section: 'Archive & usage',
    label: "Compress an archive's transcripts after (days)",
    help: 'Lossless; search and Restore read them all the same. 0: never.',
    kind: { type: 'number', min: 1, max: 3650, zeroOff: true },
    default: 30,
  },
  {
    path: 'archive.dropTranscriptsAfterDays',
    section: 'Archive & usage',
    label: "Delete an archive's transcripts after (days)",
    help: 'Its summary stays. 0: never.',
    kind: { type: 'number', min: 1, max: 3650, zeroOff: true },
    default: 0,
  },
  bool(
    'usage.statusLine',
    'Archive & usage',
    "Read plan limits from Claude's status line",
    "The Usage meter's source: Dirigent's line on the Claudes Dirigent starts. Off: they show your own. Your own settings are never changed.",
    true,
    'when each Claude next starts',
  ),
];

/** What the Settings page says isn't on it (edit config.json for those: `dirigent config edit`). */
export const SETTINGS_ELSEWHERE =
  'Repos and groups are on the Repos page, Claude accounts on Accounts, which PRs are reviewed on Reviews. Saved prompts, status hooks, the agent’s flags, the port range, git hosts, the terminal’s own colours over its theme (terminal.colors), the keyboard (keys: also Settings → Keyboard) and the Time tab’s hints, holidays and vacation are in config.json: dirigent config edit opens it.';

export const settingAt = (path: string): SettingField | undefined => SETTINGS.find((f) => f.path === path);

/** A value to write: checked and tidied, or why not. `null`: back to the default (the key goes). Pure. */
export function checkSetting(field: SettingField, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  const checked = checkValue(field, raw);
  // A setting work needs can't go back to "not set" (there is no default to go back to).
  if (checked.ok && checked.value === null && field.required) return { ok: false, error: 'it can’t be left empty' };
  return checked;
}

function checkValue(field: SettingField, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  const k = field.kind;
  switch (k.type) {
    case 'bool':
      return typeof raw === 'boolean' ? { ok: true, value: raw } : { ok: false, error: 'on or off' };
    case 'number': {
      // Empty: back to the default.
      if (typeof raw === 'string' && raw.trim() === '') return { ok: true, value: null };
      const n = typeof raw === 'string' ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, error: 'a number' };
      if (k.zeroOff && n === 0) return { ok: true, value: 0 };
      if (n < k.min || n > k.max) return { ok: false, error: `from ${k.min} to ${k.max}${k.zeroOff ? ', or 0 for off' : ''}` };
      return { ok: true, value: n };
    }
    case 'text': {
      if (typeof raw !== 'string') return { ok: false, error: 'text' };
      const t = raw.trim();
      if (t.length > 500) return { ok: false, error: 'at most 500 characters' };
      if (t && k.pattern && !new RegExp(k.pattern).test(t)) return { ok: false, error: k.patternError ?? 'not in the form it takes' };
      return t ? { ok: true, value: t } : { ok: true, value: null };
    }
    case 'list': {
      if (!Array.isArray(raw)) return { ok: false, error: 'a list' };
      const items: string[] = [];
      for (const x of raw) {
        if (typeof x !== 'string') return { ok: false, error: 'a list of words' };
        const t = x.trim();
        if (!t) continue;
        if (t.length > 300) return { ok: false, error: `“${t.slice(0, 30)}…” is too long` };
        if (k.pattern && !new RegExp(k.pattern).test(t))
          return { ok: false, error: `“${t}” ${k.patternError ?? "isn't in the form it takes"}` };
        if (!items.includes(t)) items.push(t);
      }
      if (items.length > 100) return { ok: false, error: 'at most 100' };
      return { ok: true, value: items };
    }
    case 'choice':
      return typeof raw === 'string' && k.options.some((o) => o.value === raw)
        ? { ok: true, value: raw }
        : { ok: false, error: `one of ${k.options.map((o) => o.value).join(', ')}` };
  }
}

/** The value at a dotted path of a JSON object (undefined: not set). Pure. */
export function valueAt(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/**
 * The object with the value set at a dotted path (objects on the way made), or the key taken out (`null`) — and an
 * object left empty by that taken out too. Changes `obj` in place. Pure but for that.
 */
export function setValueAt(obj: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  const chain: Array<Record<string, unknown>> = [obj];
  let cur = obj;
  for (const key of keys.slice(0, -1)) {
    const next = cur[key];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      if (value === null) return; // nothing there to take out
      cur[key] = {};
    }
    cur = cur[key] as Record<string, unknown>;
    chain.push(cur);
  }
  const last = keys[keys.length - 1];
  if (value === null) delete cur[last];
  else cur[last] = value;
  if (value !== null) return;
  // Take out the objects the removal left empty, innermost first.
  for (let i = chain.length - 1; i > 0; i--) {
    if (Object.keys(chain[i]).length) break;
    delete chain[i - 1][keys[i - 1]];
  }
}

// ---- a repo's settings

export type ReviewMode = 'all' | 'asked' | 'off';

/** The modes of plan review, strictest last; `plan.mode` and a repo's `planMode` are one of them. */
export const PLAN_MODES: readonly PlanMode[] = ['off', 'data-model', 'always'];

/** A repo's extra data-model patterns: how many, how long. */
export const PLAN_PATHS_MAX = 30;
export const PLAN_PATH_MAX_CHARS = 200;

/** A repo's settings, as the Repos page's Settings panel shows and changes them. */
export interface RepoSettingsValues {
  /** The checks that count where its host requires none (`prWatch.requiredChecks[alias]`); null: every check counts. */
  requiredChecks: string[] | null;
  /** What Start dev server runs (`devCommands[alias]`); null: none. */
  devCommand: string | null;
  /** What work runs in each worktree it newly makes for it, after copyFiles (`setupScripts[alias]`); null: none. */
  setupScript: string | null;
  /** What work runs in a worktree of it before removing it (`archiveScripts[alias]`); null: none. */
  archiveScript: string | null;
  /** Its PRs reviewed in the background (`reviews.projects[alias]`); null: as its group says, else asked. */
  reviews: ReviewMode | null;
  /** What reviews of it pay attention to, besides every review's list (`reviews.focusFor[alias]`); null: nothing more. */
  reviewFocus: string[] | null;
  /** Whether its sessions must plan before they edit (`plan.modes[alias]`); null: the global `plan.mode`. */
  planMode: PlanMode | null;
  /** Extra data-model path patterns, globs (`plan.paths[alias]`); null: only the built-in ones. */
  planPaths: string[] | null;
  /** Its sessions' colour unless one has its own (`colors[alias]`); null: none. */
  color: RailColor | null;
}

export type RepoSettingKey = keyof RepoSettingsValues;

/** Where a repo setting lives in config.json, under its alias. */
export const REPO_SETTING_PATH: Record<RepoSettingKey, string> = {
  requiredChecks: 'prWatch.requiredChecks',
  devCommand: 'devCommands',
  setupScript: 'setupScripts',
  archiveScript: 'archiveScripts',
  reviews: 'reviews.projects',
  reviewFocus: 'reviews.focusFor',
  planMode: 'plan.modes',
  planPaths: 'plan.paths',
  color: 'colors',
};

const isPlanMode = (v: unknown): v is PlanMode => typeof v === 'string' && (PLAN_MODES as readonly string[]).includes(v);

/** A repo setting's value to write, checked; `null`: take it out. Pure. */
export function checkRepoSetting(key: RepoSettingKey, raw: unknown): { ok: true; value: unknown } | { ok: false; error: string } {
  if (raw === null) return { ok: true, value: null };
  if (key === 'requiredChecks' || key === 'reviewFocus') {
    const r = checkSetting({ ...SETTINGS[0], kind: { type: 'list' } }, raw);
    if (!r.ok) return r;
    return (r.value as string[]).length ? r : { ok: true, value: null };
  }
  if (key === 'planPaths') {
    if (!Array.isArray(raw)) return { ok: false, error: 'a list' };
    const items: string[] = [];
    for (const x of raw) {
      if (typeof x !== 'string') return { ok: false, error: 'a list of patterns' };
      const t = x.trim();
      if (!t) return { ok: false, error: 'a pattern can’t be empty' };
      if (t.length > PLAN_PATH_MAX_CHARS)
        return { ok: false, error: `“${t.slice(0, 30)}…” is longer than ${PLAN_PATH_MAX_CHARS} characters` };
      if (!items.includes(t)) items.push(t);
    }
    if (items.length > PLAN_PATHS_MAX) return { ok: false, error: `at most ${PLAN_PATHS_MAX} patterns` };
    return items.length ? { ok: true, value: items } : { ok: true, value: null };
  }
  if (key === 'planMode') return isPlanMode(raw) ? { ok: true, value: raw } : { ok: false, error: PLAN_MODES.join(', ') };
  if (key === 'devCommand' || key === 'setupScript' || key === 'archiveScript')
    return checkSetting({ ...SETTINGS[0], kind: { type: 'text' } }, raw);
  if (key === 'color') return isRailColor(raw) ? { ok: true, value: raw } : { ok: false, error: RAIL_COLORS.join(', ') };
  return raw === 'all' || raw === 'asked' || raw === 'off' ? { ok: true, value: raw } : { ok: false, error: 'all, asked or off' };
}

/** A repo's settings from config.json as it is (raw JSON), by its alias. Pure. */
export function repoSettingsOf(raw: unknown, alias: string): RepoSettingsValues {
  const map = (path: string) => {
    const m = valueAt(raw, path);
    return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {};
  };
  const checks = map(REPO_SETTING_PATH.requiredChecks)[alias];
  const dev = map(REPO_SETTING_PATH.devCommand)[alias];
  const setup = map(REPO_SETTING_PATH.setupScript)[alias];
  const archive = map(REPO_SETTING_PATH.archiveScript)[alias];
  const review = map(REPO_SETTING_PATH.reviews)[alias];
  const focus = map(REPO_SETTING_PATH.reviewFocus)[alias];
  const planMode = map(REPO_SETTING_PATH.planMode)[alias];
  const planPaths = map(REPO_SETTING_PATH.planPaths)[alias];
  const color = map(REPO_SETTING_PATH.color)[alias];
  return {
    requiredChecks: Array.isArray(checks) ? checks.filter((c): c is string => typeof c === 'string') : null,
    devCommand: typeof dev === 'string' && dev ? dev : null,
    setupScript: typeof setup === 'string' && setup ? setup : null,
    archiveScript: typeof archive === 'string' && archive ? archive : null,
    reviews: review === 'all' || review === 'asked' || review === 'off' ? review : null,
    reviewFocus:
      Array.isArray(focus) && focus.some((c) => typeof c === 'string') ? focus.filter((c): c is string => typeof c === 'string') : null,
    planMode: isPlanMode(planMode) ? planMode : null,
    planPaths:
      Array.isArray(planPaths) && planPaths.some((c) => typeof c === 'string')
        ? planPaths.filter((c): c is string => typeof c === 'string')
        : null,
    color: isRailColor(color) ? color : null,
  };
}
import { isRailColor, RAIL_COLORS, type RailColor } from '../rail/rail-layout.js';
import type { PlanMode } from '../plan/plan-types.js';
