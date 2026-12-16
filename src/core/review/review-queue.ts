import type { CommandRunner } from '../platform/command-runner.js';
import type { GitHost, HostResult, OpenPr } from '../hosts/types.js';
import type { PrDiscussionWire, PrReviewWire, ReviewMode, ReviewStatus } from '../api-types.js';
import type { ActivityLog } from '../platform/activity.js';
import type { KindRule } from './change-kinds.js';
import type { PreparedPr } from './review-source.js';
import type { ReviewTreeAt } from './review-tree.js';
import { buildReview, kindsOf, linesWorthReading, reviewPrompt, splitIgnored, type ReviewMeta } from './review-build.js';
import { alsoPoints } from './local-review.js';
import { attentionItems } from './review-plan.js';
import { carryForward, isStaleRunning, preparedOn } from './review-submit.js';
import { narrower, type ReviewShown, type ShownAs } from './review-config.js';
import { DISCUSSION_OPEN_MIN_MS, discussionDue } from './review-discussion.js';

/**
 * The review queue (#64): which open PRs get a review prepared, and when.
 * Policy with its I/O passed in (dirigent web wires git, the host, the agent,
 * state.db).
 *
 * - Per project (a repo or a group, config `reviews.projects`): `all` open
 *   PRs (the default), only those `asked` of you by name, or `off`. Never
 *   your own PRs, never drafts: a review is for what others ask you to read.
 * - A review is for one head commit — the one the host's list names
 *   (`listedHead`): a new push queues it again; the same head is never done
 *   twice. Your drafts, what you posted and submitted carry over to the
 *   review prepared again (`carryForward`).
 * - Automatic reviews spend the user's agent plan: one at a time, at most
 *   `maxPerDay` a day when config sets one (one held by the cap is picked up
 *   when the day allows), and a PR over `maxLines` changed lines worth reading (generated and mechanical files
 *   left out: `linesWorthReading`, counted once its diff is fetched) waits for a
 *   click — by the list's size, or, for a host whose list has none, the
 *   fetched diff's (`runNow` ignores both: the user asked).
 * - Who you are must be known: without it the project is left for that
 *   sweep (your own PRs would be reviewed, or every `asked` one skipped).
 * - Reviews of PRs no longer open go, with their fetched code — only from a
 *   complete list (one at its limit drops nothing).
 * - A review left `running` (dirigent web stopped meanwhile) is prepared again.
 * - The PR's existing discussion (its host's threads, reviews, comments) is
 *   read with each preparation — the AI step is given it — and again when the
 *   PR moves on the host (its list's `updatedAt`), when its host can't say and
 *   it's half an hour old, and when the review is opened (at most once a
 *   minute: `refreshDiscussion`). At most `DISCUSSIONS_PER_SWEEP` a sweep. A
 *   host that refuses for its API limit is asked for none for 10 minutes
 *   (the last read stays).
 * Each decision is noted in the Activity panel with its reason.
 */

export interface ReviewProject {
  alias: string;
  path: string;
  mode: ReviewMode;
}

export interface ReviewStore {
  read(repo: string, number: number): PrReviewWire | null;
  /** Change a stored review in one transaction; null when there is none (nothing written). */
  update(repo: string, number: number, change: (r: PrReviewWire) => PrReviewWire): PrReviewWire | null;
  /** Read and write one review in one transaction: `change` gets what is stored (null: none). */
  upsert(repo: string, number: number, change: (was: PrReviewWire | null) => PrReviewWire): PrReviewWire;
  all(): PrReviewWire[];
  /** Drop the reviews of PRs no longer open (repos asked only): the ones dropped. */
  keepOnly(repos: string[], open: Set<string>): Array<{ repo: string; number: number }>;
}

