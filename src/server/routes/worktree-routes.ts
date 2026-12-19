import { agentOf } from '../../core/agents/index.js';
import fs from 'node:fs';
import { forgetCatchUp } from '../../core/conversations/catch-up.js';
import { archiveScriptsBeforeRemoval, archiveWaiting, cancelSetupBeforeRemoval } from '../../core/archive/session-archive-deps.js';
import { keptAfterArchiveScript } from '../../core/archive/session-archive.js';
import path from 'node:path';
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { loadConfig } from '../../core/platform/config.js';
import { teardownWorktree, wouldRefuseRemoval } from '../../core/worktree/worktree.js';
import { removeSession } from '../../core/sessions/history.js';
import { disposeSessionWatcher, findSession, sessionIdFor } from '../../core/sessions/web-state.js';
import { disposePty, getWorkBin, spawnSpecFor } from '../../core/pty/pty-pool.js';
import { git } from '../../core/git/git.js';
import { fetchAndPull, rebaseOnParent } from '../../core/worktree/session-pull.js';
import { toBaseSpec } from '../../core/git/base-spec.js';
import { createInProcess, type CreateWorktree } from '../../core/worktree/setup-child.js';
import { SetupProgressBoard } from '../../core/worktree/setup-progress.js';
import { resolveProjectTarget } from '../../core/worktree/resolve.js';
import { startSessionWithPrompt, type StartOutcome } from '../../core/sessions/session-start.js';
import { isSettingUp } from '../../core/worktree/repo-scripts.js';
import {
  childBrief,
  childrenOf,
  mayCoordinate,
  newBranchCheck,
  setCoordinator,
  setParent,
  spawnCheck,
} from '../../core/sessions/session-children.js';
import { resolvePrToStart, type PrStartResult } from '../../core/pr/pr-start.js';
import type { PrStartWire } from '../../core/api-types.js';
import { codeFilePath } from '../../core/worktree/code-browse.js';
import { startEditor } from '../../core/platform/launch.js';
import { openTerminal } from '../../core/platform/terminal-launch.js';
import {
  MAX_PASTED_IMAGE_BYTES,
  MAX_PASTED_IMAGES,
  pastedImagePath,
  removePastedImages,
  savePastedImage,
} from '../../core/sessions/pasted-images.js';

export interface WorktreeMutOptions {
  broadcast: (event: string, data: unknown) => void;
  /** Start the new session's Claude with a first prompt (tests inject). */
  startSession?: (sessionId: string, prompt: string, opts?: { images?: string[] }) => Promise<StartOutcome>;
  /** Drop the session's diff scope (its watch and bookkeeping) before deleting it. */
  releaseScope?: (paths: string[]) => void;
  /** How a worktree is made: dirigent web runs it in a child process (setup-child.ts), so its git doesn't hold up the server. */
  create?: CreateWorktree;
  /** Look a PR up for "start on someone's PR" (tests inject; default: gh pr view). */
  resolvePr?: (ref: string, target: string | undefined) => Promise<PrStartResult>;
}

/**
 * Hono sub-app exposing the dashboard's worktree mutation surface:
 *
 *   POST   /api/worktrees             — create (target + branch [+ base] [+ first prompt])
 *   GET    /api/pr-start?ref=&target= — which repo and branch a PR is on (to start a session on it)
 *   DELETE /api/sessions/:id/worktree — remove (force / sessionOnly flags)
 *   POST   /api/sessions/:id/sync     — git fetch (+ pull where safe)
 *   POST   /api/sessions/:id/rebase   — rebase on detected/recorded parent
 *   POST   /api/sessions/:id/open-editor — spawn `code <path>` ({repo, path, line}: that file, at that line)
 *   POST   /api/sessions/:id/open-terminal — a terminal window/tab running
 *                                           `dirigent attach` for the session
 *
 * All mutations broadcast `sessions-changed` so the SPA refetches and
 * the sidebar updates without a manual refresh.
 */
/** Run `fn` after every earlier call with the same key has finished (one coordinator's spawns, in turn). */
const queues = new Map<string, Promise<unknown>>();
function oneAtATime<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  queues.set(key, run);
  void run
    .finally(() => {
      if (queues.get(key) === run) queues.delete(key);
    })
    .catch(() => undefined);
  return run;
}

