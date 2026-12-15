import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ownWorkDir, pathKey, pathWithFirst, shimScripts, withOwnWorkFirst } from '../../../src/core/platform/own-work-path.js';

/**
 * Reported: an agent work started typed `dirigent review session prepare` and got "Unknown argument" — its PATH had
 * Homebrew's older `work` first. Every agent gets the folder of THIS work's `dirigent` / `dg` / `work` / `wd` first on its PATH.
 */
describe('pathWithFirst', () => {
  it('macOS / Linux: the folder first, the rest in order', () => {
    expect(pathWithFirst('/opt/homebrew/bin:/usr/bin:/bin', '/h/.work/bin', 'darwin')).toBe('/h/.work/bin:/opt/homebrew/bin:/usr/bin:/bin');
    expect(pathWithFirst('/usr/bin', '/h/.work/bin', 'linux')).toBe('/h/.work/bin:/usr/bin');
  });

  it('already first: unchanged, never twice', () => {
    expect(pathWithFirst('/h/.work/bin:/usr/bin:/h/.work/bin', '/h/.work/bin', 'linux')).toBe('/h/.work/bin:/usr/bin:/h/.work/bin');
    expect(pathWithFirst('/h/.work/bin/:/usr/bin', '/h/.work/bin', 'linux')).toBe('/h/.work/bin/:/usr/bin');
  });

  it('later on PATH (the app appends ~/.work/bin): moved first, not duplicated', () => {
    expect(pathWithFirst('/opt/homebrew/bin:/h/.work/bin:/usr/bin', '/h/.work/bin', 'darwin')).toBe(
      '/h/.work/bin:/opt/homebrew/bin:/usr/bin',
    );
  });

  it('Windows: `;`, names compared case-blind with either slash', () => {
    expect(pathWithFirst('C:\\npm;C:\\Windows', 'C:\\Users\\a\\.work\\bin', 'win32')).toBe('C:\\Users\\a\\.work\\bin;C:\\npm;C:\\Windows');
    expect(pathWithFirst('c:/users/a/.work/bin\\;C:\\npm', 'C:\\Users\\a\\.work\\bin', 'win32')).toBe('c:/users/a/.work/bin\\;C:\\npm');
    expect(pathWithFirst('C:\\npm;c:\\users\\A\\.work\\bin', 'C:\\Users\\a\\.work\\bin', 'win32')).toBe('C:\\Users\\a\\.work\\bin;C:\\npm');
  });

  it('no PATH, or empty entries: just the folder and what there is', () => {
    expect(pathWithFirst(undefined, '/own', 'linux')).toBe('/own');
    expect(pathWithFirst('', '/own', 'linux')).toBe('/own');
    expect(pathWithFirst('/a::/b', '/own', 'linux')).toBe('/own:/a:/b');
  });
});

describe('withOwnWorkFirst', () => {
  it('Windows: the variable as the env spells it (`Path`)', () => {
    expect(pathKey({ Path: 'x' }, 'win32')).toBe('Path');
    expect(withOwnWorkFirst({ Path: 'C:\\npm', X: '1' }, 'C:\\own', 'win32')).toEqual({ Path: 'C:\\own;C:\\npm', X: '1' });
  });

  it('no folder, or first already: the same object back', () => {
    const env = { PATH: '/own:/usr/bin' };
    expect(withOwnWorkFirst(env, null, 'linux')).toBe(env);
    expect(withOwnWorkFirst(env, '/own', 'linux')).toBe(env);
  });

  it('a copy: the env given is never changed', () => {
    const env = { PATH: '/usr/bin' };
    expect(withOwnWorkFirst(env, '/own', 'linux')).toEqual({ PATH: '/own:/usr/bin' });
    expect(env.PATH).toBe('/usr/bin');
  });
});

