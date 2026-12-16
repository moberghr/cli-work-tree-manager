import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { TimeGraphWire } from '../../core/api-types.js';
import { callWorkWeb } from '../../core/platform/web-discovery.js';
import { parseDuration } from '../../core/sessions/session-control.js';

/**
 * `dirigent time graph [connect | disconnect]` — the Time tab's "Outlook & Teams" line from a terminal, as thin
 * front-ends over `GET /api/time/graph`, `POST …/graph/connect|disconnect` (time-routes.ts, core/time/graph.ts)
 * through a running dirigent web. `connect` starts Microsoft's device-code sign-in and prints the address and code for
 * the user to enter (work never sees their password); `--wait` follows it until it's done, or the time is up.
 */

/** How often `--wait` asks dirigent web how the sign-in goes. */
const POLL_MS = 3000;

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

const notRunning = (r: { status: number; error: string }) =>
  r.status === 0 ? `${r.error}: Outlook & Teams are connected through dirigent web.` : r.error;

function statusLine(w: TimeGraphWire): string {
  if (w.login) return `Outlook & Teams: signing in — open ${w.login.verificationUri} and enter the code ${w.login.userCode}.`;
  if (w.account) return `Outlook & Teams: connected as ${w.account}${w.problem ? chalk.yellow(` — ${w.problem}`) : ''}.`;
  if (!w.ready) return `Outlook & Teams: can't connect. ${w.why ?? ''}`.trim();
  return `Outlook & Teams: not connected${w.error ? ` (last try: ${w.error})` : ''}. Connect with: dirigent time graph connect`;
}

const json = (argv: Record<string, unknown>, body: unknown) => (argv.json ? (console.log(JSON.stringify(body, null, 2)), true) : false);

const connectCommand: CommandModule = {
  command: 'connect',
  describe: 'Sign in to Outlook & Teams (read only): prints the address and code the user enters at Microsoft; --wait until done',
  builder: (b) =>
    b
      .option('wait', { type: 'boolean', default: false, describe: 'Wait until the code is entered (or it expires)' })
      .option('timeout', { type: 'string', describe: 'With --wait: give up after this long (90s, 15m; default: when the code expires)' })
      .option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const timeoutMs = typeof argv.timeout === 'string' ? parseDuration(argv.timeout) : null;
    if (typeof argv.timeout === 'string' && timeoutMs === null) return fail(`--timeout: not a duration: ${argv.timeout} (try 90s, 15m)`);
    const r = await callWorkWeb<TimeGraphWire>('POST', '/api/time/graph/connect', {}, 30_000);
    if (!r.ok) return fail(notRunning(r));
    const login = r.body.login;
    if (!login) {
      if (!json(argv, r.body)) console.log(statusLine(r.body));
      return;
    }
    if (!argv.wait) {
      if (json(argv, r.body)) return;
      console.log(`Open ${login.verificationUri} and enter the code ${login.userCode} (it expires at ${login.expiresAt}).`);
      console.log(chalk.gray('dirigent web finishes the sign-in when it is entered: see dirigent time graph.'));
      return;
    }
    if (!argv.json) {
      console.log(`Open ${login.verificationUri} and enter the code ${login.userCode} (it expires at ${login.expiresAt}).`);
      console.log(chalk.gray('Waiting for the sign-in…'));
    }
    const until = Math.min(Date.parse(login.expiresAt) + 30_000, timeoutMs !== null ? Date.now() + timeoutMs : Infinity);
    let w = r.body;
    while (w.login && Date.now() < until) {
      await new Promise((res) => setTimeout(res, POLL_MS));
      const next = await callWorkWeb<TimeGraphWire>('GET', '/api/time/graph');
      if (!next.ok) return fail(notRunning(next));
      w = next.body;
    }
    if (json(argv, w)) {
      if (w.login) process.exitCode = 2;
      else if (!w.account) process.exitCode = 1;
      return;
    }
    if (w.login) {
      console.error(chalk.yellow('Not signed in yet: the code was not entered in time (dirigent web still waits until it expires).'));
      process.exitCode = 2;
      return;
    }
    if (!w.account) return fail(`Not signed in${w.error ? `: ${w.error}` : '.'}`);
    console.log(chalk.green(`Outlook & Teams connected as ${w.account}.`));
  },
};

const disconnectCommand: CommandModule = {
  command: 'disconnect',
  describe: 'Sign out of Outlook & Teams (the kept sign-in is forgotten; a sign-in under way is given up)',
  builder: (b) => b.option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const r = await callWorkWeb<TimeGraphWire>('POST', '/api/time/graph/disconnect', {});
    if (!r.ok) return fail(notRunning(r));
    if (!json(argv, r.body)) console.log('Outlook & Teams: signed out.');
  },
};

export const timeGraphCommand: CommandModule = {
  command: 'graph',
  describe: 'Outlook & Teams (Microsoft Graph) for the Time tab: signed in? as whom; connect | disconnect',
  builder: (b) => b.command(connectCommand).command(disconnectCommand).option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const r = await callWorkWeb<TimeGraphWire>('GET', '/api/time/graph');
    if (!r.ok) return fail(notRunning(r));
    if (!json(argv, r.body)) console.log(statusLine(r.body));
  },
};
