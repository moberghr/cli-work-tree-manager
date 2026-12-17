import chalk from 'chalk';
import yargs from 'yargs';
import type { CommandModule } from 'yargs';
import { completionHandler } from './completions/index.js';
import { VERSION } from './version.js';

/**
 * Every command, in the order `dirigent --help` lists them, by the words that
 * run it. `dirigent <verb>` imports only that verb's module: loading all of them
 * (node-pty, the servers, SQLite, the prompts) made every command — and
 * Claude's `dirigent sessions --json` — start in ~430 ms. Help, completion and
 * anything unknown load them all. A test keeps the words equal to the
 * commands' own names and aliases.
 */
export const COMMANDS: Array<{ names: string[]; load: () => Promise<CommandModule> }> = [
  { names: ['init'], load: async () => (await import('./commands/init.js')).initCommand },
  { names: ['setup'], load: async () => (await import('./commands/setup.js')).setupCommand },
  { names: ['connections'], load: async () => (await import('./commands/connections.js')).connectionsCommand },
  { names: ['config'], load: async () => (await import('./commands/config.js')).configCommand },
  { names: ['settings'], load: async () => (await import('./commands/settings.js')).settingsCommand },
  { names: ['updates'], load: async () => (await import('./commands/updates.js')).updatesCommand },
  { names: ['tree', 't'], load: async () => (await import('./commands/tree.js')).treeCommand },
  { names: ['remove'], load: async () => (await import('./commands/remove.js')).removeCommand },
  { names: ['fork'], load: async () => (await import('./commands/fork.js')).forkCommand },
  { names: ['add-repo'], load: async () => (await import('./commands/add-repo.js')).addRepoCommand },
  { names: ['dev'], load: async () => (await import('./commands/dev.js')).devCommand },
  { names: ['script'], load: async () => (await import('./commands/script.js')).scriptCommand },
  { names: ['processes'], load: async () => (await import('./commands/processes.js')).processesCommand },
  { names: ['revert'], load: async () => (await import('./commands/revert.js')).revertCommand },
  { names: ['update'], load: async () => (await import('./commands/update.js')).updateCommand },
  { names: ['catchup'], load: async () => (await import('./commands/catchup.js')).catchupCommand },
  { names: ['snooze'], load: async () => (await import('./commands/snooze.js')).snoozeCommand },
  { names: ['pin'], load: async () => (await import('./commands/pin.js')).pinCommand },
  { names: ['keep'], load: async () => (await import('./commands/keep.js')).keepCommand },
  { names: ['archive'], load: async () => (await import('./commands/archive.js')).archiveCommand },
  { names: ['ship'], load: async () => (await import('./commands/ship.js')).shipCommand },
  { names: ['ci'], load: async () => (await import('./commands/ci.js')).ciCommand },
  { names: ['title'], load: async () => (await import('./commands/title.js')).titleCommand },
  { names: ['show'], load: async () => (await import('./commands/show.js')).showCommand },
  { names: ['section'], load: async () => (await import('./commands/section.js')).sectionCommand },
  { names: ['color'], load: async () => (await import('./commands/color.js')).colorCommand },
  { names: ['rail'], load: async () => (await import('./commands/rail.js')).railCommand },
  { names: ['order'], load: async () => (await import('./commands/order.js')).orderCommand },
  { names: ['note'], load: async () => (await import('./commands/note.js')).noteCommand },
  { names: ['block'], load: async () => (await import('./commands/block.js')).blockCommand },
  { names: ['time'], load: async () => (await import('./commands/time.js')).timeCommand },
  { names: ['account'], load: async () => (await import('./commands/account.js')).accountCommand },
  { names: ['usage'], load: async () => (await import('./commands/usage.js')).usageCommand },
  { names: ['read'], load: async () => (await import('./commands/read.js')).readCommand },
  { names: ['screen'], load: async () => (await import('./commands/screen.js')).screenCommand },
  { names: ['send'], load: async () => (await import('./commands/send.js')).sendCommand },
  { names: ['wait'], load: async () => (await import('./commands/wait.js')).waitCommand },
  { names: ['start'], load: async () => (await import('./commands/start.js')).startCommand },
  { names: ['stop'], load: async () => (await import('./commands/stop.js')).stopCommand },
  { names: ['restart'], load: async () => (await import('./commands/restart.js')).restartCommand },
  { names: ['answer'], load: async () => (await import('./commands/answer.js')).answerCommand },
  { names: ['coordinate'], load: async () => (await import('./commands/coordinate.js')).coordinateCommand },
  { names: ['child'], load: async () => (await import('./commands/child.js')).childCommand },
  { names: ['report'], load: async () => (await import('./commands/report.js')).reportCommand },
  { names: ['list'], load: async () => (await import('./commands/list.js')).listCommand },
  { names: ['status'], load: async () => (await import('./commands/status.js')).statusCommand },
  { names: ['recent'], load: async () => (await import('./commands/recent.js')).recentCommand },
  { names: ['resume'], load: async () => (await import('./commands/resume.js')).resumeCommand },
  { names: ['sessions'], load: async () => (await import('./commands/sessions.js')).sessionsCommand },
  { names: ['digest'], load: async () => (await import('./commands/digest.js')).digestCommand },
  { names: ['cleanup'], load: async () => (await import('./commands/cleanup.js')).cleanupCommand },
  { names: ['overlaps'], load: async () => (await import('./commands/overlaps.js')).overlapsCommand },
  { names: ['search'], load: async () => (await import('./commands/search.js')).searchCommand },
  { names: ['pr'], load: async () => (await import('./commands/pr.js')).prCommand },
  { names: ['review'], load: async () => (await import('./commands/review.js')).reviewCommand },
  { names: ['plan'], load: async () => (await import('./commands/plan.js')).planCommand },
  { names: ['timesheet'], load: async () => (await import('./commands/timesheet.js')).timesheetCommand },
  { names: ['prune'], load: async () => (await import('./commands/prune.js')).pruneCommand },
  { names: ['sync'], load: async () => (await import('./commands/sync.js')).syncCommand },
  { names: ['todo'], load: async () => (await import('./commands/todo.js')).todoCommand },
  { names: ['hydrate'], load: async () => (await import('./commands/hydrate.js')).hydrateCommand },
  { names: ['diff'], load: async () => (await import('./commands/diff.js')).diffCommand },
  { names: ['web'], load: async () => (await import('./commands/web.js')).webCommand },
  { names: ['hook'], load: async () => (await import('./commands/hook.js')).hookCommand },
  { names: ['run'], load: async () => (await import('./commands/run.js')).runCommand },
  { names: ['broadcast'], load: async () => (await import('./commands/broadcast.js')).broadcastCommand },
  { names: ['attach', 'a'], load: async () => (await import('./commands/attach.js')).attachCommand },
  { names: ['pty-host'], load: async () => (await import('./commands/pty-host.js')).ptyHostCommand },
  { names: ['state'], load: async () => (await import('./commands/state.js')).stateCommand },
  { names: ['move'], load: async () => (await import('./commands/move.js')).moveCommand },
  { names: ['install-skills'], load: async () => (await import('./commands/install-skills.js')).installSkillsCommand },
  { names: ['completion'], load: async () => (await import('./commands/completion.js')).completionCommand },
];

