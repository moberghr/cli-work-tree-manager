import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveConfig, type WorkConfig } from '../../../src/core/platform/config.js';
import { setupWorktree } from '../../../src/core/worktree/worktree.js';
import { findSession, loadHistory } from '../../../src/core/sessions/history.js';
import { archiveSession, readArchive } from '../../../src/core/archive/session-archive.js';
import { defaultArchiveDeps } from '../../../src/core/archive/session-archive-deps.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { notePrLooks, noteSessionPrs } from '../../../src/core/pr/session-prs.js';
import { clearSessionCheckpoints } from '../../../src/core/sessions/session-store.js';
import type { ShipPr } from '../../../src/core/api-types.js';

/**
 * A branch squash-merged through its PR: git can't see it merged, so archiving used to keep it forever. Now it goes
 * when its tip is exactly the merged PR's head — its tip kept under the archive's ref, so Restore brings it back even
 * after git's gc — and stays when it has a commit beyond that head, or no merged PR's head is known.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const BRANCH = 'feat/squashed';
const URL = 'https://github.com/o/api/pull/12';

// One origin + clone with feat/squashed squash-merged into main (pushed), built once (testing §4.7).
let fixture: string;
beforeAll(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'squash-fixture-'));
  const origin = path.join(fixture, 'origin.git');
  const repo = path.join(fixture, 'repo');
  git(fixture, 'init', '-q', '--bare', '-b', 'main', origin);
  git(fixture, 'clone', '-q', origin, repo);
  fs.writeFileSync(path.join(repo, 'a'), 'a');
  git(repo, 'add', 'a');
  git(repo, 'commit', '-q', '-m', 'a');
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  git(repo, 'remote', 'set-head', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', BRANCH);
  for (const f of ['one', 'two']) {
    fs.writeFileSync(path.join(repo, f), f);
    git(repo, 'add', f);
    git(repo, 'commit', '-q', '-m', f);
  }
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '-q', '--squash', BRANCH);
  git(repo, 'commit', '-q', '-m', 'Squashed (#12)');
  git(repo, 'push', '-q', 'origin', 'main');
});
afterAll(() => fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

let home: string;
let repo: string;
let config: WorkConfig;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'squash-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  fs.cpSync(fixture, path.join(home, 'src'), { recursive: true });
  repo = path.join(home, 'src', 'repo');
  git(repo, 'remote', 'set-url', 'origin', path.join(home, 'src', 'origin.git'));
  config = { worktreesRoot: path.join(home, 'worktrees'), repos: { api: repo }, groups: {}, copyFiles: [] };
  saveConfig(config);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const pr = (state: ShipPr['state'], headSha: string): ShipPr => ({
  number: 12,
  url: URL,
  state,
  isDraft: false,
  mergeStateStatus: 'UNKNOWN',
  checks: 'none',
  headSha,
});

/** The session on feat/squashed, its PR as work knows it (null: none known), archived. */
async function archived(look: ShipPr | null) {
  const made = await setupWorktree('api', BRANCH, config, undefined, undefined, { pull: false });
  const wt = made!.paths[0];
  const s = findSession(loadHistory(), 'api', BRANCH)!;
  const id = sessionIdFor(s);
  if (look) {
    noteSessionPrs(id, [{ url: URL, number: 12, branch: BRANCH, source: 'agent' }]);
    notePrLooks(id, [{ url: URL, pr: look }]);
  }
  const out = await archiveSession(
    s,
    {
      ...defaultArchiveDeps(),
      stopClaude: async () => {},
      transcripts: () => [],
      // Cleanup's check passes (squash-merged, clean): the worktree goes.
      removable: async () => ({ ok: true, reason: '' }),
    },
    { merged: true },
  );
  expect(out).toMatchObject({ ok: true, worktreeRemoved: true });
  expect(fs.existsSync(wt)).toBe(false);
  return { s, id, wt, out };
}

