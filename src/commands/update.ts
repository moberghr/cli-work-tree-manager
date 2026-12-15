import path from 'node:path';
import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { updateRefusal, updateSession } from '../core/stacks/session-update.js';
import { fetchAndPull } from '../core/worktree/session-pull.js';
import type { WorktreeSession } from '../core/sessions/history.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent update` — the dashboard's Update from main / Update from <parent> /
 * Move onto main (session-update.ts): whichever the session needs.
 * `--pull` is the session header's old Sync instead (session-pull.ts): fetch
 * + fast-forward pull of its own branch. Both are refused while its agent
 * works. (No `--rebase`: Update from <parent> covers it, and aborts a
 * conflict instead of leaving one in the agent's folder.)
 */
export const updateCommand: CommandModule = {
  command: 'update [target] [branch]',
  describe:
    "Bring a session's branch up to date: from main, from the session it is stacked on, or onto main once that one merged; " +
    '--pull: only fetch and fast-forward its own branch',
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('pull', { type: 'boolean', describe: 'Only fetch and pull its branch from its remote (fast-forward only: never a merge)' })
      .option('json', { type: 'boolean', describe: 'With --pull: the result per folder as JSON' }),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    if (argv.pull) return pull(s, argv.json === true);
    const r = await updateSession(s);
    if (!r.ok) {
      console.error(chalk.red(r.error));
      process.exitCode = 1;
      return;
    }
    const what = r.how === 'onto-main' ? `onto main (${r.base} merged)` : r.how === 'parent' ? `from ${r.base}` : 'from main';
    console.log(chalk.cyan(`Updating ${s.target} · ${s.branch} ${what}…`));
    for (const x of r.results) {
      if (!x.ok) console.log(chalk.red(`  ${x.repo}: ${x.reason}`));
      else if (x.how === 'nothing') console.log(chalk.gray(`  ${x.repo}: already up to date`));
      else
        console.log(
          chalk.green(
            `  ${x.repo}: ${x.how === 'rebase' ? 'rebased on' : 'merged'} ${x.base} (${x.commits} commit${x.commits === 1 ? '' : 's'})`,
          ),
        );
    }
    if (r.results.some((x) => !x.ok)) process.exitCode = 1;
  },
};

function pull(s: WorktreeSession, json: boolean): void {
  const no = updateRefusal(s);
  if (no) {
    console.error(chalk.red(no));
    process.exitCode = 1;
    return;
  }
  const name = (p: string) => path.basename(p);
  const results = fetchAndPull(s);
  if (json) console.log(JSON.stringify({ results }, null, 2));
  else
    for (const r of results) {
      if (r.pulled) console.log(chalk.green(`  ${name(r.path)}: ${r.fetched ? 'fetched and pulled' : 'pulled (the fetch failed)'}`));
      else
        console.log(chalk.red(`  ${name(r.path)}: ${r.fetched ? 'fetched' : 'fetch failed'}; not pulled: ${r.pullError || 'git refused'}`));
    }
  if (results.some((r) => !r.pulled)) process.exitCode = 1;
}