/** The commands to register for these arguments: the one named, else all. */
export async function commandsFor(argv: string[]): Promise<CommandModule[]> {
  const one = COMMANDS.find((c) => c.names.includes(argv[0] ?? ''));
  return Promise.all((one ? [one] : COMMANDS).map((c) => c.load()));
}

function showHelp() {
  console.log('');
  console.log(chalk.cyan(`Dirigent ${chalk.gray(`v${VERSION}`)}`) + chalk.gray('  (dirigent and dg; work and wd still run it)'));
  console.log('');
  console.log(chalk.green('Usage:'));
  console.log('  dirigent init                                      - Set up configuration');
  console.log('  dirigent config <action>                           - Manage configuration');
  console.log('  dirigent list [project|group]                      - List all worktrees');
  console.log('  dirigent tree|t <project|group> <branch>           - Create/switch to worktree');
  console.log('  dirigent tree <project|group> <branch> --base <branch> - Create from a specific base branch');
  console.log('  dirigent tree <project|group> <branch> --open      - Also open VS Code');
  console.log('  dirigent remove <project|group> <branch>           - Remove worktree');
  console.log('  dirigent remove <project|group> <branch> --force   - Force remove worktree');
  console.log('  dirigent status [project|group] [branch]           - Show worktree status');
  console.log('  dirigent status --prune                            - Remove stale entries');
  console.log('  dirigent recent [count]                            - List recent sessions');
  console.log('  dirigent resume                                    - Resume a recent session');
  console.log('  dirigent sessions [project] [--json] [--changes]  - Every session with its status, as the dashboard shows it');
  console.log('  dirigent digest [--since today|yesterday|week]     - What each session did (Markdown for a standup; --json)');
  console.log('  dirigent overlaps [--json]                         - Live sessions changing the same files');
  console.log('  dirigent cleanup [--json]                          - Which worktrees can go, and why');
  console.log('  dirigent cleanup --apply <id...> [--action …]      - Remove / archive / forget them, after a fresh check');
  console.log('  dirigent web                                       - Browser dashboard (one tab, every session)');
  console.log('  dirigent prune                                     - Remove merged worktrees');
  console.log('  dirigent prune --force                             - Remove all merged (no prompt)');
  console.log('  dirigent sync                                      - Fetch all repos and prune merged (non-interactive)');
  console.log('  dirigent sync --dry-run                            - Show what sync would prune, remove nothing');
  console.log('  dirigent sync --force                              - Also remove merged worktrees with uncommitted changes');
  console.log('  dirigent sync --include-squash                     - Also prune squash-merged branches (lower confidence)');
  console.log('  dirigent hydrate                                   - Seed history from worktrees on disk');
  console.log('  dirigent diff [base]                               - Open a GitHub-PR-style diff in your browser');
  console.log('  dirigent run <cmd...>                              - Run a command in every worktree');
  console.log('  dirigent run <cmd...> --target <alias> --parallel  - Filter + run concurrently');
  console.log('  dirigent broadcast <prompt>                        - Queue a prompt to every live session');
  console.log(
    '  dirigent account <add|list|default|remove|switch>  - Claude Code accounts (a second login for when a limit runs out; switch moves a session)',
  );
  console.log('  dirigent attach [target] [branch]                  - Attach this terminal to a session (Ctrl+] detaches)');
  console.log('  dirigent todo                                      - List tasks');
  console.log('  dirigent todo add <text>                           - Add a task');
  console.log('  dirigent todo done <id>                            - Mark task complete');
  console.log('  dirigent todo rm <id>                              - Remove a task');
  console.log('  dirigent completion --install                      - Install shell completions');
  console.log('');
  console.log(chalk.green('Config Actions:'));
  console.log('  dirigent config add <alias> <path>                 - Add a repository');
  console.log('  dirigent config remove <alias>                     - Remove a repository');
  console.log('  dirigent config list                               - List repos and groups');
  console.log('  dirigent config group add <name> <alias1> <alias2> ... - Create a repository group');
  console.log('  dirigent config group remove <name>                - Remove a repository group');
  console.log('  dirigent config group regen <name>                 - Regenerate group CLAUDE.md');
  console.log('');
  console.log(chalk.green('Examples:'));
  console.log('  dirigent init');
  console.log('  dirigent list');
  console.log('  dirigent list ai');
  console.log('  dirigent tree ai feature/login');
  console.log('  dirigent tree frontend feature/login --open');
  console.log('  dirigent remove ai feature/login');
  console.log('');
  console.log(chalk.gray('  # Groups (multi-repo worktrees):'));
  console.log('  dirigent config group add fullstack api frontend');
  console.log('  dirigent tree fullstack feature/login');
  console.log('  dirigent remove fullstack feature/login');
  console.log('');
}

export async function run(argv: string[]): Promise<void> {
  // Show custom colored help when no args given
  if (argv.length === 0) {
    showHelp();
    return;
  }

  let cli = yargs(argv).scriptName('dirigent').usage('$0 <command> [options]');
  for (const c of await commandsFor(argv)) cli = cli.command(c);
  cli = cli
    // Hidden: yargs uses this internally for --get-yargs-completions
    .completion('__completions', false, completionHandler)
    .demandCommand(1, 'You need to specify a command. Run dirigent --help for usage.')
    .strict()
    .fail((msg, err, yargs) => {
      if (err?.name === 'ExitPromptError') {
        console.log('\nCancelled.');
        process.exit(0);
      }
      if (msg) {
        yargs.showHelp();
        console.error('\n' + msg);
      }
      if (err) console.error(err);
      process.exit(1);
    })
    .help()
    .alias('h', 'help')
    .version(VERSION)
    .alias('v', 'version')
    .wrap(Math.min(100, process.stdout.columns || 80));

  // Async handlers' failures land in .fail() above (and the fatal handlers in bin.ts).
  void cli.parse();
}
