import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent archive` — the dashboard's Archive (dirigent web's POST …/archive, ship-routes.ts): its agent stopped, its
 * conversation and a summary kept, the worktree removed when nothing would be lost, the branch kept. `--off` is
 * Restore: the worktree made again and the conversation put back, without starting its agent (`dirigent start` restores
 * and starts it). Refused while work still waits in it (409: drafts, notes, a turn) or, restoring, while something
 * still runs from its old folder: it says what, and how to go ahead (`--force`, `--stop-holders`).
 */
export const archiveCommand: CommandModule = {
  command: 'archive [target] [branch]',
  describe: 'Archive a session (agent stopped, branch and work kept), or restore it with --off (default: the session for this folder)',
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('off', {
        type: 'boolean',
        default: false,
        describe: 'Restore it: its worktree and conversation back (its agent not started)',
      })
      .option('force', {
        type: 'boolean',
        default: false,
        describe: 'Archive even though work still waits in it (reply drafts, notes, its agent mid-turn or asking)',
      })
      .option('stop-holders', {
        type: 'boolean',
        default: false,
        describe: 'Restoring: stop what still runs from its old folder first',
      })
      .option('json', { type: 'boolean', default: false, describe: 'Print the result as JSON' }),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const name = `${s.target} · ${s.branch}`;
    const restore = argv.off === true;
    const json = argv.json === true;
    const fail = (message: string, extra: Record<string, unknown> = {}) => {
      if (json) process.stdout.write(JSON.stringify({ ok: false, error: message, ...extra }, null, 2) + '\n');
      console.error(chalk.red(message));
      process.exitCode = 1;
    };
    if (restore && !s.archivedAt) return fail(`${name} is not archived.`);
    if (!restore && s.archivedAt) return fail(`${name} is already archived (\`dirigent archive --off\` restores it).`);

    const r = await callWorkWeb<{ ok: true; warnings?: string[] }>(
      'POST',
      `/api/sessions/${sessionIdFor(s)}/archive`,
      {
        archived: !restore,
        ...(argv.force === true ? { force: true } : {}),
        ...(argv['stop-holders'] === true ? { stopHolders: true } : {}),
      },
      300_000, // restoring makes the worktree again (a big repo, its setup)
    );
    if (!r.ok) {
      // 409: the route's refusal says what waits (archive) or what runs from its old folder (restore).
      if (r.status === 409)
        return fail(
          `${name}: ${r.error}\n${
            restore
              ? 'To stop those and restore it: dirigent archive --off --stop-holders'
              : 'To archive it anyway (its agent is stopped, even mid-turn): dirigent archive --force'
          }${argv.target ? ` ${s.target} ${s.branch}` : ''}`,
          { blocked: true },
        );
      return fail(`${name}: ${r.error}`);
    }
    const warnings = r.body.warnings ?? [];
    if (json) return void process.stdout.write(JSON.stringify({ ok: true, restored: restore, warnings }, null, 2) + '\n');
    for (const w of warnings) console.error(chalk.yellow(w));
    console.log(
      restore
        ? `${name}: restored (its agent isn't started: \`dirigent start\` does that).`
        : `${name}: archived (its branch and work are kept; \`dirigent archive --off\` restores it).`,
    );
  },
};
