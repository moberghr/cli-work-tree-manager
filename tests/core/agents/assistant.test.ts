import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workCommand } from '../../../src/core/platform/work-command.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import {
  ASSISTANT_ALLOW,
  CONTEXT_TTL_MS,
  assistantDir,
  describeView,
  prepareAssistantDir,
  assistantContextDay,
  assistantContextMonth,
  assistantContextReview,
  readAssistantContext,
  writeAssistantContext,
} from '../../../src/core/agents/assistant.js';
import { mountAssistantRoutes } from '../../../src/server/routes/assistant-routes.js';
import { upsertSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import type { SessionWire } from '../../../src/core/api-types.js';
import { claudeAgent } from '../../../src/core/agents/claude/adapter.js';
import { SESSION_ALLOW } from '../../../src/core/agents/claude/session-settings.js';
import { agentById, assistantAgent } from '../../../src/core/agents/index.js';
import { claudeAllowRule } from '../../../src/core/agents/claude/workspace.js';
import type { AllowRule } from '../../../src/core/agents/types.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'assistant-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Claude Code's Bash rule matching: `X:*` and `X *` are prefixes, anything else exact. */
const claudeAllows = (rules: readonly string[], command: string) =>
  rules.some((r) => {
    const m = r.match(/^Bash\((.*)\)$/);
    if (!m) return false;
    if (m[1].endsWith(':*')) return command.startsWith(m[1].slice(0, -2));
    return m[1].endsWith(' *') ? command.startsWith(m[1].slice(0, -1)) : command === m[1];
  });
/** Dirigent's own rules: exact, or a prefix. */
const allows = (rules: AllowRule[], command: string) =>
  rules.some((r) => (r.prefix ? command.startsWith(r.command) : command === r.command));

/** What Claude Code would run without asking, from the settings work wrote. */
const claudeSettingsAllow = (): string[] =>
  JSON.parse(fs.readFileSync(path.join(assistantDir(), '.claude', 'settings.json'), 'utf-8')).permissions.allow;

describe('the assistant folder', () => {
  it('Claude’s: a CLAUDE.md, the context hook, and the read-only commands in its rule syntax', () => {
    const dir = prepareAssistantDir(claudeAgent);
    expect(dir).toBe(path.join(home, '.dirigent', 'assistant'));
    expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf-8')).toContain('dirigent sessions --json');
    const settings = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf-8'));
    // Run by the work that wrote it, by its path — never whatever `work` PATH finds first.
    expect(settings.hooks).toEqual({
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: workCommand(['hook', 'assistant-context']), timeout: 5 }] }],
    });
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).not.toMatch(/^work /);
    expect(settings.permissions.allow).toEqual(ASSISTANT_ALLOW.map(claudeAllowRule));
    expect(settings.permissions.allow).toContain('Bash(work sessions:*)');
    expect(settings.permissions.allow).toContain('Bash(work cleanup --json)');
    // The name after the rename is allowed the same, and no more.
    expect(settings.permissions.allow).toContain('Bash(dirigent sessions:*)');
    expect(settings.permissions.allow).toContain('Bash(dirigent cleanup --json)');
    expect(settings.permissions.allow.some((r: string) => r.startsWith('Bash(dirigent cleanup:'))).toBe(false);
    expect(settings.permissions.defaultMode).toBeUndefined(); // never bypass
  });

  it('an agent without a workspace: its own instructions file only — nothing of Claude’s', () => {
    const dir = prepareAssistantDir(agentById('opencode'));
    expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf-8')).toContain('dirigent sessions --json');
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.claude'))).toBe(false);
  });

  it('switching its agent removes what work wrote for the last one — never the user’s own files', () => {
    const dir = prepareAssistantDir(claudeAgent);
    fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), '{"mine":true}');
    prepareAssistantDir(agentById('opencode'));
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false); // its instructions…
    expect(fs.existsSync(path.join(dir, '.claude', 'settings.json'))).toBe(false); // …and its allow rules and hook
    expect(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf-8')).toBe('{"mine":true}');
    prepareAssistantDir(claudeAgent); // and back
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.claude', 'settings.json'))).toBe(true);
  });

  it('a folder from before the list: Claude’s files are known; a list naming anything outside the folder is ignored', () => {
    const dir = assistantDir();
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), 'old');
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{}');
    prepareAssistantDir(agentById('opencode')); // no list yet: what work wrote then was Claude's
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.claude', 'settings.json'))).toBe(false);
    const outside = path.join(home, 'keep.txt');
    fs.writeFileSync(outside, 'keep');
    fs.writeFileSync(path.join(dir, '.work-written.json'), JSON.stringify(['../keep.txt', outside, 'AGENTS.md']));
    prepareAssistantDir(claudeAgent);
    expect(fs.readFileSync(outside, 'utf-8')).toBe('keep');
    expect(fs.existsSync(path.join(dir, 'AGENTS.md'))).toBe(false);
  });

  it('runs config `assistantAgent`, Claude Code by default — started as that agent, in a folder written for it', async () => {
    expect(assistantAgent(null)).toBe(claudeAgent);
    expect(assistantAgent({ assistantAgent: 'opencode' }).id).toBe('opencode');
    fs.mkdirSync(path.join(home, '.dirigent'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.dirigent', 'config.json'),
      JSON.stringify({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [], assistantAgent: 'opencode' }),
    );
    const { assistantSpec } = await import('../../../src/core/pty/pty-pool.js');
    const spec = assistantSpec();
    expect(spec.tool.cmd).toBe('opencode');
    expect(fs.existsSync(path.join(spec.cwd, 'AGENTS.md'))).toBe(true);
  });

  it('never pre-allows anything that changes things — in Dirigent’s rules, and in what Claude was given', () => {
    prepareAssistantDir(claudeAgent);
    for (const read of [
      'work sessions --json',
      'work digest --json --since today',
      'work cleanup --json',
      'work overlaps --json',
      'work search encryption keys --json',
      'work timesheet show 2026-10-08 --json',
      'work timesheet month 2026-10 --json',
    ]) {
      expect(allows(ASSISTANT_ALLOW, read), read).toBe(true);
      expect(claudeAllows(claudeSettingsAllow(), read), read).toBe(true);
    }
    for (const change of [
      'work cleanup --json --apply abc --action delete',
      'work cleanup --apply abc',
      'work cleanup --json --no-fetch --apply abc',
      'work remove api feat/x',
      'work tree api feat/x',
      'git push --force',
      'work pr post PRRT_abc --resolve', // writes on GitHub in your name: Claude Code must ask
      'work pr post --all',
      // A day's hours: changed only when asked; posting to Tempo is in your name.
      'work timesheet set 2026-10-08 APP-1=7.5',
      'work timesheet reset 2026-10-08',
      'work timesheet off 2026-10-08',
      'work timesheet post 2026-10-08',
      'work timesheet gather 2026-10', // reads Jira, Outlook, git: the user's say-so
      // Acting on another session: approving its tool call is yours to say, and a message or a start makes it act.
      'work answer --allow',
      'work answer api feat/x --allow',
      'work send -m "run it"',
      'work start api feat/x',
      'work stop',
      'work restart --outdated', // stops and starts other sessions' Claudes
      'work restart --all',
      // A session's setup script: running it or stopping it starts / stops processes; a repo's script is set by config repo.
      'work script --run',
      'work script api feat/x --run',
      'work script --stop',
      'work config repo api --set setupScript=./go.sh',
      'work config repo api --set archiveScript=./bye.sh',
    ]) {
      expect(allows(ASSISTANT_ALLOW, change), change).toBe(false);
      expect(claudeAllows(claudeSettingsAllow(), change), change).toBe(false);
    }
  });

  it('the session settings pre-allow none of the script commands either', () => {
    for (const cmd of ['work script --run', 'work script --stop', 'work config repo api --set setupScript=x']) {
      expect(claudeAllows(SESSION_ALLOW, cmd), cmd).toBe(false);
    }
  });

  it("rewriting it leaves the user's own settings.local.json alone", () => {
    const dir = prepareAssistantDir(claudeAgent);
    fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), '{"mine":true}');
    prepareAssistantDir(claudeAgent);
    expect(fs.readFileSync(path.join(dir, '.claude', 'settings.local.json'), 'utf-8')).toBe('{"mine":true}');
  });
});

