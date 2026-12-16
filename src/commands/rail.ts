import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { asRailView, RAIL_VIEW_IDS, type RailLayout } from '../core/rail/rail-layout.js';
import { railListing } from '../core/rail/rail-listing.js';
import { readRailLayout, saveRailView } from '../core/rail/rail-store.js';
import { readSessionOrder } from '../core/rail/session-order-store.js';
import { liveRailSessions } from './shared/rail-sessions.js';
import { viaWorkWebOrCore } from './shared/web-or-core.js';

/**
 * `dirigent rail` — the dashboard's rail (`GET /api/rail`, `GET /api/session-order`): the view a window opens in, your
 * sections, and the live sessions in the Mine view's groups and order, each with its pin and colour. `--view` picks
 * the view a window opens in (`PUT /api/rail/view`: an open window keeps its own, as when another window picks).
 * Which headings are folded is each browser's own (localStorage): not here.
 */

export const railCommand: CommandModule = {
  command: 'rail',
  describe: "The dashboard's rail: its view, sections and sessions in order, with pins and colors; --view picks the view",
  builder: (yargs) =>
    yargs
      .option('view', { type: 'string', choices: RAIL_VIEW_IDS, describe: 'The view a dashboard window opens in' })
      .option('json', { type: 'boolean', describe: 'As JSON' }),
  handler: async (argv) => {
    if (argv.view) {
      const view = asRailView(argv.view)!;
      const r = await viaWorkWebOrCore<RailLayout>('PUT', '/api/rail/view', { view }, () => ({ ok: true, body: saveRailView(view) }));
      if (!r.ok) {
        console.error(chalk.red(r.error));
        process.exitCode = 1;
        return;
      }
      if (!argv.json) {
        console.log(chalk.green(`A dashboard window now opens in the ${view} view (an open one keeps its own).`));
        return;
      }
    }
    const listing = railListing(liveRailSessions(), readRailLayout(), readSessionOrder());
    if (argv.json) return void console.log(JSON.stringify(listing, null, 2));
    console.log(`${chalk.bold('View')} ${listing.view}  ${chalk.gray(`(${RAIL_VIEW_IDS.join(' · ')}; below: Mine, your order)`)}`);
    const byId = new Map(listing.sessions.map((s) => [s.id, s]));
    for (const g of listing.groups) {
      console.log(chalk.bold(g.title ?? 'Sessions') + chalk.gray(` (${g.sessionIds.length})`));
      for (const id of g.sessionIds) {
        const s = byId.get(id)!;
        const color = s.color ? chalk.gray(`  ${s.color}${s.ownColor ? '' : ' (project)'}`) : '';
        console.log(`  ${s.target} · ${s.branch}${color}`);
      }
    }
    if (!listing.sessions.length) console.log(chalk.gray('No live sessions.'));
  },
};
