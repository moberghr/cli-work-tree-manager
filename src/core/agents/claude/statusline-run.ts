import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfigDir } from '../../platform/config-dir.js';
import { detachHere, killTree } from '../../platform/process.js';
import spawn from '../../platform/spawn.js';
import { accountOf } from './rate-limits.js';

// The status-line hook's half: what runs on every refresh of every Claude work started. Light on purpose — no
// settings editor, no locks, no registry; giving back the wrapper older builds put in the user's settings is statusline.ts.

/** Set on the user's own command: a status line that runs work's hook again (it called `dirigent hook statusline` itself) records, and runs nothing more. */
export const NESTED_ENV = 'WORK_STATUSLINE_NESTED';

export type StatusLine = Record<string, unknown>;

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * Where the user's own status line is saved: `statusline.json` for the default account, `statusline-<account>.json` for
 * another — named by `accountOf(CLAUDE_CONFIG_DIR)`, a short hash of the folder, the same name the hook computes from its
 * environment (it knows the folder, not the registry's name for it, and loads no config to find out; a renamed account
 * keeps its saved line).
 */
export const savedPath = (configDir?: string) => {
  const account = accountOf(configDir);
  return path.join(getConfigDir(), account === 'default' ? 'statusline.json' : `statusline-${account}.json`);
};

/**
 * work's hook under any path (`/usr/bin/work hook statusline`, `node …/bin.js hook statusline`), with or without the
 * user's line after `||` as its fallback: saved as "the original", it would run itself.
 */
export const isOurs = (v: unknown) => isRecord(v) && typeof v.command === 'string' && /\bhook\s+statusline\b/.test(v.command);

/** What ~/.work/statusline.json says: an original (null: there was none), nothing saved, or a file that can't be read. */
export type Saved = { kind: 'ok'; original: StatusLine | null } | { kind: 'missing' } | { kind: 'unreadable'; why: string };

export function readSaved(configDir?: string): Saved {
  let text: string;
  try {
    text = fs.readFileSync(savedPath(configDir), 'utf-8');
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' ? { kind: 'missing' } : { kind: 'unreadable', why: code ?? String(e) };
  }
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return { kind: 'unreadable', why: e instanceof Error ? e.message : String(e) };
  }
  if (!isRecord(v) || !('original' in v)) return { kind: 'unreadable', why: 'no original in it' };
  if (v.original === null) return { kind: 'ok', original: null };
  return isRecord(v.original) ? { kind: 'ok', original: v.original } : { kind: 'unreadable', why: 'original is not an object' };
}

/**
 * The user's own status line command, when they had one — the one saved for the account of the Claude that runs it
 * (`configDir`: its `CLAUDE_CONFIG_DIR`). `onDamage` hears why a saved file couldn't be read.
 *
 * An account with nothing saved whose settings run work's line anyway — a settings.json copied from the default
 * account's, or a folder shared with it — falls back to the default account's saved original: that is the line its
 * settings came with, and without it the user's own line would show nowhere on that account.
 */
export function originalStatusLine(onDamage?: (why: string) => void, configDir?: string): { command: string } | null {
  let saved = readSaved(configDir);
  if (saved.kind === 'missing' && accountOf(configDir) !== 'default') saved = readSaved();
  if (saved.kind === 'unreadable') onDamage?.(saved.why);
  const o = saved.kind === 'ok' ? saved.original : null;
  return o && typeof o.command === 'string' && o.command ? { command: o.command } : null;
}

/** A settings file's statusLine entry; null when it has none or can't be read. */
function statusLineIn(file: string): StatusLine | null {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return isRecord(v) && isRecord(v.statusLine) ? v.statusLine : null;
  } catch {
    return null;
  }
}

/**
 * The status line the Claude running work's hook would show without it. work gives its Claudes its own line with
 * `--settings` (session-settings.ts), which takes the place of the user's; the user's is what Claude Code would read
 * otherwise — the project's local settings, the project's, then the account's own (`configDir`: its
 * `CLAUDE_CONFIG_DIR`, else ~/.claude). One that is work's (an older dirigent web wrapped the user's settings and it is
 * not yet given back) is the saved original's (originalStatusLine). `onDamage` hears why a saved file couldn't be read.
 */
