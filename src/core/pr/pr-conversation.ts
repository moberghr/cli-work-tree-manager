import { createHash } from 'node:crypto';
import type { PrDiscussionCommentWire } from '../api-types.js';
import { hostForRepo, type GitHost } from '../hosts/index.js';
import type { CommentResult } from '../hosts/types.js';
import type { CommandRunner } from '../platform/command-runner.js';
import { botName, DEFAULT_TRUSTED_BOTS, isTrusted } from './pr-review.js';
import type { SessionPrRecord } from './session-prs.js';
import type { SessionRepoRef } from './pr-replies.js';

/**
 * A pull request's CONVERSATION — its general comments (GitHub's issue comments on the PR, Azure DevOps' threads
 * with no file), not the review threads on lines (those are `dirigent pr reply` / `post`, pr-replies.ts) — read and
 * answered from the CLI (`dirigent pr comments`, `dirigent pr comment`).
 *
 * Reading goes through the host's `discussion` read (the same one the Reviews tab uses). Whose words may reach an
 * agent follows the PR watch (`isTrusted`, pr-review.ts): people with write access, and the bots in
 * `prWatch.trustedBots`. Anyone else's comment is listed — who, when, its link — but its text is withheld unless
 * asked for (`includeUntrusted`), and then marked: a drive-by account on a public repo can write anything there.
 *
 * Posting writes on the host in the user's name, so it follows the `dirigent pr post` rule (security.md §1.7): the CLI
 * first prints exactly what would be posted and `commentToken` of it; it posts only with that token, given once the
 * user said yes in the conversation. Pure but for the host calls (core never prints: §2.7).
 */

/** The longest comment posted (GitHub's own limit is 65,536 characters). */
export const MAX_COMMENT_CHARS = 60_000;

/** Where a PR is: the repo's alias and folder, its host, its number. */
export interface PrTarget {
  repo: string;
  path: string;
  number: number;
  host: GitHost;
  /** The repo's id on its host (GitHub: `owner/name`); null when its origin can't be read. */
  repoId: string | null;
}

/** A conversation comment as listed: trusted or not, its text withheld when not (unless asked for). */
export interface ConversationComment extends Omit<PrDiscussionCommentWire, 'body'> {
  trusted: boolean;
  /** Absent: withheld (not someone the PR watch trusts; `--untrusted` shows it). */
  body?: string;
}

export interface Conversation {
  repo: string;
  number: number;
  host: string;
  comments: ConversationComment[];
  /** How many untrusted comments' text was withheld. */
  withheld: number;
  /** The host's list stopped at its limit: there is more on the host. */
  more?: true;
}

/** The PR of a repo by alias: its folder from config, its host from its origin. */
export function prTarget(repos: Record<string, string>, alias: string, number: number): PrTarget | { error: string } {
  const path = Object.hasOwn(repos, alias) ? repos[alias] : undefined;
  if (!path) return { error: `No repo called ${alias} (dirigent config lists them).` };
  return targetAt(alias, path, number);
}

function targetAt(alias: string, path: string, number: number): PrTarget {
  const { host, origin } = hostForRepo(path);
  return { repo: alias, path, number, host, repoId: origin ? host.repoId(origin) : null };
}

/**
 * The session's one open PR, when it has exactly one on its repos: what `dirigent pr comments` / `comment` act on with no
 * repo and number. Otherwise why not (none, or which to name).
 */
export function sessionPrTarget(prs: SessionPrRecord[], repos: SessionRepoRef[]): PrTarget | { error: string } {
  const open = prs.flatMap((p) => {
    if (p.final) return [];
    const repo = repos.find((r) => r.github && p.repoId && r.github.toLowerCase() === p.repoId.toLowerCase());
    return repo ? [{ repo, number: p.number }] : [];
  });
  if (open.length === 0) return { error: 'This session has no open pull request Dirigent knows of: name it, <repo> <number>.' };
  if (open.length > 1)
    return {
      error: `This session has ${open.length} open pull requests: name one (${open.map((o) => `${o.repo.name} ${o.number}`).join(', ')}).`,
    };
  return targetAt(open[0]!.repo.name, open[0]!.repo.path, open[0]!.number);
}

/** The PR's conversation comments, each marked trusted or not; untrusted text withheld unless `includeUntrusted`. */
export async function readConversation(
  t: PrTarget,
  run: CommandRunner,
  opts: { trustedBots?: readonly string[]; includeUntrusted?: boolean } = {},
): Promise<{ ok: true; conversation: Conversation } | { ok: false; error: string }> {
  const r = await t.host.discussion(run, t.path, t.number).catch((err: Error) => ({ ok: false as const, error: err.message }));
  if (!r.ok) return { ok: false, error: `couldn't read ${t.repo} PR #${t.number} on ${t.host.name}: ${r.error}` };
  const bots = new Set((opts.trustedBots ?? DEFAULT_TRUSTED_BOTS).map(botName));
  let withheld = 0;
  const comments = r.discussion.comments.map((c): ConversationComment => {
    const trusted = isTrusted({ association: c.association ?? '', author: c.author }, bots);
    const { body, ...rest } = c;
    if (trusted || opts.includeUntrusted) return { ...rest, trusted, body };
    withheld++;
    return { ...rest, trusted };
  });
  return {
    ok: true,
    conversation: {
      repo: t.repo,
      number: t.number,
      host: t.host.name,
      comments,
      withheld,
      ...(r.discussion.more ? { more: true as const } : {}),
    },
  };
}

/** Why this text can't be posted; null when it can. */
export function commentRefusal(body: string): string | null {
  if (!body.trim()) return 'The comment is empty.';
  if (body.length > MAX_COMMENT_CHARS) return `The comment is ${body.length} characters; at most ${MAX_COMMENT_CHARS} are posted.`;
  return null;
}

/**
 * A short token for exactly what would be posted — the host, the repo on it, the PR, the text: `--yes <token>` posts
 * only while it still hashes the same, so what goes out is what the user said yes to.
 */
export function commentToken(t: PrTarget, body: string): string {
  const what = { host: t.host.id, repo: t.repoId ?? t.repo, number: t.number, body };
  return createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 12);
}

/** Post it, in the user's name: only with the token of the preview the user said yes to (else nothing is asked). */
export async function postConversationComment(
  t: PrTarget,
  body: string,
  token: string,
  run: CommandRunner,
): Promise<CommentResult | { ok: false; error: string; stale: true }> {
  const refused = commentRefusal(body);
  if (refused) return { ok: false, error: refused };
  if (token !== commentToken(t, body)) return { ok: false, error: 'the token is not the one of this comment', stale: true };
  return t.host
    .comment(run, t.path, t.number, body)
    .catch((err: Error) => ({ ok: false as const, error: err.message, inDoubt: true as const }));
}
