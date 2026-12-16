import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { setSessionTitle } from '../core/sessions/history.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent title` — a session's name, as renaming it in the dashboard sets it (POST …/title, ship-routes.ts, calls the
 * same `setSessionTitle`; written to state.db here, as `dirigent keep` is, so it needs no dirigent web). `--off` goes back to
 * the automatic name; no option prints it.
 */
export const titleCommand: CommandModule = {
  command: 'title [target] [branch]',
  describe: 'Name a session (--set "…"), or back to its automatic name (--off); no option prints it (default: the session for this folder)',
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('set', { type: 'string', describe: 'The name (at most 120 characters)' })
      .option('off', { type: 'boolean', describe: 'Back to the automatic name' })
      .option('json', { type: 'boolean', default: false, describe: 'Print it as JSON' })
      .conflicts('set', 'off'),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const name = `${s.target} · ${s.branch}`;
    if (argv.set === undefined && !argv.off) {
      if (argv.json === true) return void process.stdout.write(JSON.stringify({ title: s.title ?? null }, null, 2) + '\n');
      console.log(s.title ?? chalk.gray(`${name} has no name of its own: \`dirigent title --set "…"\` gives it one.`));
      return;
    }
    const title = argv.off ? '' : String(argv.set);
    if (!argv.off && !title.trim()) {
      console.error(chalk.red('Give the name with --set "…" (--off goes back to the automatic name).'));
      process.exitCode = 1;
      return;
    }
    if (!(await setSessionTitle(s.target, s.branch, title))) {
      console.error(chalk.red(`No session ${name}.`));
      process.exitCode = 1;
      return;
    }
    if (argv.json === true) return void process.stdout.write(JSON.stringify({ title: title.trim().slice(0, 120) || null }, null, 2) + '\n');
    console.log(chalk.green(argv.off ? `${name}: back to its automatic name.` : `${name} is now "${title.trim().slice(0, 120)}".`));
  },
};
