import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { checkTools, saveFolders, setupState } from '../core/setup/first-run.js';
import type { SetupWire } from '../core/api-types.js';

/**
 * `dirigent setup` — the dashboard's Welcome page from the CLI (core/setup/first-run.ts, the same core as `GET/POST
 * /api/setup`): where first-run setup stands (config, folders, repos, sessions, the tools check), and
 * `--worktrees <dir> --repos <dir>` saves the two folders without a question. `dirigent init` is the interactive set-up
 * (it asks, and also picks the AI tool, the repos to add and tab completion); this one is for an agent or a script.
 * Works without dirigent web (first run: often none yet); a save goes through dirigent web when it runs, so the dashboard
 * hears of it.
 */

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

function show(s: SetupWire): void {
  const mark = (ok: boolean) => (ok ? chalk.green('✓') : chalk.red('✗'));
  console.log(`${mark(s.configured)} folders: ${s.configured ? `worktrees in ${s.worktreesRoot}` : 'not set'}`);
  if (s.reposFolder) console.log(chalk.gray(`  repos folder: ${s.reposFolder}`));
  if (!s.configured) {
    const g = s.suggested;
    console.log(
      chalk.gray(
        `  suggested: dirigent setup --worktrees ${g.worktreesRoot}${g.reposFolder ? ` --repos ${g.reposFolder}` : ' --repos <folder>'}`,
      ),
    );
  }
  console.log(`${mark(s.repos > 0)} repos: ${s.repos}${s.repos ? '' : chalk.gray(' (add one: dirigent add-repo, or the Repos page)')}`);
  console.log(chalk.gray(`  live sessions: ${s.sessions}`));
  for (const t of s.tools)
    console.log(
      `${t.ok ? chalk.green('✓') : t.needed ? chalk.red('✗') : chalk.yellow('–')} ${t.label}${t.needed ? '' : chalk.gray(' (optional)')}: ${chalk.gray(t.detail)}`,
    );
}

export const setupCommand: CommandModule = {
  command: 'setup',
  describe:
    'Where first-run setup stands (folders, repos, the tools check), or save the folders (--worktrees, --repos); `dirigent init` asks interactively',
  builder: (yargs) =>
    yargs
      .option('worktrees', { type: 'string', describe: 'Save: the folder new worktrees go in (made when missing)' })
      .option('repos', { type: 'string', describe: 'Save: the folder your repos are in (must exist)' })
      .option('json', { type: 'boolean', describe: 'Print JSON (SetupWire)' }),
  handler: async (argv) => {
    const worktrees = argv.worktrees as string | undefined;
    const repos = argv.repos as string | undefined;
    const json = argv.json === true;
    if (worktrees !== undefined || repos !== undefined) {
      if (!worktrees || !repos) return fail('Usage: dirigent setup --worktrees <folder> --repos <folder> (both)');
      const body = { worktreesRoot: worktrees, reposFolder: repos };
      const r = await callWorkWeb<{ ok: true }>('POST', '/api/setup', body);
      if (!r.ok && r.status !== 0) return fail(r.error);
      if (!r.ok) {
        // No dirigent web: the same core, here.
        try {
          await saveFolders(body);
        } catch (e) {
          return fail((e as Error).message);
        }
      }
    }
    const state = await setupState(() => checkTools());
    if (json) return void console.log(JSON.stringify(state, null, 2));
    if (worktrees) console.log(chalk.green('Folders saved.'));
    show(state);
  },
};
