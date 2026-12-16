import { spawn } from 'node:child_process';
import { findOnPath } from './find-on-path.js';
import { programPath } from './program-path.js';
import { whenStarted } from './started.js';
import { detachHere } from './process.js';
import { loadConfig } from './config.js';
import type { LaunchCommand } from './launch.js';

/** What to run in the new terminal, where, and what to call its tab. */
export interface TerminalJob {
  cwd: string;
  title: string;
  /** The program and its arguments (argv, never a shell line). */
  argv: string[];
}

/** A terminal start: the program, its arguments, and whether it is started detached (its own console on Windows). */
export interface TerminalLaunch extends LaunchCommand {
  detached: boolean;
}

/**
 * The argument list each known terminal takes to open `job` in a new window or tab. Keyed by the program's name
 * without a path or `.exe`. Each sets the folder itself where it has a flag for it; the spawn's cwd is the folder too.
 */
const TERMINALS: Record<string, (j: TerminalJob) => string[]> = {
  // wt splits its own command line on `;`: the caller refuses a folder with one and strips it from the title.
  wt: (j) => ['-w', '0', 'nt', '--title', j.title, '-d', j.cwd, ...j.argv],
  ptyxis: (j) => ['--new-window', '-d', j.cwd, '-T', j.title, '--', ...j.argv],
  'gnome-terminal': (j) => ['--tab', `--working-directory=${j.cwd}`, '--', ...j.argv],
  kgx: (j) => ['--tab', `--working-directory=${j.cwd}`, '--', ...j.argv],
  konsole: (j) => ['--new-tab', '--workdir', j.cwd, '-p', `tabtitle=${j.title}`, '-e', ...j.argv],
  'xfce4-terminal': (j) => ['--tab', '--working-directory', j.cwd, '--title', j.title, '-x', ...j.argv],
  kitty: (j) => ['--directory', j.cwd, '--title', j.title, ...j.argv],
  alacritty: (j) => ['--working-directory', j.cwd, '--title', j.title, '-e', ...j.argv],
  wezterm: (j) => ['start', '--cwd', j.cwd, '--', ...j.argv],
  ghostty: (j) => [`--working-directory=${j.cwd}`, `--title=${j.title}`, '-e', ...j.argv],
  foot: (j) => ['--working-directory', j.cwd, '--title', j.title, ...j.argv],
  xterm: (j) => ['-T', j.title, '-e', ...j.argv],
  'x-terminal-emulator': (j) => ['-e', ...j.argv],
};

/** Tried in order on Linux and the BSDs when config `terminalApp` names none: the desktops' own first, then the rest. */
export const LINUX_TERMINALS = [
  'ptyxis',
  'gnome-terminal',
  'konsole',
  'kgx',
  'xfce4-terminal',
  'ghostty',
  'kitty',
  'wezterm',
  'alacritty',
  'foot',
  'x-terminal-emulator',
  'xterm',
];

/**
 * macOS: an AppleScript that opens a Terminal.app (or iTerm) window in a folder running a program. The folder and
 * the program reach it as `argv`, never pasted into the script, and `quoted form of` quotes them for the shell the
 * window runs (zsh, bash or fish all read `'…'` alike).
 */
const MAC_LINE = `"cd " & quoted form of (item 1 of argv) & " && exec" & my shellWords(rest of argv)`;
const MAC_WORDS = [
  'on shellWords(xs)',
  'set s to ""',
  'repeat with x in xs',
  'set s to s & " " & quoted form of (x as text)',
  'end repeat',
  'return s',
  'end shellWords',
];
const MAC_SCRIPTS: Record<string, string[]> = {
  terminal: ['on run argv', 'tell application "Terminal"', 'activate', `do script ${MAC_LINE}`, 'end tell', 'end run', ...MAC_WORDS],
  iterm: [
    'on run argv',
    'tell application "iTerm"',
    'activate',
    'set w to (create window with default profile)',
    `tell current session of w to write text ${MAC_LINE}`,
    'end tell',
    'end run',
    ...MAC_WORDS,
  ],
};

/** The program's bare name, as `TERMINALS` keys it: no folder, no `.exe`, lower case. */
export function terminalName(program: string): string {
  return (program.trim().split(/[\\/]/).pop() ?? '').replace(/\.(exe|app)$/i, '').toLowerCase();
}

/**
 * How to open `job` in `terminal` (config `terminalApp`, or one found on PATH) on `platform`. Null for a terminal work
 * doesn't know how to give a folder and a command to.
 *
 * - Windows: Windows Terminal (`wt`), else a console window of its own: the program started detached (Node gives a
 *   detached console program a new console), which needs nothing installed.
 * - macOS: Terminal.app by default, or iTerm, through `osascript`; a CLI terminal (kitty, wezterm, …) by its flags.
 * - Elsewhere: the terminal's own flags (`TERMINALS`).
 */
