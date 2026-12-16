import { createCommentStore, type CommentStore } from '../../core/comments/comment-store.js';
import { parseGitDiff, type ParsedFile } from '../../core/diff/diff-parse.js';
import { findOverlaps } from '../../core/diff/overlap.js';
import { firstFreeBranch } from '../../core/worktree/branch-name.js';
import { addedRepoNote, addRepoRefusal } from '../../core/worktree/add-repo-rules.js';
import { createDemoRepos } from './demo-repos.js';
import { prStageOf, stageOfPr, stageRepos, STAGE_WANTS_YOU } from '../../core/pr/pr-stage.js';
import { mergedParent, stackChildCounts, stackParents } from '../../core/stacks/stack.js';
import { buildDigest } from '../../core/conversations/digest.js';
import { cleanupVerdict } from '../../core/cleanup/cleanup-verdict.js';
import { createPresence, type Presence } from '../presence.js';
import { ciFixMessage } from '../../core/pr/pr-watch.js';
import { workElsewhere } from '../../core/pr/branch-work.js';
import type {
  BranchCheck,
  ChecksState,
  DevServerState,
  SessionCi,
  MergeMethod,
  NotifyEvent,
  MergeSelection,
  RepoShipState,
  SessionAttention,
  SessionWire,
  PrStageWire,
  ShipPr,
  ShipPreflight,
  ShipResult,
  PermissionRequest,
  DigestResponse,
  CleanupAction,
  CleanupCandidate,
  CleanupState,
  SessionCommit,
  SessionBranchWire,
  ArchivedBy,
  AddRepoWire,
} from '../../core/api-types.js';
import type { DiffPoint } from '../../core/diff/diff-points.js';
import type { AgentState } from '../../core/status/attention.js';
import type { PullRequestInfo } from '../../core/pr/pr.js';
import type { JiraIssue } from '../../core/jira/jira.js';
import type { Task } from '../../core/tasks.js';
import { DemoAccounts, demoSwitch, type DemoAccountUser } from './demo-accounts.js';
import { accountOfLoginId } from '../../core/pty/account-login-id.js';

/**
 * The demo world: a handful of sessions, their diffs, PRs, comments and
 * terminals, living only in memory, plus a script of things that happen
 * over time (agents finishing, asking for permission) and simulated
 * effects for what the user does (answering, shipping, archiving).
 *
 * Pure state + transitions: no git, no files, no processes, no clock
 * reads except through the injected `now`. The demo server exposes it
 * through the same wire types as the real dirigent web (api-types.ts) — if
 * the dashboard works against this, it depends only on that contract.
 */

// ---- the world ------------------------------------------------------------

interface DemoRepo {
  name: string;
  /** Unified diffs (`git diff` format) for the two diff scopes. */
  uncommitted: string;
  sinceBranch: string;
  published: boolean;
  pr: ShipPr | null;
  /** Unresolved review threads on the PR (simulated). */
  openThreads?: number;
  /** The branch checked out now, when Claude moved on from the session's own (session-branches.ts); `pr` is its PR. */
  checkedOut?: string;
  /** The other branches this repo worked on (the session's own included, once it moved on). */
  others?: DemoBranch[];
}

/** Another branch a demo repo worked on, as session-branches.ts records it and the PR watch sees it. */
interface DemoBranch {
  name: string;
  from?: string;
  published: boolean;
  pr: ShipPr | null;
  /** Its own commits (not on the checked-out branch nor main), each with its diff. */
  commits: Array<{ subject: string; minutesAgo: number; diff: string }>;
  lastSeenMinutesAgo: number;
}

interface DemoSession {
  id: string;
  /** Its $PORT, and whether a (simulated) dev server serves on it. */
  port: number;
  dev: 'stopped' | 'starting' | 'running';
  target: string;
  branch: string;
  isGroup: boolean;
  repos: DemoRepo[];
  createdAt: string;
  lastAccessedAt: string;
  attention: SessionAttention | null;
  archivedAt: string | null;
  comments: CommentStore;
  /** Terminal screen, one entry per line. */
  transcript: string[];
  /** The branch it was made from (a fork: the parent session's), for stacks. */
  baseBranch?: string;
  /** Archived with its worktree removed (merged and clean, as a real archive does): nothing left to clean up. */
  worktreeRemoved?: boolean;
  /** Who archived it, as a real archive records it. */
  archivedBy?: ArchivedBy;
  /** The Claude account it runs on (demo-accounts.ts); absent = the default. */
  account?: string;
}

/** The demo's sessions run Claude Code, with everything work can do with it. */
const DEMO_AGENT = { id: 'claude', name: 'Claude Code', can: { read: true, hooks: true, live: true, answer: true, accounts: true } };

export type DemoEvent = { event: string; data: unknown };

/** A unified diff split into its per-file blocks (text kept verbatim). */
function fileBlocks(diff: string): string[] {
  return diff ? diff.split(/(?=^diff --git )/m).filter((b) => b.startsWith('diff --git ')) : [];
}
function blockPath(block: string): string {
  return parseGitDiff(block)[0]?.path ?? '';
}

// ---- canned content -------------------------------------------------------

function diffNew(file: string, lines: string[]): string {
  return [
    `diff --git a/${file} b/${file}`,
    'new file mode 100644',
    'index 0000000..1111111',
    '--- /dev/null',
    `+++ b/${file}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => '+' + l),
    '',
  ].join('\n');
}

function diffEdit(file: string, start: number, before: string[], after: string[], context: string[] = []): string {
  const oldLen = context.length + before.length;
  const newLen = context.length + after.length;
  return [
    `diff --git a/${file} b/${file}`,
    'index 1111111..2222222 100644',
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${start},${oldLen} +${start},${newLen} @@`,
    ...context.map((l) => ' ' + l),
    ...before.map((l) => '-' + l),
    ...after.map((l) => '+' + l),
    '',
  ].join('\n');
}

const AUTH_FIX =
  diffNew('src/auth.ts', [
    'export function afterLogin(returnTo: string | null): string {',
    '  // Only same-site paths: an absolute URL here was an open redirect,',
    "  // and '/login' itself caused the redirect loop.",
    "  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) return '/';",
    "  if (returnTo.startsWith('/login')) return '/';",
    '  return returnTo;',
    '}',
  ]) +
  diffNew('src/auth.test.ts', [
    "import { afterLogin } from './auth';",
    '',
    "test('never redirects back to /login', () => {",
    "  expect(afterLogin('/login?next=/login')).toBe('/');",
    '});',
    '',
    "test('refuses absolute URLs', () => {",
    "  expect(afterLogin('https://evil.example')).toBe('/');",
    '});',
  ]);

const CSV_EXPORT =
  diffNew('src/invoices/export.ts', [
    "import type { Invoice } from './model';",
    '',
    "const HEADER = ['number', 'customer', 'issued', 'total'];",
    '',
    'export function toCsv(invoices: Invoice[]): string {',
    '  const rows = invoices.map((i) => [i.number, quote(i.customer), i.issued, i.total.toFixed(2)]);',
    "  return [HEADER, ...rows].map((r) => r.join(',')).join('\\n');",
    '}',
    '',
    'function quote(s: string): string {',
    '  return /[",\\n]/.test(s) ? `"${s.replace(/"/g, \'""\')}"` : s;',
    '}',
  ]) +
  diffEdit(
    'src/invoices/routes.ts',
    12,
    ["router.get('/invoices', list);"],
    ["router.get('/invoices', list);", "router.get('/invoices.csv', exportCsv);"],
    ["router.get('/invoices/:id', show);"],
  ) +
  diffEdit(
    // The same file chore/deps-update bumps: the dashboard warns about it.
    'package.json',
    14,
    [],
    ['    "csv-stringify": "^6.5.0",'],
    ['  "dependencies": {'],
  );

const SEARCH_FILTERS = diffEdit(
  'src/search/SearchPage.tsx',
  30,
  ['      <Results items={results} />'],
  ['      <Filters value={filters} onChange={setFilters} brands={brands} />', '      <Results items={applyFilters(results, filters)} />'],
  ['    <Page title="Search">'],
);

const ORDER_HISTORY = diffNew('src/orders/OrderHistory.tsx', [
  "import { usePaged } from '../hooks/usePaged';",
  '',
  'export function OrderHistory() {',
  "  const page = usePaged('/api/orders', 20);",
  '  return <OrderList orders={page.items} onMore={page.next} />;',
  '}',
]);
const CHECKOUT_BACKEND = diffNew('src/checkout/steps.ts', [
  "export type Step = 'address' | 'payment';",
  '',
  'export function nextStep(step: Step): Step | null {',
  "  return step === 'address' ? 'payment' : null;",
  '}',
]);
const CHECKOUT_FRONTEND = diffNew('src/checkout/CheckoutSteps.tsx', [
  "import { useState } from 'react';",
  '',
  'export function CheckoutSteps() {',
  "  const [step, setStep] = useState<'address' | 'payment'>('address');",
  "  return step === 'address' ? <Address onNext={() => setStep('payment')} /> : <Payment />;",
  '}',
]);

const WEBHOOK_2XX = diffEdit(
  'src/webhooks/probe.ts',
  12,
  ['  return res.status < 500;'],
  ['  // Only a 2xx says it is back: a 4xx is the endpoint refusing us.', '  return res.status >= 200 && res.status < 300;'],
  ['export function recovered(res: Response): boolean {'],
);

const FLAKY_CULTURE = diffNew('test/setup.ts', ["process.env.LANG = 'C';", "process.env.TZ = 'UTC';"]);

