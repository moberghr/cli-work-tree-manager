import type { ReviewMode } from '../api-types.js';

/**
 * PURE — which repos get automatic reviews, and the limits (#64). A project
 * is a repo alias or a group; a repo's own setting wins, then the first
 * group (in config order) that names it and has one, then `all`.
 */

/** No daily cap unless config sets one (`reviews.maxPerDay`): a new head is reviewed whenever it comes. */
export const DEFAULT_MAX_PER_DAY: number | null = null;
export const DEFAULT_MAX_LINES = 3000;

export interface ReviewConfig {
  repos: Record<string, string>;
  groups?: Record<string, string[]>;
  reviews?: {
    projects?: Record<string, ReviewMode>;
    maxPerDay?: number;
    maxLines?: number;
    own?: ShownAs;
    drafts?: ShownAs;
    notAsked?: ShownAs;
  };
}

/** A repo's mode, and where it comes from (its own setting, a group's, or the default). */
export function reviewModeOf(
  alias: string,
  config: ReviewConfig,
): { mode: ReviewMode; from: 'repo' | 'group' | 'default'; group?: string } {
  const set = config.reviews?.projects ?? {};
  if (set[alias]) return { mode: set[alias], from: 'repo' };
  for (const [group, members] of Object.entries(config.groups ?? {}))
    if (members.includes(alias) && set[group]) return { mode: set[group], from: 'group', group };
  return { mode: 'all', from: 'default' };
}

/** Every enrolled repo with its mode: what the queue sweeps. */
export function reviewProjects(config: ReviewConfig): Array<{ alias: string; path: string; mode: ReviewMode }> {
  return Object.entries(config.repos).map(([alias, path]) => ({ alias, path, mode: reviewModeOf(alias, config).mode }));
}

export function reviewLimits(config: Pick<ReviewConfig, 'reviews'>): { maxPerDay: number | null; maxLines: number } {
  return {
    maxPerDay: config.reviews?.maxPerDay ?? DEFAULT_MAX_PER_DAY,
    maxLines: config.reviews?.maxLines ?? DEFAULT_MAX_LINES,
  };
}

/**
 * What becomes of a kind of PR the Reviews tab leaves out by default: hidden, listed (prepared on your click), or
 * reviewed by itself like the rest. Showing and reviewing are apart: a PR may be on the tab without spending a run.
 */
export type ShownAs = 'hide' | 'list' | 'review';
export const SHOWN_AS: readonly ShownAs[] = ['hide', 'list', 'review'];
export const isShownAs = (v: unknown): v is ShownAs => v === 'hide' || v === 'list' || v === 'review';
export const isShownKind = (v: unknown): v is keyof ReviewShown => v === 'own' || v === 'drafts' || v === 'notAsked';

/** Your own PRs, drafts, and those not asking you (in a project reviewing only those that do): each hidden unless config says. */
export interface ReviewShown {
  own: ShownAs;
  drafts: ShownAs;
  notAsked: ShownAs;
}

export function reviewShown(config: Pick<ReviewConfig, 'reviews'>): ReviewShown {
  const of = (v: unknown): ShownAs => (isShownAs(v) ? v : 'hide');
  return { own: of(config.reviews?.own), drafts: of(config.reviews?.drafts), notAsked: of(config.reviews?.notAsked) };
}

/** The narrower of two: a draft of yours is shown as the stricter of the two settings says. */
export const narrower = (a: ShownAs, b: ShownAs): ShownAs => SHOWN_AS[Math.min(SHOWN_AS.indexOf(a), SHOWN_AS.indexOf(b))];

export const isReviewMode = (v: unknown): v is ReviewMode => v === 'all' || v === 'asked' || v === 'off';