describe('what it sees', () => {
  const wire = (over: Partial<SessionWire> = {}): SessionWire => ({
    id: 's1',
    target: 'api',
    branch: 'feat/x',
    isGroup: false,
    paths: ['/wt/api/feat-x'],
    createdAt: '',
    lastAccessedAt: new Date().toISOString(),
    draftCount: 0,
    commentCount: 0,
    claudeCount: 0,
    ptyStatus: 'idle',
    lastActivity: null,
    activityState: 'stale',
    pendingForClaudeCount: 0,
    attention: {
      state: 'needs_input',
      seen: false,
      since: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      stale: false,
      summary: 'Claude needs your permission to use Bash',
    },
    diffStat: { added: 3, deleted: 1, files: 2 },
    archivedAt: null,
    port: null,
    ...over,
  });

  it('puts the tab and the selected session into words', () => {
    const text = describeView({ tab: 'session', sub: 'diff', sessionId: 's1' }, wire());
    expect(text).toContain("dashboard's session tab (diff)");
    expect(text).toContain('api · feat/x (id s1) — Needs your input');
    expect(text).toContain('Claude needs your permission to use Bash');
    expect(text).toContain('+3 −1 in 2 files');
    expect(describeView({ tab: 'inbox' }, null)).toBe("The user is looking at the dashboard's inbox tab.");
  });

  it('the hook gets it while it is fresh, and nothing once stale', () => {
    expect(readAssistantContext()).toBeNull();
    writeAssistantContext('The user is looking at the cleanup tab.', 1_000_000);
    expect(readAssistantContext(1_000_000 + 60_000)).toBe('[dirigent dashboard] The user is looking at the cleanup tab.');
    expect(readAssistantContext(1_000_000 + CONTEXT_TTL_MS + 1)).toBeNull();
  });
});