const branchTip = () => {
  try {
    return git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`);
  } catch {
    return null;
  }
};
const archiveRefs = (id: string) => git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', `refs/work/archive/${id}/`);

describe('archiving a branch squash-merged through its PR', () => {
  it('at the PR head: deleted, its tip kept under the archive ref; Restore brings it back at that tip, even after gc', async () => {
    const tip = git(repo, 'rev-parse', BRANCH);
    const { s, id, wt, out } = await archived(pr('MERGED', tip));

    expect(branchTip()).toBeNull();
    const ref = `refs/work/archive/${id}/api/branch/feat_squashed/`;
    expect(archiveRefs(id)).toMatch(new RegExp(`^${ref}\\d+ ${tip}$`));
    expect(readArchive(id)).toMatchObject({
      branchesDeleted: ['api'],
      deletedBranches: [{ repo: 'api', branch: BRANCH, tip, pr: { number: 12, url: URL }, ref: expect.stringContaining(ref) }],
    });
    expect(out.branches).toBe(`${BRANCH} in api (merged via PR #12)`);
    expect(out.message).toContain(`deleted the local branch ${BRANCH} in api (merged via PR #12)`);

    // Nothing but the archive's ref reaches its commits now: a gc keeps them only because of it.
    git(repo, 'reflog', 'expire', '--expire=now', '--all');
    git(repo, 'gc', '-q', '--prune=now');

    const back = await setupWorktree('api', BRANCH, config, undefined, undefined, { pull: false });
    expect(back?.paths).toEqual([wt]);
    expect(git(wt, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH);
    expect(git(wt, 'rev-parse', 'HEAD')).toBe(tip);

    // Deleting the session deletes its ref.
    clearSessionCheckpoints(s);
    expect(archiveRefs(id)).toBe('');
  });

  it('a commit beyond the PR head: kept, no ref', async () => {
    const head = git(repo, 'rev-parse', BRANCH);
    const made = await setupWorktree('api', BRANCH, config, undefined, undefined, { pull: false });
    fs.writeFileSync(path.join(made!.paths[0], 'three'), 'three');
    git(made!.paths[0], 'add', 'three');
    git(made!.paths[0], 'commit', '-q', '-m', 'after the merge');
    const tip = git(repo, 'rev-parse', BRANCH);
    const { id, out } = await archived(pr('MERGED', head));
    expect(branchTip()).toBe(tip);
    expect(archiveRefs(id)).toBe('');
    expect(readArchive(id)?.branchesDeleted).toBeUndefined();
    expect(out.branches).toBeUndefined();
  });

  it('its PR not merged, or none known: kept', async () => {
    const tip = git(repo, 'rev-parse', BRANCH);
    const open = await archived(pr('OPEN', tip));
    expect(branchTip()).toBe(tip);
    expect(archiveRefs(open.id)).toBe('');
  });

  it('no PR known of it: kept', async () => {
    const tip = git(repo, 'rev-parse', BRANCH);
    const { id } = await archived(null);
    expect(branchTip()).toBe(tip);
    expect(archiveRefs(id)).toBe('');
  });

  it('never one checked out elsewhere (another worktree, a repo’s own checkout)', async () => {
    const tip = git(repo, 'rev-parse', BRANCH);
    const s = { target: 'api', branch: BRANCH, isGroup: false, paths: [path.join(home, 'gone')], createdAt: 'x', lastAccessedAt: 'x' };
    noteSessionPrs(sessionIdFor(s), [{ url: URL, number: 12, branch: BRANCH, source: 'agent' }]);
    notePrLooks(sessionIdFor(s), [{ url: URL, pr: pr('MERGED', tip) }]);
    git(repo, 'checkout', '-q', BRANCH);
    expect(await defaultArchiveDeps().tidy!(s, {}, 1)).toEqual({ deleted: [], branches: [] });
    expect(branchTip()).toBe(tip);
  });
});