export interface ReviewQueueDeps {
  projects: () => ReviewProject[];
  hostOf: (repoPath: string) => GitHost;
  run: CommandRunner;
  prepare: (repoPath: string, host: GitHost, pr: { number: number; base: string }) => Promise<HostResult<PreparedPr>>;
  /** A review gone: its fetched code goes too (`refs/work/review/<n>`). */
  dropRef?: (repoPath: string, number: number) => Promise<void>;
  /** The summarising agent's one-shot run (`runInternal`); absent: no AI step, stories by folder. */
  agent?: (prompt: string) => Promise<string | null>;
  /**
   * The AI step read-only in a temporary checkout of the PR at its head (review-tree.ts, `runInternalReadOnly`),
   * tried before `agent`: null when the agent has no read-only mode; `answer` null when the run gave none (`why`) —
   * either way `agent` then reads the diff alone. `skipped`: not run at all (the installed agent isn't one its
   * read-only mode was measured on), `why` says so.
   */
  agentInCheckout?: (at: ReviewTreeAt, prompt: string) => Promise<{ answer: string | null; why?: string; skipped?: boolean } | null>;
  /** What the checkout run's prompt says of its folder in its agent's words (`oneShot.readOnly.promptLines`); null: none. */
  checkoutLines?: () => string[] | null;
  /** Remove the temporary checkouts a stopped run left: once, before the first sweep's reviews (review-tree.ts). */
  sweepTrees?: () => Promise<{ swept: string[]; failed: string[] }>;
  rules?: () => KindRule[];
  /** What reviews of this project are told to pay attention to (review-focus.ts); absent: nothing. */
  attention?: (alias: string) => string[];
  store: ReviewStore;
  /** Your own PRs, drafts, and those not asking you: hidden, listed or reviewed (config `reviews.own` …); absent: hidden. */
  shown?: () => ReviewShown;
  /** `maxPerDay` null: no daily cap. */
  limits: () => { maxPerDay: number | null; maxLines: number };
  /** Something changed: tell the dashboard. */
  changed: () => void;
  now?: () => Date;
  activity?: ActivityLog;
}

export interface ReviewQueue {
  /** Look at every project's open PRs, queue what's new, and prepare the queue. */
  sweep(): Promise<void>;
  /** Prepare this PR now (the user's click): whatever its size, whatever the day's count. */
  /** `also`: what this one review should pay attention to, beside the set points (your words, a point a line). */
  runNow(repo: string, number: number, also?: string): Promise<HostResult<{ review: PrReviewWire }>>;
  /**
   * Read the PR's discussion again (the review was opened): not when it was read in the last minute, nor while its
   * host rests after its API limit — then the review as it stands. An error only when there's no such review.
   */
  refreshDiscussion(repo: string, number: number): Promise<HostResult<{ review: PrReviewWire }>>;
}

/** How long a host that refused for its API limit is asked for no discussion. */
export const DISCUSSION_REST_MS = 10 * 60_000;
/** The most discussions a sweep reads again (each is one call to the host). */
export const DISCUSSIONS_PER_SWEEP = 10;

/** A review not prepared yet: what is known of the PR, and where it stands. Pure. */
export function placeholder(meta: ReviewMeta, status: ReviewStatus, why: string | null, now: Date, size?: OpenPr): PrReviewWire {
  return {
    ...meta,
    listedHead: meta.headSha,
    status,
    why,
    at: now.toISOString(),
    size: { files: 0, added: size?.additions ?? 0, deleted: size?.deletions ?? 0 },
    files: [],
    tests: { list: [], counts: { added: 0, changed: 0, removed: 0, skipped: 0 }, gaps: [], covers: {}, unitOnlyForSchema: false },
    stories: [],
    unstoried: [],
    drafts: [],
    asserts: {},
    aiStep: 'none',
  };
}

/**
 * A review's new status, keeping what it holds (your drafts, what you submitted) until it's prepared again: only
 * where it stands, for which head, and why it waits change. Pure.
 */
