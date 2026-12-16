import { describe, it, expect, vi } from 'vitest';
import {
  autoArchiveVerdict,
  KEPT_ON_REQUEST,
  createPrWatch,
  ciFixMessage,
  conflictMessage,
  savedChecks,
  THREADS_RECHECK_MS,
  watchable,
  withoutThread,
  type PrWatchDeps,
} from '../../../src/core/pr/pr-watch.js';
import { createActivityLog } from '../../../src/core/platform/activity.js';
import type { RepoShipState, SessionCi, ShipPr, ShipPreflight } from '../../../src/core/api-types.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';
import type { ReviewFeedback } from '../../../src/core/pr/pr-review.js';

/** Entered at 09:00; merges in these tests happen at 10:00 unless said otherwise. */
const ENTERED = '2026-09-30T09:00:00Z';
const session = (isGroup = false): WorktreeSession => ({
  target: isGroup ? 'shop' : 'api',
  branch: 'feat/x',
  isGroup,
  paths: [],
  createdAt: ENTERED,
  lastAccessedAt: ENTERED,
});
const merged = (mergedAt: string | undefined = '2026-09-30T10:00:00Z') => pr({ state: 'MERGED', mergedAt });
const pr = (over: Partial<ShipPr> = {}): ShipPr => ({
  number: 7,
  url: 'u',
  state: 'OPEN',
  isDraft: false,
  mergeStateStatus: 'CLEAN',
  checks: 'pass',
  headSha: 'aaa',
  ...over,
});
const repo = (name: string, p: ShipPr | null, done = false): RepoShipState =>
  ({ name, path: `/wt/${name}`, pr: p, done, mergeBlockers: [] }) as unknown as RepoShipState;

