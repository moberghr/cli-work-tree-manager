import fs from 'node:fs';
import chalk from 'chalk';
import {
  archiveScriptFolders,
  archiveScriptsBeforeRemoval,
  archiveWaiting,
  cancelSetupBeforeRemoval,
} from '../core/archive/session-archive-deps.js';
import { sessionRepos } from '../core/sessions/session-repos.js';
import { keptAfterArchiveScript } from '../core/archive/session-archive.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { stopSessionPty } from '../core/pty/pty-pool.js';
import type { CommandModule } from 'yargs';
import { ensureConfig } from '../core/platform/config.js';
import { resolveProjectTarget, getAllTargetNames } from '../core/worktree/resolve.js';
import { teardownWorktree, wouldRefuseRemoval } from '../core/worktree/worktree.js';
import { findSession, loadHistory, removeSession } from '../core/sessions/history.js';
import { WORKTREE_REMOVED } from '../core/worktree/remove-child.js';

export const removeCommand: CommandModule = {
  command: 'remove <target> <branch>',
  describe: 'Remove a worktree',
  builder: (yargs) =>
    yargs
      .showHelpOnFail(true)
      .positional('target', {
        describe: 'Project alias or group name',
        type: 'string',
        demandOption: true,
      })
      .positional('branch', {
        describe: 'Branch name (e.g., feature/login)',
        type: 'string',
        demandOption: true,
      })
      .option('force', {
        describe: 'Force remove even with uncommitted/unpushed changes',
        type: 'boolean',
        default: false,
      })
      // dirigent web's Archive: only the folders, the session kept, its agent already stopped (remove-child.ts).
      .option('worktree-only', { type: 'boolean', default: false, hidden: true }),
  handler: async (argv) => {
    const targetName = argv.target as string;
    const branchName = argv.branch as string;
    const force = argv.force as boolean;

    const config = ensureConfig();

    const target = resolveProjectTarget(targetName, config);
    if (!target) {
      const allNames = getAllTargetNames(config);
      console.error(`Project or group not found: ${targetName}`);
      console.log(chalk.yellow(`Available: ${allNames.join(', ')}`));
      process.exitCode = 1;
      return;
    }

    // dirigent web's Archive, in a child so its git doesn't hold the server up: the folders only. The archive has
    // already checked nothing is lost, saved what's uncommitted and stopped the agent; the session stays.
    if (argv['worktree-only']) {
      const s = findSession(loadHistory(), targetName, branchName);
      const gone = !s || s.paths.every((p) => !fs.existsSync(p));
      const removed = gone || teardownWorktree(targetName, s.isGroup, branchName, config, true, s.paths);
      console.log(`${WORKTREE_REMOVED}${removed === true}`);
      return;
    }

    // What removing would cut off — its Claude mid-turn or waiting on you,
    // replies to post, notes not yet delivered — refuses it unless --force,
    // as the dashboard's delete does.
    const existing = findSession(loadHistory(), targetName, branchName);
    if (existing && !force) {
      const waiting = archiveWaiting(sessionIdFor(existing));
      if (waiting.length) {
        console.error(chalk.red(`Not removed: ${waiting.join('; ')}.`));
        console.log(chalk.yellow(`Use 'dirigent remove ${targetName} ${branchName} --force' to remove it anyway.`));
        process.exitCode = 1;
        return;
      }
    }

    console.log(chalk.cyan(`Removing worktree: ${targetName}/${branchName}`));
    console.log('');

    // A Claude still running in the worktree (PTY host session) holds it
    // open — Windows refuses the delete — so stop it first. Only when the
    // removal will go through: a refused one must leave the agent running.
    const session = findSession(loadHistory(), targetName, branchName);
    const paths = session?.paths ?? [];
    const refused = new Set(paths.filter((p) => wouldRefuseRemoval(p, force)));
    const allGo = refused.size === 0;
    // The repos whose worktree goes: in a group, git still removes each clean one when another is refused.
    const goes = session
      ? sessionRepos(session, config)
          .filter((r) => !refused.has(r.path))
          .map((r) => r.alias)
      : [];
    // A setup script still running in it stops (the agent start that waited on it is dropped): before the whole
    // worktree goes, and when only part of a group goes, before an archive script would run beside it.
    if (session && (allGo || archiveScriptFolders(session, config, goes).length)) await cancelSetupBeforeRemoval(sessionIdFor(session));
    if (allGo) await stopSessionPty(targetName, branchName);
    // Its archive scripts, once, in the folders about to go (none in a kept one): one that fails is a warning, not a
    // refusal. The session and its log go after, so a failure's warning carries the end of its output.
    let ranIn: string[] = [];
    if (session && goes.length) {
      const script = await archiveScriptsBeforeRemoval(session, config, { only: goes, logGoes: true });
      ranIn = script.ranIn;
      for (const w of script.warnings) console.error(chalk.yellow(w));
    }
    // The session's folder, not the branch name: the branch checked out in it
    // may have been switched since.
    const allRemoved = teardownWorktree(targetName, target.isGroup, branchName, config, force, paths.length ? paths : undefined);

    if (allRemoved === true) {
      await removeSession(targetName, branchName);
    } else {
      process.exitCode = 1;
      // A folder its archive script ran in that git kept after all.
      if (ranIn.some((p) => fs.existsSync(p))) console.error(chalk.yellow(keptAfterArchiveScript('git refused to remove it')));
      console.log('');
      console.log(chalk.yellow('Some worktrees could not be removed due to uncommitted/unpushed changes.'));
      console.log(chalk.yellow(`Use 'dirigent remove ${targetName} ${branchName} --force' to force remove.`));
    }
  },
};