export function withStatus(
  was: PrReviewWire | null,
  meta: ReviewMeta,
  status: ReviewStatus,
  why: string | null,
  now: Date,
  opts: { size?: OpenPr; held?: PrReviewWire['held']; diffSize?: PrReviewWire['size'] } = {},
): PrReviewWire {
  if (!was) {
    const fresh = placeholder(meta, status, why, now, opts.size);
    return { ...fresh, ...(opts.diffSize ? { size: opts.diffSize } : {}), ...(opts.held ? { held: opts.held } : {}) };
  }
  const { held: _old, ...rest } = was;
  return {
    ...rest,
    ...meta,
    // The head a prepared review was read at stays while its content (files, lines, drafts) stands, until it's
    // prepared again: a submit goes at the commit its lines are from. The listed one is what a sweep compares.
    headSha: was.preparedAt ? was.headSha : meta.headSha,
    listedHead: meta.headSha,
    status,
    why,
    at: now.toISOString(),
    // The list's size for the new head, when it has one (Azure DevOps' says nothing: the last known stays).
    ...(opts.diffSize
      ? { size: opts.diffSize }
      : opts.size && opts.size.additions + opts.size.deletions > 0
        ? { size: { files: was.size.files, added: opts.size.additions, deleted: opts.size.deletions } }
        : {}),
    ...(opts.held ? { held: opts.held } : {}),
  };
}

/** A row that only lists the PR for your click (`held: 'listed'`): nothing prepared in it. */
const onlyListed = (r: PrReviewWire | null): boolean => r?.status === 'waiting' && r.held === 'listed';

const isMine = (pr: OpenPr, me: string | null) => !!me && pr.author.toLowerCase() === me;

/**
 * Which of a project's open PRs it reviews by itself (`take`), which it only lists for your click (`list`), and which
 * it leaves out (`left`), each not taken with why. Your own PRs, drafts and — in a project reviewing only those asking
 * you — the rest are each as config says (`ReviewShown`, hidden by default); a draft of yours as the narrower of the
 * two. Pure.
 */
export function candidates(
  prs: OpenPr[],
  mode: ReviewMode,
  viewer: string | null,
  shown: ReviewShown = { own: 'hide', drafts: 'hide', notAsked: 'hide' },
): { take: OpenPr[]; list: Array<{ pr: OpenPr; why: string }>; left: Array<{ pr: OpenPr; why: string }> } {
  const me = viewer?.toLowerCase() ?? null;
  const take: OpenPr[] = [];
  const list: Array<{ pr: OpenPr; why: string }> = [];
  const left: Array<{ pr: OpenPr; why: string }> = [];
  for (const pr of prs) {
    if (mode === 'off') {
      left.push({ pr, why: 'reviews are off for this project' });
      continue;
    }
    const mine = isMine(pr, me);
    const asksMe = !!me && pr.requested.some((r) => r.toLowerCase() === me);
    // Each thing that holds it back, with what config makes of it; nothing: reviewed as every PR is.
    const holds: Array<{ as: ShownAs; why: string }> = [];
    if (mine) holds.push({ as: shown.own, why: 'your own' });
    else if (mode === 'asked' && !asksMe)
      holds.push({ as: shown.notAsked, why: "doesn't ask for your review (this project reviews only those)" });
    if (pr.isDraft) holds.push({ as: shown.drafts, why: 'a draft' });
    if (!holds.length) {
      take.push(pr);
      continue;
    }
    const as = holds.map((h) => h.as).reduce(narrower);
    const why = holds.map((h) => h.why).join(', ');
    if (as === 'review') take.push(pr);
    else if (as === 'list') list.push({ pr, why });
    else left.push({ pr, why });
  }
  return { take, list, left };
}

/**
 * A stored review still stands for this listed PR: nothing to do. The same head (as listed, or as fetched) prepared,
 * failed, or waiting for your click — not one queued, one held only by a day's cap, or one left running by a run
 * that stopped. Pure.
 */
