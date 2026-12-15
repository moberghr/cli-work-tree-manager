import path from 'node:path';
import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { loadConfig } from '../core/platform/config.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import type { WorktreeSession } from '../core/sessions/history.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs } from './shared/session-arg.js';

/**
 * `dirigent revert <repo> <file> [--lines a-b]` — the Diff tab's Revert (POST /api/sessions/:id/revert, revert.ts):
 * discard a session's UNCOMMITTED change to a file, or to the lines a–b of it (new-side line numbers, as the diff
 * shows them), back to HEAD. dirigent web finds the change in the session's Uncommitted diff again itself, and by default
 * leaves its agent a note not to put it back. It discards work, so it says what it discards; never pre-allowed.
 */

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

/** "12-30", "12" → the range; null when it isn't one. Pure. */
export function parseLines(raw: string): { start: number; end: number } | null {
  const m = /^\s*(\d+)\s*(?:[-–:]\s*(\d+))?\s*$/.exec(raw);
  if (!m) return null;
  const start = Number(m[1]);
  const end = m[2] === undefined ? start : Number(m[2]);
  return end >= start ? { start, end } : null;
}

/**
 * The repo's name as dirigent web's diff names it (its folder's name) from what was typed: that name, the session's
 * repo alias, or a group member's alias. Null when it is none of the session's.
 */
export function diffRepoName(
  s: Pick<WorktreeSession, 'target' | 'isGroup' | 'paths'>,
  repo: string,
  repos: Record<string, string>,
): string | null {
  const names = s.paths.map((p) => path.basename(p));
  if (names.includes(repo)) return repo;
  if (!s.isGroup && repo === s.target && names.length === 1) return names[0];
  const folder = repos[repo] ? path.basename(repos[repo]) : null;
  return folder && names.includes(folder) ? folder : null;
}

export const revertCommand: CommandModule = {
  command: 'revert <repo> <file>',
  describe:
    "Discard a session's uncommitted change to a file (or --lines a-b of it), back to HEAD: the Diff tab's Revert (through dirigent web; the work is lost)",
  builder: (yargs) =>
    yargs
      .positional('repo', { type: 'string', demandOption: true, describe: "The repo: its alias (a group's member) or its folder's name" })
      .positional('file', { type: 'string', demandOption: true, describe: 'The file, as the diff names it (relative to the repo)' })
      .option('lines', { type: 'string', describe: 'Only the change in these lines (a-b, the new side’s line numbers)' })
      .option('target', { type: 'string', describe: 'The session’s repo or group (default: the session for this folder)' })
      .option('branch', { type: 'string', describe: 'The session’s branch' })
      .option('tell', { type: 'boolean', default: true, describe: 'Leave its agent a note not to put the change back (--no-tell: none)' }),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const repoArg = String(argv.repo);
    const repo = diffRepoName(s, repoArg, loadConfig()?.repos ?? {});
    if (!repo)
      return fail(`${repoArg} is not one of ${s.target} · ${s.branch}'s repos (${s.paths.map((p) => path.basename(p)).join(', ')}).`);
    const file = String(argv.file).replace(/\\/g, '/').replace(/^\.\//, '');
    let lines: { start: number; end: number } | undefined;
    if (typeof argv.lines === 'string') {
      const parsed = parseLines(argv.lines);
      if (!parsed) return fail(`Not a line range: ${argv.lines} (a-b, e.g. 12-30)`);
      lines = parsed;
    }
    const what = `${lines ? `lines ${lines.start}–${lines.end} of ` : ''}${file} in ${repo}`;
    console.error(chalk.yellow(`Discarding the uncommitted change to ${what} (${s.target} · ${s.branch}), back to HEAD…`));
    const r = await callWorkWeb<{ ok: true; description?: string }>('POST', `/api/sessions/${sessionIdFor(s)}/revert`, {
      repo,
      path: file,
      ...(lines ? { lines } : {}),
      tell: argv.tell !== false,
    });
    if (!r.ok) return fail(r.error);
    console.log(
      `${repo}: ${r.body.description ?? `reverted ${what}`}${argv.tell !== false ? chalk.gray(' (its agent was told not to put it back)') : ''}`,
    );
  },
};
