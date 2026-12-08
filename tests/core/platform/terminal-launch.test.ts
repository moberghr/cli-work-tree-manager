import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inFolder, LINUX_TERMINALS, pickTerminal, terminalLaunch, terminalName } from '../../../src/core/platform/terminal-launch.js';

const job = { cwd: '/w/repo feat', title: 'repo · feat/x', argv: ['/usr/bin/node', '/opt/work/bin.js', 'attach'] };

describe('terminalName', () => {
  it('drops the folder, .exe and case', () => {
    expect(terminalName('C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe')).toBe('wt');
    expect(terminalName('/usr/bin/Kitty')).toBe('kitty');
    expect(terminalName(' iTerm.app ')).toBe('iterm');
  });
});

describe('terminalLaunch', () => {
  it('Windows Terminal: a new tab in the last window, titled, in the folder', () => {
    expect(terminalLaunch('wt.exe', job, 'win32')).toEqual({
      cmd: 'wt.exe',
      args: ['-w', '0', 'nt', '--title', job.title, '-d', job.cwd, ...job.argv],
      detached: false,
    });
  });

  it('Windows without Windows Terminal: the program itself, detached, so it gets a console window of its own', () => {
    expect(terminalLaunch('conhost', job, 'win32')).toEqual({ cmd: job.argv[0], args: job.argv.slice(1), detached: true });
  });

  it('macOS Terminal.app: osascript with the folder and program as argv, never in the script', () => {
    const l = terminalLaunch('Terminal', job, 'darwin')!;
    expect(l.cmd).toBe('osascript');
    expect(l.args.slice(-4)).toEqual([job.cwd, ...job.argv]);
    const script = l.args.slice(0, -4);
    expect(script.filter((_, i) => i % 2 === 0).every((a) => a === '-e')).toBe(true);
    expect(script.join('\n')).not.toContain(job.cwd);
    expect(script.join('\n')).toContain('tell application "Terminal"');
    expect(script.join('\n')).toContain('quoted form of');
  });

  it('macOS iTerm', () => {
    expect(terminalLaunch('iTerm', job, 'darwin')!.args.join('\n')).toContain('tell application "iTerm"');
  });

  it('Linux terminals: the folder by flag, and the command changes into it itself (a single-instance terminal ignores both)', () => {
    const run = inFolder(job.cwd, job.argv);
    expect(terminalLaunch('ptyxis', job, 'linux')).toEqual({
      cmd: 'ptyxis',
      args: ['--new-window', '-d', job.cwd, '-T', job.title, '--', ...run],
      detached: true,
    });
    expect(terminalLaunch('/usr/bin/kitty', job, 'linux')!.args).toEqual(['--directory', job.cwd, '--title', job.title, ...run]);
    expect(terminalLaunch('gnome-terminal', job, 'linux')!.args).toEqual(['--tab', `--working-directory=${job.cwd}`, '--', ...run]);
    for (const t of LINUX_TERMINALS) expect(terminalLaunch(t, job, 'linux')!.args.slice(-run.length)).toEqual(run);
  });

  it('Windows Terminal gets the command as it is (it takes -d; there is no sh)', () => {
    expect(terminalLaunch('wt', job, 'win32')!.args.slice(-3)).toEqual(job.argv);
  });

  it('a terminal it does not know: null', () => {
    expect(terminalLaunch('mystery-term', job, 'linux')).toBeNull();
    expect(terminalLaunch('Terminal', job, 'linux')).toBeNull();
  });
});

describe('pickTerminal', () => {
  const has =
    (...names: string[]) =>
    (cmd: string) =>
      names.includes(cmd);

  it('config wins on every platform', () => {
    expect(pickTerminal(' wezterm ', 'linux', {}, has())).toBe('wezterm');
    expect(pickTerminal('iTerm', 'darwin', {}, has())).toBe('iTerm');
  });

  it('Windows: Windows Terminal when installed, else a console window', () => {
    expect(pickTerminal(undefined, 'win32', {}, has('wt.exe'))).toBe('wt.exe');
    expect(pickTerminal(undefined, 'win32', {}, has())).toBe('conhost');
  });

  it('macOS: Terminal.app', () => {
    expect(pickTerminal(undefined, 'darwin', {}, has())).toBe('Terminal');
  });

  it('Linux: $TERMINAL when it is one work knows and is installed, else the first known on PATH, else none', () => {
    expect(pickTerminal(undefined, 'linux', { TERMINAL: 'foot' }, has('foot', 'ptyxis'))).toBe('foot');
    expect(pickTerminal(undefined, 'linux', { TERMINAL: 'mystery' }, has('mystery', 'kitty'))).toBe('kitty');
    expect(pickTerminal(undefined, 'linux', {}, has('xterm', 'konsole'))).toBe('konsole');
    expect(pickTerminal(undefined, 'linux', {}, has())).toBeNull();
  });
});

describe.skipIf(process.platform === 'win32')('inFolder', () => {
  it('runs the program in the folder, whatever is in its name, with its arguments as they are', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'term $(touch x) ; "q" '));
    const [cmd, ...args] = inFolder(dir, [process.execPath, '-e', 'console.log(process.cwd() + "|" + process.argv[1])', 'a b;c']);
    expect(execFileSync(cmd!, args, { cwd: os.homedir(), encoding: 'utf8' }).trim()).toBe(`${fs.realpathSync(dir)}|a b;c`);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
