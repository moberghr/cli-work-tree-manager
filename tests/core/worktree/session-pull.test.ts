import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from '../../../src/core/git/git.js';
import { fetchAndPull, rebaseOnParent } from '../../../src/core/worktree/session-pull.js';

/**
 * The session header's Sync (fetch + fast-forward pull) and Rebase (onto its parent), shared by dirigent web's routes and
 * `dirigent update --pull / --rebase`. An upstream with main, and a clone on feat/x tracking it; built once (§4.7).
 */
let fixture: string;
let dir: string;
let up: string;
let clone: string;
function commitIn(at: string, file: string, msg: string) {
  fs.writeFileSync(path.join(at, file), `${msg}\n`);
  git(['add', '.'], at);
  git(['commit', '-q', '-m', msg, '--no-gpg-sign'], at);
}
const ident = (at: string) => {
  git(['config', 'user.email', 't@t.t'], at);
  git(['config', 'user.name', 'Test'], at);
};

beforeAll(() => {
  fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-fixture-'));
  const u = path.join(fixture, 'up');
  fs.mkdirSync(u);
  git(['init', '-q', '-b', 'main'], u);
  ident(u);
  commitIn(u, 'base.txt', 'base');
  git(['branch', 'feat/x'], u);
  const c = path.join(fixture, 'clone');
  git(['clone', '-q', u, c], fixture);
  ident(c);
  git(['checkout', '-q', '-b', 'feat/x', '--track', 'origin/feat/x'], c);
});
afterAll(() => fs.rmSync(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pull-'));
  fs.cpSync(fixture, dir, { recursive: true });
  up = path.join(dir, 'up');
  clone = path.join(dir, 'clone');
  // The copy's origin still points at the fixture's upstream: point it at this copy's.
  git(['remote', 'set-url', 'origin', up], clone);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('fetchAndPull', () => {
  it("fetches and fast-forwards the branch to its remote's", () => {
    git(['checkout', '-q', 'feat/x'], up);
    commitIn(up, 'more.txt', 'more');
    git(['checkout', '-q', 'main'], up);
    const [r] = fetchAndPull({ paths: [clone] });
    expect(r).toMatchObject({ path: clone, fetched: true, pulled: true });
    expect(fs.existsSync(path.join(clone, 'more.txt'))).toBe(true);
  });

  it('never merges: diverged, it is not pulled and says why', () => {
    git(['checkout', '-q', 'feat/x'], up);
    commitIn(up, 'theirs.txt', 'theirs');
    git(['checkout', '-q', 'main'], up);
    commitIn(clone, 'mine.txt', 'mine');
    const [r] = fetchAndPull({ paths: [clone] });
    expect(r.fetched).toBe(true);
    expect(r.pulled).toBe(false);
    expect(r.pullError).toBeTruthy();
    expect(fs.existsSync(path.join(clone, 'theirs.txt'))).toBe(false);
  });
});

describe('rebaseOnParent', () => {
  it('rebases onto the recorded base branch', () => {
    commitIn(clone, 'mine.txt', 'mine');
    git(['checkout', '-q', 'main'], clone);
    commitIn(clone, 'main2.txt', 'main moved');
    git(['checkout', '-q', 'feat/x'], clone);
    const [r] = rebaseOnParent({ paths: [clone], baseBranch: 'main' });
    expect(r).toMatchObject({ ok: true, parent: 'main' });
    expect(git(['merge-base', '--is-ancestor', 'main', 'HEAD'], clone).exitCode).toBe(0);
  });

  it('a conflict is said, not hidden', () => {
    commitIn(clone, 'base.txt', 'mine');
    git(['checkout', '-q', 'main'], clone);
    commitIn(clone, 'base.txt', 'theirs');
    git(['checkout', '-q', 'feat/x'], clone);
    const [r] = rebaseOnParent({ paths: [clone], baseBranch: 'main' });
    expect(r.ok).toBe(false);
    expect(r.parent).toBe('main');
    git(['rebase', '--abort'], clone);
  });
});
