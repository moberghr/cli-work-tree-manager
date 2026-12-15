import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { json, withDb } from '../../platform/db.js';
import { findOnPath } from '../../platform/find-on-path.js';
import { launchFor } from '../../platform/batch-launch.js';
import spawn from '../../platform/spawn.js';
import { killTreeAsync } from '../../platform/process.js';
import { atLeast, parseClaudeVersion, runVersion } from './version.js';

/**
 * work keeps Claude Code up to date (asked for: "Update available! Run: brew upgrade claude-code — i don't want to run
 * it, work should keep it up to date"). Every so often dirigent web asks npm for the newest Claude Code; when the one
 * installed is older, it runs the update the way it was installed — Homebrew's cask or formula, Claude's own installer
 * (`claude update`) or a global npm install — and then the sessions move onto it between turns (agent-restart.ts:
 * a running Claude keeps the binary it started with). The setting `claudeCode.autoUpdate` (on by default) turns it off.
 *
 * A version it tried and couldn't get (Homebrew's cask can come a few hours after npm) is tried again only after
 * RETRY_SAME_MS, so a lagging cask isn't asked every hour.
 */

export type ClaudeInstallKind = 'brew-cask' | 'brew-formula' | 'native' | 'npm' | 'unknown';

export interface ClaudeInstall {
  kind: ClaudeInstallKind;
  /** The file `claude` really runs (links followed). */
  file: string;
  /** How to update it; null for an install Dirigent doesn't know how to update. */
  update: { cmd: string; args: string[] } | null;
}

const slash = (p: string) => p.replace(/\\/g, '/');

/**
 * How Claude Code was installed, from the file `claude` really runs, and the command that updates it that way. Pure.
 *   /opt/homebrew/Caskroom/claude-code/2.1.323/claude        → Homebrew cask: <prefix>/bin/brew upgrade --cask claude-code
 *   /opt/homebrew/Cellar/claude-code/2.1.323/bin/claude       → Homebrew formula: <prefix>/bin/brew upgrade claude-code
 *   ~/.local/share/claude/versions/2.1.323                    → Claude's own installer: claude update
 *   <prefix>/lib/node_modules/@anthropic-ai/claude-code/cli.js → npm: npm install -g @anthropic-ai/claude-code@latest
 */
export function claudeInstallOf(realFile: string, platform: NodeJS.Platform = process.platform): ClaudeInstall {
  const f = slash(realFile);
  const brewAt = (marker: string) => {
    const i = f.indexOf(marker);
    return i > 0 ? path.join(realFile.slice(0, i), 'bin', 'brew') : null;
  };
  const cask = brewAt('/Caskroom/claude-code/');
  if (cask) return { kind: 'brew-cask', file: realFile, update: { cmd: cask, args: ['upgrade', '--cask', 'claude-code'] } };
  const formula = brewAt('/Cellar/claude-code/');
  if (formula) return { kind: 'brew-formula', file: realFile, update: { cmd: formula, args: ['upgrade', 'claude-code'] } };
  if (/\/claude\/versions\/[^/]+$/.test(f) || /\/\.local\/bin\/claude(\.exe)?$/.test(f))
    return { kind: 'native', file: realFile, update: { cmd: realFile, args: ['update'] } };
  const npmAt = f.indexOf('/node_modules/@anthropic-ai/claude-code/');
  if (npmAt > 0) {
    // <prefix>/lib/node_modules on Unix, <prefix>/node_modules on Windows; npm sits in <prefix>/bin or <prefix>.
    const modules = realFile.slice(0, npmAt);
    const prefix = path.basename(path.dirname(modules)) === 'lib' ? path.dirname(path.dirname(modules)) : path.dirname(modules);
    const npm = platform === 'win32' ? path.join(prefix, 'npm.cmd') : path.join(prefix, 'bin', 'npm');
    return { kind: 'npm', file: realFile, update: { cmd: npm, args: ['install', '-g', '@anthropic-ai/claude-code@latest'] } };
  }
  return { kind: 'unknown', file: realFile, update: null };
}

