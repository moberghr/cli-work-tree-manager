import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { DevServerState } from '../core/api-types.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';

/**
 * `dirigent dev [start|stop]` — a session's dev server on its own $PORT (dev-server.ts), as the session header's ⋯ menu
 * and DevChip have it, through a running dirigent web (GET …/dev, POST …/dev/start, …/dev/stop). No action: where it
 * stands, with its URL.
 */

const ACTIONS = ['status', 'start', 'stop'] as const;
type Action = (typeof ACTIONS)[number];

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

function stateLine(d: DevServerState): string {
  if (d.port === null) return 'no port (made before ports were given: recreate it with dirigent tree)';
  const who = d.running
    ? `running (pid ${d.running.pid}, since ${d.running.startedAt})`
    : d.listening
      ? 'something else serves it'
      : 'not running';
  return `${d.url}  ${d.listening ? chalk.green('listening') : chalk.gray('not listening')} · ${who}${
    d.command ? chalk.gray(`  $ ${d.command}`) : chalk.yellow('  no dev command (dirigent config repo <alias> --set devCommand=…)')
  }`;
}

export const devCommand: CommandModule = {
  command: 'dev [action] [target] [branch]',
  describe: "A session's dev server on its own port: where it stands and its URL (no action), start or stop it (through dirigent web)",
  builder: (yargs) =>
    sessionPositionals(yargs.positional('action', { type: 'string', describe: 'status (default) | start | stop' })).option('json', {
      type: 'boolean',
      describe: 'status: the state as JSON (port, url, listening, command, running)',
    }),
  handler: async (argv) => {
    // `dirigent dev <alias> <branch>` is a status: no action given, the first word is the session's.
    let action: Action = 'status';
    if (typeof argv.action === 'string') {
      if ((ACTIONS as readonly string[]).includes(argv.action)) action = argv.action as Action;
      else {
        argv.branch = argv.target;
        argv.target = argv.action;
      }
    }
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    const name = `${s.target} · ${s.branch}`;

    if (action === 'start') {
      const r = await callWorkWeb<{ ok: true; pid: number }>('POST', `/api/sessions/${id}/dev/start`, {});
      if (!r.ok) return fail(r.error);
      const st = await callWorkWeb<DevServerState>('GET', `/api/sessions/${id}/dev`);
      return void console.log(`${name}: dev server started (pid ${r.body.pid})${st.ok && st.body.url ? ` on ${st.body.url}` : ''}`);
    }
    if (action === 'stop') {
      const r = await callWorkWeb<{ ok: true; stopped: boolean }>('POST', `/api/sessions/${id}/dev/stop`, {});
      if (!r.ok) return fail(r.error);
      return void console.log(`${name}: ${r.body.stopped ? 'dev server stopped' : 'no dev server of Dirigent’s was running'}`);
    }
    const r = await callWorkWeb<DevServerState>('GET', `/api/sessions/${id}/dev`);
    if (!r.ok) return fail(r.error);
    if (argv.json) return void console.log(JSON.stringify(r.body, null, 2));
    console.log(`${name}: ${stateLine(r.body)}`);
  },
};
