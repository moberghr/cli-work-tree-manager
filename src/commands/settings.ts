import chalk from 'chalk';
import type { CommandModule } from 'yargs';
import { readSettings, SettingsError, writeSetting } from '../core/settings/settings-admin.js';
import { settingAt, SETTING_SECTIONS, SETTINGS, SETTINGS_ELSEWHERE, type SettingField } from '../core/settings/settings-schema.js';
import type { SettingsWire } from '../core/api-types.js';
import { viaWorkWebOrCore } from './shared/web-or-core.js';

/**
 * `dirigent settings` — the dashboard's Settings page (`GET`/`PUT /api/settings`): every setting with its value, default and
 * what it does; `--set path=value` / `--unset path` change one, checked by the same `checkSetting` the route runs
 * (settings-admin.ts `writeSetting`). Through the running dirigent web when there is one (every open page re-reads, a
 * theme repaints at once), else straight on config.json.
 */

/**
 * What the dashboard keeps in each browser (localStorage), not in config.json or state.db: no command reaches them,
 * because they live in that browser's storage, per browser and per profile. Shown by `dirigent settings`.
 */
export const PER_BROWSER = [
  'which rail headings are folded, Older too (work-web:rail-collapsed)',
  'the rail view this browser paints first (the one that lasts is the server’s: dirigent rail --view)',
  'the widths of the rail, side pane, comments and review lists',
  'the Sessions table’s grouping and Show archived; the Reviews tab’s grouping and folds',
  'the Today window, the Time tab’s view, the repos picked last on Start',
  'Later on an update or an agents-restart card; Flash the taskbar; Play a sound when a session needs you (work-web:cue-sound)',
  'the files marked viewed in a diff; the page last open',
  'wd’s own theme (wd has no settings: its browser keeps it)',
];

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

/** `path=value` → the value the setting takes, from how it's typed (on/off, a number, a JSON list or one entry). Pure. */
export function parseSetting(arg: string): { field: SettingField; value: unknown } | { error: string } {
  const eq = arg.indexOf('=');
  if (eq <= 0) return { error: `expected path=value, got ${arg}` };
  const at = arg.slice(0, eq).trim();
  const raw = arg.slice(eq + 1);
  const field = settingAt(at);
  if (!field) return { error: `no setting ${at} (dirigent settings lists them)` };
  switch (field.kind.type) {
    case 'bool': {
      const v = raw.trim().toLowerCase();
      if (['on', 'true', 'yes', '1'].includes(v)) return { field, value: true };
      if (['off', 'false', 'no', '0'].includes(v)) return { field, value: false };
      return { error: `${at}: on or off, got ${raw}` };
    }
    case 'list':
      if (raw.trim().startsWith('[')) {
        try {
          return { field, value: JSON.parse(raw) as unknown };
        } catch {
          return { error: `${at}: not a JSON list: ${raw}` };
        }
      }
      // One entry, never split at commas (a glob, a font list has them).
      return { field, value: raw.trim() ? [raw.trim()] : [] };
    default:
      // A number as typed: checkSetting reads it, as the page's field does.
      return { field, value: raw };
  }
}

const shown = (v: unknown): string =>
  v === null || v === undefined ? '(none)' : Array.isArray(v) ? (v.length ? v.join(' · ') : '(none)') : String(v);

/** The help's first sentence: the one-line description. Pure. */
export const oneLine = (help: string): string => help.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? help;

/** Every setting, as `--json` prints it. */
export function settingsRows(w: SettingsWire) {
  return SETTINGS.map((f) => ({
    path: f.path,
    section: f.section,
    label: f.label,
    description: f.help,
    value: Object.hasOwn(w.values, f.path) ? w.values[f.path] : f.default,
    default: f.default,
    set: Object.hasOwn(w.values, f.path),
    kind: f.kind.type,
    ...(f.kind.type === 'choice' ? { options: f.kind.options.map((o) => o.value) } : {}),
    ...(f.kind.type === 'number' ? { min: f.kind.min, max: f.kind.max, ...(f.kind.zeroOff ? { zeroOff: true } : {}) } : {}),
    ...(f.when ? { when: f.when } : {}),
  }));
}

function show(w: SettingsWire): void {
  const rows = settingsRows(w);
  const width = Math.max(...rows.map((r) => r.path.length));
  for (const section of SETTING_SECTIONS) {
    const inIt = rows.filter((r) => r.section === section);
    if (!inIt.length) continue;
    console.log(chalk.bold(section));
    for (const r of inIt) {
      const value = r.set ? shown(r.value) : chalk.gray(shown(r.value));
      const def = r.set ? chalk.gray(`  (default ${shown(r.default)})`) : '';
      console.log(`  ${r.path.padEnd(width)}  ${value}${def}  ${chalk.gray(`— ${r.label}: ${oneLine(r.description)}`)}`);
    }
  }
  console.log(chalk.gray(`\nGray: the default (not written). ${SETTINGS_ELSEWHERE}`));
  console.log(chalk.gray(`Kept by each browser, not here: ${PER_BROWSER.join('; ')}.`));
}

export const settingsCommand: CommandModule = {
  command: 'settings',
  describe: "Dirigent's settings, as the dashboard's Settings page shows them; --set / --unset change one",
  builder: (yargs) =>
    yargs
      .option('set', {
        type: 'array',
        string: true,
        describe: 'Change a setting, path=value (repeatable; a list: a JSON array or one entry)',
      })
      .option('unset', { type: 'array', string: true, describe: 'Back to its default (repeatable)' })
      .option('json', { type: 'boolean', describe: 'Every setting with value, default, description, as JSON' }),
  handler: async (argv) => {
    const changes: Array<{ path: string; value: unknown }> = [];
    for (const a of (argv.set as string[] | undefined) ?? []) {
      const p = parseSetting(a);
      if ('error' in p) return fail(p.error);
      changes.push({ path: p.field.path, value: p.value });
    }
    for (const at of (argv.unset as string[] | undefined) ?? []) {
      if (!settingAt(at)) return fail(`no setting ${at} (dirigent settings lists them)`);
      changes.push({ path: at, value: null });
    }
    let w: SettingsWire = readSettings();
    for (const c of changes) {
      const r = await viaWorkWebOrCore<SettingsWire>('PUT', '/api/settings', c, async () => {
        try {
          return { ok: true, body: await writeSetting(c.path, c.value) };
        } catch (err) {
          if (err instanceof SettingsError) return { ok: false, error: err.message };
          throw err;
        }
      });
      if (!r.ok) return fail(`${c.path}: ${r.error}`);
      w = r.body;
    }
    if (argv.json)
      return void console.log(JSON.stringify({ settings: settingsRows(w), configPath: w.configPath, perBrowser: PER_BROWSER }, null, 2));
    if (changes.length) {
      console.log(chalk.green(`Saved ${changes.map((c) => c.path).join(', ')}.`));
      return;
    }
    show(w);
  },
};
