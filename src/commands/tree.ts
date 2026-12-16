import fs from 'node:fs';
import { agentFor, sessionToolFor, trustAgentFolder } from '../core/agents/index.js';
import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { ensureConfig, type WorkConfig } from '../core/platform/config.js';
import { resolveProjectTarget, getAllTargetNames, resolveFromCwd } from '../core/worktree/resolve.js';
import { openBaseCheckout, setupWorktree } from '../core/worktree/worktree.js';
import { ownsBranch } from '../core/worktree/own-checkout.js';
import { findSession, loadHistory } from '../core/sessions/history.js';
import { clearLaunchedUnsafeWhenIdle } from '../core/sessions/legacy-unsafe-io.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import type { WorktreeSession } from '../core/sessions/session-types.js';
import { retiredUnsafeOption, warnRetiredUnsafe } from './shared/retired-unsafe.js';
import { keepingWarnings } from '../core/platform/report.js';
import { SETUP_CREATED, SETUP_WARNINGS } from '../core/worktree/setup-child.js';
import { runSetup, scriptsFor, setupFailureNote, stopSetup, type ScriptRun } from '../core/worktree/repo-scripts.js';
import { leftoversOf, openInLeftovers } from '../core/archive/restore-leftovers.js';
import { attachSession } from './shared/attach-session.js';
import { noClaudeBecause } from '../core/archive/archiving.js';
import { openVSCode, launchAi } from '../core/platform/launch.js';
import { envArgs } from '../core/platform/env-delta.js';
import { parseBaseSpec, isEmptyBaseSpec, BaseSpecError } from '../core/git/base-spec.js';
import { resolvePrToStart } from '../core/pr/pr-start.js';
import { workOnPrPrompt } from '../core/pr/pr-ref.js';