export function mountWorktreeRoutes(app: Hono, opts: WorktreeMutOptions): void {
  // -- Create ------------------------------------------------------------
  const createSchema = z.object({
    target: z.string().min(1),
    /** Empty or left out: the repo's own checkout, on the branch it has (`dirigent tree <repo>`). */
    branch: z.string().optional(),
    base: z.string().optional(),
    issueKey: z.string().optional(),
    /** Start Claude with this as its first message. */
    prompt: z.string().max(20_000).optional(),
    /** Images pasted with the prompt (ids from `POST /api/pasted-images`), in order: pasted in before it is typed. */
    images: z.array(z.string()).max(MAX_PASTED_IMAGES).optional(),
    /** Name the session (its title); the branch stays its identity. */
    name: z.string().max(120).optional(),
    /** The Claude account a new session runs on (a name from `dirigent account list`); empty: the configured default. */
    account: z.string().max(64).optional(),
    /** Started by this session (`dirigent child spawn`): a new branch, its first prompt the task (session-children.ts). */
    parentId: z.string().optional(),
    /**
     * It may coordinate sessions of its own (`dirigent child`) without asking: the New session dialog's tick, which is your
     * grant (`dirigent coordinate --on`). Never with `parentId`: a session doesn't grant the one it starts.
     */
    coordinate: z.boolean().optional(),
    /** The dialog's id for this creation: what it is doing is asked for under it (GET /api/worktrees/progress). */
    opId: z.string().min(1).max(64).optional(),
  });
  const progress = new SetupProgressBoard();
  const startSession = opts.startSession ?? startSessionWithPrompt;
  const create = opts.create ?? createInProcess;
  const resolvePr =
    opts.resolvePr ??
    ((ref: string, target: string | undefined) => resolvePrToStart(ref, loadConfig() ?? { repos: {}, groups: {} }, target));

  // A PR to start a session on: its repo and branch (a read: gh pr view). New
  // worktree then creates it as any branch — on origin, so it's tracked and
  // what the session pushes lands in the PR.
  app.get('/api/pr-start', async (c) => {
    const ref = c.req.query('ref') ?? '';
    const r = await resolvePr(ref, c.req.query('target') || undefined);
    return r.ok ? c.json<PrStartWire>({ pr: r.pr }) : c.json<PrStartWire>({ error: r.error }, 400);
  });
  // An image pasted into New worktree's prompt: kept as a file until its session's agent starts (pasted-images.ts).
  // The body is the image itself; what it is is judged from its bytes.
  app.post(
    '/api/pasted-images',
    bodyLimit({ maxSize: MAX_PASTED_IMAGE_BYTES, onError: (c) => c.json({ error: 'image is too large' }, 413) }),
    async (c) => {
      const r = savePastedImage(new Uint8Array(await c.req.arrayBuffer()));
      return r.ok ? c.json({ id: r.id }) : c.json({ error: r.error }, 400);
    },
  );
  // Removed from the prompt, or the dialog closed without creating.
  app.delete('/api/pasted-images/:id', (c) => {
    removePastedImages([c.req.param('id')]);
    return c.json({ ok: true });
  });
  // What a creation in flight is doing, for the dialog to show when it takes a while (a group of many repos).
  app.get('/api/worktrees/progress', (c) => c.json(progress.get(c.req.query('op') ?? '') ?? {}));
  app.post('/api/worktrees', zValidator('json', createSchema), async (c) => {
    const { target, base, issueKey, prompt, name } = c.req.valid('json');
    // Your pastes in the dialog, as their files; one gone (swept, removed in another window) refuses before anything is made.
    const imageIds = c.req.valid('json').images ?? [];
    const imageFiles = imageIds.map(pastedImagePath);
    if (imageFiles.some((f) => f === null)) return c.json({ error: 'a pasted image is gone: paste it again' }, 400);
    const images = imageFiles as string[];
    const account = c.req.valid('json').account?.trim() || undefined;
    const loaded = loadConfig();
    if (!loaded) return c.json({ error: 'no config' }, 400);
    const config = loaded;
    const wanted = c.req.valid('json').branch?.trim() ?? '';
    if (!wanted && base?.trim())
      return c.json({ error: 'a base needs a branch to fork (leave both empty to open the repo as it is)' }, 400);
    const parentId = c.req.valid('json').parentId;
    const coordinate = c.req.valid('json').coordinate === true;
    if (coordinate && parentId) return c.json({ error: 'a session started by another one is not granted coordinating' }, 400);
    // A coordinator's spawns one at a time: its count of children holds until the new one is linked (MAX_CHILDREN).
    if (parentId) return oneAtATime(parentId, () => createOne());
    return createOne();

    async function createOne() {
      const parent = parentId ? findSession(parentId) : undefined;
      if (parentId) {
        if (!parent || parent.archivedAt) return c.json({ error: 'the coordinating session is unknown or archived' }, 400);
        if (!wanted || !prompt?.trim()) return c.json({ error: 'a child session needs a branch and its task' }, 400);
        // Only a new one: a coordinator never takes over a session you (or another) already have.
        if (findSession(sessionIdFor({ target, branch: wanted })))
          return c.json({ error: `a session on ${target} ${wanted} exists already` }, 409);
        // …and on a branch of its own: a branch a repo has (its own folder on main) would put it in your checkout.
        const fresh = newBranchCheck(target, wanted, config, (dir, b) =>
          ['refs/heads/', 'refs/remotes/origin/'].some(
            (ref) => git(['rev-parse', '--verify', '--quiet', `${ref}${b}`], dir).exitCode === 0,
          ),
        );
        if (!fresh.ok) return c.json({ error: fresh.error }, 409);
        const may = spawnCheck(parentId, {
          coordinator: (id) => mayCoordinate(id, parent, config),
          liveChildren: (id) =>
            childrenOf(id).filter((k) => {
              const s = findSession(k.id);
              return !!s && !s.archivedAt;
            }).length,
        });
        if (!may.ok) return c.json({ error: may.error }, 403);
      }

      const opId = c.req.valid('json').opId;
      try {
        // No branch: the repo's own checkout, as `dirigent tree <repo>` opens it.
        // A failure says why (core's reports, or the child run's errors).
        const made = await create(
          { target, branch: wanted || undefined, base: base?.trim() ? toBaseSpec(base.trim()) : undefined, issueKey, name, account },
          config,
          opId ? progress.start(opId, resolveProjectTarget(target, config)?.repoAliases) : undefined,
        );
        if (!made.ok) return c.json({ error: made.error }, 400);
        const branch = made.branch;
        const result = { launchDir: made.launchDir, paths: made.paths };
        opts.broadcast('sessions-changed', { ts: Date.now() });
        // Re-derive the new session id so the client can route to it
        // immediately (it's just sha1(target:branch)).
        const id = sessionIdFor({ target, branch });
        if (parentId && parent) setParent(id, parentId);
        // Before its agent starts, so its first turn may already start sessions.
        if (coordinate) setCoordinator(id, true);
        // The worktree exists either way; a failed start is reported, not
        // fatal (the Terminal tab can still start it by hand). While its setup
        // script runs (started by `create`, in this process), the start waits
        // on it ('after-setup'): nothing here waits on the script.
        let started: StartOutcome | undefined;
        let startError: string | undefined;
        if (prompt?.trim()) {
          try {
            started = await startSession(
              id,
              parent
                ? childBrief(
                    parent.title?.trim() || `${parent.target} · ${parent.branch}`,
                    prompt,
                    agentOf(parent).tempFolders?.(parent) ?? [],
                  )
                : prompt.trim(),
              // Your pastes in the dialog only: a child's task (dirigent child spawn) is text.
              ...(images.length && !parent ? [{ images }] : []),
            );
          } catch (err) {
            startError = (err as Error).message;
            removePastedImages(images);
          }
          opts.broadcast('sessions-changed', { ts: Date.now() });
        }
        // Its setup script runs now: the session page shows it, and its agent starts when it ends.
        const settingUp = isSettingUp(id);
        return c.json({
          sessionId: id,
          launchDir: result.launchDir,
          paths: result.paths,
          ...(made.warnings?.length ? { warnings: made.warnings } : {}),
          ...(started ? { started } : {}),
          ...(startError ? { startError } : {}),
          ...(settingUp ? { setup: 'running' as const } : {}),
        });
      } catch (err) {
        return c.json({ error: (err as Error).message }, 500);
      } finally {
        if (opId) progress.finish(opId);
      }
    }
  });

  // -- Remove ------------------------------------------------------------
  // `force` discards uncommitted/unpushed work; `sessionOnly` just forgets
  // the history entry and leaves the worktree on disk. When none of the
  // session's paths exist any more (removed by hand, `git worktree prune`,
  // ...) there's nothing to tear down, so we forget the session directly
  // instead of failing forever.
  const REFUSED =
    'Worktree not removed: uncommitted changes, unpushed commits, ' + 'or git refused. Retry with force, or forget the session only.';
  const removeSchema = z.object({
    force: z.boolean().optional(),
    sessionOnly: z.boolean().optional(),
  });
  const deleting = new Map<string, { key: string; job: Promise<{ body: Record<string, unknown>; status: number }> }>();
  app.delete('/api/sessions/:id/worktree', zValidator('json', removeSchema), async (c) => {
    const id = c.req.param('id');
    // One delete per session at a time: a second (the row's own button
    // while the bulk bar deletes it) gets the first one's answer instead
    // of tearing down a worktree that is half gone.
    const asked = c.req.valid('json');
    const key = `${!!asked.force}:${!!asked.sessionOnly}`;
    const running = deleting.get(id);
    if (running) {
      // Another kind of delete (forced, session only) isn't what the running one does.
      if (running.key !== key) return c.json({ error: 'A delete of this session is already running; try again once it is done.' }, 409);
      const r = await running.job;
      return c.json(r.body, r.status as 200);
    }
    const job = remove(id, asked).finally(() => deleting.delete(id));
    deleting.set(id, { key, job });
    const r = await job;
    return c.json(r.body, r.status as 200);
  });
  async function remove(
    id: string,
    body: { force?: boolean; sessionOnly?: boolean },
  ): Promise<{ body: Record<string, unknown>; status: number }> {
    const session = findSession(id);
    if (!session) return { body: { error: 'unknown session' }, status: 404 };
    const config = loadConfig();
    if (!config) return { body: { error: 'no config' }, status: 400 };

    const { force, sessionOnly } = body;
    // What deleting would cut off — its Claude mid-turn or waiting on you,
    // replies to post, notes not yet delivered — refuses it unless forced,
    // as archiving does. (A clean worktree used to be deleted with its
    // Claude stopped mid-work: one click away with the bulk bar.)
    if (!force) {
      const waiting = archiveWaiting(id);
      if (waiting.length) return { body: { error: `Not deleted: ${waiting.join('; ')}.`, blocked: waiting }, status: 409 };
    }
    try {
      const onDisk = session.paths.some((p) => fs.existsSync(p));
      // A removal that will be refused (uncommitted or unpushed work,
      // no force) must leave the agent working in there alone — decide
      // BEFORE stopping anything, as `dirigent remove` does.
      if (!sessionOnly && onDisk && session.paths.some((p) => wouldRefuseRemoval(p, force ?? false))) {
        return { body: { error: REFUSED }, status: 409 };
      }

      // A setup script still running in it stops (the agent start that waited on it is dropped).
      await cancelSetupBeforeRemoval(id);
      // Release our own handles on the tree first — a live Claude PTY
      // (cwd inside the worktree) or an open directory watch blocks the
      // delete on Windows.
      await disposePty(id);
      await disposeSessionWatcher(id);
      opts.releaseScope?.(session.paths);

      let worktreeRemoved = false;
      let warnings: string[] = [];
      if (!sessionOnly && onDisk) {
        // Its repos' archive scripts, once, before the folder goes: one that fails is a warning, not a refusal. Every
        // repo passed the check above; the session and its log go after, so the warning carries the end of its output.
        const script = await archiveScriptsBeforeRemoval(session, config, { logGoes: true });
        warnings = script.warnings;
        // By its folders: the worktree is the one there, whatever branch is checked out in it now.
        const ok = teardownWorktree(session.target, session.isGroup, session.branch, config, force ?? false, session.paths);
        if (!ok) {
          const ran = script.ran ? [keptAfterArchiveScript('git refused to remove it')] : [];
          return { body: { error: REFUSED, ...(warnings.length + ran.length ? { warnings: [...warnings, ...ran] } : {}) }, status: 409 };
        }
        worktreeRemoved = true;
      }
      await removeSession(session.target, session.branch);
      forgetCatchUp(id);
      opts.broadcast('sessions-changed', { ts: Date.now() });
      return { body: { ok: true, worktreeRemoved, ...(warnings.length ? { warnings } : {}) }, status: 200 };
    } catch (err) {
      return { body: { error: (err as Error).message }, status: 500 };
    }
  }

  // -- Sync (fetch + try to pull) ---------------------------------------
  app.post('/api/sessions/:id/sync', (c) => {
    const session = findSession(c.req.param('id'));
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const results = fetchAndPull(session);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ results });
  });

  // -- Rebase on parent --------------------------------------------------
  app.post('/api/sessions/:id/rebase', (c) => {
    const session = findSession(c.req.param('id'));
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const results = rebaseOnParent(session);
    opts.broadcast('sessions-changed', { ts: Date.now() });
    return c.json({ results });
  });

  // -- Open in editor ----------------------------------------------------
  // No body: the worktree. {repo, path, line} (the Code tab): that file, in
  // the worktree's window, at the line where the editor takes one — only a
  // file the Code tab may show (codeFilePath), never a path from the browser.
  const openFileSchema = z.object({
    repo: z.string().max(200),
    path: z.string().min(1).max(4096),
    line: z.number().int().positive().max(10_000_000).optional(),
  });
  app.post('/api/sessions/:id/open-editor', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    if (!session) return c.json({ error: 'unknown session' }, 404);
    const body: unknown = await c.req.json().catch(() => ({}));
    const wantsFile = !!body && typeof body === 'object' && 'path' in body;
    const asked = wantsFile ? openFileSchema.safeParse(body) : null;
    if (asked && !asked.success) return c.json({ error: 'repo and path required' }, 400);
    // Open the worktree (or group root) in VS Code. Detached + ignored
    // stdio so the spawn returns immediately and the parent doesn't
    // hold on to a zombie.
    const folder = session.isGroup ? path.dirname(session.paths[0]) : session.paths[0];
    let file: { path: string; line?: number } | undefined;
    if (asked?.success) {
      const at = await codeFilePath(session, asked.data.repo, asked.data.path);
      if ('error' in at) return c.json({ error: at.error }, at.error === 'unreadable' ? 500 : 404);
      file = { path: at.real, line: asked.data.line };
    }
    const target = file?.path ?? folder;
    // The configured editor, its spawn and its failure (launch.ts `startEditor`): `could not start <editor>: <why>`.
    const failed = await startEditor(folder, file);
    if (failed) return c.json({ error: failed }, 500);
    return c.json({ ok: true, opened: target });
  });

  // -- Open in a real terminal -------------------------------------------
  // A new terminal window or tab (`openTerminal`: Windows Terminal, Terminal.app, the Linux desktop's, or config
  // `terminalApp`) running `dirigent attach` from the session's launch dir — attach resolves the session from its cwd, so no
  // branch name ever reaches the terminal's parser. argv array, no shell (§1.1).
  app.post('/api/sessions/:id/open-terminal', async (c) => {
    const id = c.req.param('id');
    const session = findSession(id);
    const spec = session ? spawnSpecFor(session) : null;
    if (!session || !spec) return c.json({ error: 'unknown session' }, 404);
    // `;` stripped: wt splits its own command line on it.
    const title = `${session.target} · ${session.branch || '(base)'}`.replace(/;/g, ' ');
    const failed = await openTerminal({ cwd: spec.cwd, title, argv: [process.execPath, getWorkBin(), 'attach'] });
    if (failed) return c.json({ error: failed }, 500);
    return c.json({ ok: true });
  });
}
