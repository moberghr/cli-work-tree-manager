import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getConfigDir } from './config-dir.js';
import { atomicWriteFile } from './fs-safe.js';
import { debugLog } from './logger.js';
import { shQuote, workInvocation, type WorkInvocationDeps } from './work-command.js';

/**
 * The folder whose `dirigent`, `dg`, `dirigent` and `wd` are THIS work, put first on the PATH of every agent work starts,
 * so a plain `dirigent …` or `work …` (the name before the rename, kept) the agent types (the work-sessions skill, the session intro) runs this work, not whatever PATH finds first.
 *
 * Reported (macOS): a session's agent ran `dirigent review session prepare` and got "Unknown argument". Its PATH had
 * /opt/homebrew/bin first, where Homebrew's `dirigent` was 2.20.2; the desktop app's launcher (~/.work/bin/work, 2.28)
 * came later — the app APPENDS ~/.work/bin to the user's PATH (desktop-app.md). work's hooks were fine (they name
 * work by its full path, `workCommand`); what the agent typed itself was not.
 *
 * Which folder:
 * - The desktop app's runtime copy on macOS/Linux (the launcher `workInvocation` names): `~/.work/bin`, which holds
 *   all four, each running `runtime/current` — so an agent restored after an update runs the new version.
 * - Anything else (npm global, `npm link`, Homebrew, a checkout, Windows): a folder of four small scripts of our own,
 *   `~/.work/agent-bin/<hash>/`, each running node on this work's script (`bin.js` / `wd-bin.js`), with a `.cmd` of
 *   each beside it on Windows (cmd.exe and PowerShell start the `.cmd`; Git Bash, which Claude Code's Bash tool runs,
 *   starts only the extensionless one). The PTY host runs from the real `dist/bin.js` (`spawnDetachedWork`), so the
 *   folder of a `dirigent` link on PATH can't be found from inside it; the scripts need no lookup. The hash is of node and
 *   the script, so two works on one machine (a checkout and the app) never write over each other's.
 * - Run from TypeScript (`npm run dev`, tsx): none — node alone can't run `bin.ts`. PATH is left as it is.
 */

/** Where the scripts go: one folder per (node, script) pair. */
export const AGENT_BIN_DIR = 'agent-bin';

export interface OwnWorkDeps extends WorkInvocationDeps {
  write?: (file: string, text: string) => void;
  read?: (file: string) => string | null;
}

const readText = (file: string): string | null => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** Written only when it differs (two works starting at once write the same text: atomic, so never half a script). */
const writeScript = (file: string, text: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFile(file, text);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o755);
};

/** A batch file's argument: quoted; `%` doubled (a batch file expands it). */
const cmdQuote = (word: string): string => `"${word.replace(/%/g, '%%')}"`;

/** The scripts that run `node script` with the arguments given, by file name. */
export function shimScripts(node: string, script: string, platform: NodeJS.Platform): Record<string, string> {
  const out: Record<string, string> = { '': `#!/bin/sh\nexec ${shQuote(node, platform)} ${shQuote(script, platform)} "$@"\n` };
  if (platform === 'win32') out['.cmd'] = `@echo off\r\n${cmdQuote(node)} ${cmdQuote(script)} %*\r\n`;
  return out;
}

/** The command names (`bin.js`) and the diff viewer's (`wd-bin.js`): the new ones, and the ones before the rename. */
export const CLI_NAMES = ['dirigent', 'work'] as const;
export const DIFF_NAMES = ['dg', 'wd'] as const;

/** The folder whose `dirigent` / `dg` / `dirigent` / `wd` run this work (writing the scripts when they are ours), or null when there is none. */
export function ownWorkDir(d: OwnWorkDeps = {}): string | null {
  const platform = d.platform ?? process.platform;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const inv = workInvocation(d);
  if (inv.length === 1) return pathMod.dirname(inv[0]);
  const [node, bin] = inv;
  const exists = d.exists ?? fs.existsSync;
  if (!bin.endsWith('.js') || !exists(bin)) return null;
  const dir = pathMod.join(
    d.configDir ?? getConfigDir(),
    AGENT_BIN_DIR,
    createHash('sha256').update(`${node}\0${bin}`).digest('hex').slice(0, 12),
  );
  const read = d.read ?? readText;
  const write = d.write ?? writeScript;
  const diffBin = pathMod.join(pathMod.dirname(bin), 'wd-bin.js');
  for (const [name, script] of [...CLI_NAMES.map((n) => [n, bin] as const), ...DIFF_NAMES.map((n) => [n, diffBin] as const)]) {
    for (const [ext, text] of Object.entries(shimScripts(node, script, platform))) {
      const file = pathMod.join(dir, name + ext);
      if (read(file) !== text) write(file, text);
    }
  }
  return dir;
}

/** Folder names compared as the platform does: case-blind on Windows, a trailing separator ignored. */
function sameDir(a: string, b: string, platform: NodeJS.Platform): boolean {
  const norm = (p: string) => {
    const s = platform === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p;
    return s.length > 1 ? s.replace(/[\\/]+$/, '') : s;
  };
  return norm(a) === norm(b);
}

/** `current` with `dir` first: unchanged when it is first already; a later copy of it dropped, the rest in order. */
export function pathWithFirst(current: string | undefined, dir: string, platform: NodeJS.Platform = process.platform): string {
  const sep = platform === 'win32' ? ';' : ':';
  const parts = (current ?? '').split(sep);
  if (parts.length && sameDir(parts[0], dir, platform)) return current as string;
  return [dir, ...parts.filter((p) => p && !sameDir(p, dir, platform))].join(sep);
}

/** The env's PATH variable's name: as spelled there (Windows' names are case-blind: `Path`), else `PATH`. */
export function pathKey(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return 'PATH';
  return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
}

let cached: { dir: string | null } | undefined;

/** This process's own folder (the default deps), found once. Never throws: a failure leaves PATH as it is, logged. */
export function ownWorkDirOnce(): string | null {
  if (!cached) {
    try {
      cached = { dir: ownWorkDir() };
    } catch (err) {
      debugLog('WARN', "putting this work's own folder on the agents' PATH failed:", err);
      cached = { dir: null };
    }
  }
  return cached.dir;
}

/** `env` with this work's folder first on its PATH: a copy, or `env` itself when nothing changes. */
export function withOwnWorkFirst<T extends Record<string, string | undefined>>(
  env: T,
  dir: string | null = ownWorkDirOnce(),
  platform: NodeJS.Platform = process.platform,
): T {
  if (!dir) return env;
  const key = pathKey(env, platform);
  const next = pathWithFirst(env[key], dir, platform);
  return next === env[key] ? env : { ...env, [key]: next };
}
