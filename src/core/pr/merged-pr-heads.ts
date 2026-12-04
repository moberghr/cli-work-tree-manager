import { json, withDb } from '../platform/db.js';
import type { SessionCi, ShipPr } from '../api-types.js';
import { isSessionCi } from './pr-watch-store.js';
import { cleanSessionPrs } from './session-prs.js';

/**
 * A session's merged PRs and the commit each was merged at (`headSha`: the host's head of a merged PR doesn't move
 * after the merge). Archiving reads it to delete a squash- or rebase-merged branch (session-archive-deps.ts `tidy`):
 * git can't see those merged, but a local branch whose tip IS a merged PR's head has nothing the PR didn't take.
 *
 * From what work already knows, asking no host: the session's own PR list (session-prs.ts, its `final` look) and the
 * PR watch's last check (pr-watch-store.ts: each repo's PR and its other branches' PRs).
 */
export interface MergedPrHead {
  number: number;
  url: string;
  headSha: string;
  /** Its head branch, when known. */
  branch?: string;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/i;

/** The merged ones with a full commit as head, once each (by link). Pure. */
export function mergedHeadsOf(finals: Array<{ pr: ShipPr; branch?: string }>, ci: SessionCi | null): MergedPrHead[] {
  const all: Array<{ pr: ShipPr | null; branch?: string }> = [...finals];
  for (const r of ci?.repos ?? []) {
    all.push({ pr: r.pr, ...(r.branch ? { branch: r.branch } : {}) });
    for (const o of r.otherPrs ?? []) all.push(o);
  }
  const out = new Map<string, MergedPrHead>();
  for (const { pr, branch } of all) {
    if (pr?.state !== 'MERGED' || !SHA.test(pr.headSha)) continue;
    const was = out.get(pr.url);
    if (was) {
      if (!was.branch && branch) was.branch = branch;
      continue;
    }
    out.set(pr.url, { number: pr.number, url: pr.url, headSha: pr.headSha.toLowerCase(), ...(branch ? { branch } : {}) });
  }
  return [...out.values()];
}

/**
 * The merged PR a local branch is exactly at: its head is the branch's tip, and its head branch (when known) is
 * that branch. Undefined: none — the branch has commits beyond it, or no merged PR's head is known. Pure.
 */
export function mergedPrAt(heads: readonly MergedPrHead[], branch: string, tip: string): MergedPrHead | undefined {
  const sha = tip.trim().toLowerCase();
  if (!SHA.test(sha)) return undefined;
  return heads.find((h) => h.headSha === sha && (!h.branch || h.branch === branch));
}

/** A session's merged PRs, as state.db has them (empty when it knows of none). */
export function mergedPrHeads(sessionId: string): MergedPrHead[] {
  return withDb((d) => {
    const prs = d.prepare('SELECT data FROM session_prs WHERE session_id = ?').get(sessionId) as { data: string } | undefined;
    const state = d.prepare('SELECT data FROM pr_watch_state WHERE session_id = ?').get(sessionId) as { data: string } | undefined;
    const listed = prs ? cleanSessionPrs(json.parse(prs.data)) : null;
    const ci: unknown = state ? json.parse(state.data) : null;
    const finals = (listed?.prs ?? []).flatMap((p) => (p.final ? [{ pr: p.final, ...(p.branch ? { branch: p.branch } : {}) }] : []));
    return mergedHeadsOf(finals, isSessionCi(ci) ? ci : null);
  });
}
