import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { completionScript } from '../../src/commands/completion.js';
import { detectShellProfiles, installCompletionLine, setupCompletions } from '../../src/commands/shared/setup-completions.js';

/** Completions are set up for the command's two names: `dirigent`, and `work` (the name before the rename). */
describe('completion scripts', () => {
  it('bash and zsh register a function for each name', () => {
    for (const shell of [undefined, 'bash', 'zsh']) {
      const script = completionScript(shell);
      for (const name of ['dirigent', 'work']) {
        expect(script).toContain(`_${name}_yargs_completions()`);
        expect(script).toContain(`type_list=$(${name} --get-yargs-completions`);
        expect(script).toMatch(new RegExp(`complete .*-F _${name}_yargs_completions ${name}\\n`));
      }
    }
    expect(completionScript('zsh')).toMatch(/^autoload -Uz bashcompinit/);
  });

  it('PowerShell registers a completer for each name, which asks that same name', () => {
    for (const shell of ['powershell', 'ps']) {
      const script = completionScript(shell);
      for (const name of ['dirigent', 'work']) {
        expect(script).toContain(`Register-ArgumentCompleter -CommandName ${name} -Native`);
        expect(script).toContain(`& ${name} --get-yargs-completions ${name} @completedArgs`);
      }
    }
  });

  it('fish: both names by default, one with a name (fish wants a file for each)', () => {
    const both = completionScript('fish');
    for (const name of ['dirigent', 'work']) expect(both).toContain(`complete -c ${name} -f -a '(__${name}_complete)'`);
    const one = completionScript('fish', 'dirigent');
    expect(one).toContain("complete -c dirigent -f -a '(__dirigent_complete)'");
    expect(one).not.toContain('complete -c work ');
  });
});

describe.skipIf(process.platform === 'win32')('installing fish completions', () => {
  let home: string;
  const saved = { SHELL: process.env.SHELL, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'completion-'));
    process.env.SHELL = '/usr/bin/fish';
    process.env.XDG_CONFIG_HOME = home;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  const file = (name: string) => path.join(home, 'fish', 'completions', `${name}.fish`);

  it('writes a file for each name, each completing its own command', () => {
    expect(detectShellProfiles().map((p) => p.profilePath)).toEqual([file('dirigent'), file('work')]);
    expect(setupCompletions().map((r) => r.status)).toEqual(['created-file', 'created-file']);
    expect(fs.readFileSync(file('dirigent'), 'utf8')).toContain("complete -c dirigent -f -a '(__dirigent_complete)'");
    expect(fs.readFileSync(file('work'), 'utf8')).toContain("complete -c work -f -a '(__work_complete)'");
    expect(setupCompletions().map((r) => r.status)).toEqual(['already-exists', 'already-exists']);
  });

  it('someone who had only work.fish (installed before the rename) gets dirigent.fish too', () => {
    const [, work] = detectShellProfiles();
    expect(installCompletionLine(work!).status).toBe('created-file');
    expect(setupCompletions().map((r) => r.status)).toEqual(['created-file', 'already-exists']);
    expect(fs.existsSync(file('dirigent'))).toBe(true);
  });
});
