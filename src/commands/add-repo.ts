import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { AddRepoWire } from '../core/api-types.js';
import { agentFor } from '../core/agents/index.js';
import { getCommentFileStore } from '../core/comments/comment-file-store.js';
import { loadConfig } from '../core/platform/config.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { findSessionById } from '../core/sessions/history.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import type { WorktreeSession } from '../core/sessions/session-types.js';
import { addedRepoNote, addRepoToSession, AddRepoRefused, type AddRepoResult } from '../core/worktree/add-repo.js';
import { runSetup, scriptsFor, setupFailureNote, stopSetup, type ScriptRun } from '../core/worktree/repo-scripts.js';
import { sessionFromArgs } from './shared/session-arg.js';

/**
 * `dirigent add-repo <alias>` — check a repo out into a session folder on the
 * session's branch (add-repo.ts). Through a running dirigent web (which runs it
 * off its event loop and tells the session's Claude); with none, here, the
 * note to Claude left in its comments for its next turn. The repo's setup
 * script (config `setupScripts`) runs where the add did: in dirigent web, or here,
 * waited on before the note.
 */

const SETTLE_MS = 10 * 60_000;

function printDone(s: WorktreeSession, r: Pick<AddRepoWire, 'path' | 'branch' | 'created' | 'from' | 'warnings'>, alias: string): void {
  const how = r.created ? `a new branch ${r.branch}${r.from ? ` from ${r.from}` : ''}` : `its branch ${r.branch}`;
  console.log(chalk.green(`Added ${alias} to ${s.target} · ${s.branch}: ${r.path} (${how})`));
  for (const w of r.warnings ?? []) console.log(chalk.yellow(`  ${w}`));
}

/** The repo has a setup script in this session (config `setupScripts`); false when that can't be read. */
function hasSetupScript(id: string, alias: string): boolean {
  const config = loadConfig();
  const session = findSessionById(id);
  return !!config && !!session && scriptsFor('setup', session, config, [alias]).length > 0;
}

/**
 * Run the added repo's setup script here and wait for it, its output shown (not with `--json`, whose stdout is the
 * outcome). Ctrl+C stops it (its own process group, which the terminal's Ctrl+C doesn't reach). What went wrong goes
 * into `warnings`: the add stands. Null when it has none or it couldn't run.
 */
async function setupHere(id: string, alias: string, warnings: string[], quiet: boolean): Promise<ScriptRun | null> {
  const config = loadConfig();
  const session = findSessionById(id);
  if (!config || !session || !scriptsFor('setup', session, config, [alias]).length) return null;
  if (!quiet) console.log(chalk.cyan(`Running the setup script of ${alias}…`));
  const onInterrupt = () => {
    console.error(chalk.yellow('Stopping the setup script…'));
    stopSetup(id);
  };
  process.on('SIGINT', onInterrupt);
  try {
    const run = await runSetup(session, config, {
      only: [alias],
      ...(quiet ? {} : { onOutput: (text) => void process.stdout.write(text) }),
    });
    if (run.state === 'running') warnings.push(`its setup script did not run: a setup run of this session is still going`);
    else if (run.state === 'failed') warnings.push(`its setup script failed: its log is ${run.log ?? 'missing'}`);
    return run;
  } catch (err) {
    warnings.push(`couldn't run its setup script: ${(err as Error).message}`);
    return null;
  } finally {
    process.off('SIGINT', onInterrupt);
  }
}

/** The result as the wire carries it (the route's answer, and `--json`). */
export function addRepoWireOf(r: AddRepoResult): AddRepoWire {
  return {
    ok: true,
    path: r.path,
    branch: r.branch,
    created: r.created,
    ...(r.from ? { from: r.from } : {}),
    imported: r.imported,
    warnings: r.warnings,
  };
}

