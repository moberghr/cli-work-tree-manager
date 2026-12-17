import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { listConnections } from '../core/connections/connections.js';
import { isUp, stateLabel, type ConnectionsWire } from '../core/connections/connection-types.js';
import { callWorkWeb } from '../core/platform/web-discovery.js';

/**
 * `dirigent connections` — Settings → Connections from a terminal (core/connections, the same list as `GET
 * /api/connections`): Jira, each git host a repo of yours is on, Tempo, Outlook & Teams, each with its state, who it
 * is signed in as, why not, and its fix. It only reads.
 *
 * It asks a running dirigent web first, so it is the list Settings shows. With none running (or one from before this
 * list) it checks here, and says so: this shell's PATH and variables (a token in the environment) may differ from the app's.
 */

function show(wire: ConnectionsWire): void {
  if (wire.from === 'shell')
    console.log(chalk.gray('dirigent web did not answer this: checked as this shell sees it (its PATH and variables, not the app’s).'));
  for (const c of wire.connections) {
    const mark = c.state === 'connected' ? chalk.green('✓') : isUp(c.state) ? chalk.yellow('–') : chalk.red('✗');
    const who = [c.account, c.site].filter(Boolean).join(' at ');
    console.log(`${mark} ${c.name}: ${stateLabel(c.state)}${who ? chalk.gray(` (${who})`) : ''}`);
    if (c.detail) console.log(chalk.gray(`  ${c.detail}`));
    if (c.fix?.command) console.log(`  run: ${c.fix.command}`);
    if (c.fix?.link) console.log(chalk.gray(`  ${c.fix.link.label}${/^https?:/.test(c.fix.link.href) ? `: ${c.fix.link.href}` : ''}`));
  }
}

export const connectionsCommand: CommandModule = {
  command: 'connections',
  describe: 'What Dirigent is connected to (Jira, your git hosts, Tempo, Outlook & Teams), and what to do about one that is not',
  builder: (yargs) =>
    yargs
      .option('json', { type: 'boolean', describe: 'Print JSON (ConnectionsWire)' })
      .option('fresh', { type: 'boolean', describe: 'Ask each again now, not what was checked a moment ago' }),
  handler: async (argv) => {
    const fresh = argv.fresh === true;
    const r = await callWorkWeb<ConnectionsWire>('GET', `/api/connections${fresh ? '?fresh=1' : ''}`);
    // 404: a dirigent web from before this list (not restarted since the update) — checked here, as with none running.
    if (!r.ok && r.status !== 0 && r.status !== 404) {
      console.error(chalk.red(r.error));
      process.exitCode = 1;
      return;
    }
    // No dirigent web that can answer: the same core, here.
    const wire: ConnectionsWire = r.ok ? r.body : { ...(await listConnections({}, { fresh })), from: 'shell' };
    if (argv.json === true) console.log(JSON.stringify(wire, null, 2));
    else show(wire);
  },
};