const DEPS = diffEdit(
  'package.json',
  14,
  ['    "express": "^4.19.2",', '    "zod": "^3.23.0"'],
  ['    "express": "^4.21.2",', '    "zod": "^3.24.1"'],
  ['  "dependencies": {'],
);

/** How full each demo conversation is (share of a 200k window). */
const DEMO_CONTEXT: Record<string, number> = {
  'feat/invoice-export': 0.38,
  'feat/checkout-v2': 0.84, // a long session: the dashboard suggests starting fresh
  'feat/search-filters': 0.21,
  'fix/login-redirect': 0.55,
  'chore/deps-update': 0.12,
};

const PERMISSION_BASH = 'Claude needs your permission to use Bash';
const PERMISSION_EDIT = 'Claude needs your permission to use Edit';

/** Canned final messages when a simulated turn finishes. */
const FINISH_MESSAGES: Record<string, string> = {
  'feat/invoice-export': 'Added GET /invoices.csv with RFC 4180 quoting and a test for commas in names.',
  'feat/search-filters': 'Price and brand filters are in; results update as you change them.',
  'feat/checkout-v2': 'Split checkout into address and payment steps in both repos; both build.',
  'chore/deps-update': 'Updated express and zod; all tests pass.',
};

// ---- scenario -------------------------------------------------------------

/** A scripted change at `at` ms after start. */
interface ScriptStep {
  at: number;
  run: (s: DemoScenario) => void;
}

export interface ScenarioOptions {
  now?: () => number;
  /** Scale for the scripted timeline and simulated turns (tests use 0). */
  speed?: number;
}

/** How far back the seeded world reaches (the oldest seeded prompt). */
const DEMO_HISTORY_MS = 6 * 3_600_000;

export class DemoScenario {
  /** Which demo tabs are looking at what (POST /api/presence). */
  readonly presence: Presence;
  readonly sessions = new Map<string, DemoSession>();
  /** `<session id>:<stage key>` you looked at (the PR watch's pr_watch_seen). */
  private readonly stageSeen = new Set<string>();
  /** The Accounts page's made-up Claude accounts (demo-accounts.ts). */
  readonly accounts = new DemoAccounts();
  /** The Repos page's pretend ~/repos; the projects New worktree offers come from it. */
  readonly repos = createDemoRepos(() => [...this.sessions.values()].filter((x) => !x.archivedAt).map((x) => x.target));
  private readonly listeners = new Set<(e: DemoEvent) => void>();
  private readonly now: () => number;

  /** The scenario's clock (simulated time), for the demo server's checks. */
  clockMs(): number {
    return this.now();
  }
  private readonly started: number;
  private readonly speed: number;
  private script: ScriptStep[] = [];
  private pending: Array<{ at: number; run: () => void }> = [];
  private tasks: Task[] = [];
  private nextTaskId = 1;
  private nextPr = 214;

  constructor(opts: ScenarioOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.presence = createPresence(this.now);
    this.speed = opts.speed ?? 1;
    this.started = this.now();
    this.seed();
  }

  // -- events ---------------------------------------------------------------