export function upToDate(was: PrReviewWire | null, pr: OpenPr, now: Date, active: boolean): boolean {
  if (!was) return false;
  const same = (was.listedHead ?? was.headSha) === pr.headSha || was.headSha === pr.headSha;
  if (!same) return false;
  if (was.status === 'queued') return false;
  if (was.status === 'waiting' && was.held === 'cap') return false;
  // Only listed before (config now reviews it by itself): prepared.
  if (onlyListed(was)) return false;
  // Held for its size by the list alone, never fetched (no files counted: from before the limit counted only the
  // lines worth reading): fetched now, and held again only if those are over it.
  if (was.status === 'waiting' && was.held === 'size' && !was.size.files) return false;
  if (was.status === 'running') return active || !isStaleRunning(was, now);
  return true;
}

const metaOf = (repo: string, host: GitHost, pr: OpenPr, viewer: string | null): ReviewMeta => ({
  repo,
  number: pr.number,
  title: pr.title,
  url: pr.url,
  author: pr.author,
  branch: pr.branch,
  base: pr.base,
  headSha: pr.headSha,
  ...(host.id === 'github' ? {} : { host: host.id }),
  ...(pr.fork ? { fork: true as const } : {}),
  ...(isMine(pr, viewer?.toLowerCase() ?? null) ? { mine: true as const } : {}),
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `how`: whether the AI step read the PR in a checkout or the diff alone (none when it wasn't asked). */
type Prepared = HostResult<{ review: PrReviewWire; how?: string }> | { ok: false; error: string; held: true };

export function createReviewQueue(deps: ReviewQueueDeps): ReviewQueue {
  const now = () => deps.now?.() ?? new Date();
  let sweeping: Promise<void> | null = null;
  /** The temporary checkouts a stopped run left are swept at the first sweep. */
  let treesSwept = false;
  /** The reviews this queue is preparing now (a `running` row not among them was left by a run that stopped). */
  const active = new Set<string>();
  /** One review at a time, the user's clicks included. */
  let chain: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(f: () => Promise<T>): Promise<T> => {
    const p = chain.then(f, f);
    chain = p.catch(() => undefined);
    return p;
  };
  const key = (repo: string, n: number) => `${repo}#${n}`;
  /** Hosts resting after their API limit (id → until when, ms): asked for no discussion meanwhile. */
  const restingUntil = new Map<string, number>();
  const resting = (host: GitHost) => (restingUntil.get(host.id) ?? 0) > now().getTime();

  /**
   * The PR's discussion as its host has it now: null (with why) when it can't be read — its host rests, or the read
   * failed (a refusal for the API limit rests the host). `updatedAt`: the host list's, when the read itself says none.
   */
  async function readDiscussion(
    project: ReviewProject,
    host: GitHost,
    number: number,
    updatedAt: string | undefined,
  ): Promise<{ discussion: PrDiscussionWire | null; why?: string }> {
    if (resting(host)) return { discussion: null, why: `${host.name}'s API limit is spent; resting` };
    const got = await host.discussion(deps.run, project.path, number).catch((err: Error) => ({ ok: false as const, error: err.message }));
    if (!got.ok) {
      if (host.rateLimited(got.error)) {
        restingUntil.set(host.id, now().getTime() + DISCUSSION_REST_MS);
        return {
          discussion: null,
          why: `${host.name} says its API limit is spent (${got.error}): resting ${DISCUSSION_REST_MS / 60_000} min`,
        };
      }
      return { discussion: null, why: got.error };
    }
    const when = got.discussion.updatedAt ?? updatedAt;
    return { discussion: { ...got.discussion, ...(when ? { updatedAt: when } : {}), at: now().toISOString() } };
  }

  const setStatus = (meta: ReviewMeta, status: ReviewStatus, why: string | null, opts: Parameters<typeof withStatus>[5] = {}) =>
    deps.store.upsert(meta.repo, meta.number, (was) => withStatus(was, meta, status, why, now(), opts));

  /**
   * The AI step: read-only in a temporary checkout of the PR when the agent can (`agentInCheckout`), else — or when
   * that run gave no answer — the diff alone (`agent`). `answer` undefined: not asked (no agent, no Logic files).
   * `how`: which it was, for the Activity note.
   */
  async function aiStep(
    project: ReviewProject,
    at: ReviewMeta,
    prepared: PreparedPr,
    rules: KindRule[] | undefined,
    discussion: PrDiscussionWire | undefined,
    also?: string,
  ): Promise<{ answer: string | null | undefined; how?: string; attention?: string[] }> {
    if (!deps.agent) return { answer: undefined };
    const kinds = kindsOf(prepared.files, prepared.extras, rules);
    // This review's own points first (what you asked just now), then the ones set for every review of the project.
    const attention = attentionItems(alsoPoints(also), deps.attention?.(project.alias));
    const said = { ...(discussion ? { discussion } : {}), ...(attention.length ? { attention } : {}) };
    const prompt = reviewPrompt(at, prepared.files, kinds, said);
    if (!prompt) return { answer: undefined };
    let fellBack = 'the agent has no read-only mode';
    const lines = deps.checkoutLines?.() ?? null;
    if (deps.agentInCheckout && lines) {
      const inTree = await deps
        .agentInCheckout(
          { repoPath: project.path, alias: project.alias, number: at.number, headSha: at.headSha },
          reviewPrompt(at, prepared.files, kinds, { checkout: lines, ...said }) ?? prompt,
        )
        .catch((err: Error): { answer: null; why: string; skipped?: boolean } => ({ answer: null, why: err.message }));
      // Its note (a checkout that wouldn't go) is kept for Activity, answer or not.
      if (inTree?.answer)
        return { answer: inTree.answer, attention, how: `read in a temporary checkout of the PR${inTree.why ? ` (${inTree.why})` : ''}` };
      if (inTree?.skipped) fellBack = inTree.why ?? 'the checkout run was skipped';
      else if (inTree) fellBack = `the checkout run gave no answer${inTree.why ? `: ${inTree.why}` : ''}`;
    }
    const answer = await deps.agent(prompt).catch(() => null);
    return { answer, attention, how: `read from the diff alone (${fellBack})` };
  }

  /** Prepare one PR. `auto`: the sweep's (the size limit applies to the fetched diff too); your click ignores it. */
  async function prepareOne(
    project: ReviewProject,
    meta: ReviewMeta,
    size: OpenPr | undefined,
    auto: boolean,
    note?: (text: string, level?: 'info' | 'action' | 'warn') => void,
    also?: string,
  ): Promise<Prepared> {
    const k = key(meta.repo, meta.number);
    active.add(k);
    try {
      const host = deps.hostOf(project.path);
      setStatus(meta, 'running', null, { size });
      deps.changed();
      const prepared = await deps
        .prepare(project.path, host, { number: meta.number, base: meta.base })
        .catch((err: Error): HostResult<PreparedPr> => ({ ok: false, error: err.message }));
      if (!prepared.ok) {
        setStatus(meta, 'failed', prepared.error);
        deps.changed();
        return { ok: false, error: prepared.error };
      }
      const added = prepared.files.reduce((n, f) => n + f.added, 0);
      const deleted = prepared.files.reduce((n, f) => n + f.deleted, 0);
      const allFiles = prepared.files.length;
      // Designer files are left out altogether: not read, not counted, only named on the overview.
      const split = splitIgnored(prepared.files);
      const prep = { ...prepared, files: split.files };
      const { maxLines } = deps.limits();
      const rules = deps.rules?.();
      // The limit counts what a reader reads: generated and mechanical files (a migration's designer) aren't.
      const worth = linesWorthReading(prep.files, prep.extras, rules);
      if (auto && worth > maxLines) {
        const total = added + deleted;
        const why = `${plural(worth, 'changed line')} to read${worth < total ? ` (of ${total})` : ''}: over the size limit (${maxLines}), so it waits for your click`;
        setStatus(meta, 'waiting', why, { held: 'size', diffSize: { files: allFiles, added, deleted } });
        deps.changed();
        return { ok: false, error: why, held: true };
      }
      // The fetched head (a push since the list moved it); the listed one stays what the next sweep compares.
      const at = { ...meta, headSha: prepared.headSha || meta.headSha };
      // What's already said on the PR, for the AI step and the tab; when it can't be read, the last read stays.
      const read = await readDiscussion(project, host, meta.number, size?.updatedAt);
      const discussion = read.discussion ?? deps.store.read(meta.repo, meta.number)?.discussion;
      if (!read.discussion)
        note?.(
          `${meta.repo} #${meta.number}: couldn't read its discussion (${read.why}); ${discussion ? 'the last read stays' : 'none shown'}`,
          'warn',
        );
      const { answer, how, attention } = await aiStep(project, at, prep, rules, discussion, also);
      const fresh: PrReviewWire = {
        ...buildReview(at, prep.files, prep.extras, answer, {
          rules,
          ignored: split.ignored,
          now: now(),
          notAskedWhy: deps.agent ? undefined : 'no agent for the AI step: stories are by folder',
          // What it was asked to pay attention to: said on the review (only when the AI step ran with it).
          ...(attention?.length ? { attention } : {}),
        }),
        listedHead: meta.headSha,
        mergeBase: prepared.mergeBase,
        preparedAt: now().toISOString(),
        ...(read.discussion ? { discussion: read.discussion } : {}),
      };
      // Read and written in one transaction: a draft you add meanwhile is carried over, never overwritten.
      const review = deps.store.upsert(meta.repo, meta.number, (was) => carryForward(was, fresh, now()));
      deps.changed();
      return { ok: true, review, ...(how ? { how } : {}) };
    } catch (err) {
      // Whatever threw, the row doesn't stay `running` (its button would stay disabled for good).
      const error = `couldn't prepare it: ${(err as Error).message}`;
      setStatus(meta, 'failed', error);
      deps.changed();
      return { ok: false, error };
    } finally {
      active.delete(k);
    }
  }

  async function sweepNow(): Promise<void> {
    const run = deps.activity?.start('reviews', 'Preparing PR reviews');
    const note = (text: string, level: 'info' | 'action' | 'warn' = 'info') => run?.note(text, { level });
    const { maxPerDay } = deps.limits();
    const asked: string[] = [];
    const open = new Set<string>();
    const paths = new Map<string, string>();
    const todo: Array<{ project: ReviewProject; meta: ReviewMeta; pr: OpenPr }> = [];
    const talk: Array<{ project: ReviewProject; host: GitHost; pr: OpenPr }> = [];
    try {
      if (!treesSwept && deps.sweepTrees) {
        treesSwept = true;
        // In the one-at-a-time chain: never while a click's review reads its checkout.
        const left = await oneAtATime(deps.sweepTrees).catch((err: Error) => {
          note(`couldn't sweep the temporary checkouts: ${err.message}`, 'warn');
          return { swept: [], failed: [] };
        });
        if (left.swept.length)
          note(`removed ${plural(left.swept.length, 'temporary PR checkout')} a stopped run left: ${left.swept.join(', ')}`, 'action');
        if (left.failed.length)
          note(`couldn't remove ${plural(left.failed.length, 'temporary PR checkout')}: ${left.failed.join(', ')}`, 'warn');
      }
      for (const project of deps.projects()) {
        if (project.mode === 'off') continue;
        paths.set(project.alias, project.path);
        const host = deps.hostOf(project.path);
        const list = await host.openPrs(deps.run, project.path).catch((err: Error) => ({ ok: false as const, error: err.message }));
        if (!list.ok) {
          note(`${project.alias}: couldn't list its open PRs (${list.error}); keeping what it had`, 'warn');
          continue;
        }
        // A list at its limit may have left open PRs out: their reviews aren't dropped as if closed.
        if (list.more) note(`${project.alias}: more open PRs than one listing returns; keeping the reviews of those not listed`, 'warn');
        else asked.push(project.alias);
        for (const pr of list.prs) open.add(key(project.alias, pr.number));
        const viewer = await host.viewer(deps.run, project.path).catch(() => null);
        if (!viewer) {
          // Without who you are, your own PRs would be reviewed — or, asked-only, none: try again next sweep.
          note(`${project.alias}: couldn't tell who you are on ${host.name}; its PRs wait for the next sweep`, 'warn');
          continue;
        }
        const { take, list: listed, left } = candidates(list.prs, project.mode, viewer, deps.shown?.());
        if (left.length) note(`${project.alias}: left out ${left.map((l) => `#${l.pr.number} (${l.why})`).join(', ')}`);
        // Hidden again (config changed): a row that only listed it goes; a review you had prepared stays until it closes.
        for (const l of left) if (onlyListed(deps.store.read(project.alias, l.pr.number))) open.delete(key(project.alias, l.pr.number));
        // Shown, not reviewed by itself: a row that waits for your click. One you prepared, or failed, stays as it is.
        for (const l of listed) {
          const k = key(project.alias, l.pr.number);
          const was = deps.store.read(project.alias, l.pr.number);
          if (active.has(k) || (was && !(was.status === 'queued' || was.status === 'waiting'))) continue;
          if (was && onlyListed(was) && (was.listedHead ?? was.headSha) === l.pr.headSha) continue;
          setStatus(metaOf(project.alias, host, l.pr, viewer), 'waiting', l.why, {
            size: l.pr,
            held: 'listed',
          });
        }
        for (const pr of take) {
          const was = deps.store.read(project.alias, pr.number);
          if (upToDate(was, pr, now(), active.has(key(project.alias, pr.number)))) {
            // Prepared for this head: only its discussion may be read again (the PR moved, or it's old).
            if (was?.status === 'ready' && discussionDue(was.discussion, pr.updatedAt, now())) talk.push({ project, host, pr });
            continue;
          }
          const meta = metaOf(project.alias, host, pr, viewer);
          // Over the limit as listed: prepared all the same, and held after the fetch only when the lines worth
          // reading are (generated files — a migration's designer — don't count; the list can't tell them apart).
          // A head held so stays held (`upToDate`): one fetch per push.
          if (was?.status === 'running') note(`${project.alias} #${pr.number}: left preparing by a run that stopped; again`, 'warn');
          setStatus(meta, 'queued', null, { size: pr });
          todo.push({ project, meta, pr });
        }
      }
      const gone = deps.store.keepOnly(asked, open);
      if (gone.length) note(`${plural(gone.length, 'review')} of PRs no longer open dropped`);
      for (const g of gone) {
        const at = paths.get(g.repo);
        if (at) await deps.dropRef?.(at, g.number).catch(() => undefined);
      }
      deps.changed();
      for (const t of todo) {
        if (maxPerDay !== null && preparedOn(deps.store.all(), now()) >= maxPerDay) {
          setStatus(t.meta, 'waiting', `today's ${maxPerDay} automatic reviews are done: it waits for tomorrow, or your click`, {
            size: t.pr,
            held: 'cap',
          });
          note(`${t.project.alias} #${t.pr.number}: today's cap of ${maxPerDay} reached; waits`);
          continue;
        }
        const r = await oneAtATime(() => prepareOne(t.project, t.meta, t.pr, true, note));
        if (r.ok)
          note(
            `${t.project.alias} #${t.pr.number}: prepared — ${plural(r.review.stories.length, 'story', 'stories')}, ${plural(r.review.tests.gaps.length, 'untested change')}${r.review.why ? ` (${r.review.why})` : ''}${r.how ? `; ${r.how}` : ''}`,
            'action',
          );
        else if ('held' in r) note(`${t.project.alias} #${t.pr.number}: ${r.error}`);
        else note(`${t.project.alias} #${t.pr.number}: couldn't prepare it (${r.error})`, 'warn');
      }
      let read = 0;
      for (const t of talk.slice(0, DISCUSSIONS_PER_SWEEP)) {
        const got = await readDiscussion(t.project, t.host, t.pr.number, t.pr.updatedAt);
        if (!got.discussion) {
          note(`${t.project.alias} #${t.pr.number}: couldn't read its discussion again (${got.why}); the last read stays`, 'warn');
          continue;
        }
        const discussion = got.discussion;
        if (deps.store.update(t.project.alias, t.pr.number, (r) => ({ ...r, discussion }))) read++;
      }
      if (talk.length > DISCUSSIONS_PER_SWEEP)
        note(`${talk.length - DISCUSSIONS_PER_SWEEP} more discussions to read again: the next sweep`);
      if (read) note(`read the discussion of ${plural(read, 'PR')} again (moved on the host, or half an hour old)`);
      deps.changed();
      run?.done(todo.length ? `${plural(todo.length, 'PR')} looked at` : read ? `${plural(read, 'discussion')} read again` : 'nothing new');
    } catch (err) {
      run?.fail((err as Error).message);
    }
  }

  return {
    sweep() {
      // One sweep at a time: a second asker gets the one running.
      sweeping ??= sweepNow().finally(() => {
        sweeping = null;
      });
      return sweeping;
    },
    async runNow(repo, number, also) {
      const project = deps.projects().find((p) => p.alias === repo);
      if (!project) return { ok: false, error: `${repo} isn't one of your repos` };
      const host = deps.hostOf(project.path);
      const list = await host.openPrs(deps.run, project.path).catch((err: Error) => ({ ok: false as const, error: err.message }));
      if (!list.ok) return { ok: false, error: list.error };
      const pr = list.prs.find((p) => p.number === number);
      if (!pr) return { ok: false, error: `#${number} isn't an open pull request of ${repo}` };
      // Yours as the sweep that listed it found (no wait for who you are here: the click goes in line at once).
      const meta = { ...metaOf(repo, host, pr, null), ...(deps.store.read(repo, number)?.mine ? { mine: true as const } : {}) };
      const run = deps.activity?.start('reviews', `Preparing the review of ${repo} #${number}`);
      const note = (text: string, level: 'info' | 'action' | 'warn' = 'info') => run?.note(text, { level });
      const r = await oneAtATime(() => prepareOne(project, meta, pr, false, note, also));
      if (r.ok) run?.done(`prepared${r.how ? `; ${r.how}` : ''}`);
      else run?.fail(r.error);
      return r.ok ? { ok: true, review: r.review } : { ok: false, error: r.error };
    },
    async refreshDiscussion(repo, number) {
      const was = deps.store.read(repo, number);
      if (!was) return { ok: false, error: `no review of ${repo} #${number}` };
      const project = deps.projects().find((p) => p.alias === repo);
      if (!project || was.status !== 'ready') return { ok: true, review: was };
      const age = was.discussion ? now().getTime() - Date.parse(was.discussion.at) : Infinity;
      if (age >= 0 && age < DISCUSSION_OPEN_MIN_MS) return { ok: true, review: was };
      const host = deps.hostOf(project.path);
      const got = await readDiscussion(project, host, number, undefined);
      if (!got.discussion) {
        deps.activity?.start('reviews', `Reading the discussion of ${repo} #${number}`).fail(got.why ?? "couldn't read it");
        return { ok: true, review: was };
      }
      const discussion = got.discussion;
      const next = deps.store.update(repo, number, (r) => ({ ...r, discussion }));
      if (next) deps.changed();
      return { ok: true, review: next ?? was };
    },
  };
}
