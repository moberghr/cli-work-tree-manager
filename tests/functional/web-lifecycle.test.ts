import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

/**
 * The dirigent web singleton's lifecycle through the BUILT binary, under a
 * throwaway HOME:
 *   - `dirigent web` after a `wd`-autostarted lean instance replaces it with the
 *     full server (it used to reuse it: no Claude hooks, inbox or restore);
 *   - `dirigent web --stop` runs the server's own shutdown — on Windows a kill
 *     is TerminateProcess, which skipped removing its Claude hooks.
 */

const BIN = path.resolve(__dirname, '../../dist/bin.js');
const hasBuild = fs.existsSync(BIN);

let home: string;
let env: NodeJS.ProcessEnv;
const children: ChildProcess[] = [];

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'web-life-'));
  env = { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1' };
  fs.mkdirSync(path.join(home, '.work'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.work', 'config.json'),
    JSON.stringify({ worktreesRoot: path.join(home, 'wt'), repos: {}, groups: {}, copyFiles: [] }),
  );
});
afterEach(async () => {
  spawnSync(process.execPath, [BIN, 'web', '--dev', '--stop'], { env, timeout: 20_000 });
  spawnSync(process.execPath, [BIN, 'web', '--stop'], { env, timeout: 20_000 });
  for (const c of children.splice(0)) {
    try {
      if (c.pid) process.kill(c.pid);
    } catch {
      /* gone */
    }
  }
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const read = (f: string) => {
  try {
    return fs.readFileSync(path.join(home, '.work', f), 'utf-8').trim();
  } catch {
    return null;
  }
};
async function until<T>(get: () => T | Promise<T>, ok: (v: T) => boolean, what: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await get();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}
function startWeb(args: string[], extraEnv: NodeJS.ProcessEnv = {}): ChildProcess {
  const c = spawn(process.execPath, [BIN, 'web', '--no-open', ...args], { env: { ...env, ...extraEnv }, stdio: 'ignore' });
  children.push(c);
  return c;
}
const context = async () => {
  const url = read('web.url');
  if (!url) return null;
  return fetch(`${url}api/context`)
    .then((r) => r.json() as Promise<{ pid: number; lean: boolean; build?: string; version?: string }>)
    .catch(() => null);
};
const workHooks = () => {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf-8'));
    return JSON.stringify(s.hooks ?? {}).match(/_workHookOwner/g)?.length ?? 0;
  } catch {
    return 0;
  }
};

/** What an older dirigent web left in the user's settings (its hooks, beside one of the user's own). */
const seedOldHooks = () => {
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.writeFileSync(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: 'my-own-hook' }] },
          { _workHookOwner: 'web-turn', _workHookPid: 1, hooks: [{ type: 'command', command: 'dirigent hook turn-end' }] },
        ],
        UserPromptSubmit: [{ _workHookOwner: 'web-turn', hooks: [{ type: 'command', command: 'dirigent hook turn-start' }] }],
        Notification: [{ _workHookOwner: 'web-status', hooks: [{ type: 'command', command: 'dirigent hook status-notify' }] }],
      },
    }),
  );
};