  subscribe(cb: (e: DemoEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(event: string, data: unknown = { ts: this.now() }): void {
    for (const cb of this.listeners) cb({ event, data });
  }

  private changed(): void {
    this.emit('sessions-changed');
  }

  /** Advance scripted and scheduled changes up to now. Call on an interval. */
  tick(): void {
    const t = this.now();
    const due = this.script.filter((s) => this.started + s.at * this.speed <= t);
    this.script = this.script.filter((s) => !due.includes(s));
    for (const s of due) s.run(this);
    const ready = this.pending.filter((p) => p.at <= t);
    this.pending = this.pending.filter((p) => !ready.includes(p));
    for (const p of ready) p.run();
  }

  private after(ms: number, run: () => void): void {
    this.pending.push({ at: this.now() + ms * this.speed, run });
  }

  // -- seed -----------------------------------------------------------------

  private iso(minutesAgo: number): string {
    return new Date(this.now() - minutesAgo * 60_000).toISOString();
  }

  private add(
    target: string,
    branch: string,
    repos: Array<Partial<DemoRepo> & { name: string }>,
    state: {
      state: AgentState;
      seen: boolean;
      summary: string;
      minutesAgo: number;
      request?: PermissionRequest;
      /** Working on a background agent its turn started (In background): what it is. */
      background?: string;
    } | null,
    transcript: string[],
    lastAccessedMinutesAgo = 30,
  ): DemoSession {
    const s: DemoSession = {
      id: `demo-${target}-${branch.replace(/[^a-z0-9]+/gi, '-')}`,
      target,
      branch,
      isGroup: repos.length > 1,
      repos: repos.map((r) => ({ uncommitted: '', sinceBranch: '', published: false, pr: null, ...r })),
      createdAt: this.iso(lastAccessedMinutesAgo + 60),
      lastAccessedAt: this.iso(lastAccessedMinutesAgo),
      attention: state
        ? {
            state: state.state,
            seen: state.seen,
            since: this.iso(state.minutesAgo),
            summary: state.summary,
            updatedAt: this.iso(state.minutesAgo),
            stale: false,
            ...(state.request ? { request: state.request } : {}),
            ...(state.background ? { background: { what: state.background } } : {}),
          }
        : null,
      archivedAt: null,
      comments: createCommentStore(),
      transcript,
      port: 3000 + this.sessions.size * 7,
      dev: 'stopped',
    };
    this.sessions.set(s.id, s);
    return s;
  }

  private seed(): void {
    this.add(
      'api',
      'feat/invoice-export',
      [{ name: 'api', uncommitted: CSV_EXPORT, sinceBranch: CSV_EXPORT }],
      {
        state: 'needs_input',
        seen: false,
        summary: PERMISSION_BASH,
        minutesAgo: 4,
        request: { tool: 'Bash', detail: 'npm test -- invoices' },
      },
      claudeScreen('Add CSV export to the invoices endpoint', [
        '● Read(src/invoices/routes.ts)',
        '● Write(src/invoices/export.ts)',
        '● I will run the invoice tests to check the quoting.',
        '',
        '  Bash command: npm test -- invoices',
        '  Do you want to proceed?',
        '  ❯ 1. Yes',
        "    2. Yes, and don't ask again for npm test",
        '    3. No, tell Claude what to do differently',
      ]),
      8,
    );
    const login = this.add(
      'web',
      'fix/login-redirect',
      [{ name: 'web', uncommitted: AUTH_FIX, sinceBranch: AUTH_FIX }],
      { state: 'idle', seen: false, summary: 'Fixed the redirect loop after login and added a regression test.', minutesAgo: 11 },
      claudeScreen('Fix the redirect loop after login', [
        '● Read(src/auth.ts)',
        '● Update(src/auth.ts)',
        '● Write(src/auth.test.ts)',
        '● Bash(npm test -- auth)  ⎿  2 passed',
        '',
        '● Fixed the redirect loop after login and added a regression test.',
      ]),
      15,
    );
    login.comments.post({
      repo: 'web',
      file: 'src/auth.ts',
      line: 4,
      side: 'right',
      body: "Does this also cover '//evil.example' (protocol-relative)?",
      author: 'user',
      status: 'published',
    });
    this.add(
      'shop',
      'feat/checkout-v2',
      [
        { name: 'backend', uncommitted: '', sinceBranch: CHECKOUT_BACKEND, published: true },
        { name: 'frontend', uncommitted: CHECKOUT_FRONTEND, sinceBranch: CHECKOUT_FRONTEND },
      ],
      { state: 'working', seen: true, summary: 'Split checkout into address and payment steps', minutesAgo: 2 },
      claudeScreen('Split checkout into address and payment steps', [
        '● Write(backend/src/checkout/steps.ts)',
        '● Write(frontend/src/checkout/CheckoutSteps.tsx)',
        '✻ Wiring the steps into the checkout page…  (esc to interrupt)',
      ]),
      5,
    );
    // A group of many repos, most with changes: the Diff tab's repo switch runs out of room and lists them.
    const MANY_REPOS = [
      'billing',
      'catalog',
      'checkout',
      'identity',
      'inventory',
      'notifications',
      'orders',
      'payments',
      'search',
      'shipping',
      'reviews',
      'recommendations',
      'analytics',
      'admin',
    ];
    this.add(
      'platform',
      'feat/rate-limits',
      MANY_REPOS.map((name, i) => {
        // Every third repo has nothing in it: dimmed in the switch, last in the list.
        if (i % 3 === 2) return { name };
        const ident = name.replace(/-/g, '_');
        // How many files each repo changes, and how long the new ones are: one tiny file to a dozen big ones.
        const fileCount = [1, 3, 0, 6, 2, 0, 12, 1, 0, 9, 4, 0, 7, 2][i];
        const bodyLines = [4, 30, 0, 12, 90, 0, 8, 160, 0, 20, 55, 0, 6, 240][i];
        const limiter = diffNew(`src/${name}/rate-limit.ts`, [
          `export const ${ident}Limit = { perMinute: ${60 + i * 10}, burst: ${5 + i} };`,
          'export function allow(count: number): boolean {',
          `  return count <= ${ident}Limit.perMinute;`,
          '}',
        ]);
        const extra = Array.from({ length: fileCount - 1 }, (_, k) => {
          const dir = ['handlers', 'middleware', 'config', 'lib/util', 'routes/v2'][k % 5];
          if (k % 3 === 2) {
            // An edit of a file that was already there.
            return diffEdit(
              `src/${name}/${dir}/index.ts`,
              10 + k,
              [`  const limit = ${30 + k};`, '  return limit;'],
              [`  const limit = ${ident}Limit.perMinute;`, '  if (limit <= 0) throw new Error("rate limit unset");', '  return limit;'],
              ['export function limitFor(user: string): number {'],
            );
          }
          const lines = Array.from({ length: Math.max(3, Math.round(bodyLines * (1 - k / (fileCount + 1)))) }, (_, n) =>
            n % 5 === 0 ? `export function step${k}_${n}(input: number): number {` : n % 5 === 4 ? '}' : `  return input + ${n};`,
          );
          return diffNew(`src/${name}/${dir}/limit-${k}.ts`, lines);
        });
        const change = [limiter, ...extra].join('');
        return { name, uncommitted: change, sinceBranch: change };
      }),
      { state: 'working', seen: true, summary: 'Add a rate limit to every service', minutesAgo: 3 },
      claudeScreen('Add a rate limit to every service', [
        '● Write(billing/src/billing/rate-limit.ts)',
        '● Write(catalog/src/catalog/rate-limit.ts)',
        '✻ Going through the other services…  (esc to interrupt)',
      ]),
      8,
    );
    // Its turn ended, and the review it started runs on in the background: In background (teal), its prompt free.
    this.add(
      'api',
      'chore/dependency-audit',
      [{ name: 'api' }],
      {
        state: 'working',
        seen: true,
        summary: 'Bumped the vulnerable packages; a review of the change is running in the background.',
        minutesAgo: 4,
        background: '/code-review Review the dependency bumps',
      },
      claudeScreen('Bump the packages npm audit flags, then review the change', [
        '● Update(package.json)',
        '● Bash(npm audit --omit=dev)',
        '● Started a review in the background. I will report back when it finishes.',
      ]),
      6,
    );
    this.add(
      'web',
      'feat/search-filters',
      [{ name: 'web', uncommitted: SEARCH_FILTERS, sinceBranch: SEARCH_FILTERS }],
      { state: 'working', seen: true, summary: 'Add price and brand filters to search', minutesAgo: 1 },
      claudeScreen('Add price and brand filters to search', [
        '● Read(src/search/SearchPage.tsx)',
        '● Update(src/search/SearchPage.tsx)',
        '✻ Adding the brand list…  (esc to interrupt)',
      ]),
      3,
    );
    this.add(
      'api',
      'chore/deps-update',
      [
        {
          name: 'api',
          uncommitted: '',
          sinceBranch: DEPS,
          published: true,
          pr: {
            number: 212,
            url: 'https://github.com/example/api/pull/212',
            state: 'OPEN',
            isDraft: false,
            mergeStateStatus: 'UNSTABLE',
            checks: 'fail',
            headSha: 'c0ffee1234ab',
            failing: [{ name: 'test (node 22)', url: 'https://github.com/example/api/actions/runs/1' }, { name: 'typecheck' }],
          },
          openThreads: 2,
        },
      ],
      { state: 'idle', seen: true, summary: FINISH_MESSAGES['chore/deps-update'], minutesAgo: 50 },
      claudeScreen('Update dependencies', [
        '● Bash(npm outdated)',
        '● Update(package.json)',
        '● Bash(npm test)  ⎿  84 passed',
        '',
        '● ' + FINISH_MESSAGES['chore/deps-update'],
      ]),
      55,
    );
    this.add('web', 'spike/dark-mode', [{ name: 'web' }], null, claudeScreen('', []), 60 * 24 * 40);
    // Its PR merged, and Claude moved on in the same worktree: a new branch with a new PR (open, in review), and
    // another one made from main with a commit not pushed yet. The header lists all three (session-branches.ts).
    this.add(
      'api',
      'fix/webhook-retries',
      [
        {
          name: 'api',
          uncommitted: WEBHOOK_2XX,
          sinceBranch: WEBHOOK_2XX,
          published: true,
          checkedOut: 'fix/webhook-2xx',
          pr: {
            number: 221,
            url: 'https://github.com/example/api/pull/221',
            state: 'OPEN',
            isDraft: false,
            mergeStateStatus: 'BLOCKED',
            checks: 'pass',
            headSha: 'w3bh00k2xx01',
            reviewDecision: 'REVIEW_REQUIRED',
          },
          others: [
            {
              name: 'fix/flaky-culture',
              from: 'origin/main',
              published: false,
              pr: null,
              commits: [{ subject: 'Run every test under the invariant culture', minutesAgo: 70, diff: FLAKY_CULTURE }],
              lastSeenMinutesAgo: 65,
            },
            {
              name: 'fix/webhook-retries',
              published: true,
              pr: {
                number: 198,
                url: 'https://github.com/example/api/pull/198',
                state: 'MERGED',
                isDraft: false,
                mergeStateStatus: 'CLEAN',
                checks: 'pass',
                headSha: 'w3bh00kr3try',
                mergedAt: this.iso(60 * 5),
              },
              commits: [],
              lastSeenMinutesAgo: 60 * 4,
            },
          ],
        },
      ],
      { state: 'idle', seen: true, summary: 'Opened PR #221: a webhook recovers only on a 2xx probe.', minutesAgo: 35 },
      claudeScreen('Make a webhook recover only on a 2xx probe', [
        '● Bash(git checkout -b fix/webhook-2xx origin/main)',
        '● Update(src/webhooks/probe.ts)',
        '● Bash(gh pr create --fill)',
        '',
        '● Opened PR #221: a webhook recovers only on a 2xx probe.',
      ]),
      40,
    );
    // A fork of the invoice export, stacked on it (and two commits behind it).
    this.add(
      'api',
      'feat/invoice-pdf',
      [{ name: 'api' }],
      { state: 'idle', seen: true, summary: 'PDF layout drafted; waiting for the CSV columns to settle.', minutesAgo: 90 },
      claudeScreen('Add a PDF variant of the invoice export', [
        '● Read(src/invoices/export.ts)',
        '● Write(src/invoices/pdf.ts)',
        '',
        '● PDF layout drafted; waiting for the CSV columns to settle.',
      ]),
      95,
    ).baseBranch = 'feat/invoice-export';
    // A parent that merged (archived), and the session still stacked on it: Move onto main.
    const taxes = this.add(
      'api',
      'feat/tax-rates',
      [
        {
          name: 'api',
          published: true,
          pr: {
            number: 205,
            url: 'https://github.com/example/api/pull/205',
            state: 'MERGED',
            isDraft: false,
            mergeStateStatus: 'CLEAN',
            checks: 'pass',
            headSha: 'tax0001aa',
          },
        },
      ],
      null,
      claudeScreen('', []),
      60 * 26,
    );
    taxes.archivedAt = this.iso(60 * 20);
    taxes.worktreeRemoved = true;
    taxes.archivedBy = 'pr-merged';
    // Approved with green checks: back in the Inbox as ready to merge (pr-stage.ts).
    this.add(
      'web',
      'feat/order-history',
      [
        {
          name: 'web',
          uncommitted: '',
          sinceBranch: ORDER_HISTORY,
          published: true,
          pr: {
            number: 209,
            url: 'https://github.com/example/web/pull/209',
            state: 'OPEN',
            isDraft: false,
            mergeStateStatus: 'CLEAN',
            checks: 'pass',
            headSha: 'ord3r5h1st0',
            reviewDecision: 'APPROVED',
          },
        },
      ],
      { state: 'idle', seen: true, summary: 'Opened PR #209: order history page with paging.', minutesAgo: 60 * 26 },
      claudeScreen('Open a PR for the order history page', [
        '● Bash(gh pr create --fill)',
        '',
        '● Opened PR #209: order history page with paging.',
      ]),
      60 * 26,
    );
    // Its PR waits on reviewers: in review, out of the Inbox.
    this.add(
      'api',
      'feat/tax-report',
      [
        {
          name: 'api',
          uncommitted: '',
          sinceBranch: '',
          published: true,
          pr: {
            number: 216,
            url: 'https://github.com/example/api/pull/216',
            author: 'ivana', // a colleague's PR you're working on: the PR tab says whose
            state: 'OPEN',
            isDraft: false,
            mergeStateStatus: 'BLOCKED',
            checks: 'pass',
            headSha: 'taxr3p0rt01',
            reviewDecision: 'REVIEW_REQUIRED',
          },
        },
      ],
      { state: 'idle', seen: true, summary: 'Tax report endpoint ready; built on the tax rates branch.', minutesAgo: 60 * 3 },
      claudeScreen('Add a tax report on top of the new rates', [
        '● Write(src/tax/report.ts)',
        '',
        '● Tax report endpoint ready; built on the tax rates branch.',
      ]),
      60 * 3,
    ).baseBranch = 'feat/tax-rates';

    this.tasks = [
      { id: this.nextTaskId++, text: 'Rate-limit the public invoices API', done: false, createdAt: this.iso(300) },
      { id: this.nextTaskId++, text: 'Remove the old checkout feature flag', done: false, createdAt: this.iso(900) },
      { id: this.nextTaskId++, text: 'Write release notes for 3.4', done: true, createdAt: this.iso(2000), doneAt: this.iso(200) },
    ];

    // The day moves on while you look: agents finish and ask for things.
    this.script = [
      {
        at: 20_000,
        run: (s) =>
          s.setState('demo-web-feat-search-filters', 'needs_input', PERMISSION_EDIT, {
            tool: 'Edit',
            detail: 'src/search/BrandFilter.tsx',
          }),
      },
      { at: 45_000, run: (s) => s.finishTurn('demo-shop-feat-checkout-v2') },
    ];
  }

  // -- state changes --------------------------------------------------------

  private setState(id: string, state: AgentState, summary?: string, request?: PermissionRequest): void {
    const s = this.sessions.get(id);
    if (!s || s.archivedAt) return;
    const ts = new Date(this.now()).toISOString();
    const seen = state === 'working' ? true : false;
    const prev = s.attention?.state;
    s.attention = {
      state,
      seen,
      since: s.attention?.state === state ? s.attention.since : ts,
      summary: summary ?? s.attention?.summary,
      updatedAt: ts,
      stale: false,
      ...(state === 'needs_input' && request ? { request } : {}),
    };
    if (state === 'needs_input' && summary) {
      s.transcript.push(
        '',
        `  ${summary.replace('Claude needs your permission to use ', '')} — do you want to proceed?`,
        '  ❯ 1. Yes',
        '    2. No, tell Claude what to do differently',
      );
    }
    // Same discipline as the real server: notify only if nobody is looking.
    const kind = state === 'needs_input' && prev !== 'needs_input' ? 'needs_input' : state === 'idle' && prev === 'working' ? 'idle' : null;
    if (kind && this.presence.route(id) !== 'none') {
      const event: NotifyEvent = {
        sessionId: id,
        kind,
        title: `${kind === 'needs_input' ? 'Needs your input' : 'Finished'} — ${s.target} · ${s.branch}`,
        body: s.attention.summary,
      };
      this.emit('notify', event);
    }
    this.changed();
  }

  private finishTurn(id: string): void {
    const s = this.sessions.get(id);
    if (!s) return;
    const msg = FINISH_MESSAGES[s.branch] ?? 'Done.';
    s.transcript.push('', `● ${msg}`);
    this.emitTerminal(id, `\r\n\r\n● ${msg}\r\n`);
    this.setState(id, 'idle', msg);
  }

  /** Allow / Deny from the inbox. Same refusals as the real route: an
   *  error message when there's nothing (or something else) to answer. */
  answer(id: string, answer: 'allow' | 'deny', request: PermissionRequest | undefined): string | null {
    const s = this.sessions.get(id);
    const req = s?.attention?.state === 'needs_input' ? s.attention.request : undefined;
    if (!s || !req) return 'Nothing to answer — it has moved on.';
    if (request?.tool !== req.tool || request?.detail !== req.detail)
      return 'The request changed since you saw it. Look again before answering.';
    if (answer === 'deny') {
      s.transcript.push('  ⎿  User rejected the request');
      this.emitTerminal(id, '\r\n  ⎿  User rejected the request\r\n> ');
      this.setState(id, 'idle', `Denied ${req.tool}: ${req.detail} — tell Claude what to do instead`);
      this.markSeen(id);
      return null;
    }
    s.transcript.push(`● Allowed ${req.tool}(${req.detail})`);
    this.setState(id, 'working', `Allowed ${req.tool}: ${req.detail}`);
    this.emitTerminal(id, `\r\n● ${req.tool}(${req.detail})\r\n✻ Working…\r\n`);
    this.after(8_000, () => this.finishTurn(id));
    return null;
  }

  /** The user typed a line into a session's terminal. */
  input(id: string, line: string): void {
    const login = accountOfLoginId(id);
    if (login !== null) {
      const r = this.accounts.loginInput(login, line);
      this.emitTerminal(id, r.output);
      if (r.changed) this.emit('accounts-changed');
      return;
    }
    if (id === 'assistant') {
      const text = line.trim();
      if (!text) return;
      const reply = [
        '',
        `● (demo) You're on ${this.assistantView}. In the real dashboard I'd run`,
        '  `dirigent sessions --json` and answer here; anything that changes things',
        '  asks you first.',
        '',
      ];
      this.assistantLines.push(`> ${text}`, ...reply);
      this.emitTerminal(id, `\r\n${reply.join('\r\n')}\r\n> `);
      return;
    }
    const s = this.sessions.get(id);
    if (!s) return;
    const text = line.trim();
    s.transcript.push(`> ${text}`);
    const answered = s.attention?.state === 'needs_input';
    this.setState(
      id,
      'working',
      answered ? s.attention?.summary?.replace('Claude needs your permission to use', 'Continuing after') : text || 'Working',
    );
    const reply = answered ? '● Thanks — continuing.' : '● On it.';
    s.transcript.push(reply);
    this.emitTerminal(id, `\r\n${reply}\r\n✻ Working…\r\n`);
    this.after(8_000, () => this.finishTurn(id));
  }

  private terminalListeners = new Map<string, Set<(data: string) => void>>();

  onTerminal(id: string, cb: (data: string) => void): () => void {
    const set = this.terminalListeners.get(id) ?? new Set();
    set.add(cb);
    this.terminalListeners.set(id, set);
    return () => set.delete(cb);
  }

  private emitTerminal(id: string, data: string): void {
    for (const cb of this.terminalListeners.get(id) ?? []) cb(data);
  }

  /** The Ctrl+K assistant's simulated terminal (the real one is a Claude
   *  session in the PTY host; see core/assistant.ts). */
  private assistantLines = [
    '╭──────────────────────────────────────────────╮',
    '│ ✻ Claude Code  ·  dashboard assistant (demo) │',
    '╰──────────────────────────────────────────────╯',
    '',
    '  Ask about your sessions: what needs you, what each did today,',
    '  what can be cleaned up, which ones touch the same files.',
    '',
  ];
  private assistantView = 'the dashboard';

  /** What the dashboard says it shows (POST /api/assistant/context). */
  setAssistantView(text: string): void {
    this.assistantView = text;
  }

  /** Its Claude's newest message: the demo has only the summary line. */
  lastReply(id: string): string | null {
    return this.sessions.get(id)?.attention?.summary ?? null;
  }

  screen(id: string): string {
    const login = accountOfLoginId(id);
    if (login !== null) return this.accounts.loginScreen(login);
    if (id === 'assistant') return this.assistantLines.join('\r\n') + '\r\n> ';
    return (this.sessions.get(id)?.transcript ?? []).join('\r\n') + '\r\n';
  }

  // -- reads (wire shapes) --------------------------------------------------

  list(): SessionWire[] {
    const all = [...this.sessions.values()];
    const wires = all.map((s) => this.wire(s));
    // Same rule as dirigent web: live sessions changing the same file of a repo.
    const overlaps = findOverlaps(
      all
        .filter((s) => !s.archivedAt)
        .map((s) => ({
          id: s.id,
          target: s.target,
          branch: s.branch,
          touched: s.repos.map((r) => ({
            repoKey: r.name,
            name: r.name,
            files: [...new Set([...parseGitDiff(r.sinceBranch), ...parseGitDiff(r.uncommitted)].map((f) => f.path))],
          })),
        })),
    );
    // Same rule as dirigent web: made from another live session's branch = stacked on it.
    const parents = stackParents(wires);
    const children = stackChildCounts(parents);
    for (const w of wires) {
      const p = parents.get(w.id);
      if (p) {
        w.stackedOn = { id: p.id, branch: p.branch };
        // The parent moved on since the fork: shown as dirigent web would.
        w.behind = { base: p.branch, commits: 2, conflicts: false, stacked: true };
      }
      if (children.get(w.id)) w.stackedChildren = children.get(w.id);
      // Its parent merged and was archived: "Move onto main".
      const merged = p
        ? null
        : mergedParent(w, wires, undefined, (x) => this.sessions.get(x.id)?.repos.some((r) => r.pr?.state === 'MERGED') ?? false);
      if (merged) w.stackParentMerged = { id: merged.id, branch: merged.branch };
    }
    for (const w of wires) {
      const o = overlaps.get(w.id);
      if (o) w.overlaps = o;
    }
    return wires;
  }

  wire(s: DemoSession): SessionWire {
    const comments = s.comments.snapshot();
    const stat = this.diffStat(s);
    return {
      agent: DEMO_AGENT,
      ...(s.account && s.account !== 'default' ? { account: s.account } : {}),
      id: s.id,
      target: s.target,
      branch: s.branch,
      isGroup: s.isGroup,
      paths: s.repos.map((r) => `~/worktrees/${s.target}/${s.branch.replace(/\//g, '-')}${s.isGroup ? '/' + r.name : ''}`),
      repos: s.isGroup ? s.repos.map((r) => r.name) : [s.target],
      folder: s.isGroup,
      createdAt: s.createdAt,
      lastAccessedAt: s.lastAccessedAt,
      draftCount: comments.filter((c) => c.status === 'draft').length,
      commentCount: comments.filter((c) => !c.parentId && !c.resolved).length,
      claudeCount: comments.filter((c) => c.author === 'claude').length,
      ptyStatus: s.attention?.state === 'working' || s.attention?.state === 'needs_input' ? 'running' : 'idle',
      lastActivity: s.attention ? Date.parse(s.attention.updatedAt) : null,
      activityState: s.attention?.state === 'working' ? 'active' : s.attention ? 'open' : 'stale',
      pendingForClaudeCount: 0,
      attention: s.attention,
      // One quiet session shows Asleep: its Claude stopped to free memory (idle sleep).
      ...(s.branch === 'feat/invoice-pdf' && !s.archivedAt && s.attention?.state === 'idle' && s.attention.seen
        ? { asleep: true as const }
        : {}),
      diffStat: stat.files ? stat : null,
      archivedAt: s.archivedAt,
      ...(s.archivedAt && s.archivedBy
        ? {
            archive: {
              by: s.archivedBy,
              worktreeRemoved: !!s.worktreeRemoved,
              // As a real archive says it: a demo session's changes aren't in its main branch.
              keptBecause: s.worktreeRemoved ? null : 'commits not in the main branch',
              promptCount: 0,
              prompts: [],
              lastSummary: null,
            },
          }
        : {}),
      port: s.port,
      ...(s.baseBranch ? { baseBranch: s.baseBranch } : {}),
      context: DEMO_CONTEXT[s.branch]
        ? { used: Math.round(DEMO_CONTEXT[s.branch] * 200_000), window: 200_000, model: 'claude-sonnet-5' }
        : null,
      ...(this.reviewThreads(s) > 0 ? { openReviewThreads: this.reviewThreads(s) } : {}),
      ...this.stage(s),
      ...this.branchesOf(s),
    };
  }

  /** The branch a repo has checked out (the session's own unless it moved on). */
  private checkedOutOf(s: DemoSession, r: DemoRepo): string {
    return r.checkedOut ?? s.branch;
  }

  /**
   * Every branch it worked on, as dirigent web says it (session-branches.ts, branch-facts.ts): only when a repo was
   * on more than one; and the repos checked out on another branch than the session's (`onOtherBranch`).
   */
  private branchesOf(s: DemoSession): Pick<SessionWire, 'branches' | 'onOtherBranch'> {
    if (s.archivedAt || !s.repos.some((r) => r.others?.length)) return {};
    const repoName = (r: DemoRepo) => (s.isGroup ? r.name : s.target);
    const pr = (p: ShipPr | null) => (p ? { pr: { number: p.number, url: p.url, state: p.state, kind: stageOfPr(p) } } : {});
    const branches: SessionBranchWire[] = s.repos.flatMap((r) => [
      {
        repo: repoName(r),
        name: this.checkedOutOf(s, r),
        current: true,
        firstSeen: this.iso(60),
        lastSeen: this.iso(1),
        exists: true,
        pushed: r.published,
        commits: Math.max(1, this.commitList(s, r).length),
        unpushed: r.published ? 0 : Math.max(1, this.commitList(s, r).length),
        merged: r.pr?.state === 'MERGED',
        ...pr(r.pr),
      },
      ...(r.others ?? []).map((b) => ({
        repo: repoName(r),
        name: b.name,
        current: false,
        firstSeen: this.iso(b.lastSeenMinutesAgo + 60),
        lastSeen: this.iso(b.lastSeenMinutesAgo),
        ...(b.from ? { from: b.from } : {}),
        exists: true,
        pushed: b.published,
        commits: b.commits.length,
        unpushed: b.published ? 0 : b.commits.length,
        merged: b.pr?.state === 'MERGED',
        ...pr(b.pr),
      })),
    ]);
    const moved = s.repos.filter((r) => this.checkedOutOf(s, r) !== s.branch);
    return {
      branches: branches.sort((a, b) => Number(b.current) - Number(a.current) || Date.parse(b.lastSeen) - Date.parse(a.lastSeen)),
      ...(moved.length ? { onOtherBranch: moved.map((r) => ({ repo: repoName(r), branch: this.checkedOutOf(s, r) })) } : {}),
    };
  }

  /** A repo's other branches' PRs, newest first (the PR watch's `otherPrs`). */
  private otherPrs(r: DemoRepo): Array<{ branch: string; pr: ShipPr }> {
    return (r.others ?? [])
      .filter((b): b is DemoBranch & { pr: ShipPr } => !!b.pr)
      .map((b) => ({ branch: b.name, pr: b.pr }))
      .sort((a, b) => b.pr.number - a.pr.number);
  }

  /** Where its PR stands, as the PR watch would say (pr-stage.ts), seen once you looked at it there. */
  private stage(s: DemoSession): { prStage?: PrStageWire } {
    if (s.archivedAt) return {};
    // The newest open PR across the branches it worked on (stageRepos), as dirigent web reads it.
    const stage = prStageOf(
      stageRepos(s.repos.map((r) => ({ name: s.isGroup ? r.name : s.target, pr: r.pr, otherPrs: this.otherPrs(r) }))),
    );
    if (!stage) return {};
    return { prStage: STAGE_WANTS_YOU.has(stage.kind) && this.stageSeen.has(`${s.id}:${stage.key}`) ? { ...stage, seen: true } : stage };
  }

  /** Unresolved review threads on its open PRs, as the PR watch counts them. */
  private reviewThreads(s: DemoSession): number {
    return s.archivedAt ? 0 : s.repos.reduce((n, r) => n + (r.pr?.state === 'OPEN' ? (r.openThreads ?? 0) : 0), 0);
  }

  private diffStat(s: DemoSession): { added: number; deleted: number; files: number } {
    let added = 0;
    let deleted = 0;
    let files = 0;
    for (const r of s.repos) {
      for (const f of parseGitDiff(r.uncommitted)) {
        files++;
        added += f.added;
        deleted += f.deleted;
      }
    }
    return { added, deleted, files };
  }

  diff(
    id: string,
    base: 'uncommitted' | 'branch',
  ): {
    sessionId: string;
    base: string;
    resolvedBase: string;
    repos: Array<{ name: string; root: string; files: ParsedFile[]; resolvedBase: string }>;
  } | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const resolvedBase = base === 'uncommitted' ? 'HEAD' : 'origin/main';
    return {
      sessionId: id,
      base,
      resolvedBase,
      repos: s.repos.map((r) => ({
        name: r.name,
        root: `~/worktrees/${s.target}/${r.name}`,
        files: parseGitDiff(base === 'uncommitted' ? r.uncommitted : r.sinceBranch),
        resolvedBase,
      })),
    };
  }

  /**
   * Simulated per-turn checkpoints: a baseline plus one step per
   * instruction. Turn 1 wrote all but each repo's last uncommitted file;
   * turn 2 wrote that last file. Sessions with nothing uncommitted have
   * only the baseline (so "Last turn" is disabled there).
   */
  checkpoints(id: string): Array<{
    id: number;
    ts: string;
    label?: string;
    repos: Record<string, string | null>;
    branches?: Record<string, string | null>;
  }> | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const repos = Object.fromEntries(s.repos.map((r) => [r.name, null]));
    const base = Date.parse(s.lastAccessedAt);
    const at = (minsAgo: number) => new Date(base - minsAgo * 60_000).toISOString();
    const entries: Array<{ id: number; ts: string; label?: string; repos: Record<string, string | null> }> = [
      { id: 0, ts: at(40), label: 'Initial', repos },
    ];
    if (s.repos.some((r) => r.uncommitted)) {
      entries.push({ id: 1, ts: at(25), label: 'Implemented the change', repos });
      entries.push({ id: 2, ts: at(5), label: 'Addressed review feedback', repos });
    }
    // Each turn's checked-out branches: a session that moved on to another branch did so in its last turn
    // (the picker marks it "branch switched").
    const branchesAt = (moved: boolean) => Object.fromEntries(s.repos.map((r) => [r.name, moved ? this.checkedOutOf(s, r) : s.branch]));
    return entries.map((e, i) => ({ ...e, branches: branchesAt(i === entries.length - 1 && i > 0) }));
  }