describe('ownWorkDir', () => {
  const files = () => {
    const written = new Map<string, string>();
    return { written, write: (f: string, t: string) => void written.set(f, t), read: (f: string) => written.get(f) ?? null };
  };

  it('the desktop app’s runtime copy (macOS / Linux): its launchers’ folder, ~/.work/bin, which follows an update', () => {
    const f = files();
    expect(
      ownWorkDir({
        argv1: '/h/.work/runtime/2.28.1/dist/bin.js',
        execPath: '/h/.work/runtime/2.28.1/node',
        configDir: '/h/.work',
        platform: 'darwin',
        exists: (p) => p === '/h/.work/bin/work',
        ...f,
      }),
    ).toBe('/h/.work/bin');
    expect(f.written.size).toBe(0); // nothing of ours written
  });

  it('npm / Homebrew / a checkout: our own scripts running node on this bin.js (and wd-bin.js), written once', () => {
    const f = files();
    const d = {
      argv1: '/usr/lib/node_modules/w/dist/bin.js',
      execPath: '/usr/bin/node',
      configDir: '/h/.work',
      platform: 'linux' as const,
    };
    const dir = ownWorkDir({ ...d, exists: () => true, ...f });
    expect(dir).toMatch(/^\/h\/\.work\/agent-bin\/[0-9a-f]{12}$/);
    expect(f.written.get(`${dir}/work`)).toBe(`#!/bin/sh\nexec /usr/bin/node /usr/lib/node_modules/w/dist/bin.js "$@"\n`);
    expect(f.written.get(`${dir}/wd`)).toBe(`#!/bin/sh\nexec /usr/bin/node /usr/lib/node_modules/w/dist/wd-bin.js "$@"\n`);
    // The names after the rename run the same two scripts.
    expect(f.written.get(`${dir}/dirigent`)).toBe(f.written.get(`${dir}/work`));
    expect(f.written.get(`${dir}/dg`)).toBe(f.written.get(`${dir}/wd`));
    expect([...f.written.keys()]).toHaveLength(4);
    // Again: the same folder, nothing rewritten.
    let rewrites = 0;
    expect(ownWorkDir({ ...d, exists: () => true, read: f.read, write: () => rewrites++ })).toBe(dir);
    expect(rewrites).toBe(0);
    // Another work on the machine (another node or script): a folder of its own.
    expect(ownWorkDir({ ...d, argv1: '/src/work/dist/bin.js', exists: () => true, ...files() })).not.toBe(dir);
  });

  it('Windows: a `.cmd` for cmd.exe / PowerShell beside a sh script for Git Bash, also for the runtime copy', () => {
    const f = files();
    const dir = ownWorkDir({
      argv1: 'C:\\Users\\a b\\.work\\runtime\\2.28.1\\dist\\bin.js',
      execPath: 'C:\\Users\\a b\\.work\\runtime\\2.28.1\\node.exe',
      configDir: 'C:\\Users\\a b\\.work',
      platform: 'win32',
      exists: () => true,
      ...f,
    });
    expect(dir).toMatch(/^C:\\Users\\a b\\\.work\\agent-bin\\[0-9a-f]{12}$/);
    expect(f.written.get(`${dir}\\work.cmd`)).toBe(
      '@echo off\r\n"C:\\Users\\a b\\.work\\runtime\\2.28.1\\node.exe" "C:\\Users\\a b\\.work\\runtime\\2.28.1\\dist\\bin.js" %*\r\n',
    );
    expect(f.written.get(`${dir}\\work`)).toBe(
      `#!/bin/sh\nexec 'C:/Users/a b/.work/runtime/2.28.1/node.exe' 'C:/Users/a b/.work/runtime/2.28.1/dist/bin.js' "$@"\n`,
    );
    expect(f.written.has(`${dir}\\wd.cmd`) && f.written.has(`${dir}\\wd`)).toBe(true);
    expect(f.written.get(`${dir}\\dirigent.cmd`)).toBe(f.written.get(`${dir}\\work.cmd`));
    expect(f.written.has(`${dir}\\dg.cmd`) && f.written.has(`${dir}\\dg`)).toBe(true);
  });

  it('run from TypeScript (tsx), or a script that is not there: none', () => {
    const d = { execPath: '/usr/bin/node', configDir: '/h/.work', platform: 'linux' as const, ...files() };
    expect(ownWorkDir({ ...d, argv1: '/src/work/src/bin.ts', exists: () => true })).toBeNull();
    expect(ownWorkDir({ ...d, argv1: '/gone/dist/bin.js', exists: () => false })).toBeNull();
  });

  it('a `%` in a path is doubled in the .cmd (a batch file would expand it)', () => {
    expect(shimScripts('C:\\n%x%\\node.exe', 'C:\\w\\bin.js', 'win32')['.cmd']).toContain('"C:\\n%%x%%\\node.exe"');
  });

  it.skipIf(process.platform === 'win32')('the script written really runs node on the script, passing the arguments as they are', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'own-work-'));
    try {
      const dist = path.join(root, 'it is', 'dist');
      fs.mkdirSync(dist, { recursive: true });
      fs.writeFileSync(path.join(dist, 'bin.js'), 'console.log(JSON.stringify(process.argv.slice(2)))');
      const dir = ownWorkDir({ argv1: path.join(dist, 'bin.js'), configDir: path.join(root, 'cfg') });
      expect(dir).not.toBeNull();
      const out = spawnSync('sh', ['-c', 'work "a b" "$x"'], {
        encoding: 'utf8',
        env: { ...process.env, PATH: pathWithFirst(process.env.PATH, dir!), x: '$(echo no)' },
      });
      expect(JSON.parse(out.stdout)).toEqual(['a b', '$(echo no)']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