/** The newest Claude Code on npm (its `latest` tag): every install kind publishes from it. Null: couldn't ask. */
export async function latestClaudeVersion(fetchImpl: typeof fetch = fetch, timeoutMs = 15_000): Promise<string | null> {
  try {
    const res = await fetchImpl('https://registry.npmjs.org/@anthropic-ai%2Fclaude-code/latest', {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const v = ((await res.json()) as { version?: unknown }).version;
    return typeof v === 'string' && parseClaudeVersion(v) ? v : null;
  } catch {
    return null;
  }
}

/** A version tried and not got is tried again after this long (a Homebrew cask that comes after npm). */
export const RETRY_SAME_MS = 12 * 3600_000;
const KEY = 'claude:update-tried';

function lastTried(): { version: string; at: number } | null {
  return withDb((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
    const v = row ? (json.parse(row.value) as { version?: unknown; at?: unknown } | null) : null;
    return v && typeof v.version === 'string' && typeof v.at === 'number' ? { version: v.version, at: v.at } : null;
  });
}

function noteTried(version: string, at: number): void {
  withDb((d) => d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(KEY, JSON.stringify({ version, at })));
}

export type UpdateCheck =
  | { kind: 'up-to-date'; installed: string }
  | { kind: 'updated'; from: string; to: string }
  | { kind: 'not-yet'; installed: string; latest: string; why: string }
  | { kind: 'waiting'; installed: string; latest: string }
  | { kind: 'cannot'; why: string };

export interface ToolUpdateIo {
  /** The file `claude` runs, links followed (null: not on PATH). */
  find: () => string | null;
  /** Its version (`claude --version`, parsed), or null. */
  installed: (file: string) => Promise<string | null>;
  latest: () => Promise<string | null>;
  /** Run the update: whether it exited 0, and the end of what it printed. */
  run: (cmd: string, args: string[]) => Promise<{ ok: boolean; output: string }>;
  tried?: () => { version: string; at: number } | null;
  noteTried?: (version: string, at: number) => void;
  now?: () => number;
  platform?: NodeJS.Platform;
}

/**
 * Look, and update when there is a newer one: what happened. After an update the installed version is asked again,
 * so "updated" means it really changed (Homebrew's cask may not have the version npm has yet: "not-yet").
 */
export async function keepClaudeUpdated(io: ToolUpdateIo = realToolUpdateIo()): Promise<UpdateCheck> {
  const now = (io.now ?? Date.now)();
  const file = io.find();
  if (!file) return { kind: 'cannot', why: "claude isn't on PATH" };
  const install = claudeInstallOf(file, io.platform);
  const installed = await io.installed(file);
  if (!installed) return { kind: 'cannot', why: "Claude Code's version can't be told (claude --version gave none)" };
  const latest = await io.latest();
  if (!latest) return { kind: 'cannot', why: "couldn't ask npm for the newest Claude Code" };
  if (atLeast(parseClaudeVersion(installed)!, parseClaudeVersion(latest)!)) return { kind: 'up-to-date', installed };
  if (!install.update)
    return { kind: 'cannot', why: `Claude Code ${latest} is out, but Dirigent doesn't know how to update this install (${file})` };
  const tried = (io.tried ?? lastTried)();
  if (tried && tried.version === latest && now - tried.at < RETRY_SAME_MS) return { kind: 'waiting', installed, latest };
  (io.noteTried ?? noteTried)(latest, now);
  const r = await io.run(install.update.cmd, install.update.args);
  const after = (await io.installed(io.find() ?? file)) ?? installed;
  if (after !== installed) return { kind: 'updated', from: installed, to: after };
  const said = r.output.trim().split('\n').slice(-3).join(' · ').slice(0, 300);
  return {
    kind: 'not-yet',
    installed,
    latest,
    why: r.ok
      ? `${install.update.cmd.split(/[\\/]/).pop()} found nothing newer yet${said ? ` (${said})` : ''}`
      : `the update failed: ${said || 'no output'}`,
  };
}

/** How long an update may take (Homebrew updates its own lists first). */
export const UPDATE_TIMEOUT_MS = 10 * 60_000;

function runUpdate(cmd: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const launch = launchFor(cmd, args);
    if ('refused' in launch) return resolve({ ok: false, output: launch.refused });
    let out = '';
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, output: out.slice(-4000) });
    };
    // Homebrew asks nothing when there's no terminal; no analytics prompt, no cleanup of other formulae.
    const env = { ...process.env, HOMEBREW_NO_ENV_HINTS: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1', NONINTERACTIVE: '1' };
    const child = spawn(launch.cmd, launch.args, { cwd: os.homedir(), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      if (child.pid) void killTreeAsync(child.pid);
      else child.kill();
      out += '\n(timed out)';
      done(false);
    }, UPDATE_TIMEOUT_MS);
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', (e) => ((out += `\n${e.message}`), done(false)));
    child.on('close', (code) => done(code === 0));
  });
}

export function realToolUpdateIo(): ToolUpdateIo {
  return {
    find: () => {
      const f = findOnPath('claude');
      if (!f) return null;
      try {
        return fs.realpathSync(f);
      } catch {
        return f;
      }
    },
    installed: async (file) => {
      const text = await runVersion(file);
      const v = text ? parseClaudeVersion(text) : null;
      return v ? v.join('.') : null;
    },
    latest: () => latestClaudeVersion(),
    run: runUpdate,
  };
}

/** One line for Activity. Pure. */
export function updateCheckText(r: UpdateCheck): string {
  switch (r.kind) {
    case 'up-to-date':
      return `Claude Code is up to date (${r.installed})`;
    case 'updated':
      return `updated Claude Code ${r.from} → ${r.to}; sessions move onto it between turns`;
    case 'waiting':
      return `Claude Code ${r.latest} is out; tried already, trying again later (this is ${r.installed})`;
    case 'not-yet':
      return `Claude Code ${r.latest} is out, still on ${r.installed}: ${r.why}`;
    case 'cannot':
      return r.why;
  }
}