  /**
   * The branch's commits since its base, oldest first: one per file the
   * branch diff has that isn't uncommitted (at most three), before the first
   * turn. The Diff tab lists them with the turns (`commits` on the wire).
   */
  private commitList(s: DemoSession, r: DemoRepo): Array<SessionCommit & { files: ParsedFile[] }> {
    const uncommitted = new Set(parseGitDiff(r.uncommitted).map((f) => f.path));
    const committed = parseGitDiff(r.sinceBranch).filter((f) => !uncommitted.has(f.path));
    const base = Date.parse(s.lastAccessedAt);
    return committed.slice(0, 3).map((f, i, all) => ({
      repo: r.name,
      sha: demoSha(`${s.id}:${r.name}:${f.path}`),
      subject: `${f.status === 'added' ? 'Add' : 'Update'} ${f.path.split('/').pop()}`,
      at: new Date(base - (90 - (i * 40) / Math.max(1, all.length)) * 60_000).toISOString(),
      files: [f],
    }));
  }

  commits(id: string): SessionCommit[] | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    return [
      ...s.repos.flatMap((r) => this.commitList(s, r).map(({ files: _files, ...c }) => c)).reverse(),
      // The other branches' own commits, each marked with its branch (session-history.ts).
      ...s.repos.flatMap((r) => this.otherCommits(s, r).map(({ files: _files, ...c }) => c)),
    ];
  }

  /** The other branches' commits of a repo, newest first, with their files. */
  private otherCommits(s: DemoSession, r: DemoRepo): Array<SessionCommit & { files: ParsedFile[] }> {
    return (r.others ?? []).flatMap((b) =>
      b.commits.map((c) => ({
        repo: r.name,
        sha: demoSha(`${s.id}:${r.name}:${b.name}:${c.subject}`),
        subject: c.subject,
        at: this.iso(c.minutesAgo),
        branch: b.name,
        files: parseGitDiff(c.diff),
      })),
    );
  }

  /** A range between two points (diff-points.ts), as the real server answers it: a commit's range is its repo's alone. */
  pointDiff(id: string, from: DiffPoint, to: DiffPoint): ReturnType<DemoScenario['rangeDiff']> {
    const s = this.sessions.get(id);
    if (!s) return null;
    const cpOf = (p: DiffPoint, fallback: number) =>
      p.kind === 'checkpoint' ? p.id : p.kind === 'working' ? Number.MAX_SAFE_INTEGER : fallback;
    const repoName =
      from.kind === 'commit' || from.kind === 'parent' ? from.repo : to.kind === 'commit' || to.kind === 'parent' ? to.repo : null;
    if (!repoName) return this.rangeDiff(id, cpOf(from, 0), cpOf(to, 0));
    const r = s.repos.find((x) => x.name === repoName);
    if (!r) return null;
    // A commit of another branch it worked on: that commit alone.
    const sha = from.kind === 'commit' || from.kind === 'parent' ? from.sha : to.kind === 'commit' || to.kind === 'parent' ? to.sha : '';
    const other = this.otherCommits(s, r).find((c) => c.sha === sha);
    if (other)
      return {
        sessionId: id,
        base: 'range',
        resolvedBase: 'range',
        repos: [{ name: r.name, root: `~/worktrees/${s.target}/${r.name}`, files: other.files, resolvedBase: 'range' }],
      };
    const list = this.commitList(s, r);
    const at = (p: DiffPoint) => list.findIndex((c) => (p.kind === 'commit' || p.kind === 'parent') && c.sha === p.sha);
    const start = from.kind === 'parent' ? at(from) : from.kind === 'commit' ? at(from) + 1 : list.length;
    const end = to.kind === 'commit' ? at(to) + 1 : list.length;
    const files = list.slice(Math.max(0, start), Math.max(0, end)).flatMap((c) => c.files);
    // Ending at a turn or the working tree: the turns' changes too.
    if (to.kind !== 'commit' && to.kind !== 'parent') {
      const turns = this.rangeDiff(id, from.kind === 'checkpoint' ? from.id : 0, cpOf(to, 0));
      files.push(...(turns?.repos.find((x) => x.name === repoName)?.files ?? []));
    }
    const resolvedBase = 'range';
    return {
      sessionId: id,
      base: 'range',
      resolvedBase,
      repos: [{ name: r.name, root: `~/worktrees/${s.target}/${r.name}`, files, resolvedBase }],
    };
  }

  /** The files a checkpoint range changed — see checkpoints(). */
  rangeDiff(
    id: string,
    from: number,
    to: number,
  ): {
    sessionId: string;
    base: string;
    resolvedBase: string;
    repos: Array<{ name: string; root: string; files: ParsedFile[]; resolvedBase: string }>;
  } | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const lo = Math.max(0, Math.min(from, to));
    const hi = Math.min(2, Math.max(from, to));
    return {
      sessionId: id,
      base: 'range',
      resolvedBase: `checkpoint ${lo}`,
      repos: s.repos.map((r) => {
        const files = parseGitDiff(r.uncommitted);
        const inTurn = (i: number) => (i === files.length - 1 ? 2 : 1);
        return {
          name: r.name,
          root: `~/worktrees/${s.target}/${r.name}`,
          files: files.filter((_, i) => inTurn(i) > lo && inTurn(i) <= hi),
          resolvedBase: `checkpoint ${lo}`,
        };
      }),
    };
  }

  /**
   * Simulated revert: drop the file (or the hunks overlapping new-side
   * lines [start, end]) from the uncommitted diff — and from the branch
   * diff too while it's the same uncommitted work — then leave Claude the
   * same note the real server does.
   */
  revert(
    id: string,
    req: { repo: string; path: string; lines?: { start: number; end: number } },
  ): { ok: true; description: string } | { ok: false; status: 404 | 409; error: string } {
    const s = this.sessions.get(id);
    const r = s?.repos.find((x) => x.name === req.repo);
    if (!s || !r) return { ok: false, status: 404, error: 'unknown session or repo' };
    const block = fileBlocks(r.uncommitted).find((b) => blockPath(b) === req.path);
    if (!block) return { ok: false, status: 409, error: 'that file has no uncommitted change any more — reload the diff' };
    let next = '';
    if (req.lines) {
      const { start, end } = req.lines;
      const at = block.search(/^@@ /m);
      const hunks = block.slice(at).split(/(?=^@@ )/m);
      const keep = hunks.filter((h) => {
        const m = h.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
        if (!m) return true;
        const from = Number(m[1]);
        const to = from + Math.max(m[2] === undefined ? 1 : Number(m[2]), 1) - 1;
        return !(from <= end && to >= start);
      });
      if (keep.length === hunks.length) return { ok: false, status: 409, error: 'that change is no longer in the file — reload the diff' };
      next = keep.length ? block.slice(0, at) + keep.join('') : '';
    }
    if (r.sinceBranch.includes(block)) r.sinceBranch = r.sinceBranch.replace(block, next);
    r.uncommitted = r.uncommitted.replace(block, next);
    const where = s.isGroup ? `${r.name}/${req.path}` : req.path;
    const what = req.lines ? `lines ${req.lines.start}–${req.lines.end} of \`${where}\`` : `\`${where}\``;
    s.comments.post({
      side: 'general',
      status: 'published',
      body: `I reverted your uncommitted change to ${what} (back to HEAD). Leave it that way — don't reintroduce it unless I ask.`,
    });
    this.emit('comments-changed', { sessionId: id });
    this.emit('diff-changed', { sessionId: id });
    this.changed();
    return { ok: true, description: `reverted ${req.path}` };
  }

  comments(id: string): CommentStore | null {
    return this.sessions.get(id)?.comments ?? null;
  }

  /**
   * Add a repo to a session folder (simulated, as add-repo.ts refuses and
   * does it): checked out on the session's branch, made from the base (main),
   * its Claude told by a published note.
   */
  addRepo(
    id: string,
    alias: string,
    base?: string,
  ): { ok: true; wire: AddRepoWire } | { ok: false; status: 400 | 404 | 409; error: string } {
    const s = this.sessions.get(id);
    // The real rules (add-repo-rules.ts, pure), over the demo's session and repos.
    const paths = s ? this.wire(s).paths : [];
    const repos = Object.fromEntries(this.projects().singles.map((p) => [p.name, `/demo/repos/${p.name}`]));
    const shape = s
      ? {
          target: s.target,
          branch: s.branch,
          isGroup: s.isGroup,
          paths,
          repos: s.repos.map((r) => r.name),
          archivedAt: s.archivedAt ?? undefined,
        }
      : null;
    const refusal = addRepoRefusal(shape, alias, { repos, groups: {} }, () => false, base);
    if (refusal || !s) return { ok: false, status: refusal?.status ?? 404, error: refusal?.error ?? 'unknown session' };
    s.repos.push({ name: alias, uncommitted: '', sinceBranch: '', published: false, pr: null });
    const from = base || 'main';
    const path = this.wire(s).paths[s.repos.length - 1];
    s.comments.post({
      side: 'general',
      status: 'published',
      body: addedRepoNote({ alias, path, branch: s.branch, from, imported: true }),
    });
    this.emit('comments-changed', { sessionId: id });
    this.changed();
    return { ok: true, wire: { ok: true, path, branch: s.branch, created: true, from, imported: true, warnings: [] } };
  }

  // -- CI (the PR watch, simulated) ------------------------------------------

  /** The Today digest, through the same builder as dirigent web: the demo's
   *  prompts are the `> …` lines of its simulated terminals. */
  digest(sinceMs: number): DigestResponse {
    // The world is seeded up to a few hours back; "since midnight" asked
    // just after midnight would cut it off, and Today would show a demo
    // with nothing in it.
    sinceMs = Math.min(sinceMs, this.started - DEMO_HISTORY_MS);
    const inputs = [...this.sessions.values()].map((s) => ({
      sessionId: s.id,
      target: s.target,
      branch: s.branch,
      isGroup: s.isGroup,
      lastAccessedAt: s.lastAccessedAt,
      archivedAt: s.archivedAt,
      status: s.attention ? { state: s.attention.state, summary: s.attention.summary, updatedAt: s.attention.updatedAt } : null,
      transcripts: [
        s.transcript
          .filter((l) => l.startsWith('> ') && l.length > 2)
          .map((l, i) => ({
            role: 'you' as const,
            // The first prompt started the session; later ones came as you went.
            at: i === 0 ? s.createdAt : (s.attention?.since ?? s.lastAccessedAt),
            text: l.slice(2),
          })),
      ],
      checkpoints: this.checkpoints(s.id) ?? [],
      diffStat: this.diffStat(s).files ? this.diffStat(s) : null,
      ci: this.ci(s.id),
    }));
    return {
      since: new Date(sinceMs).toISOString(),
      generatedAt: new Date(this.now()).toISOString(),
      sessions: buildDigest(inputs, sinceMs),
    };
  }

  ci(id: string): SessionCi | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    return {
      checkedAt: new Date(this.now()).toISOString(),
      viewer: 'you',
      repos: s.repos.map((r) => ({
        name: r.name,
        pr: r.pr ? { author: 'you', ...r.pr } : r.pr,
        branch: this.checkedOutOf(s, r),
        ...(this.otherPrs(r).length ? { otherPrs: this.otherPrs(r).map((o) => ({ ...o, pr: { author: 'you', ...o.pr } })) } : {}),
        done: r.pr?.state === 'MERGED',
        ...(r.pr?.state === 'OPEN' && r.openThreads ? { openThreads: r.openThreads } : {}),
      })),
    };
  }

  /** "Ask Claude to fix CI": the note goes in, Claude answers, pushes, and
   *  the checks re-run green. */
  fixCi(id: string, url?: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    const failing = s.repos
      .filter((r) => r.pr?.state === 'OPEN' && r.pr.checks === 'fail' && (!url || r.pr.url === url))
      .map((r) => ({ repo: r.name, number: r.pr!.number, checks: (r.pr!.failing ?? []).map((f) => f.name) }));
    if (!failing.length) return false;
    const note = s.comments.post({ side: 'general', status: 'published', body: ciFixMessage(failing, s.isGroup) });
    this.emit('comments-changed', { sessionId: id });
    this.setState(id, 'working', 'Fix the failing CI checks');
    this.after(3_000, () => {
      s.comments.post({
        body: 'The node 22 run failed on a removed `Buffer.slice` overload — switched to `subarray`, fixed the type error, pushed.',
        parentId: note.id,
        author: 'claude',
        status: 'published',
      });
      for (const r of s.repos) {
        if (r.pr?.checks === 'fail')
          r.pr = { ...r.pr, checks: 'pending', mergeStateStatus: 'BLOCKED', headSha: 'f1x' + r.pr.headSha.slice(3), failing: undefined };
      }
      this.emit('comments-changed', { sessionId: id });
      this.emit('ci-changed', { sessionId: id });
      this.setState(id, 'idle', 'Fixed the CI failures and pushed.');
    });
    this.after(7_000, () => {
      for (const r of s.repos) if (r.pr?.checks === 'pending') r.pr = { ...r.pr, checks: 'pass', mergeStateStatus: 'CLEAN' };
      this.emit('ci-changed', { sessionId: id });
      this.changed();
    });
    return true;
  }

  // -- dev server (simulated: a start comes up a moment later) --------------

  devState(id: string): DevServerState | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    return {
      port: s.port,
      listening: s.dev === 'running',
      url: `http://localhost:${s.port}/`,
      command: 'npm run dev',
      repo: s.repos[s.repos.length - 1].name,
      running: s.dev === 'stopped' ? null : { pid: 40_000 + s.port, startedAt: new Date(this.now()).toISOString() },
    };
  }

  devStart(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s || s.dev !== 'stopped') return false;
    s.dev = 'starting';
    this.after(1_500, () => {
      if (s.dev !== 'starting') return;
      s.dev = 'running';
      this.emit('dev-changed', { sessionId: id });
    });
    this.emit('dev-changed', { sessionId: id });
    return true;
  }

  devStop(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s || s.dev === 'stopped') return false;
    s.dev = 'stopped';
    this.emit('dev-changed', { sessionId: id });
    return true;
  }

  /** A user comment gets a simulated reply from Claude a few seconds later. */
  replyLater(id: string, commentId: string): void {
    this.after(4_000, () => {
      const store = this.comments(id);
      if (!store) return;
      store.post({
        body: 'Good catch — updated it and added a test for that case.',
        parentId: commentId,
        author: 'claude',
        status: 'published',
      });
      this.emit('comments-changed', { sessionId: id });
      this.changed();
    });
  }

  markSeen(id: string, stageKey?: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    if (stageKey && !this.stageSeen.has(`${id}:${stageKey}`)) {
      this.stageSeen.add(`${id}:${stageKey}`);
      this.changed();
    }
    if (s.attention && !s.attention.seen) {
      s.attention = { ...s.attention, seen: true };
      this.changed();
    }
    return true;
  }

  setArchived(id: string, archived: boolean): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    s.archivedAt = archived ? new Date(this.now()).toISOString() : null;
    s.archivedBy = archived ? 'you' : undefined;
    this.changed();
    return true;
  }

  /** Move a session to another account (demo-accounts.ts): just recorded. */
  switchAccount(id: string, to: string): ReturnType<typeof demoSwitch> | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const r = demoSwitch({ account: s.account, archived: !!s.archivedAt }, to, this.accounts.list());
    if (r.ok) {
      s.account = to === 'default' ? undefined : to;
      this.changed();
    }
    return r;
  }

  /** Every session as the accounts see it (who is on which). */
  accountUsers(): DemoAccountUser[] {
    return [...this.sessions.values()].map((s) => ({ account: s.account, archived: !!s.archivedAt, label: `${s.target} · ${s.branch}` }));
  }

  /** An account change happened (the Accounts page): its listeners refresh. */
  accountsChanged(): void {
    this.emit('accounts-changed');
  }

  remove(id: string): boolean {
    const ok = this.sessions.delete(id);
    if (ok) this.changed();
    return ok;
  }

  // -- cleanup (simulated: an instant scan over the demo's own sessions) ----

  private cleanupState: CleanupState = { phase: 'idle', done: 0, total: 0, candidates: [], results: [] };

  cleanup(): CleanupState {
    return this.cleanupState;
  }

  /** Sessions quiet for a day or more: merged if a PR merged or it never
   *  changed anything, else work of its own (archived after a week). */
  cleanupScan(): CleanupState {
    const now = this.now();
    const candidates: CleanupCandidate[] = [];
    for (const s of this.sessions.values()) {
      if (s.worktreeRemoved) continue;
      const lastActiveMs = Math.max(Date.parse(s.lastAccessedAt), s.attention ? Date.parse(s.attention.updatedAt) : 0);
      const repos = s.repos.map((r) => {
        const own = parseGitDiff(r.sinceBranch).length > 0 && r.pr?.state !== 'MERGED';
        return {
          name: r.name,
          path: `~/worktrees/${s.target}/${s.branch.replace(/\//g, '-')}`,
          exists: true,
          readable: true,
          dirty: r.uncommitted && r.uncommitted !== r.sinceBranch ? parseGitDiff(r.uncommitted).length : 0,
          ahead: own ? 1 : 0,
          merged: own ? null : ('contained' as const),
          base: 'origin/HEAD',
          baseCheckout: false,
        };
      });
      const v = cleanupVerdict({ repos, lastActiveMs, archived: !!s.archivedAt }, now);
      if (v.verdict === 'keep') continue;
      candidates.push({
        sessionId: s.id,
        target: s.target,
        branch: s.branch,
        isGroup: s.isGroup,
        lastActive: new Date(lastActiveMs).toISOString(),
        archivedAt: s.archivedAt,
        ...v,
        repos,
      });
    }
    this.cleanupState = {
      phase: 'idle',
      done: this.sessions.size,
      total: this.sessions.size,
      candidates,
      results: [],
      finishedAt: new Date(now).toISOString(),
    };
    return this.cleanupState;
  }

  cleanupApply(items: Array<{ sessionId: string; action: CleanupAction }>): CleanupState {
    const results: CleanupState['results'] = [];
    for (const it of items) {
      const c = this.cleanupState.candidates.find((x) => x.sessionId === it.sessionId);
      const s = this.sessions.get(it.sessionId);
      if (!c || !s || (it.action === 'delete' && c.verdict !== 'merged')) {
        results.push({ ...it, ok: false, message: c ? `Not removed: ${c.reason}.` : 'The session is gone already.' });
        continue;
      }
      if (it.action === 'archive') {
        s.archivedAt = new Date(this.now()).toISOString();
        s.archivedBy = 'cleanup';
      } else this.sessions.delete(it.sessionId);
      results.push({
        ...it,
        ok: true,
        message: it.action === 'delete' ? 'Worktree removed' : it.action === 'archive' ? 'Archived' : 'Forgotten',
      });
    }
    const ok = new Set(results.filter((r) => r.ok).map((r) => r.sessionId));
    this.cleanupState = { ...this.cleanupState, results, candidates: this.cleanupState.candidates.filter((c) => !ok.has(c.sessionId)) };
    this.changed();
    return this.cleanupState;
  }

  /** Move onto main (simulated): it is based on main now, so no longer stacked. */
  retarget(id: string): boolean {
    const s = this.sessions.get(id);
    if (!s) return false;
    s.baseBranch = 'main';
    this.changed();
    return true;
  }

  create(target: string, branch: string, prompt?: string, baseBranch?: string, account?: string): SessionWire {
    const project = this.projects();
    const group = project.groups.find((g) => g.name === target);
    const first = prompt?.split('\n')[0];
    const s = this.add(
      target,
      branch,
      (group?.members ?? [target]).map((name) => ({ name })),
      { state: 'working', seen: true, summary: first ?? 'Getting started', minutesAgo: 0 },
      claudeScreen(first ?? '', ['✻ Reading the codebase…']),
      0,
    );
    if (baseBranch) s.baseBranch = baseBranch;
    if (account && account !== 'default') s.account = account;
    this.changed();
    return this.wire(s);
  }

  // -- ship -----------------------------------------------------------------

  private repoState(s: DemoSession, r: DemoRepo): RepoShipState {
    const commits = r.sinceBranch ? 1 : 0;
    const dirtyFiles = r.uncommitted && r.uncommitted !== r.sinceBranch ? parseGitDiff(r.uncommitted).length : 0;
    const done = r.pr?.state === 'MERGED' || (!r.pr && commits === 0);
    const blockers: string[] = [];
    if (!done) {
      if (dirtyFiles) blockers.push(`${dirtyFiles} uncommitted file${dirtyFiles === 1 ? '' : 's'} — commit or stash first`);
      if (!r.published) blockers.push('branch not pushed yet');
      if (!r.pr) blockers.push('no pull request');
      else {
        if (r.pr.isDraft) blockers.push('pull request is a draft');
        if (r.pr.checks === 'pending') blockers.push('checks still running');
        if (r.pr.checks === 'fail') blockers.push('checks failing');
      }
    }
    return {
      name: s.isGroup ? r.name : s.target,
      path: `~/worktrees/${s.target}/${r.name}`,
      branch: this.checkedOutOf(s, r),
      localSha: r.pr?.headSha ?? 'a1b2c3d4e5f6',
      dirtyFiles,
      hasUpstream: r.published,
      tracksRemote: r.published,
      ahead: r.published ? 0 : null,
      behind: r.published ? 0 : null,
      pr: r.pr,
      done,
      doneReason: done ? (r.pr ? 'merged' : 'untouched') : undefined,
      mergeBlockers: blockers,
      commitsVsBase: commits,
      ...(r.others?.length
        ? {
            otherBranches: r.others.map((b) => ({
              name: b.name,
              exists: true,
              pushed: b.published,
              commits: b.commits.length,
              unpushed: b.published ? 0 : b.commits.length,
              merged: b.pr?.state === 'MERGED',
              pr: b.pr,
            })),
          }
        : {}),
    };
  }

  preflight(id: string): ShipPreflight | null {
    const s = this.sessions.get(id);
    return s ? { repos: s.repos.map((r) => this.repoState(s, r)) } : null;
  }

  ship(id: string, action: 'push' | 'create-pr', draft = false): ShipResult[] | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const out = s.repos.map((r): ShipResult => {
      const name = s.isGroup ? r.name : s.target;
      if (r.pr?.state === 'MERGED' || !r.sinceBranch) return { repo: name, ok: true, message: 'nothing to do' };
      if (action === 'push' || !r.published) r.published = true;
      if (action === 'push') return { repo: name, ok: true, message: 'pushed' };
      if (r.pr?.state === 'OPEN') return { repo: name, ok: true, message: `PR #${r.pr.number} already open`, url: r.pr.url };
      const number = this.nextPr++;
      r.pr = {
        number,
        url: `https://github.com/example/${name}/pull/${number}`,
        state: 'OPEN',
        isDraft: draft,
        mergeStateStatus: 'CLEAN',
        checks: 'pending' as ChecksState,
        headSha: (number.toString(16) + 'abcdef1234').slice(0, 12),
      };
      const pr = r.pr;
      this.after(6_000, () => {
        pr.checks = 'pass';
        this.changed();
      });
      return { repo: name, ok: true, message: draft ? 'draft PR opened' : 'PR opened', url: r.pr.url };
    });
    this.changed();
    return out;
  }

  merge(
    id: string,
    selection: MergeSelection[],
    method: MergeMethod,
  ): { results: ShipResult[]; archived: boolean; allDone: boolean } | null {
    const s = this.sessions.get(id);
    if (!s) return null;
    const states = new Map(s.repos.map((r) => [this.repoState(s, r).name, { r, st: this.repoState(s, r) }]));
    const problems = selection
      .map((sel) => {
        const e = states.get(sel.name);
        if (!e) return { repo: sel.name, ok: false, message: 'not a repository of this session' };
        if (e.st.done) return { repo: sel.name, ok: false, message: 'already merged' };
        if (!e.r.pr || e.r.pr.headSha !== sel.headSha)
          return { repo: sel.name, ok: false, message: 'the pull request changed since you looked — review it again before merging' };
        if (e.st.mergeBlockers.length) return { repo: sel.name, ok: false, message: `not merged: ${e.st.mergeBlockers.join('; ')}` };
        return null;
      })
      .filter((p): p is ShipResult => p !== null);
    if (problems.length || selection.length === 0) {
      return {
        results: problems.length ? problems : [{ repo: '-', ok: false, message: 'no repositories selected' }],
        archived: false,
        allDone: false,
      };
    }
    const results = selection.map((sel) => {
      const { r } = states.get(sel.name)!;
      r.pr = { ...r.pr!, state: 'MERGED' };
      return { repo: sel.name, ok: true, merged: true, message: `PR #${r.pr.number} merged (${method})`, url: r.pr.url };
    });
    // Not while another branch it worked on has work not pushed or a PR open (branch-work.ts), as dirigent web says.
    const allDone = s.repos.every((r) => this.repoState(s, r).done) && workElsewhere(this.preflight(id)!).length === 0;
    if (allDone) {
      s.archivedAt = new Date(this.now()).toISOString();
      s.archivedBy = 'shipped';
    }
    this.changed();
    return { results, archived: allDone, allDone };
  }

  // -- side panes -------------------------------------------------------------

  /** Is a branch new for a project? Its sessions are the demo's only branches. */
  branchCheck(target: string, branch: string): BranchCheck {
    const all = [...this.sessions.values()].filter((x) => x.target === target);
    const taken = (name: string) => all.some((x) => x.branch === name);
    const s = all.find((x) => x.branch === branch);
    const valid = /^[\w.-]+(\/[\w.-]+)*$/.test(branch) && !branch.startsWith('-') && !branch.endsWith('/');
    return {
      branch,
      valid,
      exists: !!s,
      session: s ? { id: s.id, archived: !!s.archivedAt } : null,
      free: valid ? firstFreeBranch(branch, taken) : null,
    };
  }

  projects(): {
    singles: Array<{ name: string; kind: 'single'; path: string }>;
    groups: Array<{ name: string; kind: 'group'; members: string[] }>;
  } {
    return this.repos.projects();
  }

  prs(): PullRequestInfo[] {
    const out: PullRequestInfo[] = [];
    for (const s of this.sessions.values()) {
      for (const r of s.repos) {
        if (r.pr?.state !== 'OPEN') continue;
        out.push({
          number: r.pr.number,
          title: FINISH_MESSAGES[s.branch]?.split(/[.;]/)[0] ?? s.branch,
          branch: s.branch,
          url: r.pr.url,
          isDraft: r.pr.isDraft,
          checksStatus: r.pr.checks === 'pass' ? 'SUCCESS' : r.pr.checks === 'fail' ? 'FAILURE' : 'PENDING',
          reviewDecision: 'REVIEW_REQUIRED',
          myReview: 'NONE',
          isMine: true,
          conflicting: false,
          reviewRequested: false,
          repoAlias: s.isGroup ? s.target : s.target,
        });
      }
    }
    out.push({
      number: 208,
      title: 'Cache product images at the edge',
      branch: 'perf/image-cache',
      url: 'https://github.com/example/web/pull/208',
      isDraft: false,
      checksStatus: 'SUCCESS',
      reviewDecision: 'APPROVED',
      myReview: 'APPROVED',
      isMine: false,
      author: 'ivana',
      conflicting: false,
      reviewRequested: false,
      repoAlias: 'web',
    });
    // A teammate's PR that asks for your review (Start: "Waiting for your review").
    out.push({
      number: 215,
      title: 'Show the tax on each invoice line',
      branch: 'feat/line-tax',
      url: 'https://github.com/example/api/pull/215',
      isDraft: false,
      checksStatus: 'SUCCESS',
      reviewDecision: 'REVIEW_REQUIRED',
      myReview: 'NONE',
      isMine: false,
      author: 'dana',
      conflicting: false,
      reviewRequested: true,
      repoAlias: 'api',
    });
    // A teammate's PR on the Azure DevOps repo (#65), asking your vote.
    out.push({
      number: 57,
      title: 'Retry declined card payments once',
      branch: 'feat/payment-retry',
      url: 'https://dev.azure.com/example/Shop/_git/payments/pullrequest/57',
      isDraft: false,
      checksStatus: 'NONE',
      reviewDecision: 'REVIEW_REQUIRED',
      myReview: 'NONE',
      isMine: false,
      author: 'tomislav@example.com',
      conflicting: false,
      reviewRequested: true,
      repoAlias: 'payments',
      host: 'azure',
    });
    // An outside contributor's, from a fork: Review only — its branch isn't on origin.
    out.push({
      number: 219,
      title: 'Fix a typo in the invoice footer',
      branch: 'patch-1',
      url: 'https://github.com/example/web/pull/219',
      isDraft: false,
      checksStatus: 'SUCCESS',
      reviewDecision: 'REVIEW_REQUIRED',
      myReview: 'NONE',
      isMine: false,
      author: 'outside-dev',
      fork: true,
      conflicting: false,
      reviewRequested: true,
      repoAlias: 'web',
    });
    return out;
  }

  jira(): JiraIssue[] {
    return [
      {
        key: 'SHOP-412',
        summary: 'Customers can save a card for next time',
        status: 'To Do',
        issuetype: 'Story',
        priority: 'High',
        url: 'https://example.atlassian.net/browse/SHOP-412',
      },
      {
        key: 'SHOP-398',
        summary: 'Invoice PDF shows the wrong VAT rate for EU customers',
        status: 'In Progress',
        issuetype: 'Bug',
        priority: 'Highest',
        url: 'https://example.atlassian.net/browse/SHOP-398',
      },
      {
        key: 'SHOP-377',
        summary: 'Search: remember the last used filters',
        status: 'To Do',
        issuetype: 'Story',
        priority: 'Medium',
        url: 'https://example.atlassian.net/browse/SHOP-377',
      },
    ];
  }

  taskList(): Task[] {
    return this.tasks;
  }

  addTask(text: string): Task[] {
    this.tasks = [...this.tasks, { id: this.nextTaskId++, text, done: false, createdAt: new Date(this.now()).toISOString() }];
    this.emit('tasks-changed');
    return this.tasks;
  }

  updateTask(id: number, patch: Partial<Pick<Task, 'text' | 'done'>>): Task[] {
    this.tasks = this.tasks.map((t) =>
      t.id === id
        ? { ...t, ...patch, doneAt: patch.done ? new Date(this.now()).toISOString() : patch.done === false ? undefined : t.doneAt }
        : t,
    );
    this.emit('tasks-changed');
    return this.tasks;
  }

  deleteTask(id: number): Task[] {
    this.tasks = this.tasks.filter((t) => t.id !== id);
    this.emit('tasks-changed');
    return this.tasks;
  }
}

/** A plausible Claude Code screen for the Terminal tab (plain text, no TUI). */
function claudeScreen(prompt: string, lines: string[]): string[] {
  return [
    '╭────────────────────────────────────────────╮',
    '│ ✻ Claude Code  ·  demo session (simulated)  │',
    '╰────────────────────────────────────────────╯',
    '',
    ...(prompt ? [`> ${prompt}`, ''] : []),
    ...lines,
  ];
}

/** A made-up commit name, stable for its input: 40 hex digits. */
function demoSha(seed: string): string {
  let h = 2166136261;
  let out = '';
  while (out.length < 40) {
    for (const ch of seed + out.length) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    out += h.toString(16).padStart(8, '0');
  }
  return out.slice(0, 40);
}
