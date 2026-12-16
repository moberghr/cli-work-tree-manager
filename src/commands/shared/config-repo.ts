import path from 'node:path';
import chalk from 'chalk';
import { ensureConfig } from '../../core/platform/config.js';
import { readRepoSettings, SettingsError, writeRepoSetting } from '../../core/settings/settings-admin.js';
import { REPO_SETTING_PATH, type RepoSettingKey } from '../../core/settings/settings-schema.js';
import { RepoAdminError, setRepoIgnored, setScanRoot } from '../../core/worktree/repo-admin.js';
import type { RepoSettingsWire } from '../../core/api-types.js';

/**
 * `dirigent config repo | ignore | root` — the Repos page's per-repo Settings panel (PUT /api/repos/:alias/settings) and its
 * Ignore / folders to scan (POST /api/repos/ignore, …/roots), straight on config.json through core (settings-admin.ts,
 * repo-admin.ts: under its lock, checked as the page checks them) — no dirigent web needed. An open dashboard shows the
 * change on its next load of the page.
 */

const KEYS = Object.keys(REPO_SETTING_PATH) as RepoSettingKey[];
const LISTS: readonly RepoSettingKey[] = ['requiredChecks', 'reviewFocus', 'planPaths'];

function fail(message: string): void {
  console.error(chalk.red(message));
  process.exitCode = 1;
}

/**
 * `key=value` → the value the setting takes. A list's value is a JSON array (`["build","test (ubuntu, 22)"]`: a
 * check's name can hold a comma) or a single entry; anything else is taken as written. Pure.
 */
export function parseRepoSetting(arg: string): { key: RepoSettingKey; value: unknown } | { error: string } {
  const eq = arg.indexOf('=');
  if (eq <= 0) return { error: `expected key=value, got ${arg}` };
  const key = arg.slice(0, eq).trim();
  const raw = arg.slice(eq + 1);
  if (!(KEYS as string[]).includes(key)) return { error: `no repo setting ${key} (one of ${KEYS.join(', ')})` };
  const k = key as RepoSettingKey;
  if (!LISTS.includes(k)) return { key: k, value: raw };
  if (raw.trim().startsWith('[')) {
    try {
      return { key: k, value: JSON.parse(raw) as unknown };
    } catch {
      return { error: `${key}: not a JSON list: ${raw}` };
    }
  }
  return { key: k, value: raw.trim() ? [raw.trim()] : [] };
}

function show(s: RepoSettingsWire): void {
  const list = (v: string[] | null) => (v?.length ? v.join(' · ') : chalk.gray('(none)'));
  console.log(`${chalk.bold(s.alias)}  ${s.path}${s.origin ? chalk.gray(`  ${s.origin}`) : ''}${s.host ? chalk.gray(` (${s.host})`) : ''}`);
  console.log(`  devCommand      ${s.devCommand ?? chalk.gray('(none)')}`);
  console.log(`  setupScript     ${s.setupScript ?? chalk.gray('(none)')}`);
  console.log(`  archiveScript   ${s.archiveScript ?? chalk.gray('(none)')}`);
  console.log(`  requiredChecks  ${s.requiredChecks ? list(s.requiredChecks) : chalk.gray('(every check counts)')}`);
  console.log(`  reviews         ${s.reviews ?? chalk.gray('(as its group says, else asked)')}`);
  console.log(`  reviewFocus     ${list(s.reviewFocus)}`);
  console.log(`  planMode        ${s.planMode ?? chalk.gray('(the global setting)')}`);
  console.log(`  planPaths       ${list(s.planPaths)}`);
  console.log(`  color           ${s.color ?? chalk.gray('(none)')}`);
}

/** `dirigent config repo <alias> [--set key=value]… [--unset key]… [--json]`. */
export async function handleRepoSettings(args: string[], opts: { set: string[]; unset: string[]; json: boolean }): Promise<void> {
  const [alias] = args;
  if (!alias) return fail(`Usage: dirigent config repo <alias> [--set key=value]… [--unset key]… [--json]  (keys: ${KEYS.join(', ')})`);
  const changes: Array<{ key: RepoSettingKey; value: unknown }> = [];
  for (const a of opts.set) {
    const p = parseRepoSetting(a);
    if ('error' in p) return fail(p.error);
    changes.push(p);
  }
  for (const key of opts.unset) {
    if (!(KEYS as string[]).includes(key)) return fail(`no repo setting ${key} (one of ${KEYS.join(', ')})`);
    changes.push({ key: key as RepoSettingKey, value: null });
  }
  try {
    let s = readRepoSettings(alias);
    for (const c of changes) s = await writeRepoSetting(alias, c.key, c.value);
    if (opts.json) return void console.log(JSON.stringify(s, null, 2));
    if (changes.length) console.log(chalk.green(`Saved ${changes.map((c) => c.key).join(', ')} for ${alias}.`));
    show(s);
  } catch (err) {
    if (err instanceof SettingsError) return fail(`${alias}: ${err.message}`);
    throw err;
  }
}

/** `dirigent config ignore <path> [--off]` / `dirigent config root <folder> [--off]`. */
export async function handleIgnoreOrRoot(which: 'ignore' | 'root', args: string[], off: boolean): Promise<void> {
  const [folder] = args;
  if (!folder)
    return fail(
      which === 'ignore' ? 'Usage: dirigent config ignore <repo folder> [--off]' : 'Usage: dirigent config root <folder> [--off]',
    );
  const p = path.resolve(folder);
  try {
    if (which === 'ignore') await setRepoIgnored(p, !off);
    else await setScanRoot(p, !off, ensureConfig());
  } catch (err) {
    if (err instanceof RepoAdminError) return fail(err.message);
    throw err;
  }
  console.log(
    chalk.green(
      which === 'ignore'
        ? off
          ? `No longer ignored: ${p}`
          : `Ignored (left out of the Repos page's new repos): ${p}`
        : off
          ? `No longer scanned for repos: ${p}`
          : `Scanned for repos: ${p}`,
    ),
  );
}