const ON = { autoArchive: true, fixCi: true, reviewComments: true };
/** "Now" for the watch: two days after ENTERED, unless a test says otherwise. */
const LATER = Date.parse(ENTERED) + 48 * 3600_000;
function harness(
  repos: RepoShipState[],
  opts: ReturnType<PrWatchDeps['options']> = ON,
  isGroup = false,
  feedback: ReviewFeedback | null = null,
  extra: Partial<PrWatchDeps> = {},
) {
  let pre: ShipPreflight = { repos };
  const told = new Set<string>();
  const deps = {
    sessions: () => [{ id: 's1', session: session(isGroup) }],
    preflight: vi.fn(async () => pre),
    archive: vi.fn(async () => {}),
    tell: vi.fn(async (_sessionId: string, _text: string) => {}),
    broadcast: vi.fn(),
    options: () => opts,
    told: () => ({ has: (k: string) => told.has(k), add: (k: string) => void told.add(k) }),
    reviewFeedback: vi.fn(async () => feedback),
    now: () => LATER,
  } satisfies PrWatchDeps;
  Object.assign(deps, extra); // tests also change deps later: the watch must see the same object
  return { deps, watch: createPrWatch(deps), set: (r: RepoShipState[]) => (pre = { repos: r }) };
}
/** A note's first words, before any "(…)" or ":" */
const heading = (m: string) => m.split('\n')[0].split(/ \(|:/)[0];
const failing = (sha = 'aaa') => pr({ checks: 'fail', headSha: sha, failing: [{ name: 'test' }, { name: 'lint' }] });

describe('PR watch', () => {
  it('tells Claude once per failing head commit, and again after a push that fails too', async () => {
    const h = harness([repo('api', failing())]);
    await h.watch.tick();
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(1);
    expect(h.deps.tell.mock.calls[0][1]).toContain('PR #7: test, lint');
    expect(h.deps.tell.mock.calls[0][1]).toContain('DECISION NEEDED: <the question>');

    h.set([repo('api', failing('bbb'))]);
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(2);
  });

  it('with fixCi off, it only watches', async () => {
    const h = harness([repo('api', failing())], { ...ON, fixCi: false });
    await h.watch.tick();
    expect(h.deps.tell).not.toHaveBeenCalled();
    expect(h.watch.state('s1')?.repos[0].pr?.checks).toBe('fail');
  });

  it('archives once every repo is done and something merged', async () => {
    const h = harness([repo('api', merged(), true)]);
    await h.watch.tick();
    expect(h.deps.archive).toHaveBeenCalledWith('s1');
  });

  it("never archives a repo's own checkout: you go on working there after its PR merges", async () => {
    const h = harness([repo('api', merged(), true)]);
    (h.deps as PrWatchDeps).ownCheckout = () => true;
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it('a report-only refresh (the GET) posts no notes and archives nothing', async () => {
    const h = harness([repo('api', merged(), true)]);
    const h2 = harness([repo('api', failing())]);
    await h.watch.refresh('s1', { act: false });
    await h2.watch.refresh('s1', { act: false });
    expect(h.deps.archive).not.toHaveBeenCalled();
    expect(h2.deps.tell).not.toHaveBeenCalled();
    expect(h2.watch.state('s1')?.repos[0].pr?.checks).toBe('fail'); // still reported
  });

  it('never archives for a merge from before you entered the session', async () => {
    // `dirigent tree` on a branch name whose old PR merged last week (gh reports
    // that PR), or re-entering an archived session on purpose.
    const h = harness([repo('api', merged('2026-09-23T10:00:00Z'), true)]);
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it('archives a merge from before you re-entered when the merged PR is exactly the checked-out work, after a quiet day', async () => {
    // You opened the session again after its PR was merged, to look, then left it.
    const h = harness([{ ...repo('api', merged('2026-09-30T08:00:00Z'), true), localSha: 'aaa', dirtyFiles: 0 } as RepoShipState]);
    await h.watch.tick();
    expect(h.deps.archive).toHaveBeenCalledWith('s1');
  });

  it('re-entered on purpose (Restore, or dirigent tree at the merged tip): not archived again that day', async () => {
    const h = harness(
      [{ ...repo('api', merged('2026-09-30T08:00:00Z'), true), localSha: 'aaa', dirtyFiles: 0 } as RepoShipState],
      ON,
      false,
      null,
      { now: () => Date.parse(ENTERED) + 3600_000 },
    );
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it("GitHub's rate limit: keeps what it knew, acts on nothing, and rests its sweeps", async () => {
    let t = LATER;
    const h = harness(
      [{ ...repo('api', pr({ state: 'OPEN' })), openThreads: 0 } as RepoShipState],
      ON,
      false,
      {
        viewer: 'me',
        reviews: [],
        comments: [],
        threads: [
          {
            id: 't1',
            isResolved: false,
            isOutdated: false,
            path: 'a.ts',
            line: 1,
            comments: [{ id: 'c1', author: 'rev', association: 'MEMBER', body: 'fix', url: 'u', at: ENTERED }],
          },
        ],
      } as unknown as ReviewFeedback,
      { now: () => t },
    );
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);

    // Now every gh call says the limit is spent: the PR reads as none.
    h.set([{ ...repo('api', null, true), ghError: 'GraphQL: API rate limit already exceeded for user ID 1.' } as RepoShipState]);
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0]).toMatchObject({ pr: { number: 7 }, openThreads: 1 }); // not "no PR"
    expect(h.deps.archive).not.toHaveBeenCalled();
    const calls = h.deps.preflight.mock.calls.length;
    t += 60_000;
    await h.watch.tick(); // resting: no gh at all
    expect(h.deps.preflight.mock.calls.length).toBe(calls);
    t += 10 * 60_000;
    await h.watch.tick();
    expect(h.deps.preflight.mock.calls.length).toBe(calls + 1);
  });

  it("one host's API limit rests only that host: a session on another is checked as ever", async () => {
    let t = LATER;
    const az = { ...repo('payments', pr({ number: 3 })), host: 'azure' } as RepoShipState;
    let azLimited = false;
    const asked: Array<{ id: string; restingAzure: boolean; restingGithub: boolean }> = [];
    const deps: PrWatchDeps = {
      sessions: () => [
        { id: 'az', session: { ...session(), target: 'payments' } },
        { id: 'gh', session: session() },
      ],
      preflight: vi.fn(async (s: WorktreeSession, o?: { resting?: (host: string | undefined) => boolean }) => {
        const id = s.target === 'payments' ? 'az' : 'gh';
        asked.push({ id, restingAzure: !!o?.resting?.('azure'), restingGithub: !!o?.resting?.(undefined) });
        if (id === 'gh') return { repos: [repo('api', pr())] };
        return { repos: [azLimited ? ({ ...az, pr: null, ghError: 'TF400733: The request was blocked' } as RepoShipState) : az] };
      }),
      archive: vi.fn(async () => {}),
      tell: vi.fn(async () => {}),
      broadcast: vi.fn(),
      options: () => ON,
      told: () => ({ has: () => false, add: () => undefined }),
      rateLimited: (host, text) => (host === 'azure' ? /TF400733/.test(text) : /rate limit/i.test(text)),
      now: () => t,
    };
    const watch = createPrWatch(deps);
    await watch.tick();
    azLimited = true;
    await watch.tick();
    expect(watch.state('az')?.repos[0].pr?.number).toBe(3); // kept, not "no PR"
    asked.length = 0;
    t += 60_000;
    await watch.tick();
    // Azure DevOps rests: its session isn't checked; GitHub's is, told only Azure DevOps rests.
    expect(asked).toEqual([{ id: 'gh', restingAzure: true, restingGithub: false }]);
    expect(watch.state('gh')?.repos[0].pr?.number).toBe(7);
    asked.length = 0;
    azLimited = false;
    t += 10 * 60_000;
    await watch.tick();
    expect(asked.map((a) => a.id).sort()).toEqual(['az', 'gh']);
    expect(asked.every((a) => !a.restingAzure)).toBe(true);
  });

  it('a session on two hosts, one resting: checked (the other host is asked), but it keeps what it knew and acts on nothing', async () => {
    let t = LATER;
    const az = (p: ShipPr | null, ghError?: string) =>
      ({ ...repo('payments', p), host: 'azure', ...(ghError ? { ghError } : {}) }) as RepoShipState;
    let answer: RepoShipState[] = [repo('api', pr()), az(pr({ number: 3 }))];
    const restingSeen: boolean[] = [];
    const tell = vi.fn(async () => {});
    const archive = vi.fn(async () => {});
    const watch = createPrWatch({
      sessions: () => [{ id: 'mix', session: session(true) }],
      preflight: vi.fn(async (_s: WorktreeSession, o?: { resting?: (host: string | undefined) => boolean }) => {
        restingSeen.push(!!o?.resting?.('azure'));
        return { repos: answer };
      }),
      archive,
      tell,
      broadcast: vi.fn(),
      options: () => ON,
      told: () => ({ has: () => false, add: () => undefined }),
      rateLimited: (host, text) => host === 'azure' && /TF400733/.test(text),
      now: () => t,
    });
    await watch.tick();
    answer = [repo('api', pr()), az(null, 'TF400733: The request was blocked')];
    await watch.tick(); // Azure DevOps rests from here
    t += 60_000;
    // GitHub's PR now fails its checks (that would be told) and Azure DevOps' wasn't asked (reads as no PR).
    answer = [repo('api', failing('bbb')), az(null)];
    await watch.tick();
    expect(restingSeen).toEqual([false, false, true]); // still checked: GitHub isn't resting
    expect(watch.state('mix')?.repos.map((r) => r.pr?.number)).toEqual([7, 3]);
    expect(watch.state('mix')?.repos[0].pr?.checks).toBe('pass');
    expect(tell).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });

  it("after a restart, a session's saved check says which host it is on: one whose host rests isn't asked before its first check", async () => {
    let t = LATER;
    let phase: 'start' | 'first' | 'after' = 'start';
    const azSession = (target: string) => ({ ...session(), target });
    const saved: SessionCi = {
      checkedAt: '2026-09-30T10:00:00.000Z',
      repos: [{ name: 'billing', pr: pr({ number: 9 }), done: false, host: 'azure' }],
    };
    const preflight = vi.fn(async (s: WorktreeSession) => ({
      repos: [{ ...repo(s.target, null), host: 'azure', ghError: 'TF400733: The request was blocked' } as RepoShipState],
    }));
    const watch = createPrWatch({
      // At start both sessions (so the saved check of `billing` is kept); the first sweep sees only `payments`.
      sessions: () =>
        phase === 'first'
          ? [{ id: 'payments', session: azSession('payments') }]
          : [
              { id: 'payments', session: azSession('payments') },
              { id: 'billing', session: azSession('billing') },
            ],
      preflight,
      archive: vi.fn(async () => {}),
      tell: vi.fn(async () => {}),
      broadcast: vi.fn(),
      options: () => ON,
      told: () => ({ has: () => false, add: () => undefined }),
      rateLimited: (host, text) => host === 'azure' && /TF400733/.test(text),
      now: () => t,
      saved: { load: () => [['billing', saved]], save: vi.fn() },
    });
    expect(watch.state('billing')?.repos[0].pr?.number).toBe(9);
    phase = 'first';
    await watch.tick(); // payments: Azure DevOps refuses, and rests
    expect(preflight).toHaveBeenCalledTimes(1);
    phase = 'after';
    t += 60_000;
    await watch.tick();
    // billing was never preflighted by this watch; its saved check puts it on Azure DevOps, which rests.
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(watch.state('billing')?.repos[0].pr?.number).toBe(9);
  });

  it('a review lookup that fails keeps the last count for the same PR', async () => {
    const feedback = vi.fn<() => Promise<ReviewFeedback | null>>(
      async () =>
        ({
          viewer: 'me',
          reviews: [],
          comments: [],
          threads: [
            {
              id: 't1',
              isResolved: false,
              isOutdated: false,
              path: 'a.ts',
              line: 1,
              comments: [{ id: 'c1', author: 'rev', association: 'MEMBER', body: 'fix', url: 'u', at: ENTERED }],
            },
          ],
        }) as unknown as ReviewFeedback,
    );
    const h = harness([repo('api', pr({ state: 'OPEN' }))], ON, false, null, { reviewFeedback: feedback });
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
    feedback.mockResolvedValue(null);
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
    // …and the threads themselves, for the replies panel.
    expect(h.watch.state('s1')?.repos[0].threads).toEqual([
      { threadId: 't1', repo: 'api', prNumber: 7, url: 'u', where: 'a.ts:1', reviewer: 'rev', excerpt: 'fix', trusted: true, body: 'fix' },
    ]);
  });

  it("someone else's PR (you work on it or review it): its threads and failing checks aren't handed to its Claude, nor counted as yours", async () => {
    const fb = {
      viewer: 'me',
      reviews: [],
      comments: [],
      threads: [
        {
          id: 't1',
          isResolved: false,
          isOutdated: false,
          path: 'a.ts',
          line: 1,
          comments: [{ id: 'c1', author: 'rev', association: 'MEMBER', body: 'fix', url: 'u', at: ENTERED }],
        },
      ],
    } as unknown as ReviewFeedback;
    const viewer = vi.fn(async () => 'Me');
    const h = harness(
      [repo('api', failing()), repo('web', pr({ author: 'dana', checks: 'fail', failing: [{ name: 'test' }] }))],
      ON,
      true,
      fb,
      {
        viewer,
      },
    );
    h.set([repo('api', { ...failing(), author: 'me' }), repo('web', pr({ author: 'dana', checks: 'fail', failing: [{ name: 'test' }] }))]);
    await h.watch.tick();
    // Yours (author me, any case): CI and the thread go to Claude; Dana's: neither, and no thread count.
    const notes = h.deps.tell.mock.calls.map((c) => c[1]).join(' ');
    expect(notes).toContain('fix');
    expect(notes).not.toMatch(/web/);
    expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(1);
    expect(h.watch.state('s1')?.repos.find((r) => r.name === 'web')?.openThreads).toBeUndefined();
    expect(h.watch.state('s1')?.repos.find((r) => r.name === 'api')?.openThreads).toBe(1);
    // Who you are is asked when a PR has an author, and kept with the check (the PR tab's "by @…").
    expect(viewer).toHaveBeenCalled();
    expect(h.watch.state('s1')?.viewer).toBe('Me');
  });

  it('a thread you answered leaves the last check at once, and comes back if the reviewer answers', async () => {
    const t = (id: string, comments: Array<{ author: string; at: string }>) => ({
      id,
      isResolved: false,
      isOutdated: false,
      path: 'a.ts',
      line: 1,
      comments: comments.map((c, i) => ({
        id: `${id}-${i}`,
        author: c.author,
        association: 'MEMBER',
        body: 'fix',
        url: `u-${id}-${i}`,
        at: c.at,
      })),
    });
    let fb = {
      viewer: 'me',
      reviews: [],
      comments: [],
      threads: [t('t1', [{ author: 'rev', at: ENTERED }]), t('t2', [{ author: 'rev', at: ENTERED }])],
    } as unknown as ReviewFeedback;
    let updatedAt = '2026-09-30T11:00:00Z';
    const h = harness([repo('api', pr({ state: 'OPEN', updatedAt }))], ON, false, null, { reviewFeedback: vi.fn(async () => fb) });
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].openThreads).toBe(2);
    h.deps.broadcast.mockClear();
    h.watch.answered('s1', 't1');
    expect(h.watch.state('s1')?.repos[0]).toMatchObject({ openThreads: 1, threads: [{ threadId: 't2' }] });
    expect(h.deps.broadcast).toHaveBeenCalledWith('ci-changed', { sessionId: 's1' });
    h.deps.broadcast.mockClear();
    h.watch.answered('s1', 't1'); // already out: nothing changes, nothing is broadcast
    h.watch.answered('nobody', 't1');
    expect(h.deps.broadcast).not.toHaveBeenCalled();
    // The reviewer answers your reply: the next check reads GitHub, and t1 waits on you again.
    fb = {
      ...fb,
      threads: [
        t('t1', [
          { author: 'rev', at: ENTERED },
          { author: 'me', at: ENTERED },
          { author: 'rev', at: ENTERED },
        ]),
        fb.threads[1],
      ],
    } as ReviewFeedback;
    updatedAt = '2026-09-30T12:00:00Z';
    h.set([repo('api', pr({ state: 'OPEN', updatedAt }))]);
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].openThreads).toBe(2);
  });

  it('withoutThread: the same check when the thread is not in it; the last thread out leaves no list', () => {
    const th = (threadId: string) => ({ threadId, repo: 'api', prNumber: 7, url: 'u', where: null, reviewer: 'r', excerpt: 'e' });
    const ci = { checkedAt: 'x', repos: [{ name: 'api', pr: pr(), done: false, openThreads: 1, threads: [th('t1')] }] };
    expect(withoutThread(ci, 'nope')).toBe(ci);
    expect(withoutThread(ci, 't1').repos[0]).toEqual({ name: 'api', pr: pr(), done: false, openThreads: 0 });
  });

  it('look-only (the dev server): keeps the PR state, tells no Claude and archives nothing', async () => {
    const h = harness([repo('api', failing())], ON, false, null, { lookOnly: true });
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].pr?.checks).toBe('fail');
    expect(h.deps.tell).not.toHaveBeenCalled();
    h.set([repo('api', merged(), true)]);
    await h.watch.tick();
    await h.watch.refresh('s1', { act: true });
    expect(h.deps.archive).not.toHaveBeenCalled();
    expect(h.deps.tell).not.toHaveBeenCalled();
  });

  it('look-only still does what you click: Fix CI tells its Claude', async () => {
    const h = harness([repo('api', failing())], ON, false, null, { lookOnly: true });
    expect(await h.watch.fixNow('s1')).toBe(true);
    expect(h.deps.tell).toHaveBeenCalledTimes(1);
  });

  describe('GitHub calls', () => {
    it("re-reads a PR's review threads only when the PR changed (its updatedAt)", async () => {
      const fbOf = { viewer: 'me', reviews: [], comments: [], threads: [] } as unknown as ReviewFeedback;
      const h = harness([repo('api', pr({ updatedAt: '2026-09-30T10:00:00Z' }))], ON, false, fbOf);
      await h.watch.tick();
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(1);
      h.set([repo('api', pr({ updatedAt: '2026-09-30T11:00:00Z' }))]);
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(2);
    });

    it('a refresh while a check runs joins it instead of starting another', async () => {
      let release!: () => void;
      const h = harness([repo('api', pr())]);
      h.deps.preflight.mockImplementationOnce(() => new Promise((r) => (release = () => r({ repos: [repo('api', pr())] }))));
      const sweep = h.watch.tick();
      await new Promise((r) => setTimeout(r, 0));
      const refresh = h.watch.refresh('s1');
      release();
      await Promise.all([sweep, refresh]);
      expect(h.deps.preflight).toHaveBeenCalledTimes(1);
    });
  });

  describe('feedback for a Claude that is not running', () => {
    const botThread = {
      viewer: 'me',
      reviews: [],
      comments: [],
      threads: [
        {
          id: 'PRRT_t1',
          isResolved: false,
          isOutdated: false,
          path: 'a.ts',
          line: 3,
          comments: [
            { id: 'c1', author: 'copilot-pull-request-reviewer', association: 'NONE', body: 'use a const', url: 'u1', createdAt: ENTERED },
          ],
        },
      ],
    } as unknown as ReviewFeedback;

    it("hands a trusted bot's thread over, records it for the reply drafts, and starts the Claude", async () => {
      const activity = createActivityLog();
      const wake = vi.fn(async () => 'started' as const);
      const rememberThreads = vi.fn();
      const h = harness([repo('api', pr())], ON, false, botThread, { wake, rememberThreads, activity });
      await h.watch.tick();
      expect(h.deps.tell).toHaveBeenCalledTimes(1);
      expect(h.deps.tell.mock.calls[0][1]).toContain('[thread PRRT_t1]');
      expect(rememberThreads).toHaveBeenCalledWith('s1', [
        expect.objectContaining({
          threadId: 'PRRT_t1',
          repo: 'api',
          prNumber: 7,
          reviewer: 'copilot-pull-request-reviewer',
          where: 'a.ts:3',
        }),
      ]);
      expect(wake).toHaveBeenCalledWith('s1');
      expect(activity.snapshot().recent[0].notes[0].text).toContain('(started it: it resumes its conversation and works on it now)');
    });

    it("the note carries the sub-agent hint when the session's conversation is filling up", async () => {
      const h = harness([repo('api', pr())], ON, false, botThread, { contextShare: () => 0.82 });
      await h.watch.tick();
      expect(h.deps.tell.mock.calls[0][1]).toContain('This conversation is 82% full');
    });

    it('trustedBots: [] turns bots off', async () => {
      const h = harness([repo('api', pr())], { ...ON, trustedBots: [] }, false, botThread);
      await h.watch.tick();
      expect(h.deps.tell).not.toHaveBeenCalled();
    });

    it('a note that could not be delivered wakes nothing', async () => {
      const wake = vi.fn(async () => 'started' as const);
      const h = harness([repo('api', pr())], ON, false, botThread, { wake });
      h.deps.tell.mockRejectedValueOnce(new Error('down'));
      await h.watch.tick();
      expect(wake).not.toHaveBeenCalled();
    });
  });

  describe('what it tells the Activity panel', () => {
    it('one run per sweep, with progress, a note per decision, and a summary', async () => {
      const activity = createActivityLog();
      const h = harness([repo('api', failing())], ON, false, null, { activity });
      await h.watch.tick();
      const [run] = activity.snapshot().recent;
      expect(run).toMatchObject({
        kind: 'pr-watch',
        status: 'done',
        progress: { done: 1, total: 1 },
        summary: '1 session · 1 open PR · 1 failing',
      });
      expect(run.notes).toEqual([
        expect.objectContaining({
          level: 'action',
          sessionId: 's1',
          text: 'api feat/x: checks fail on #7 (test, lint): asked its Claude to fix them',
        }),
      ]);
    });

    it('says why a merged session was kept, and when one is archived', async () => {
      const activity = createActivityLog();
      const kept = harness([{ ...repo('api', merged(), true), localSha: 'aaa', dirtyFiles: 2 } as RepoShipState], ON, false, null, {
        activity,
      });
      await kept.watch.tick();
      // Uncommitted files no longer keep it: the archive saves them for Restore, and says so.
      expect(activity.snapshot().recent[0].notes[0]).toMatchObject({
        level: 'action',
        text: 'api feat/x: archived: every PR merged; 2 uncommitted files saved, put back on Restore (the conversation is kept)',
      });
      const ahead = harness([{ ...repo('api', merged(), false), localSha: 'aaa', ahead: 1 } as RepoShipState], ON, false, null, {
        activity,
      });
      await ahead.watch.tick();
      expect(activity.snapshot().recent[0].notes[0].text).toBe(
        'api feat/x: a PR is merged, but kept: api: PR merged, but 1 unpushed commit',
      );
      const gone = harness([{ ...repo('api', merged(), true), localSha: 'aaa', dirtyFiles: 0 } as RepoShipState], ON, false, null, {
        activity,
      });
      await gone.watch.tick();
      expect(activity.snapshot().recent[0].notes[0]).toMatchObject({
        level: 'action',
        text: expect.stringContaining('archived: every PR merged'),
      });
    });

    it('GitHub’s limit: a warning, the schedule rests, and the skipped sweeps collapse into one row', async () => {
      let t = LATER;
      const activity = createActivityLog({ now: () => t });
      const h = harness([{ ...repo('api', null, true), ghError: 'API rate limit already exceeded' } as RepoShipState], ON, false, null, {
        activity,
        now: () => t,
      });
      h.watch.start(180_000, 60_000)();
      await h.watch.tick();
      expect(activity.snapshot().recent[0].notes[0].level).toBe('warn');
      expect(activity.snapshot().schedules[0]).toMatchObject({ kind: 'pr-watch', pausedWhy: "GitHub's API limit is spent" });
      t += 60_000;
      await h.watch.tick();
      await h.watch.tick();
      expect(activity.snapshot().recent[0]).toMatchObject({ status: 'skipped', repeats: 1 });
    });
  });

  it('autoArchiveVerdict gives the reason it keeps a merged session', () => {
    const pre = (over: Partial<RepoShipState>[]) => ({
      repos: over.map((o, i) => ({ ...repo(`r${i}`, merged(), true), localSha: 'aaa', dirtyFiles: 0, ...o }) as RepoShipState),
    });
    const s = { lastAccessedAt: ENTERED };
    expect(autoArchiveVerdict({ repos: [repo('api', pr())] }, s, LATER)).toBeNull(); // nothing merged
    expect(autoArchiveVerdict(pre([{}, { done: false, pr: pr() } as Partial<RepoShipState>]), s, LATER)).toEqual({
      archive: false,
      why: 'not all merged yet (r1)',
    });
    expect(autoArchiveVerdict(pre([{ pr: merged('2026-09-30T08:00:00Z') }]), s, Date.parse(ENTERED) + 3600_000)).toMatchObject({
      archive: false,
      why: expect.stringContaining('left alone for a day'),
    });
    expect(autoArchiveVerdict(pre([{ pr: merged('2026-09-30T08:00:00Z'), localSha: 'new' }]), s, LATER)).toMatchObject({
      archive: false,
      why: expect.stringContaining('older work'),
    });
    expect(autoArchiveVerdict(pre([{}]), s, LATER)).toEqual({ archive: true });
    // GitHub didn't answer for the other repo (just after a wake): it may have an open PR —
    // even if a stale fact called it done.
    expect(
      autoArchiveVerdict(
        pre([{}, { done: true, pr: null, ghError: 'error connecting to api.github.com' } as Partial<RepoShipState>]),
        s,
        LATER,
      ),
    ).toEqual({ archive: false, why: "couldn't read r1" });
    // …and one git couldn't read (its merged PR notwithstanding).
    expect(autoArchiveVerdict(pre([{}, { gitError: "git couldn't read the working tree (timed out)" }]), s, LATER)).toEqual({
      archive: false,
      why: "couldn't read r1",
    });
  });

  it('a group: every repo that holds it is named — one merged with work left must not hide one not merged at all (reviewed)', () => {
    const api = { ...repo('api', merged(), false), localSha: 'aaa', ahead: 2 } as RepoShipState;
    const web = { ...repo('web', pr(), false), localSha: 'bbb' } as RepoShipState;
    expect(autoArchiveVerdict({ repos: [api, web] }, { lastAccessedAt: ENTERED }, LATER)).toEqual({
      archive: false,
      why: 'api: PR merged, but 2 unpushed commits; not all merged yet (web)',
    });
  });

  it('merged at the checked-out commit with files left uncommitted: archived (they are saved); commits beyond the merge say what (reported)', () => {
    // fix/pdf-generation-speed: PR merged at the checked-out commit, three files left uncommitted.
    const repoState = { ...repo('acme-backend', merged(), false), localSha: 'aaa', dirtyFiles: 3 } as RepoShipState;
    repoState.pr = { ...repoState.pr!, headSha: 'aaa' };
    expect(autoArchiveVerdict({ repos: [repoState] }, { lastAccessedAt: ENTERED }, LATER)).toEqual({ archive: true });
    const other = { ...repoState, localSha: 'bbb' } as RepoShipState;
    expect(autoArchiveVerdict({ repos: [other] }, { lastAccessedAt: ENTERED }, LATER)).toMatchObject({
      why: expect.stringContaining('a commit checked out that the PR didn’t merge'),
    });
    const ahead = { ...repoState, dirtyFiles: 0, ahead: 2 } as RepoShipState;
    expect(autoArchiveVerdict({ repos: [ahead] }, { lastAccessedAt: ENTERED }, LATER)).toMatchObject({
      why: 'acme-backend: PR merged, but 2 unpushed commits',
    });
  });

  it('merged at a commit after the checked-out one (a bot updated the branch, never pulled): archived; unpushed commits still keep it (reported)', () => {
    // api: worktree at b0b0b0b, PR merged at c1c1c1c — a merge of dev made on GitHub.
    // web: merged at the checked-out commit, one generated file left uncommitted.
    const backend = { ...repo('api', merged(), false), localSha: 'b0b0b0b', dirtyFiles: 0 } as RepoShipState;
    backend.pr = { ...backend.pr!, headSha: 'c1c1c1c' };
    const frontend = { ...repo('web', merged(), false), localSha: 'd2d2d2d', dirtyFiles: 1 } as RepoShipState;
    frontend.pr = { ...frontend.pr!, headSha: 'd2d2d2d' };
    const s = { lastAccessedAt: ENTERED };
    expect(autoArchiveVerdict({ repos: [backend, frontend] }, s, LATER)).toEqual({
      archive: false,
      why: 'api: PR merged, but a commit checked out that the PR didn’t merge',
    });
    expect(autoArchiveVerdict({ repos: [{ ...backend, behindMergedHead: true }, frontend] }, s, LATER)).toEqual({ archive: true });
    expect(autoArchiveVerdict({ repos: [{ ...backend, behindMergedHead: true, ahead: 1 }, frontend] }, s, LATER)).toEqual({
      archive: false,
      why: 'api: PR merged, but 1 unpushed commit',
    });
  });

  it('merged work isn’t held up by replies to post or notes for Claude: archived, and the note says what was kept (reported)', async () => {
    const activity = createActivityLog();
    const h = harness([repo('api', merged(), true)], ON, false, null, { waiting: () => ['2 replies to post on review threads'], activity });
    h.deps.archive = vi.fn(async () => ({ kept: '2 reply drafts' })) as never;
    await h.watch.tick();
    expect(h.deps.archive).toHaveBeenCalled();
    expect(activity.snapshot().recent[0].notes[0].text).toBe(
      'api feat/x: archived: every PR merged; 2 reply drafts kept for Restore (the conversation is kept)',
    );
  });

  it('the note says which local branches the archive deleted and why', async () => {
    const activity = createActivityLog();
    const h = harness([repo('api', merged(), true)], ON, false, null, { activity });
    h.deps.archive = vi.fn(async () => ({ branches: 'feat/x in api (merged via PR #7)' })) as never;
    await h.watch.tick();
    expect(activity.snapshot().recent[0].notes[0].text).toBe(
      'api feat/x: archived: every PR merged, nothing uncommitted (the conversation is kept); deleted the local branch feat/x in api (merged via PR #7), Restore recreates it',
    );
  });

  it('never archives a session you asked to keep after its PR merges, and says so (reported: archived before its release)', async () => {
    const activity = createActivityLog();
    const h = harness([repo('api', merged(), true)], ON, false, null, {
      activity,
      sessions: () => [{ id: 's1', session: { ...session(), keepAfterMerge: true } }],
    });
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
    expect(activity.snapshot().recent[0].notes[0].text).toContain(KEPT_ON_REQUEST);
  });

  it('never archives while its Claude is in the middle of a turn', async () => {
    const activity = createActivityLog();
    const h = harness([repo('api', merged(), true)], ON, false, null, { busy: () => true, activity });
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
    expect(activity.snapshot().recent[0].notes[0].text).toContain('archiving once its Claude finishes this turn');
  });

  it('a reused branch name: an old merged PR with another head never archives the new work', async () => {
    const h = harness([{ ...repo('api', merged('2026-09-30T08:00:00Z'), true), localSha: 'new-work', dirtyFiles: 0 } as RepoShipState]);
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it('uncommitted files don’t keep it from auto-archiving (the archive saves them); unpushed commits do', async () => {
    const h = harness([{ ...repo('api', merged(), false), localSha: 'aaa', dirtyFiles: 2 } as RepoShipState]);
    await h.watch.tick();
    expect(h.deps.archive).toHaveBeenCalled();
    const ahead = harness([{ ...repo('api', merged(), false), localSha: 'aaa', ahead: 1 } as RepoShipState]);
    await ahead.watch.tick();
    expect(ahead.deps.archive).not.toHaveBeenCalled();
  });

  it('does not archive when gh gives no merge time', async () => {
    const h = harness([repo('api', pr({ state: 'MERGED' }), true)]);
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it('a group merged only in part stays open', async () => {
    const h = harness([repo('backend', merged(), true), repo('frontend', pr(), false)], undefined, true);
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
    // …and untouched repos count as done, but nothing merged means no archive.
    const h2 = harness([repo('a', null, true), repo('b', null, true)], undefined, true);
    await h2.watch.tick();
    expect(h2.deps.archive).not.toHaveBeenCalled();
  });

  it('respects autoArchive off', async () => {
    const h = harness([repo('api', merged(), true)], { ...ON, autoArchive: false });
    await h.watch.tick();
    expect(h.deps.archive).not.toHaveBeenCalled();
  });

  it('broadcasts ci-changed only when something changed', async () => {
    const h = harness([repo('api', pr({ checks: 'pending' }))]);
    await h.watch.tick();
    await h.watch.tick();
    expect(h.deps.broadcast).toHaveBeenCalledTimes(1);
    h.set([repo('api', pr({ checks: 'pass' }))]);
    await h.watch.tick();
    expect(h.deps.broadcast).toHaveBeenCalledTimes(2);
  });

  it('fixNow asks exactly once, even for a failure the sweep has not seen', async () => {
    const h = harness([repo('api', failing())]);
    expect(await h.watch.fixNow('s1')).toBe(true);
    expect(h.deps.tell).toHaveBeenCalledTimes(1);
    await h.watch.tick(); // already told for this head
    expect(h.deps.tell).toHaveBeenCalledTimes(1);
    h.set([repo('api', pr())]);
    expect(await h.watch.fixNow('s1')).toBe(false);
  });

  it('overlapping sweeps collapse into one', async () => {
    const h = harness([repo('api', pr())]);
    await Promise.all([h.watch.tick(), h.watch.tick()]);
    expect(h.deps.preflight).toHaveBeenCalledTimes(1);
  });

  it('a gh failure keeps the last known state', async () => {
    const h = harness([repo('api', pr({ checks: 'pending' }))]);
    await h.watch.tick();
    h.deps.preflight.mockRejectedValueOnce(new Error('gh down'));
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].pr?.checks).toBe('pending');
  });

  it('names the repo in a group message', () => {
    expect(ciFixMessage([{ repo: 'backend', number: 3, checks: ['lint'] }], true)).toContain('PR #3 (backend): lint');
    expect(ciFixMessage([{ repo: 'backend', number: 3, checks: ['lint'] }], true, 0.9)).toContain('90% full. Hand the mechanical fixes');
  });

  describe('review feedback', () => {
    const thread = (id: string, author: string, resolved = false) => ({
      id: `T${id}`,
      isResolved: resolved,
      isOutdated: false,
      path: 'src/a.ts',
      line: 3,
      comments: [{ id, author, association: 'COLLABORATOR', body: `fix ${id}`, url: `u${id}`, createdAt: '' }],
    });
    const fb = (threads: ReviewFeedback['threads']): ReviewFeedback => ({ viewer: 'me', threads, reviews: [], comments: [] });
    const told = (h: ReturnType<typeof harness>) => (h.deps.tell.mock.calls as unknown as Array<[string, string]>).map((c) => c[1]);

    it('hands new review threads to Claude once, and counts open ones for the strip', async () => {
      const h = harness([repo('api', pr())], ON, false, fb([thread('1', 'alice'), thread('2', 'me'), thread('3', 'bob', true)]));
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledWith('/wt/api', 7);
      expect(told(h)).toHaveLength(1);
      expect(told(h)[0]).toContain('src/a.ts:3 — @alice: "fix 1"');
      expect(told(h)[0]).not.toContain('fix 2');
      expect(told(h)[0]).not.toContain('fix 3');
      expect(told(h)[0]).toContain('DECISION NEEDED:');
      expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
      await h.watch.tick();
      expect(told(h)).toHaveLength(1);
    });

    it("a thread resolved on GitHub (which leaves the PR's updatedAt as it was) is closed here at the next read after THREADS_RECHECK_MS (reported: feat/webhook-wallet)", async () => {
      let t = LATER;
      let current = fb([thread('1', 'alice')]);
      const h = harness([repo('api', pr({ updatedAt: '2026-10-26T12:53:12Z' }))], ON, false, null, { now: () => t });
      h.deps.reviewFeedback.mockImplementation(async () => current);
      await h.watch.tick();
      expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
      current = fb([thread('1', 'alice', true)]); // resolved on GitHub; the PR's updatedAt doesn't move
      t += THREADS_RECHECK_MS - 1;
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(1); // still believed
      t += 2;
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(2);
      expect(h.watch.state('s1')?.repos[0].openThreads).toBe(0);
      expect(h.watch.state('s1')?.repos[0].threads ?? []).toEqual([]);
      // None open now: nothing can close, so it waits for the PR to change again.
      t += 10 * THREADS_RECHECK_MS;
      await h.watch.tick();
      expect(h.deps.reviewFeedback).toHaveBeenCalledTimes(2);
    });

    it('a row from before --unsafe was retired (launchedUnsafe: true) is handed its review text like any other', async () => {
      const h = harness([repo('api', pr())], ON, false, fb([thread('1', 'alice')]));
      const old = Object.assign(session(), { launchedUnsafe: true }); // nothing reads it any more
      h.deps.sessions = () => [{ id: 's1', session: old }];
      await h.watch.tick();
      expect(h.deps.tell).toHaveBeenCalledTimes(1);
      expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
    });

    it('an agent still running as started --unsafe before the retirement gets no review text; the strip still counts (remove next release)', async () => {
      let t = LATER;
      let unsafe = true;
      const runsUnsafe = vi.fn((id: string) => (id === 's1' && unsafe ? ('outside' as const) : null));
      const activity = createActivityLog();
      const h = harness([repo('api', pr({ updatedAt: '2026-10-26T12:53:12Z' }))], ON, false, fb([thread('1', 'alice')]), {
        now: () => t,
        runsUnsafe,
        activity,
      });
      await h.watch.tick();
      expect(h.deps.tell).not.toHaveBeenCalled();
      expect(h.watch.state('s1')?.repos[0].openThreads).toBe(1);
      expect(runsUnsafe).toHaveBeenCalledWith('s1');
      // Said in Activity, at warn, with what lifts it (N5).
      const held = activity
        .snapshot()
        .recent.flatMap((r) => r.notes)
        .find((n) => n.text.includes('held'));
      expect(held).toMatchObject({ level: 'warn' });
      expect(held?.text).toContain('1 new review comment on #');
      expect(held?.text).toContain(
        'held: its agent still runs as started --unsafe, so review text waits until it is restarted — quit it in its terminal and start it again with `dirigent tree`',
      );
      // Restarted by a current host: the guard drops out, and the thread is handed over at its next read.
      unsafe = false;
      t += THREADS_RECHECK_MS + 1;
      await h.watch.tick();
      expect(h.deps.tell).toHaveBeenCalledTimes(1);
    });

    it('only looks at open PRs, and not at all when turned off', async () => {
      const merged = harness([repo('api', pr({ state: 'MERGED' }), true)], ON, false, fb([thread('1', 'alice')]));
      await merged.watch.tick();
      expect(merged.deps.reviewFeedback).not.toHaveBeenCalled();
      const off = harness([repo('api', pr())], { ...ON, reviewComments: false }, false, fb([thread('1', 'alice')]));
      await off.watch.tick();
      expect(off.deps.reviewFeedback).not.toHaveBeenCalled();
      expect(off.deps.tell).not.toHaveBeenCalled();
    });

    it('a note that fails to send is retried on the next sweep, then not repeated', async () => {
      const h = harness([repo('api', failing())], ON, false, fb([thread('1', 'alice')]));
      h.deps.tell.mockRejectedValueOnce(new Error('dirigent web restarting')).mockRejectedValueOnce(new Error('again'));
      await h.watch.tick(); // both notes fail
      expect(h.deps.tell).toHaveBeenCalledTimes(2);
      await h.watch.tick(); // both delivered now
      expect(told(h).slice(2).map(heading)).toEqual(['New review feedback on GitHub', 'CI is failing']);
      await h.watch.tick(); // and never again
      expect(h.deps.tell).toHaveBeenCalledTimes(4);
    });

    it('CI failures and review feedback arrive as separate notes', async () => {
      const h = harness([repo('api', failing())], ON, false, fb([thread('1', 'alice')]));
      await h.watch.tick();
      expect(told(h).map(heading)).toEqual(['New review feedback on GitHub', 'CI is failing']);
    });
  });
});