export function terminalLaunch(terminal: string, job: TerminalJob, platform: NodeJS.Platform = process.platform): TerminalLaunch | null {
  const name = terminalName(terminal);
  if (platform === 'win32' && (name === 'conhost' || name === 'console')) {
    // A console window of its own: Node gives a detached console program a new one (the windows-hide test allows this one).
    return { cmd: job.argv[0], args: job.argv.slice(1), detached: true };
  }
  if (platform === 'darwin' && (name === 'terminal' || name === 'iterm' || name === 'iterm2')) {
    const script = MAC_SCRIPTS[name === 'terminal' ? 'terminal' : 'iterm'];
    return { cmd: 'osascript', args: [...script.flatMap((l) => ['-e', l]), job.cwd, ...job.argv], detached: detachHere(platform) };
  }
  const args = TERMINALS[name];
  if (!args) return null;
  // Off Windows the command changes into the folder itself: a terminal that is one running app (ptyxis,
  // gnome-terminal, kitty's single instance) opens the window from its own folder, whatever flag or cwd it was given
  // (reported: ptyxis opened in home, so `dirigent attach` found no session there).
  const run = platform === 'win32' ? job : { ...job, argv: inFolder(job.cwd, job.argv) };
  return { cmd: terminal.trim(), args: args(run), detached: detachHere(platform) };
}

/**
 * `argv` run from `cwd` through `sh`: the folder and the program are sh's positional arguments, never part of its
 * script, so nothing in them is read as shell.
 */
export function inFolder(cwd: string, argv: string[]): string[] {
  return ['/bin/sh', '-c', 'cd -- "$1" && shift && exec "$@"', 'sh', cwd, ...argv];
}

/**
 * The terminal to use: config `terminalApp` when set, else the platform's — Windows Terminal when it is installed (a
 * console window when not), Terminal.app on macOS, the first of `LINUX_TERMINALS` on PATH elsewhere (`$TERMINAL`
 * first, when it names one work knows). Null when there is none.
 */
export function pickTerminal(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  onPath: (cmd: string) => boolean = (cmd) => findOnPath(cmd, env, platform) !== null,
): string | null {
  if (configured?.trim()) return configured.trim();
  if (platform === 'win32') return onPath('wt.exe') ? 'wt.exe' : 'conhost';
  if (platform === 'darwin') return 'Terminal';
  const preferred = env.TERMINAL?.trim();
  if (preferred && TERMINALS[terminalName(preferred)] && onPath(preferred)) return preferred;
  return LINUX_TERMINALS.find(onPath) ?? null;
}

/**
 * Open a new terminal window or tab in `job.cwd` running `job.argv`. Resolves with why it couldn't (said to the user
 * as it is), or null once the terminal started. argv only, no shell (§1.1).
 */
export async function openTerminal(job: TerminalJob): Promise<string | null> {
  const configured = loadConfig()?.terminalApp;
  const terminal = pickTerminal(configured);
  if (!terminal) {
    return `no terminal found (tried ${LINUX_TERMINALS.join(', ')}) — set "terminalApp" in Dirigent's config, or run \`dirigent attach\` in the worktree`;
  }
  const launch = terminalLaunch(terminal, job);
  if (!launch) {
    return `Dirigent doesn't know how to start ${terminal} in a folder — set "terminalApp" in Dirigent's config to one of: ${Object.keys(TERMINALS).join(', ')}`;
  }
  if (terminalName(launch.cmd) === 'wt' && job.cwd.includes(';')) return 'worktree path contains ";", which wt.exe cannot take';
  let child: ReturnType<typeof spawn>;
  try {
    // By its absolute file on PATH (program-path.ts): never a `wt.exe` committed at the worktree's root.
    child = spawn(programPath(launch.cmd), launch.args, {
      cwd: job.cwd,
      stdio: 'ignore',
      shell: false,
      detached: launch.detached,
      windowsHide: false, // a terminal window: the window is what was asked for
      // node's spawn, not work's wrapper: no shellEnv — the shell in the window is the user's (shell-env.ts).
    });
  } catch (err) {
    return `could not start ${terminal}: ${(err as Error).message}`;
  }
  // A missing program fails after spawn() returns: wait for it to start (or not), never "ok" for a window that didn't
  // open. Its later errors are swallowed so they can't crash the server.
  const why = await whenStarted(child);
  child.unref();
  return why ? `${terminal} didn't start: ${why}` : null;
}
