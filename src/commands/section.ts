import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { newSectionId, type RailLayout, type SectionOp } from '../core/rail/rail-layout.js';
import { changeRailSections, placeSession, readRailLayout } from '../core/rail/rail-store.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';
import { viaWorkWebOrCore } from './shared/web-or-core.js';

/**
 * `work section` — put a session under one of the rail's sections (made when
 * it doesn't exist yet), take it out with `--none`, or `--list` them. And the
 * sections themselves, as the rail's header menu changes them
 * (`POST /api/rail/sections`, one op against the list as it is now):
 * `--add`, `--rename <name> --as <new>`, `--remove` (its sessions go back to
 * the rest), `--move <name> --up|--down`.
 */

/** A section by its name (any case), or why not. */
function sectionNamed(name: string): { id: string; name: string } | { error: string } {
  const sec = readRailLayout().sections.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  return sec ?? { error: `No section named “${name}” (work section --list).` };
}

async function changeSection(op: SectionOp): Promise<boolean> {
  const r = await viaWorkWebOrCore<RailLayout>('POST', '/api/rail/sections', op, () => {
    const done = changeRailSections(op);
    return done.ok ? { ok: true, body: done.layout } : done;
  });
  if (r.ok) return true;
  console.error(chalk.red(r.error));
  process.exitCode = 1;
  return false;
}

/** `--add | --rename | --remove | --move`: true when one was given (and done or refused). */
async function sectionOp(argv: Record<string, unknown>): Promise<boolean> {
  const fail = (m: string) => {
    console.error(chalk.red(m));
    process.exitCode = 1;
    return true;
  };
  if (typeof argv.add === 'string') {
    const name = argv.add.trim();
    if (!name) return fail('A section needs a name.');
    if (readRailLayout().sections.some((x) => x.name.toLowerCase() === name.toLowerCase()))
      return fail(`There is a section “${name}” already.`);
    if (await changeSection({ op: 'add', id: newSectionId(), name })) console.log(chalk.green(`Made the section “${name}”.`));
    return true;
  }
  const which = [argv.rename, argv.remove, argv.move].find((x) => typeof x === 'string') as string | undefined;
  if (which === undefined) return false;
  const sec = sectionNamed(which);
  if ('error' in sec) return fail(sec.error);
  if (typeof argv.rename === 'string') {
    const name = typeof argv.as === 'string' ? argv.as.trim() : '';
    if (!name) return fail('Give the new name: --as <name>.');
    if (await changeSection({ op: 'rename', id: sec.id, name })) console.log(chalk.green(`Renamed “${sec.name}” to “${name}”.`));
  } else if (typeof argv.remove === 'string') {
    if (await changeSection({ op: 'remove', id: sec.id }))
      console.log(chalk.green(`Removed the section “${sec.name}” (its sessions are back with the rest).`));
  } else {
    if (!argv.up && !argv.down) return fail('Give --up or --down.');
    if (await changeSection({ op: 'move', id: sec.id, by: argv.up ? -1 : 1 }))
      console.log(chalk.green(`Moved “${sec.name}” ${argv.up ? 'up' : 'down'}.`));
  }
  return true;
}
export const sectionCommand: CommandModule = {
  command: 'section [target] [branch]',
  describe: "Put a session under a section of the dashboard's rail (default: the session for this folder)",
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('to', { type: 'string', describe: 'The section (made if there is none of that name)' })
      .option('none', { type: 'boolean', describe: 'Take it out of its section' })
      .option('list', { type: 'boolean', describe: 'List the sections' })
      .option('add', { type: 'string', describe: 'Make a section (no session needed)' })
      .option('rename', { type: 'string', describe: 'Rename this section (with --as <new name>)' })
      .option('as', { type: 'string', describe: "--rename's new name" })
      .option('remove', { type: 'string', describe: 'Remove this section (its sessions go back to the rest)' })
      .option('move', { type: 'string', describe: 'Move this section (with --up or --down)' })
      .option('up', { type: 'boolean', describe: '--move: one up' })
      .option('down', { type: 'boolean', describe: '--move: one down' })
      .conflicts('to', 'none')
      .conflicts({
        add: ['rename', 'remove', 'move', 'to', 'none'],
        rename: ['remove', 'move', 'to', 'none'],
        remove: ['move', 'to', 'none'],
        move: ['to', 'none'],
        up: 'down',
      }),
  handler: async (argv) => {
    if (await sectionOp(argv)) return;
    if (argv.list) {
      const layout = readRailLayout();
      if (layout.sections.length === 0) console.log(chalk.gray('No sections yet: `work section --to <name>` makes one.'));
      for (const sec of layout.sections) {
        const n = Object.values(layout.places).filter((p) => p.section === sec.id && !p.pinned).length;
        console.log(`${sec.name}  ${chalk.gray(`(${n})`)}`);
      }
      return;
    }
    if (!argv.to && !argv.none) {
      console.error(chalk.red('Give --to <section>, --none, --list, --add, --rename, --remove or --move.'));
      process.exitCode = 1;
      return;
    }
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    if (argv.none) {
      placeSession(id, { section: null });
      console.log(chalk.green(`Took ${s.target} · ${s.branch} out of its section.`));
      return;
    }
    const name = String(argv.to).trim();
    let sec = readRailLayout().sections.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!sec) {
      const made = changeRailSections({ op: 'add', id: newSectionId(), name });
      if (!made.ok) {
        console.error(chalk.red(made.error));
        process.exitCode = 1;
        return;
      }
      sec = made.layout.sections.find((x) => x.name === name.slice(0, 40));
    }
    const r = sec ? placeSession(id, { pinned: false, section: sec.id }) : { ok: false as const, error: 'the section could not be made' };
    if (!r.ok) {
      console.error(chalk.red(r.error));
      process.exitCode = 1;
      return;
    }
    console.log(chalk.green(`Moved ${s.target} · ${s.branch} to “${sec!.name}”.`));
  },
};
