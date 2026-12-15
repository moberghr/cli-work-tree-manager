import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import type { TimeTempoWire } from '../../core/api-types.js';
import { callWorkWeb } from '../../core/platform/web-discovery.js';

/**
 * `dirigent time tempo [connect | disconnect]` — the Time tab's Set up Tempo / Disconnect from a terminal, as thin
 * front-ends over `GET|POST|DELETE /api/time/tempo` (time-routes.ts, core/time/tempo-connect.ts) through a running
 * dirigent web. The token is a secret: never an argv value (shell history, an agent's transcript), never printed —
 * asked for with echo off on a terminal, or read from stdin (`--token-stdin`). The user runs `connect` themselves;
 * an agent never handles the token.
 */

/** Tempo can be tried for a while (the day read once, the account id found through acli). */
const CONNECT_TIMEOUT_MS = 60_000;

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

const notRunning = (r: { status: number; error: string }) =>
  r.status === 0 ? `${r.error}: Tempo is set up through dirigent web.` : r.error;

function statusLine(w: TimeTempoWire): string {
  if (!w.ready) return `Tempo: not connected. ${w.why ?? ''}`.trim();
  return `Tempo: connected as Jira account ${w.accountId} (token ${w.fromApp ? 'set up from Dirigent' : 'from the environment'}).`;
}

/** All of stdin, as one string. */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(typeof c === 'string' ? Buffer.from(c) : (c as Buffer));
  return Buffer.concat(chunks).toString('utf8');
}

/** The token from stdin or a prompt with echo off; null (with why said) when neither can give one. */
async function readToken(fromStdin: boolean): Promise<string | null> {
  if (fromStdin) return (await readStdin()).trim();
  if (!process.stdin.isTTY) {
    fail(
      'No terminal to ask for the token in. Run `dirigent time tempo connect` yourself in a terminal, ' +
        'or pipe it in: `pbpaste | dirigent time tempo connect --token-stdin` (never as an argument).',
    );
    return null;
  }
  const { password } = await import('@inquirer/prompts');
  return (await password({ message: 'Tempo API token (Tempo → Settings → API integration; not shown as you type):' })).trim();
}

const connectCommand: CommandModule = {
  command: 'connect',
  describe:
    'Set Tempo up: asks for your Tempo API token (echo off; or --token-stdin), tries it on Tempo, keeps it for dirigent web. ' +
    'The user runs this themselves (in Claude Code: `! dirigent time tempo connect`); an agent never handles the token',
  builder: (b) =>
    b
      .option('token-stdin', { type: 'boolean', default: false, describe: 'Read the token from stdin (e.g. pbpaste | …)' })
      .option('account-id', { type: 'string', describe: 'Your Jira account id, when Dirigent cannot find it (acli not signed in)' })
      .option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const token = await readToken(argv['token-stdin'] === true);
    if (token === null) return;
    if (!token) return fail('No token given: nothing changed.');
    const accountId = typeof argv['account-id'] === 'string' ? argv['account-id'] : undefined;
    const r = await callWorkWeb<{ ok: true; accountId: string }>(
      'POST',
      '/api/time/tempo',
      { token, ...(accountId ? { accountId } : {}) },
      CONNECT_TIMEOUT_MS,
    );
    if (!r.ok) {
      const needsId = /account id/i.test(r.error) && !accountId;
      return fail(`${notRunning(r)}${needsId ? ' (run it again with --account-id <id>)' : ''}`);
    }
    if (argv.json) return void console.log(JSON.stringify(r.body, null, 2));
    console.log(chalk.green(`Tempo connected as Jira account ${r.body.accountId}.`));
  },
};

const disconnectCommand: CommandModule = {
  command: 'disconnect',
  describe: 'Forget the Tempo token set up from Dirigent (an environment variable, if set, still wins)',
  builder: (b) => b.option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const r = await callWorkWeb<{ ok: true }>('DELETE', '/api/time/tempo');
    if (!r.ok) return fail(notRunning(r));
    const now = await callWorkWeb<TimeTempoWire>('GET', '/api/time/tempo');
    if (argv.json) return void console.log(JSON.stringify(now.ok ? now.body : { ok: true }, null, 2));
    console.log('Forgot the Tempo token set up from Dirigent.');
    if (now.ok && now.body.ready) console.log(chalk.yellow(`Still connected: the token comes from dirigent web's environment.`));
  },
};

export const timeTempoCommand: CommandModule = {
  command: 'tempo',
  describe: 'Tempo for the Time tab: connected? as which Jira account (never the token); connect | disconnect',
  builder: (b) => b.command(connectCommand).command(disconnectCommand).option('json', { type: 'boolean', default: false }),
  handler: async (argv) => {
    const r = await callWorkWeb<TimeTempoWire>('GET', '/api/time/tempo');
    if (!r.ok) return fail(notRunning(r));
    if (argv.json) return void console.log(JSON.stringify(r.body, null, 2));
    console.log(statusLine(r.body));
  },
};