export const addRepoCommand: CommandModule = {
  command: 'add-repo <alias> [target] [branch]',
  describe:
    "Add a repo to a session folder: checked out there on the session's branch, its Claude told (default: the session for this folder)",
  builder: (yargs) =>
    yargs
      .positional('alias', { type: 'string', describe: 'The repo to add (an alias from your config)', demandOption: true })
      .positional('target', { type: 'string', describe: 'Repo alias or group (default: the session for this folder)' })
      .positional('branch', { type: 'string', describe: 'Its branch' })
      .option('base', {
        type: 'string',
        describe: "Branch to make the session's branch from when the repo hasn't got it (default: its checkout's)",
      })
      .option('session-id', { type: 'string', hidden: true, describe: 'The session, by id (dirigent web)' })
      .option('in-process', {
        type: 'boolean',
        hidden: true,
        default: false,
        describe: 'Run it here, without telling Claude (dirigent web)',
      })
      .option('json', { type: 'boolean', hidden: true, default: false, describe: 'The outcome as JSON on stdout' }),
  handler: async (argv) => {
    const alias = String(argv.alias);
    const base = typeof argv.base === 'string' && argv.base.trim() ? argv.base.trim() : undefined;
    const asJson = argv.json === true;
    const fail = (error: string, status?: number) => {
      if (asJson) console.log(JSON.stringify({ error, ...(status ? { status } : {}) }));
      else console.error(chalk.red(error));
      process.exitCode = 1;
    };
    const failWith = (err: unknown) => fail((err as Error).message, err instanceof AddRepoRefused ? err.status : 500);

    const byId = typeof argv['session-id'] === 'string' ? argv['session-id'] : undefined;
    const s = byId ? findSessionById(byId) : sessionFromArgs(argv);
    if (!s) return byId ? fail('unknown session', 404) : undefined;
    const id = sessionIdFor(s);

    // dirigent web's child: the add alone; the route tells Claude and the dashboard, and runs the setup script (this
    // child is on a 5-minute clock).
    if (argv['in-process'] === true) {
      let r: AddRepoResult;
      try {
        r = await addRepoToSession(id, alias, { base });
      } catch (err) {
        return failWith(err);
      }
      if (asJson) console.log(JSON.stringify(addRepoWireOf(r)));
      else printDone(s, addRepoWireOf(r), alias);
      return;
    }

    const viaWeb = await callWorkWeb<AddRepoWire>(
      'POST',
      `/api/sessions/${encodeURIComponent(id)}/repos`,
      { alias, ...(base ? { base } : {}) },
      SETTLE_MS,
    );
    if (viaWeb.ok) {
      if (asJson) console.log(JSON.stringify(viaWeb.body));
      else {
        printDone(s, viaWeb.body, alias);
        // dirigent web runs its setup script (never this process: the add's answer doesn't wait on it).
        if (hasSetupScript(id, alias)) console.log(chalk.gray('Its setup script runs in dirigent web: `dirigent script` shows it.'));
      }
      return;
    }
    if (viaWeb.status !== 0) return fail(viaWeb.error, viaWeb.status > 0 ? viaWeb.status : undefined);

    // No dirigent web: here, and the note waits in its comments for its next turn.
    let r: AddRepoResult;
    try {
      r = await addRepoToSession(id, alias, { base });
    } catch (err) {
      return failWith(err);
    }
    // Its setup script, here, to its end (this process ends after): the note then says what failed.
    const run = await setupHere(id, alias, r.warnings, asJson);
    const failed = run ? setupFailureNote(run) : null;
    // The repo is in: a note that can't be left is said, never reported as the add failing.
    let told = true;
    try {
      const after = findSessionById(id) ?? s;
      const file = agentFor(loadConfig() ?? {}, after).instructionsFile;
      const note = addedRepoNote(r, file);
      getCommentFileStore(id).post({ side: 'general', status: 'published', author: 'user', body: failed ? `${note}\n\n${failed}` : note });
    } catch (err) {
      told = false;
      r.warnings.push(`couldn't leave the note for its Claude: ${(err as Error).message}`);
    }
    if (asJson) console.log(JSON.stringify(addRepoWireOf(r)));
    else {
      printDone(s, addRepoWireOf(r), alias);
      if (told) console.log(chalk.gray("Its Claude is told on its next turn (dirigent web isn't running)."));
    }
  },
};