describe('PR watch: its last check across a restart', () => {
  const kept = (number = 7): SessionCi => ({
    checkedAt: '2026-09-30T10:00:00.000Z',
    repos: [{ name: 'api', pr: pr({ number }), done: false }],
  });
  const saved = (rows: Array<[string, SessionCi]> = []) => ({ load: vi.fn(() => rows), save: vi.fn() });

  it('knows the saved PRs before its first sweep, and asks gh about nothing for it', () => {
    const store = saved([['s1', kept()]]);
    const h = harness([repo('api', pr())], ON, false, null, { saved: store });
    expect(h.watch.state('s1')?.repos[0].pr?.number).toBe(7);
    expect(store.load).toHaveBeenCalledTimes(1);
    expect(h.deps.preflight).not.toHaveBeenCalled();
  });

  it('saves a check that changed what it knew, and not one that changed nothing', async () => {
    const store = saved();
    const h = harness([repo('api', pr())], ON, false, null, { saved: store });
    await h.watch.tick();
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.save.mock.calls[0][0]).toBe('s1');
    expect(store.save.mock.calls[0][1].repos[0].pr?.number).toBe(7);

    await h.watch.tick(); // the same again
    expect(store.save).toHaveBeenCalledTimes(1);

    h.set([repo('api', pr({ checks: 'fail', headSha: 'bbb' }))]);
    await h.watch.tick();
    expect(store.save).toHaveBeenCalledTimes(2);
  });

  it('the first sweep after a restart replaces the saved check, and says so when it differs', async () => {
    const store = saved([['s1', kept(6)]]);
    const h = harness([repo('api', pr({ number: 7 }))], ON, false, null, { saved: store });
    await h.watch.tick();
    expect(h.watch.state('s1')?.repos[0].pr?.number).toBe(7);
    expect(h.deps.broadcast).toHaveBeenCalledWith('ci-changed', { sessionId: 's1' });
    expect(store.save).toHaveBeenCalledTimes(1);
  });

  it("announces each session's first check even when it matches the saved one (the stage tracker learns it, so a later change notifies)", async () => {
    const store = saved([['s1', kept()]]);
    const h = harness([repo('api', pr())], ON, false, null, { saved: store });
    await h.watch.tick();
    expect(h.deps.broadcast).toHaveBeenCalledWith('ci-changed', { sessionId: 's1' });
    expect(store.save).not.toHaveBeenCalled(); // nothing changed: nothing written
    h.deps.broadcast.mockClear();
    await h.watch.tick();
    expect(h.deps.broadcast).not.toHaveBeenCalled();
  });

  it('shows only saved checks of sessions it sweeps, made after the session was', () => {
    const s = (createdAt: string) => ({ ...session(), createdAt });
    const rows: Array<[string, SessionCi]> = [
      ['live', kept()],
      ['gone', kept()], // archived, untouched for a month, or deleted: never checked again
      ['remade', kept()], // its id was removed and made again after this check
    ];
    const sessions = [
      { id: 'live', session: s(ENTERED) },
      { id: 'remade', session: s('2026-10-01T09:00:00Z') },
    ];
    expect(savedChecks(rows, sessions).map(([id]) => id)).toEqual(['live']);
    const h = harness([repo('api', pr())], ON, false, null, {
      saved: saved([
        ['s1', kept()],
        ['other', kept()],
      ]),
    });
    expect(h.watch.state('other')).toBeNull();
    expect(h.watch.state('s1')).not.toBeNull();
  });

  it('a thread you answered is saved without it', () => {
    const thread = { threadId: 'T1', repo: 'api', prNumber: 7, url: 'u', where: null, reviewer: 'r', excerpt: 'e' };
    const store = saved([['s1', { ...kept(), repos: [{ ...kept().repos[0], openThreads: 1, threads: [thread] }] }]]);
    const h = harness([repo('api', pr())], ON, false, null, { saved: store });
    h.watch.answered('s1', 'T1');
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.save.mock.calls[0][1].repos[0].openThreads).toBe(0);
  });
});

