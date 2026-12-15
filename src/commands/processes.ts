import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { BackgroundStopWire, SessionProcessesWire } from '../core/api-types.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { formatAge, formatBytes, processesLine } from '../core/sessions/process-view.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent processes` — what a session's agent and the things it started hold in memory (GET …/processes, the session
 * header's memory chip), and stopping what was left running: `--stop <pid>` / `--stop-all` (POST …/processes/stop,
 * each with the start time it was listed with, so a reused pid is never stopped; never the agent itself), and
 * `--background`: its agent's background commands, at its prompt (POST …/background/stop). Through dirigent web.
 */

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

/** Gone by the time it was asked (stopped with the one that started it): not a failure of a stop-all. */
const GONE = /no longer running/;

export const processesCommand: CommandModule = {
  command: 'processes [target] [branch]',
  describe:
    "A session's processes (its agent and what it started) with their memory; --stop <pid> / --stop-all stops those left running, --background its agent's background commands",
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('stop', { type: 'array', describe: 'Stop this process (by pid, as listed) and what it started; repeatable' })
      .option('stop-all', { type: 'boolean', describe: 'Stop every one of them but the agent itself' })
      .option('background', { type: 'boolean', describe: "Stop its agent's background commands (the shells it left running)" })
      .option('json', { type: 'boolean', describe: 'The list (or what was stopped) as JSON' })
      .conflicts('stop', 'stop-all'),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    const name = `${s.target} · ${s.branch}`;

    if (argv.background) {
      const r = await callWorkWeb<BackgroundStopWire>('POST', `/api/sessions/${id}/background/stop`, {});
      if (!r.ok) return fail(r.error);
      if (argv.json) return void console.log(JSON.stringify(r.body, null, 2));
      if (!r.body.stopped.length) return void console.log(`${name}: no background commands were running`);
      console.log(`${name}: stopped ${r.body.stopped.length} background command${r.body.stopped.length === 1 ? '' : 's'}`);
      for (const p of r.body.stopped) console.log(chalk.gray(`  ${p.pid}  ${p.what}`));
      return;
    }

    const listed = await callWorkWeb<SessionProcessesWire>('GET', `/api/sessions/${id}/processes`);
    if (!listed.ok) return fail(listed.error);
    const stopAll = argv['stop-all'] === true;
    const asked = Array.isArray(argv.stop) ? argv.stop.map((x) => Number(x)) : [];
    if (!stopAll && !asked.length) {
      if (argv.json) return void console.log(JSON.stringify(listed.body, null, 2));
      console.log(`${name}: ${processesLine(listed.body)}`);
      for (const p of listed.body.processes)
        console.log(
          `  ${String(p.pid).padStart(7)}  ${(p.memBytes === null ? '?' : formatBytes(p.memBytes)).padStart(8)}  ${
            p.startedAt === null ? '' : formatAge(listed.body.at - p.startedAt).padStart(4)
          }  ${p.what}${p.agent ? chalk.cyan('  (its agent)') : ''}${p.leftover ? chalk.yellow('  (left running?)') : ''}`,
        );
      return;
    }

    const bad = asked.find((pid) => !Number.isInteger(pid) || pid <= 0);
    if (bad !== undefined) return fail(`Not a pid: ${String(bad)}`);
    const targets = stopAll
      ? listed.body.processes.filter((p) => !p.agent)
      : asked.map((pid) => listed.body.processes.find((p) => p.pid === pid) ?? pid);
    if (!targets.length) return void console.log(`${name}: nothing runs but its agent`);
    const stopped: { pid: number; what: string }[] = [];
    for (const t of targets) {
      if (typeof t === 'number') {
        fail(`${t}: not one of ${name}'s processes (dirigent processes lists them)`);
        continue;
      }
      const r = await callWorkWeb<SessionProcessesWire>('POST', `/api/sessions/${id}/processes/stop`, {
        pid: t.pid,
        startedAt: t.startedAt,
      });
      if (r.ok) stopped.push({ pid: t.pid, what: t.what });
      else if (!(stopAll && r.status === 409 && GONE.test(r.error))) fail(`${t.pid}: ${r.error}`);
    }
    if (argv.json) return void console.log(JSON.stringify({ stopped }, null, 2));
    for (const p of stopped) console.log(`${name}: stopped ${p.pid}  ${chalk.gray(p.what)}`);
  },
};
