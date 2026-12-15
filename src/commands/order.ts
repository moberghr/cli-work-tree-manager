import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { orderAfterMove, railOrder, type OrderMove } from '../core/rail/rail-listing.js';
import { readSessionOrder, writeSessionOrder } from '../core/rail/session-order-store.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { liveRailSessions } from './shared/rail-sessions.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';
import { viaWorkWebOrCore } from './shared/web-or-core.js';

/**
 * `dirigent order` — move a session in the rail's order, as dragging its row does (`PUT /api/session-order`, the new
 * order made by the same `moveSession`): before or after another session, or to the top or bottom. `dirigent rail` shows
 * the order. The other session is `<alias>:<branch>` (a branch never holds a colon).
 */

/** `alias:branch` → the session id, or why not. Pure but for the lookup given. */
export function otherSession(arg: string, live: ReadonlyArray<{ id: string; target: string; branch: string }>): string | { error: string } {
  const i = arg.indexOf(':');
  if (i <= 0 || i === arg.length - 1) return { error: `expected <alias>:<branch>, got ${arg}` };
  const target = arg.slice(0, i);
  const branch = arg.slice(i + 1);
  const id = sessionIdFor({ target, branch });
  return live.some((s) => s.id === id) ? id : { error: `No live session ${target} · ${branch}.` };
}

export const orderCommand: CommandModule = {
  command: 'order [target] [branch]',
  describe: "Move a session in the dashboard rail's order, as dragging it does (default: the session for this folder)",
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('before', { type: 'string', describe: 'Above this session (<alias>:<branch>)' })
      .option('after', { type: 'string', describe: 'Below this session (<alias>:<branch>)' })
      .option('top', { type: 'boolean', describe: 'To the top' })
      .option('bottom', { type: 'boolean', describe: 'To the bottom' })
      .conflicts({ before: ['after', 'top', 'bottom'], after: ['top', 'bottom'], top: 'bottom' }),
  handler: async (argv) => {
    const fail = (m: string) => {
      console.error(chalk.red(m));
      process.exitCode = 1;
    };
    if (!argv.before && !argv.after && !argv.top && !argv.bottom)
      return fail('Give --before <alias>:<branch>, --after <alias>:<branch>, --top or --bottom.');
    const s = sessionFromArgs(argv);
    if (!s) return;
    const live = liveRailSessions();
    let move: OrderMove;
    if (argv.top || argv.bottom) move = { to: argv.top ? 'top' : 'bottom' };
    else {
      const other = otherSession(String(argv.before ?? argv.after), live);
      if (typeof other !== 'string') return fail(other.error);
      move = argv.before ? { before: other } : { after: other };
    }
    const previous = readSessionOrder();
    const shown = railOrder(live, previous).map((x) => x.id);
    const next = orderAfterMove(shown, sessionIdFor(s), move, previous);
    if (!next.ok) return fail(next.error);
    const r = await viaWorkWebOrCore<{ order: string[] }>('PUT', '/api/session-order', { order: next.order }, () => {
      writeSessionOrder(next.order);
      return { ok: true, body: { order: next.order } };
    });
    if (!r.ok) return fail(r.error);
    const where = argv.top
      ? 'to the top'
      : argv.bottom
        ? 'to the bottom'
        : `${argv.before ? 'above' : 'below'} ${String(argv.before ?? argv.after)}`;
    console.log(chalk.green(`Moved ${s.target} · ${s.branch} ${where}.`));
  },
};
