import fs from 'node:fs';
import { agentFor, sessionToolFor, trustAgentFolder } from '../core/agents/index.js';
import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { select } from '@inquirer/prompts';
import { ensureConfig } from '../core/platform/config.js';
import { clearLaunchedUnsafeWhenIdle } from '../core/sessions/legacy-unsafe-io.js';
import { loadHistory, getRecentSessions, touchSession } from '../core/sessions/history.js';
import { retiredUnsafeOption, warnRetiredUnsafe } from './shared/retired-unsafe.js';
import { effectiveLastAccessedAt } from '../core/sessions/session-activity.js';
import { launchAi } from '../core/platform/launch.js';
import { envArgs } from '../core/platform/env-delta.js';
import { timeAgo } from '../core/platform/format.js';

export const recentCommand: CommandModule = {
  command: 'recent [count]',
  describe: 'List recent worktree sessions',
  builder: (yargs) =>
    yargs
      .positional('count', {
        describe: 'Number of recent sessions to show',
        type: 'number',
        default: 10,
      })
      .option('resume', {
        describe: 'Interactively pick a session and launch the configured AI tool',
        type: 'boolean',
        default: false,
      })
      .option('unsafe', retiredUnsafeOption),
  handler: async (argv) => {
    const count = argv.count as number;
    const resume = argv.resume as boolean;
    warnRetiredUnsafe(argv);

    const config = ensureConfig();

    const sessions = loadHistory();
    const recent = getRecentSessions(sessions, count);

    if (recent.length === 0) {
      console.log(chalk.yellow('No recent worktree sessions found.'));
      return;
    }

    if (resume) {
      // Filter to sessions that still exist on disk
      const valid = recent.filter((s) => s.paths.some((p) => fs.existsSync(p)));

      if (valid.length === 0) {
        console.log(chalk.yellow('No resumable sessions (all paths removed from disk).'));
        return;
      }

      const choices = valid.map((s) => {
        const typeTag = s.isGroup ? '[group]' : '[repo]';
        return {
          name: `${typeTag} ${s.target} ${s.branch} (${timeAgo(effectiveLastAccessedAt(s))})`,
          value: s,
        };
      });

      const choice = await select({
        message: 'Select a session to resume:',
        choices,
        pageSize: 15,
      });

      // Find first existing path
      const firstExisting = choice.paths.find((p) => fs.existsSync(p));
      if (!firstExisting) {
        console.error('Session path no longer exists.');
        process.exitCode = 1;
        return;
      }

      // Resume where Claude actually has a transcript (group root or the
      // sub-repo the user worked in); start fresh when none exists so
      // `--continue` doesn't error out. Mirrors `dirigent resume`.
      const { launchPath, hasConversation } = agentFor(config, choice).launch.resumeLaunch(choice);

      // Only its last access: the list was read before the picker waited on you, and a repo may have been added since.
      touchSession(choice.target, choice.branch);
      clearLaunchedUnsafeWhenIdle(choice.target, choice.branch); // started normally now, unless the old one still runs (legacy-unsafe.ts; remove next release)

      const tool = agentFor(config, choice).launch.tool(config);
      console.log(chalk.cyan(`Resuming in: ${launchPath}`));
      if (!hasConversation) {
        console.log(chalk.yellow(`No prior ${tool.cmd} conversation found for this worktree — starting a fresh session.`));
      }
      trustAgentFolder(agentFor(config, choice), choice, launchPath);
      console.log(`Starting ${tool.cmd}...`);
      launchAi(
        launchPath,
        sessionToolFor(tool),
        { resume: hasConversation },
        choice.port,
        ...envArgs(agentFor(config, choice).launch.env?.(choice)),
      );
      return;
    }

    // Just list recent sessions
    console.log('');
    console.log(chalk.cyan('Recent Sessions'));
    console.log(chalk.cyan('==============='));
    console.log('');

    for (const session of recent) {
      const typeLabel = session.isGroup ? chalk.magenta('[group]') : chalk.blue('[repo]');
      const exists = session.paths.some((p) => fs.existsSync(p));
      const existsTag = exists ? '' : chalk.red(' [removed]');

      console.log(`${typeLabel} ${chalk.green(session.target)} ${chalk.white(session.branch)}${existsTag}`);
      console.log(chalk.gray(`  Last used: ${timeAgo(effectiveLastAccessedAt(session))}`));
    }

    console.log('');
    console.log(chalk.gray('Use dirigent resume to interactively resume a session.'));
  },
};
