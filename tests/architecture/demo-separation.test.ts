import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { importsOf, loadedBy } from './source-scan.js';

/**
 * The demo proves the dashboard depends only on its API contract — but only
 * while the demo itself stays free of the real machinery. These rules keep
 * it honest:
 *
 *   1. src/server/demo/ imports (at runtime) only modules that do no real I/O
 *      of their own: server plumbing, the pure comment model and diff
 *      parser, the shared wire types. `import type` is free (erased).
 *   2. Every route the real dashboard server registers exists in the demo,
 *      so the SPA can't depend on something the contract doesn't cover.
 */

const ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const RUNTIME_IMPORT = /^\s*import\s+(?!type\b)[^'"]*?from\s*['"]([^'"]+)['"]/gm;

/** Route modules that are not part of the dashboard SPA's contract. */
const NOT_DASHBOARD = new Map([
  // `wd`'s per-scope review API (/diff/<hash>, /review/<hash>) and the
  // Stop-hook checkpoint bridge: called by `wd` and `dirigent hook`, not the dashboard.
  ['scope-routes.ts', 'wd scopes + checkpoint hook'],
]);

describe('demo mode is separated from the real machinery', () => {
  const demoFiles = fs.readdirSync(path.join(ROOT, 'src/server/demo')).filter((f) => f.endsWith('.ts'));

  it('src/server/demo imports no git / history / config / PTY / ~/.work modules at runtime', () => {
    const allowedLocal = new Set([
      'src/server/local-server.ts', // 127.0.0.1 + Host/Origin guard
      'src/server/local-origin.ts',
      'src/server/spa-handler.ts', // serves the built SPA files
      'src/core/comments/comment-schemas.ts', // zod input validation
      'src/core/comments/comment-store.ts', // in-memory comment model
      'src/core/diff/diff-parse.ts', // pure unified-diff parser
      'src/core/api-types.ts',
      'src/core/status/attention.ts',
      'src/server/presence.ts', // pure who's-watching registry
      'src/core/pr/pr-watch.ts', // pure PR-watch policy (all I/O injected)
      'src/core/diff/overlap.ts', // pure: which sessions change the same files
      'src/core/diff/diff-looks.ts', // pure: your looks at a diff (the mark moving forward)
      'src/core/sessions/saved-prompts.ts', // pure: the default one-click prompts
      'src/core/sessions/process-stop.ts', // pure: may one of a session's processes be stopped
      'src/core/conversations/digest.ts', // pure: the Today digest from given inputs
      'src/core/platform/build-stamp.ts', // one stat of the entry file
      'src/core/cleanup/cleanup-verdict.ts', // pure: what to do with a worktree, given its git facts
      'src/core/rail/session-order.ts', // pure: the sessions list's manual order
      'src/core/platform/activity.ts', // pure: the in-memory Activity log
      'src/core/rail/snooze.ts', // pure: when a snooze ends
      'src/core/rail/rail-layout.ts', // pure: the rail's pins and sections
      'src/core/conversations/work-time-view.ts', // pure: worked time in words
      'src/core/conversations/work-time.ts', // pure: worked time from transcript entries (the digest's)
      'src/core/stacks/stack.ts', // pure: which session is stacked on which
      'src/core/rail/blocks.ts', // pure: what a session waits on
      'src/core/conversations/timeline.ts', // pure: a session's history on one line
      'src/core/pty/host-health.ts', // pure: how the PTY host is doing
      'src/core/worktree/branch-name.ts', // pure: the next free branch name
      'src/core/worktree/repo-rules.ts', // pure: aliases and groups, what's allowed
      'src/core/worktree/add-repo-rules.ts', // pure: which repo adds are refused, and the note to Claude
      'src/core/worktree/code-symbols.ts', // pure: declarations by pattern, matching names (the Code tab's search)
      'src/core/pr/pr-stage.ts', // pure: where a PR stands
      'src/core/pr/branch-work.ts', // pure: the work left on a session's other branches
      'src/core/pr/pr-ref.ts', // pure: a PR's link or number, and its session's first prompt
      'src/core/updates/updates.ts', // pure: versions, release notes, what to offer
      'src/core/diff/diff-points.ts', // pure: the points a diff range runs between
      'src/core/time/allocate.ts', // pure: a day's suggested hours per ticket
      'src/core/settings/settings-schema.ts', // pure: which settings there are, and how each is checked
      'src/core/settings/keymap.ts', // pure, import-free: the commands and their keys
      'src/core/time/time-view.ts', // pure: the Time tab's days as shown
      'src/core/time/time-month.ts', // pure: the Month view and what posting the month would do
      'src/core/sessions/account-switch-rules.ts', // pure: when a switch of account is refused
      'src/core/sessions/account-switch-all.ts', // pure but for what it is handed: the line saying how a move of all went
      'src/core/sessions/account-names.ts', // pure: an account name's rules
      'src/core/pty/account-login-id.ts', // pure: an account login terminal's id
      'src/core/review/review-build.ts', // pure: a PR's review from its diff (kinds, tests, stories)
      'src/core/review/review-config.ts', // pure: review modes and limits
      'src/core/review/review-submit.ts', // pure: submitting a review, adding a draft
      'src/core/review/review-submit-flow.ts', // the submit flow: claim, host call, record — all I/O injected
      'src/core/review/review-fix.ts', // Fix it myself: its rules, instruction and flow — all I/O injected
      'src/core/plan/plan-state.ts', // pure: a plan record's transitions
      'src/core/plan/plan-record.ts', // pure: reading a plan record (its current revision, the answers)
      'src/core/plan/plan-wire.ts', // pure: what the page and the row are given of a plan record
      'src/core/plan/plan-requests.ts', // pure: the plan routes' request bodies, read; the export
      'src/core/plan/plan-elements.ts', // pure: a plan's elements, their ids and labels
      'src/core/plan/plan-example.ts', // pure: the example plan (the demo's plans start from it)
      'src/core/plan/plan-lint.ts', // pure: a plan's checks (no file is looked at without a fileExists)
      'src/core/plan/plan-markdown.ts', // pure: a plan as Markdown (the export)
      'src/core/plan/plan-mode.ts', // pure: which plan mode holds, the data-model patterns
      'src/core/plan/plan-result.ts', // pure: the plan against given changes
    ]);
    const allowedPackages = new Set(['hono', 'hono/streaming', 'ws']);
    const offenders: string[] = [];
    for (const f of demoFiles) {
      const rel = `src/server/demo/${f}`;
      for (const m of read(rel).matchAll(RUNTIME_IMPORT)) {
        const spec = m[1];
        if (spec.startsWith('.')) {
          const target = path.posix.normalize(path.posix.join('src/server/demo', spec)).replace(/\.js$/, '.ts');
          if (!target.startsWith('src/server/demo/') && !allowedLocal.has(target)) offenders.push(`${rel} → ${target}`);
        } else if (!allowedPackages.has(spec)) {
          offenders.push(`${rel} → ${spec}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('…and nothing those modules load in turn does I/O either, at any depth (#63 review F004)', () => {
    // A module allowed above as pure can start importing the real machinery (pr-watch.ts once reached the
    // host registry, and through it git config reads and state.db): follow every runtime import down.
    // The server plumbing is real on purpose (a localhost server, the SPA's files, one stat): not descended.
    const plumbing = new Set([
      'src/server/local-server.ts',
      'src/server/local-origin.ts',
      'src/server/spa-handler.ts',
      'src/core/platform/build-stamp.ts',
    ]);
    // Computation only: hashing ids, joining paths, validating input.
    const harmless = new Set(['hono', 'hono/streaming', 'ws', 'zod', 'node:path', 'node:crypto']);
    const entries = demoFiles.map((f) => `src/server/demo/${f}`);
    const offenders: string[] = [];
    const { files } = loadedBy(entries, { stopAt: (f) => plumbing.has(f) });
    expect(files.has('src/core/pr/pr-watch.ts')).toBe(true); // the walk reaches what the demo imports
    expect(files.has('src/core/hosts/commands.ts')).toBe(true); // …and what those import in turn
    for (const f of files) {
      if (plumbing.has(f)) continue;
      for (const spec of importsOf(read(f)).runtime) if (!spec.startsWith('.') && !harmless.has(spec)) offenders.push(`${f} → ${spec}`);
    }
    for (const real of ['src/core/hosts/index.ts', 'src/core/platform/db.ts', 'src/core/platform/config.ts'])
      if (files.has(real)) offenders.push(`reaches ${real}`);
    expect(offenders).toEqual([]);
  });

  it('the guided tour starts the demo world from dirigent web only through tour-routes.ts, loaded on demand (guided-tour.md)', () => {
    // dirigent web runs a demo world in its own process for the tour: the demo server, as `dirigent web --demo` serves it,
    // on its own port. Nothing of the real server may reach into it — no shared scenario, no real store handed in.
    const server = read('src/server/web-server.ts');
    const routes = read('src/server/routes/tour-routes.ts');
    expect([...server.matchAll(RUNTIME_IMPORT)].map((m) => m[1]).filter((s) => s.includes('/demo/'))).toEqual([]);
    expect([...routes.matchAll(RUNTIME_IMPORT)].map((m) => m[1]).filter((s) => s.includes('demo'))).toEqual([]);
    // One dynamic import, handed only the SPA's folder and where to go back to.
    const starts = [...server.matchAll(/startDemoServer\(([^)]*)\)/g)].map((m) => m[1].trim());
    expect(server).toContain("await import('./demo/demo-server.js')");
    expect(starts).toEqual(['{ webRoot, tour: { returnTo } }']);
  });

  it('every dashboard route of the real server is implemented by the demo', () => {
    const ROUTE = /app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g;
    const routes = (files: string[]) =>
      new Set(files.flatMap((f) => [...read(f).matchAll(ROUTE)].map((m) => `${m[1].toUpperCase()} ${m[2]}`)));
    // Every route module, not a hand list: a new *-routes.ts is covered the
    // day it lands (the old list had silently fallen three files behind).
    const routeModules = fs
      .readdirSync(path.join(ROOT, 'src/server/routes'))
      .filter((f) => f.endsWith('-routes.ts') && !NOT_DASHBOARD.has(f))
      .map((f) => `src/server/routes/${f}`);
    const real = routes(['src/server/web-server.ts', ...routeModules]);
    // Not part of the dashboard's contract: the Claude hook nudge (called
    // by `dirigent hook`, not the SPA) and the SPA fallback itself.
    for (const r of ['POST /api/status-changed', 'GET *']) real.delete(r);
    // The demo's routes may live in any of its files (demo-replies.ts, …).
    const demo = routes(
      fs
        .readdirSync(path.join(ROOT, 'src/server/demo'))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => `src/server/demo/${f}`),
    );
    const missing = [...real].filter((r) => !demo.has(r)).sort();
    expect(missing).toEqual([]);
    expect(real.size).toBeGreaterThan(20); // the scan really found the routes
  });
});