export function userStatusLine(
  o: { configDir?: string; projectDir?: string; home?: string; onDamage?: (why: string) => void } = {},
): { command: string } | null {
  const files = [
    ...(o.projectDir
      ? [path.join(o.projectDir, '.claude', 'settings.local.json'), path.join(o.projectDir, '.claude', 'settings.json')]
      : []),
    path.join(o.configDir || path.join(o.home ?? os.homedir(), '.claude'), 'settings.json'),
  ];
  for (const file of files) {
    const line = statusLineIn(file);
    if (!line) continue;
    if (isOurs(line)) return originalStatusLine(o.onDamage, o.configDir);
    return typeof line.command === 'string' && line.command ? { command: line.command } : null;
  }
  return null;
}

/** The shell Claude Code runs a status line in: sh on POSIX, Git Bash on Windows. */
export function shellFor(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (p: string) => boolean = fs.existsSync,
): { file: string; args: (cmd: string) => string[] } {
  const args = (cmd: string) => ['-c', cmd];
  if (platform !== 'win32') return { file: '/bin/sh', args };
  const configured = env.CLAUDE_CODE_GIT_BASH_PATH;
  if (configured && exists(configured)) return { file: configured, args };
  for (const dir of (env.PATH ?? env.Path ?? '').split(';').filter(Boolean)) {
    if (!exists(path.win32.join(dir, 'git.exe'))) continue;
    for (const bash of [path.win32.join(dir, '..', 'bin', 'bash.exe'), path.win32.join(dir, 'bash.exe')])
      if (exists(bash)) return { file: bash, args };
  }
  const standard = 'C:\\Program Files\\Git\\bin\\bash.exe';
  return { file: exists(standard) ? standard : 'bash', args };
}

/**
 * How long the user's own line may take. A shell script that starts `jq` and `git` was measured at 3.6 s on a busy
 * Windows machine (each program start up to a second, 2026-11-22): at 5 s the line went blank while it was busy.
 */
export const USER_LINE_TIMEOUT_MS = 10_000;

const OUTPUT_CAP = 64 * 1024;
/** After the command exits, how long what it printed may still be on its way: its stdout can stay open past its exit. */
const EXIT_GRACE_MS = 100;

/** Stop the command and whatever it started: its process group on POSIX (a `cmd &` holding stdout keeps no hook alive), taskkill /T on Windows. */
function killCommand(pid: number): void {
  if (detachHere()) {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {
      /* no group (it wasn't detached, or has gone): the process alone */
    }
  }
  killTree(pid);
}

/** Run the user's own status line with Claude's JSON on stdin. Its output, or '' when it fails or takes too long: never rejects. */
export function runStatusLineCommand(cmd: string, stdin: string, o: { timeoutMs?: number; cwd?: string } = {}): Promise<string> {
  return new Promise((resolve) => {
    let done = false;
    const out: Buffer[] = [];
    let outBytes = 0;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn> | undefined;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // Let go of it: a pipe still held by something it started would keep this process (Claude's hook) alive past its cap.
      child?.stdout?.destroy();
      child?.stdin?.destroy();
      child?.unref();
      resolve(ok ? Buffer.concat(out).subarray(0, OUTPUT_CAP).toString('utf-8') : '');
    };
    try {
      const sh = shellFor();
      child = spawn(sh.file, sh.args(cmd), {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        cwd: o.cwd,
        // Its own process group on POSIX, so a timeout stops what it started too.
        detached: detachHere(),
        // Marked, so a command that runs work's hook again doesn't run itself (runStatusLineHook).
        env: { ...process.env, [NESTED_ENV]: '1' },
      });
      const c = child;
      timer = setTimeout(() => {
        if (c.pid) killCommand(c.pid);
        finish(false);
      }, o.timeoutMs ?? USER_LINE_TIMEOUT_MS);
      c.on('error', () => finish(false));
      c.stdout?.on('data', (d: Buffer) => {
        if (outBytes >= OUTPUT_CAP) return;
        out.push(d);
        outBytes += d.length;
      });
      // 'close' waits for stdout to end, and something the command left running (`cmd &`) holds it: the line would wait
      // for the cap, and be lost. Its exit decides; what it printed is read until stdout ends, or a moment more.
      c.on('exit', (code) => {
        if (code !== 0) finish(false);
        else grace ??= setTimeout(() => finish(true), EXIT_GRACE_MS);
      });
      c.on('close', (code) => finish(code === 0));
      c.stdin?.on('error', () => {
        /* it exited before reading: its exit code decides */
      });
      c.stdin?.end(stdin);
    } catch {
      finish(false);
    }
  });
}
