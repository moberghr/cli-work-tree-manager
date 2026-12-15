import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { SetupStateWire } from '../core/api-types.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { setupLogTail } from '../core/worktree/repo-scripts.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent script [target] [branch]` — a session's setup script (core/worktree/repo-scripts.ts), as the session page's
 * setup chip has it, through a running dirigent web (GET …/setup, POST …/setup/run, …/setup/stop). No
 * flag: where the run stands. --run and --stop make the session's processes start and stop: never pre-allowed.
 */

const POLL_MS = 1000;

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

function stateLine(d: SetupStateWire): string {
  if (!d.run) {
    return d.configured ? 'not run yet (dirigent script --run)' : 'no setup script (dirigent config repo <alias> --set setupScript=…)';
  }
  const r = d.run;
  const failing = r.repos.filter((x) => x.exitCode !== 0);
  if (r.state === 'running') return `${chalk.yellow('running')} since ${r.startedAt}${r.waiting ? ' (its agent starts when it ends)' : ''}`;
  if (r.state === 'done') return `${chalk.green('done')} at ${r.endedAt ?? r.startedAt}`;
  const why = r.interrupted
    ? 'Dirigent stopped while it ran'
    : r.stopped
      ? 'stopped'
      : failing.map((x) => `${x.alias} ${x.timedOut ? 'timed out' : `exit ${x.exitCode ?? 'none'}`}`).join(', ');
  return `${chalk.red('failed')}${why ? ` (${why})` : ''} at ${r.endedAt ?? r.startedAt}`;
}

export const scriptCommand: CommandModule = {
  command: 'script [target] [branch]',
  describe: "A session's setup script: where its run stands (no flag), its log, run it again or stop it (through dirigent web)",
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('log', { type: 'boolean', describe: "Print the tail of the setup script's output" })
      .option('run', {
        type: 'boolean',
        describe: 'Run the setup scripts again (in a terminal, follow until they end; exit 1 when one failed)',
      })
      .option('stop', { type: 'boolean', describe: 'Stop a running setup script' })
      .option('json', { type: 'boolean', describe: 'The state as JSON (configured, run)' }),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    const name = `${s.target} · ${s.branch}`;
    const base = `/api/sessions/${id}/setup`;

    if (argv.log) {
      // The log is a file: read here (callWorkWeb takes JSON answers only; GET …/setup/log serves the page).
      return void process.stdout.write(setupLogTail(id) || '(no output yet)\n');
    }
    if (argv.stop) {
      const r = await callWorkWeb<{ ok: true; stopped: boolean }>('POST', `${base}/stop`, {});
      if (!r.ok) return fail(r.error);
      return void console.log(`${name}: ${r.body.stopped ? 'setup script stopped' : 'no setup script was running'}`);
    }
    if (argv.run) {
      const r = await callWorkWeb<{ ok: true }>('POST', `${base}/run`, {});
      if (!r.ok) return fail(r.error);
      console.log(`${name}: setup script started`);
      if (!process.stdout.isTTY) return;
      for (;;) {
        const st = await callWorkWeb<SetupStateWire>('GET', base);
        if (!st.ok) return fail(st.error);
        if (st.body.run?.state !== 'running') {
          process.stdout.write(setupLogTail(id));
          console.log(`${name}: ${stateLine(st.body)}`);
          if (st.body.run?.state === 'failed') process.exitCode = 1;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }
    const r = await callWorkWeb<SetupStateWire>('GET', base);
    if (!r.ok) return fail(r.error);
    if (argv.json) return void console.log(JSON.stringify(r.body, null, 2));
    console.log(`${name}: ${stateLine(r.body)}`);
  },
};
