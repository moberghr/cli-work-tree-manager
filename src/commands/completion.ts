import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { setupCompletions, printCompletionResults, printManualInstructions, fishCompletionScript } from './shared/setup-completions.js';

/** The command's names: completions are registered for each (`work` is the name before the rename). */
const NAMES = ['dirigent', 'work'] as const;

const powershellScript = (name: string) =>
  `
Register-ArgumentCompleter -CommandName ${name} -Native -ScriptBlock {
    param($wordToComplete, $commandAst, $cursorPosition)

    # When $wordToComplete is non-empty, the last CommandElement IS that word.
    # Exclude it so we don't double-pass it.
    $endIdx = $commandAst.CommandElements.Count
    if ($wordToComplete -ne '') { $endIdx -= 1 }

    $completedArgs = @()
    for ($i = 1; $i -lt $endIdx; $i++) {
        $el = $commandAst.CommandElements[$i]
        if ($el -is [System.Management.Automation.Language.CommandParameterAst]) { continue }
        $completedArgs += $el.ToString()
    }

    $results = & ${name} --get-yargs-completions ${name} @completedArgs $wordToComplete 2>$null
    $results | ForEach-Object {
        if ($_.Trim()) {
            [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
        }
    }
}
`.trim();

const bashScript = (name: string, complete: string) =>
  `
###-begin-${name}-completions-###
_${name}_yargs_completions()
{
    local cur_word args type_list
    cur_word="\${COMP_WORDS[COMP_CWORD]}"
    args=("\${COMP_WORDS[@]}")
    type_list=$(${name} --get-yargs-completions "\${args[@]}")
    COMPREPLY=( $(compgen -W "\${type_list}" -- \${cur_word}) )
    if [ \${#COMPREPLY[@]} -eq 0 ]; then
      COMPREPLY=()
    fi
    return 0
}
${complete} -F _${name}_yargs_completions ${name}
###-end-${name}-completions-###
`.trim();

const each = (script: (name: string) => string): string => NAMES.map(script).join('\n\n');

const POWERSHELL_SCRIPT = each(powershellScript);
const BASH_SCRIPT = each((n) => bashScript(n, 'complete -o bashdefault -o default'));
const ZSH_SCRIPT = `autoload -Uz bashcompinit 2>/dev/null && bashcompinit 2>/dev/null\n${each((n) => bashScript(n, 'complete -o default'))}`;

/** The script `completion --shell <shell>` prints. For fish, `name` gives one command's (its own file). */
export function completionScript(shell: string | undefined, name?: string): string {
  if (shell === 'powershell' || shell === 'ps') return POWERSHELL_SCRIPT;
  if (shell === 'zsh') return ZSH_SCRIPT;
  if (shell === 'fish') return name ? fishCompletionScript(name) : each(fishCompletionScript);
  return BASH_SCRIPT;
}

export const completionCommand: CommandModule = {
  command: 'completion',
  describe: 'Generate shell completion script',
  builder: (yargs) =>
    yargs
      .option('shell', {
        describe: 'Shell type',
        choices: ['bash', 'zsh', 'fish', 'powershell', 'ps'] as const,
        type: 'string',
      })
      .option('name', {
        describe: 'With --shell fish: only this command (fish wants a file for each)',
        choices: NAMES,
        type: 'string',
      })
      .option('install', {
        describe: 'Install completions into shell profile(s)',
        type: 'boolean',
        default: false,
      }),
  handler: (argv) => {
    if (argv.install) {
      const results = setupCompletions();
      if (results.length > 0) {
        printCompletionResults(results);
        console.log('');
        console.log(chalk.gray('  Restart your shell for completions to take effect.'));
      } else {
        printManualInstructions();
      }
      return;
    }

    console.log(completionScript(argv.shell as string | undefined, argv.name as string | undefined));
  },
};