describe('PR watch: a merge conflict goes to its Claude (on by default, prWatch.fixConflicts: false opts out)', () => {
  const conflicting = (sha = 'aaa', over: Partial<ShipPr> = {}) =>
    pr({ mergeStateStatus: 'DIRTY', headSha: sha, baseBranch: 'dev', ...over });

  it('asks it once per PR head to merge the base in and resolve; a push that conflicts again is told again', async () => {
    const h = harness([repo('api', conflicting())], { autoArchive: true, fixCi: true, reviewComments: true });
    await h.watch.tick();
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(1);
    const note = h.deps.tell.mock.calls[0][1];
    expect(note).toContain("PR #7 can't merge into dev: `git merge origin/dev`");
    expect(note).toContain('not a rebase, and never a force push');
    expect(note).toContain('DECISION NEEDED: <the question>');
    expect(note).toContain('git merge --abort');

    h.set([repo('api', conflicting('bbb'))]);
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(2);
  });

  it('a group says which repo; a clean or merged PR, or fixConflicts off, says nothing', async () => {
    const g = harness([repo('web', conflicting()), repo('api', pr())], ON, true);
    await g.watch.tick();
    expect(g.deps.tell.mock.calls[0][1]).toContain("PR #7 (web) can't merge into dev");

    const clean = harness([repo('api', pr()), repo('web', pr({ state: 'MERGED', mergeStateStatus: 'DIRTY' }), true)]);
    await clean.watch.tick();
    expect(clean.deps.tell).not.toHaveBeenCalled();

    const off = harness([repo('api', conflicting())], { ...ON, fixConflicts: false });
    await off.watch.tick();
    expect(off.deps.tell).not.toHaveBeenCalled();
    expect(off.watch.state('s1')?.repos[0].pr?.mergeStateStatus).toBe('DIRTY'); // still shown
  });

  it("someone else's PR is theirs to bring up to date, as its CI is", async () => {
    const h = harness([repo('api', conflicting('aaa', { author: 'dana' }))], ON, false, null, { viewer: vi.fn(async () => 'me') });
    await h.watch.tick();
    expect(h.deps.tell).not.toHaveBeenCalled();
  });

  it("a note that couldn't be delivered is tried again next time; a look-only watch (the dev server) tells nobody", async () => {
    const h = harness([repo('api', conflicting())]);
    h.deps.tell.mockRejectedValueOnce(new Error('down'));
    await h.watch.tick();
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(2);

    const look = harness([repo('api', conflicting())], ON, false, null, { lookOnly: true });
    await look.watch.tick();
    expect(look.deps.tell).not.toHaveBeenCalled();
  });

  it('without a known base it still says what to do', () => {
    expect(conflictMessage([{ repo: 'api', number: 3, base: null }], false)).toContain(
      "PR #3 can't merge into its base branch: merge its base branch from origin",
    );
  });
});

