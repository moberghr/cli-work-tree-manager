/**
 * Claude Code's Bash tool runs each command in a shell of its own, its command line:
 *
 *   /bin/zsh -c source <config dir>/shell-snapshots/snapshot-zsh-<n>.sh 2>/dev/null || true && … && eval '<command>' \
 *     < /dev/null && pwd -P >| /tmp/claude-<n>-cwd
 *
 * (measured on 2.1.323; bash and Git Bash on Windows alike). Recognised by its snapshot file; what it runs is the
 * `eval`'s argument, its quotes undone, in one line. Null: not one of its tool shells (an MCP server, a helper). Pure.
 */
const SNAPSHOT = /shell-snapshots[\\/]snapshot-/;
const EVAL = /\beval '((?:[^']|'"'"')*)'/;

export function claudeToolShell(command: string): string | null {
  if (!SNAPSHOT.test(command)) return null;
  const m = EVAL.exec(command);
  const what = (m ? m[1].replace(/'"'"'/g, "'") : command).replace(/\\012/g, '\n');
  const line = what.trim().split(/\r?\n/)[0].replace(/\s+/g, ' ');
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}