describe.skipIf(!hasBuild)('dirigent web lifecycle (built binary)', () => {
  it('replaces a lean instance with the full server, and --stop runs its shutdown', async () => {
    seedOldHooks();
    startWeb(['--lean']); // what `wd` autostarts
    const lean = (await until(context, (c) => !!c?.lean, 'the lean server'))!;

    const full = startWeb([]);
    const ctx = (await until(context, (c) => !!c && c.lean === false, 'the full server'))!;
    expect(ctx.pid).not.toBe(lean.pid);
    expect(ctx.pid).toBe(full.pid);
    // Its version, as `dirigent --version` says it: the desktop app replaces a dirigent web that isn't its own.
    expect(ctx.version).toBe(spawnSync(process.execPath, [BIN, '--version'], { env, encoding: 'utf-8' }).stdout.trim());
    // Nothing of work's in the user's settings: an older build's hooks taken out, the user's own kept. Its Claudes
    // carry work's hooks themselves (`--settings`, agents/session-hooks.ts).
    await until(workHooks, (n) => n === 0, "the old hooks out of the user's settings");
    const settings = fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf-8');
    expect(settings).not.toContain('dirigent hook');
    expect(settings).toContain('my-own-hook');

    const stop = spawnSync(process.execPath, [BIN, 'web', '--stop'], { env, encoding: 'utf-8', timeout: 30_000 });
    expect(stop.status).toBe(0);
    // Its own shutdown ran (not just a kill), and put nothing back.
    expect(workHooks()).toBe(0);
    expect(read('web.url')).toBeNull();
  }, 90_000);

  it('replaces a server from an older build (or one too old to say) with this one', async () => {
    // The stale dashboard: started at login weeks ago, before a rebuild.
    startWeb([], { WORK_BUILD_STAMP: 'september' });
    const old = (await until(context, (c) => c?.build === 'september', 'the old-build server'))!;

    const fresh = startWeb([]);
    const ctx = (await until(context, (c) => !!c && c.pid === fresh.pid, 'the new server'))!;
    expect(ctx.build).not.toBe('september');
    await until(
      () => {
        try {
          process.kill(old.pid, 0);
          return false;
        } catch {
          return true;
        }
      },
      (gone) => gone,
      'the old server to exit',
    );

    // Same build again: reused, not replaced (the singleton rule still holds).
    const again = spawnSync(process.execPath, [BIN, 'web', '--no-open'], { env, encoding: 'utf-8', timeout: 30_000 });
    expect(again.stderr + again.stdout).toMatch(/already running/);
    expect((await context())?.pid).toBe(fresh.pid);
  }, 90_000);

  it('--dev runs beside the real one: its own discovery files, no Claude hooks; --dev --stop stops only it', async () => {
    startWeb([]);
    const real = (await until(context, (c) => !!c && c.lean === false, 'the real server'))!;
    startWeb(['--dev']);
    const devUrl = (await until(() => read('web-dev.url'), Boolean, 'the dev server'))!;
    const devCtx = (await (await fetch(`${devUrl}api/context`)).json()) as { dev?: boolean; pid: number };
    expect(devCtx.dev).toBe(true);
    expect(devCtx.pid).not.toBe(real.pid);
    expect((await context())?.pid).toBe(real.pid); // web.url still names the real one
    expect(workHooks()).toBe(0); // the dev server added none
    const stop = spawnSync(process.execPath, [BIN, 'web', '--dev', '--stop'], { env, encoding: 'utf-8', timeout: 30_000 });
    expect(stop.status).toBe(0);
    await until(
      () => read('web-dev.url'),
      (v) => v === null,
      "the dev server's files to go",
    );
    expect((await context())?.pid).toBe(real.pid);
    expect(workHooks()).toBe(0);
  }, 90_000);

  it('--dev --stop never stops the real dirigent web, even when stale dev files name it (a reused pid, a reused port)', async () => {
    startWeb([]);
    const real = (await until(context, (c) => !!c && c.lean === false, 'the real server'))!;
    fs.writeFileSync(path.join(home, '.work', 'web-dev.url'), read('web.url')!);
    fs.writeFileSync(path.join(home, '.work', 'web-dev.pid'), String(real.pid)); // alive, answers — not the dev server
    const stop = spawnSync(process.execPath, [BIN, 'web', '--dev', '--stop'], { env, encoding: 'utf-8', timeout: 30_000 });
    expect(stop.status).toBe(0);
    expect(stop.stdout + stop.stderr).toMatch(/No dev server running/);
    expect((await context())?.pid).toBe(real.pid);
    expect(read('web-dev.url')).toBeNull(); // the stale files are gone
  }, 90_000);

  it('--dev refuses a build that would migrate state.db (the installed work would then read a newer one)', () => {
    // A database from an older work: schema 1.
    const mk = spawnSync(
      process.execPath,
      [
        '-e',
        "const D = require('better-sqlite3'); const d = new D(process.argv[1]); d.pragma('user_version = 1'); d.close();",
        path.join(home, '.work', 'state.db'),
      ],
      { cwd: path.resolve(__dirname, '../..'), encoding: 'utf-8' },
    );
    expect(mk.status).toBe(0);
    const r = spawnSync(process.execPath, [BIN, 'web', '--dev', '--no-open'], { env, encoding: 'utf-8', timeout: 30_000 });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toMatch(/schema v1 to v\d+/);
    expect(read('web-dev.url')).toBeNull();
  }, 60_000);
});