describe('PR watch: replies whose thread was resolved on GitHub go', () => {
  it('a sweep asks retireReplies with its check, and the Activity panel says what went; a report-only refresh does not', async () => {
    const activity = createActivityLog();
    const retireReplies = vi.fn(async () => ['PRRT_old']);
    const h = harness([repo('api', pr())], ON, false, null, { retireReplies, activity });
    await h.watch.refresh('s1', { act: false });
    expect(retireReplies).not.toHaveBeenCalled();
    await h.watch.tick();
    expect(retireReplies).toHaveBeenCalledWith('s1', expect.objectContaining({ repos: [expect.objectContaining({ name: 'api' })] }));
    const notes = activity.snapshot().recent.flatMap((r) => r.notes.map((n) => n.text));
    expect(notes.some((t) => t.includes('1 reply dropped: its thread was resolved on their host'))).toBe(true);
  });

  it("its failure is the check's business only: nothing else stops", async () => {
    const retireReplies = vi.fn(async () => Promise.reject(new Error('gh down')));
    const h = harness([repo('api', failing())], ON, false, null, { retireReplies });
    await h.watch.tick();
    expect(h.deps.tell).toHaveBeenCalledTimes(1); // the CI note still went
  });
});

describe('which sessions the PR watch looks at (watchable)', () => {
  const now = Date.parse('2026-10-28T12:00:00Z');
  const s = (over: Partial<WorktreeSession> = {}) =>
    ({
      target: 'straumur',
      branch: 'feat/api-key-origin',
      isGroup: true,
      paths: ['/wt/a'],
      createdAt: '',
      lastAccessedAt: '2026-10-20T00:00:00Z',
      ...over,
    }) as WorktreeSession;
  const io = (lastWrite = 0, exists = true) => ({ exists: () => exists, lastWriteMs: vi.fn(() => lastWrite) });

  it('entered five weeks ago but its Claude wrote today: watched (reported: its new review threads were never read)', () => {
    const entered = s({ lastAccessedAt: '2026-09-23T16:52:41Z' });
    expect(watchable(entered, now, io(Date.parse('2026-10-28T11:27:31Z')))).toBe(true);
    expect(watchable(entered, now, io(Date.parse('2026-09-24T00:00:00Z')))).toBe(false);
    expect(watchable(entered, now, io(0))).toBe(false);
  });

  it('entered lately: watched, with no transcript read; archived or gone from disk: never', () => {
    const recent = io(0);
    expect(watchable(s(), now, recent)).toBe(true);
    expect(recent.lastWriteMs).not.toHaveBeenCalled();
    expect(watchable(s({ archivedAt: '2026-10-27T00:00:00Z' }), now, io(now))).toBe(false);
    expect(watchable(s(), now, io(now, false))).toBe(false);
  });
});