export const treeCommand: CommandModule = {
  command: ['tree [target] [branch]', 't [target] [branch]'],
  describe: 'Create or switch to a worktree and launch the configured AI tool',
  builder: (yargs) =>
    yargs
      .showHelpOnFail(true)
      .positional('target', {
        describe: 'Project alias or group name',
        type: 'string',
      })
      .positional('branch', {
        describe: 'Branch name (e.g., feature/login). Omit to work on the base repo.',
        type: 'string',
      })
      .option('here', {
        describe: 'Infer target and branch from the current worktree directory',
        type: 'boolean',
        default: false,
      })
      .option('open', {
        describe: 'Open VS Code in the worktree after creation',
        type: 'boolean',
        default: false,
      })
      .option('unsafe', retiredUnsafeOption)
      .option('pull', {
        describe: 'Pull latest changes when switching into an existing worktree or the base repo. Use --no-pull to skip.',
        type: 'boolean',
        default: true,
      })
      .option('host', {
        describe:
          'Run the AI session in the PTY host and attach this terminal to it (the default): it survives closing the tab, shows in `dirigent web` — the same screen there and here — and restores after a reboot. Ctrl+] detaches. --no-host (or config `launchViaHost: false`) launches directly in this terminal instead.',
        type: 'boolean',
      })
      .option('fresh', {
        describe: 'Start a new AI conversation instead of continuing the previous one for this directory',
        type: 'boolean',
        default: false,
      })
      .option('base', {
        describe:
          'Base branch to fork from instead of HEAD. Repeatable. Use a bare branch (--base dev) for all repos, or alias=branch (--base backend=dev --base frontend=feat/x) for per-repo bases in a group.',
        type: 'string',
      })
      .option('prompt', {
        describe: 'Initial prompt to send to the AI tool on startup',
        type: 'string',
      })
      .option('prompt-file', {
        describe: 'File containing the initial prompt (deleted after reading)',
        type: 'string',
      })
      .option('pr', {
        describe:
          "Work on a pull request, on its branch (what you push lands in it): its link, or its number with <target>. Someone else's too; not one from a fork",
        type: 'string',
      })
      .option('name', {
        describe: 'Name the session (shown instead of the branch; rename later with F2 in the dashboard)',
        type: 'string',
      })
      .option('account', {
        describe:
          'The Claude account a new session runs on (a name from `dirigent account list`; default: the configured default). An existing session keeps its own.',
        type: 'string',
      })
      .option('issue-key', {
        describe: 'Link a Jira issue key to this worktree session',
        type: 'string',
        hidden: true,
      })
      .option('repos', {
        describe: "A new session's repos (comma-separated aliases) instead of its group's: made as a session folder (used by Fork…)",
        type: 'string',
        hidden: true,
      })
      .option('setup-only', {
        describe: 'Create worktree without launching the AI tool (used by dashboard)',
        type: 'boolean',
        default: false,
        hidden: true,
      }),
  handler: async (argv) => {
    let targetName = argv.target as string | undefined;
    let branchName = argv.branch as string | undefined;
    const here = argv.here as boolean;
    const open = argv.open as boolean;
    warnRetiredUnsafe(argv);
    const pull = argv.pull as boolean;
    const fresh = argv.fresh as boolean;
    const setupOnly = argv['setup-only'] as boolean;
    let baseSpec;
    try {
      baseSpec = parseBaseSpec(argv.base as string | string[] | undefined);
    } catch (err) {
      if (err instanceof BaseSpecError) {
        console.error(err.message);
        process.exitCode = 1;
        return;
      }
      throw err;
    }
    const issueKey = argv['issue-key'] as string | undefined;
    const account = argv.account as string | undefined;
    const promptFile = argv['prompt-file'] as string | undefined;
    let initialPrompt = argv.prompt as string | undefined;

    // --prompt-file takes precedence: read and delete the temp file
    if (promptFile) {
      try {
        initialPrompt = fs.readFileSync(promptFile, 'utf-8');
        fs.unlinkSync(promptFile);
      } catch {
        // ignore — fall through to --prompt or no prompt
      }
    }

    const config = ensureConfig();
    // Via the host unless told otherwise: one Claude that the terminal and
    // the dashboard both show. A direct launch is invisible to dirigent web.
    const viaHost = (argv.host as boolean | undefined) ?? config.launchViaHost ?? true;

    /**
     * Launch the AI tool, continuing the previous conversation for this
     * directory when there is one. `--continue` errors out ("No conversation
     * found to continue") in a directory the tool has never run in, so the flag
     * is gated on an existing transcript.
     */
    const launchTool = async (dir: string, port: number | undefined, sessionKey: { target: string; branch: string }): Promise<void> => {
      if (viaHost) {
        const session = findSession(loadHistory(), sessionKey.target, sessionKey.branch);
        if (session) {
          // The host decides --continue itself (the agent's own canResume
          // gate); `fresh` and the prompt ride along on the first spawn.
          process.exitCode = await attachSession(session, {
            fresh,
            initialPrompt,
            forwardEnv: true,
          });
          return;
        }
        console.log(chalk.yellow('Session not found in history — launching directly instead of via the PTY host.'));
      }
      // The session's agent: what to run, and whether it can resume here.
      const own = findSession(loadHistory(), sessionKey.target, sessionKey.branch);
      // The same refusal as the host start (attach-session.ts): its setup script runs (dirigent web's, say), or it is archived.
      const refused = own ? noClaudeBecause(own, sessionIdFor(own)) : null;
      if (refused) {
        console.error(chalk.red(refused));
        process.exitCode = 1;
        return;
      }
      const agent = agentFor(config, own);
      const tool = agent.launch.tool(config);
      // The session's account: its conversations are in that account's folder, and the agent starts on it.
      const resume = !fresh && agent.launch.canResume(dir, { session: own });
      if (resume) {
        console.log(chalk.gray(`Continuing the previous ${tool.cmd} conversation (--fresh starts a new one).`));
      }
      // Started normally now: a launchedUnsafe from before the retirement no longer describes it — unless that agent
      // still runs in another terminal, which keeps the flag and its guards (legacy-unsafe.ts; remove next release).
      clearLaunchedUnsafeWhenIdle(sessionKey.target, sessionKey.branch);
      trustAgentFolder(agent, own ?? null, dir);
      console.log(`Starting ${tool.cmd}...`);
      // With work's hooks for this process (--settings), never the user's settings' (agents/session-hooks.ts).
      launchAi(dir, sessionToolFor(tool), { initialPrompt, resume }, port, ...envArgs(agent.launch.env?.(own ?? null)));
    };

    // --pr: the PR's repo and branch, and a first prompt saying whose branch it is.
    const prArg = argv.pr as string | undefined;
    if (prArg !== undefined) {
      if (branchName || here || !isEmptyBaseSpec(baseSpec)) {
        console.error("--pr takes the PR's own branch: don't combine it with a branch, --here or --base.");
        process.exitCode = 1;
        return;
      }
      const found = await resolvePrToStart(prArg, config, targetName);
      if (!found.ok) {
        console.error(found.error);
        process.exitCode = 1;
        return;
      }
      targetName = found.pr.alias;
      branchName = found.pr.branch;
      // The PR's context goes to a new session only (with your --prompt as what to do): back in
      // one, your --prompt goes as it is, and nothing re-sends the first message.
      if (!findSession(loadHistory(), targetName, branchName)) initialPrompt = workOnPrPrompt(found.pr, initialPrompt);
      console.log(
        chalk.cyan(`PR #${found.pr.number} by @${found.pr.author || '?'}: ${found.pr.title}, on its branch ${branchName} in ${targetName}`),
      );
    }

    // --here: infer target and branch from the current worktree directory
    if (here) {
      if (targetName) {
        console.error('Cannot combine --here with an explicit target.');
        process.exitCode = 1;
        return;
      }
      const inferred = resolveFromCwd(config, process.cwd(), loadHistory());
      if ('error' in inferred) {
        console.error(inferred.error);
        process.exitCode = 1;
        return;
      }
      targetName = inferred.target;
      branchName = inferred.isBaseRepo ? undefined : inferred.branch;
      console.log(chalk.cyan(`Resolved from current directory: ${targetName}${branchName ? ' @ ' + branchName : ' (base repo)'}`));
    } else if (!targetName) {
      console.error('Specify a target, or use --here to infer it from the current directory.');
      process.exitCode = 1;
      return;
    }

    // --base requires a branch name
    if (!isEmptyBaseSpec(baseSpec) && !branchName) {
      console.error('--base requires a branch name');
      console.log(chalk.yellow(`Usage: dirigent tree ${targetName} <branch> --base <base>`));
      process.exitCode = 1;
      return;
    }

    // Resolve project target (for validation and base-repo handling)
    const target = resolveProjectTarget(targetName, config);
    if (!target) {
      const allNames = getAllTargetNames(config);
      console.error(`Project or group not found: ${targetName}`);
      console.log(chalk.yellow(`Available: ${allNames.join(', ')}`));
      console.log(chalk.yellow('Add a new project with: dirigent config add <alias> <path>'));
      process.exitCode = 1;
      return;
    }

    // The branch the repo's own folder is on can't be checked out a second time: asking for it means that folder.
    if (branchName && isEmptyBaseSpec(baseSpec) && !target.isGroup && ownsBranch(targetName, branchName, config)) {
      console.log(chalk.gray(`${branchName} is the branch ${targetName}'s own folder is on: opening it there.`));
      branchName = undefined;
    }

    // No branch specified — work directly on the base repo
    if (!branchName) {
      if (target.isGroup) {
        console.error('Branch is required for group targets.');
        console.log(chalk.yellow(`Usage: dirigent tree ${targetName} <branch>`));
        process.exitCode = 1;
        return;
      }

      console.log(chalk.cyan(`Working on base repo: ${targetName}`));
      const opened = await openBaseCheckout(targetName, config, {
        pull,
        issueKey,
        name: typeof argv.name === 'string' ? argv.name : undefined,
        account,
      });
      if (!opened.ok) {
        console.error(opened.error);
        process.exitCode = 1;
        return;
      }
      const { repoPath, branch: currentBranch } = opened;
      console.log(`Repo path: ${repoPath}`);
      if (opened.dropped.length) console.log(chalk.gray(`Replaced older entries for this checkout: ${opened.dropped.join(', ')}`));

      if (open) openVSCode(repoPath);
      if (!setupOnly) await launchTool(repoPath, undefined, { target: targetName, branch: currentBranch });
      return;
    }

    // Create/switch worktree via shared core logic
    const repos =
      typeof argv.repos === 'string'
        ? argv.repos
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean)
        : [];
    const { value: result, warnings } = await keepingWarnings(() =>
      setupWorktree(targetName, branchName, config, baseSpec, issueKey, {
        pull,
        name: argv.name as string | undefined,
        ...(account ? { account } : {}),
        ...(repos.length ? { repos } : {}),
      }),
    );
    if (!result) {
      // Run by you (not dirigent web's child, whose route says it): what keeps the old folder in use, by name.
      const left = setupOnly ? [] : leftoversOf(findSession(loadHistory(), targetName, branchName)?.paths ?? []);
      const open = await openInLeftovers(left);
      if (open.length) console.error(chalk.yellow(`Still open in its old folder: ${open.join(', ')}. Stop it and try again.`));
      process.exitCode = 1;
      return;
    }

    if (open) {
      for (const p of result.paths) {
        openVSCode(p);
      }
    }

    console.log(`Worktree path: ${result.launchDir}`);
    // dirigent web's child: what it warned about, for the dashboard, and the worktrees it made, whose setup scripts work
    // web runs itself (it reads only these lines). The child runs none: it is killed after 5 minutes.
    if (setupOnly) {
      console.log(`${SETUP_WARNINGS}${JSON.stringify(warnings)}`);
      console.log(`${SETUP_CREATED}${JSON.stringify(result.created)}`);
      return;
    }
    // The setup scripts of the worktrees this call made, here in the foreground; the agent starts when they stop.
    // A failure is a warning, and the first prompt says what failed (the note itself when none was given).
    const session = result.created.length ? findSession(loadHistory(), targetName, branchName) : undefined;
    if (session && scriptsFor('setup', session, config, result.created).length) {
      const run = await foregroundSetup(session, config, result.created);
      const note = run ? setupFailureNote(run) : null;
      if (note) initialPrompt = initialPrompt?.trim() ? `${initialPrompt}\n\n${note}` : note;
    }
    await launchTool(result.launchDir, result.port, { target: targetName, branch: branchName });
  },
};

/**
 * Run the setup scripts of the repos just made, showing their output. Ctrl+C stops them (they run in their own
 * process group, which the terminal's Ctrl+C doesn't reach) and the agent then starts. Null when they couldn't run.
 */
async function foregroundSetup(session: WorktreeSession, config: WorkConfig, only: string[]): Promise<ScriptRun | null> {
  console.log(chalk.cyan(`Running the setup script (${only.join(', ')})…`));
  const id = sessionIdFor(session);
  const onInterrupt = () => {
    console.error(chalk.yellow('Stopping the setup script…'));
    stopSetup(id);
  };
  process.on('SIGINT', onInterrupt);
  try {
    const run = await runSetup(session, config, { only, onOutput: (text) => void process.stdout.write(text) });
    if (run.state === 'failed') console.error(chalk.yellow(`The setup script failed: starting the agent anyway. Its log: ${run.log}`));
    else if (run.state === 'running') console.error(chalk.yellow('Its setup script is running in another Dirigent process.'));
    else console.log(chalk.green('Setup done.'));
    return run;
  } catch (err) {
    console.error(chalk.yellow(`The setup script could not run: ${(err as Error).message}`));
    return null;
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}