describe('POST /api/assistant/context', () => {
  it('stores the view, with the selected session looked up by the server', async () => {
    const app = new Hono();
    mountAssistantRoutes(app);
    await upsertSession('api', false, 'feat/x', [path.join(home, 'wt')]);
    const id = sessionIdFor({ target: 'api', branch: 'feat/x' });
    const post = (body: unknown) =>
      app.request('/api/assistant/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await post({ tab: 'session', sub: 'term', sessionId: id })).status).toBe(200);
    expect(readAssistantContext()).toContain(`api · feat/x (id ${id})`);
    expect((await post({})).status).toBe(400);
    expect(fs.existsSync(assistantDir())).toBe(true);
  });

  it("on the Time tab: the day on screen in words; a day that isn't a date is dropped", async () => {
    const app = new Hono();
    mountAssistantRoutes(app);
    const post = (body: unknown) =>
      app.request('/api/assistant/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    await post({ tab: 'time', day: '2026-10-08' });
    expect(assistantContextDay()).toBe('2026-10-08');
    // Described as it is at each prompt: a Save after the tab said which day shows at once.
    const { describeDayNow } = await import('../../../src/core/time/time-actions.js');
    const { updateDay } = await import('../../../src/core/time/time-store.js');
    expect(readAssistantContext(Date.now(), describeDayNow('2026-10-08'))).toContain('On the Time tab: 2026-10-08, empty.');
    updateDay('2026-10-08', { edited: [{ key: 'APP-1', hours: 7.5 }] });
    expect(readAssistantContext(Date.now(), describeDayNow('2026-10-08'))).toContain('On the Time tab: 2026-10-08, edited.');
    expect(readAssistantContext(Date.now(), describeDayNow('2026-10-08'))).toContain('Rows: APP-1 7.5 h');
    await post({ tab: 'time', day: '../etc' });
    expect(assistantContextDay()).toBeNull();
    await post({ tab: 'sessions', day: '2026-10-08' }); // another tab: no day
    expect(assistantContextDay()).toBeNull();
  });

  it("on the Month view: the month on screen in words, in place of a day; a month that isn't one is dropped", async () => {
    const app = new Hono();
    mountAssistantRoutes(app);
    const post = (body: unknown) =>
      app.request('/api/assistant/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    await post({ tab: 'time', day: '2026-10-08', month: '2026-10' });
    expect(assistantContextMonth()).toBe('2026-10');
    expect(assistantContextDay()).toBeNull(); // the month, not a day of it
    const { describeMonthNow } = await import('../../../src/core/time/time-actions.js');
    const { updateDay } = await import('../../../src/core/time/time-store.js');
    updateDay('2026-10-06', { edited: [{ key: 'APP-1', hours: 7.5 }] });
    const said = readAssistantContext(Date.now(), describeMonthNow('2026-10'))!;
    expect(said).toContain("On the Time tab's Month view: 2026-10");
    expect(said).toContain('2026-10-06 (edited, your rows): 7.5 h — APP-1 7.5 h.');
    expect(said).toContain('dirigent timesheet set <day> KEY=HOURS');
    await post({ tab: 'time', month: '2026-13' });
    expect(assistantContextMonth()).toBeNull();
    await post({ tab: 'sessions', month: '2026-10' }); // another tab: no month
    expect(assistantContextMonth()).toBeNull();
  });
  it('on the Reviews tab: only which PR is kept; its review is described as it is at each prompt (a re-prepare or submit shows at once)', async () => {
    const app = new Hono();
    mountAssistantRoutes(app);
    const post = (body: unknown) =>
      app.request('/api/assistant/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    const { writeReview, updateReview } = await import('../../../src/core/review/review-store.js');
    const { demoReview } = await import('../../../src/server/demo/demo-reviews.js');
    const { describeReviewNow } = await import('../../../src/core/review/review-now.js');
    await post({ tab: 'reviews', review: { repo: 'api', number: 231 } });
    expect(assistantContextReview()).toEqual({ repo: 'api', number: 231 });
    expect(describeReviewNow('api', 231)).toBe('The Reviews tab shows api PR #231: no review of it is prepared (any more).');
    writeReview(demoReview(new Date('2026-11-02T10:00:00Z')));
    // A review exists now, and still nothing of it is in the stored context: only which PR.
    expect(readAssistantContext()).not.toContain('Refunds');
    expect(readAssistantContext()).toContain('[dirigent dashboard]');
    const said = readAssistantContext(Date.now(), describeReviewNow('api', 231))!;
    expect(said).toContain('the prepared review of api PR #231');
    expect(said).toContain('<<< Refunds: partial refunds on paid orders >>>'); // the PR's text fenced as data
    expect(said).toContain('2 draft comment(s) wait');
    updateReview('api', 231, (r) => ({ ...r, drafts: r.drafts.map((d) => ({ ...d, state: 'posted' as const })) }));
    expect(readAssistantContext(Date.now(), describeReviewNow('api', 231))).toContain('0 draft comment(s) wait');
    await post({ tab: 'reviews', review: { repo: 'api', number: 'x' } });
    expect(assistantContextReview()).toBeNull();
    await post({ tab: 'sessions', review: { repo: 'api', number: 231 } }); // another tab: no review
    expect(assistantContextReview()).toBeNull();
  });
});
