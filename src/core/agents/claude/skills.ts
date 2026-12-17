import { applyEnvDelta, type EnvDelta } from '../../platform/env-delta.js';
import spawn from '../../platform/spawn.js';
import { setUpAccounts, type ClaudeAccount } from './accounts.js';
import { configView } from '../../platform/config-cache.js';
import type { AgentSkills } from '../types.js';

/**
 * Claude Code's side of work's skills (types.ts `AgentSkills`): they ship as
 * a Claude Code plugin (`dirigent`, .claude-plugin/marketplace.json →
 * plugins/dirigent), so installing them is registering that marketplace and
 * installing the plugin, user-wide, with the `claude` CLI. Claude reads the
 * plugin from the marketplace, not from the local folder.
 */

export const MARKETPLACE_REPO = 'moberghr/moberg-plugins';
export const MARKETPLACE_NAME = 'moberg-plugins';
export const PLUGIN_SPEC = 'dirigent@moberg-plugins';
/**
 * The plugin's name before the rename (its skills were work-plan, work-sessions, wd-review). An account that has it is
 * moved over: it is uninstalled once the plugin under the new name is in, never before, so no account is left without
 * the skills (a marketplace that doesn't list the new name yet keeps the old one).
 */
export const OLD_PLUGIN_SPEC = 'work-tree@moberg-plugins';
const OWN_PLUGIN_NAMES: readonly string[] = [PLUGIN_SPEC, OLD_PLUGIN_SPEC].map((s) => s.split('@')[0]!);
/**
 * The other plugins of that marketplace work installs with its own (setting `claudePlugins`): by default the Moberg
 * toolkit, mtk (asked for: "can we make our moberg toolkit be shipped with work?"). Names in moberg-plugins only.
 */
export const DEFAULT_EXTRA_PLUGINS: readonly string[] = ['mtk'];
/** The same rule as settings-schema.ts SETTING_PATTERNS.pluginName (a test keeps them equal). */
export const PLUGIN_NAME_PATTERN = '^[a-z0-9][a-z0-9-]*$';

/** The configured plugins, read without making ~/.work (postinstall runs this, and must write nothing there). */
const configuredSpecs = configView((raw) => pluginSpecs(raw));

/** work's plugin and the configured others, as `name@moberg-plugins`. Pure. */
export function pluginSpecs(config: { claudePlugins?: unknown } | null | undefined): string[] {
  const raw = config?.claudePlugins;
  const names = Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : [...DEFAULT_EXTRA_PLUGINS];
  const ok = new RegExp(PLUGIN_NAME_PATTERN);
  return [
    ...new Set([
      PLUGIN_SPEC,
      ...names
        .map((n) => n.trim())
        .filter((n) => ok.test(n) && !OWN_PLUGIN_NAMES.includes(n))
        .map((n) => `${n}@${MARKETPLACE_NAME}`),
    ]),
  ];
}

/** Runs `claude <args>` (argv only, §1.1), with `env` applied over this process's environment (an account's `CLAUDE_CONFIG_DIR`); injectable for tests. */
export type ClaudeRun = (args: string[], env?: EnvDelta) => { ok: boolean; stdout: string; stderr?: string };

const runClaude: ClaudeRun = (args, env) => {
  const r = spawn.sync('claude', args, {
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    stdio: 'pipe',
    ...(env ? { env: applyEnvDelta(process.env, env) as NodeJS.ProcessEnv } : {}),
  });
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return { ok: !r.error && r.status === 0, stdout: text(r.stdout), stderr: r.error ? r.error.message : text(r.stderr) };
};

/** The last line a command printed, for a failure's reason. */
const lastLine = (r: { stdout: string; stderr?: string }) =>
  `${r.stderr ?? ''}\n${r.stdout}`
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop() ?? '';

/** Whether `claude plugin list --json` (an array of `{ id: "name@marketplace", … }`) lists `spec` (default: work's plugin). */
export function isInstalled(listJson: string, spec: string = PLUGIN_SPEC): boolean {
  try {
    const list = JSON.parse(listJson) as unknown;
    return Array.isArray(list) && list.some((p) => !!p && typeof p === 'object' && (p as { id?: unknown }).id === spec);
  } catch {
    return false;
  }
}

/**
 * Whether the list has `spec` installed for the user (`scope: "user"`), not only in some project or by an
 * organization: what says the old plugin's user-scoped install can go.
 */
export function isInstalledForUser(listJson: string, spec: string = PLUGIN_SPEC): boolean {
  try {
    const list = JSON.parse(listJson) as unknown;
    return (
      Array.isArray(list) &&
      list.some((p) => !!p && typeof p === 'object' && (p as { id?: unknown }).id === spec && (p as { scope?: unknown }).scope === 'user')
    );
  } catch {
    return false;
  }
}

/**
 * Installs the plugins (`specs`: work's first) for ONE account: `run` carries that account's environment. One already
 * installed is updated to the marketplace's newest (the marketplace's list refreshed first), so mtk stays current.
 */
function installFor(
  run: (args: string[]) => ReturnType<ClaudeRun>,
  specs: readonly string[] = [PLUGIN_SPEC],
): { ok: boolean; message: string } {
  if (!run(['--version']).ok) return { ok: false, message: 'Claude Code (the `claude` CLI) is not installed' };
  const list = run(['plugin', 'marketplace', 'list']);
  if (!(list.ok && list.stdout.includes(MARKETPLACE_NAME))) {
    const add = run(['plugin', 'marketplace', 'add', MARKETPLACE_REPO, '--scope', 'user', '--sparse', '.claude-plugin']);
    if (!add.ok)
      return {
        ok: false,
        message: `could not register the Claude Code plugin marketplace (run \`claude plugin marketplace add ${MARKETPLACE_REPO}\`)`,
      };
  } else if (specs.length > 1) run(['plugin', 'marketplace', 'update', MARKETPLACE_NAME]);
  const said: string[] = [];
  const failed: string[] = [];
  let listed: string | null = null;
  let ownIn = false;
  for (const spec of specs) {
    const install = run(['plugin', 'install', spec, '--scope', 'user']);
    if (install.ok) {
      // `install` of one installed before succeeds and changes nothing: `update` brings it to the marketplace's newest.
      if (spec !== PLUGIN_SPEC) run(['plugin', 'update', spec]);
      said.push(`installed the Claude Code plugin ${spec}`);
      ownIn ||= spec === PLUGIN_SPEC;
      continue;
    }
    // Installed before is fine (`claude plugin list --json` has it): then brought up to date; anything else (offline, a
    // timeout, auth) is a failure, with how to do it by hand.
    listed ??= run(['plugin', 'list', '--json']).stdout;
    if (isInstalled(listed, spec)) {
      if (spec !== PLUGIN_SPEC) run(['plugin', 'update', spec]);
      said.push(`the Claude Code plugin ${spec} is installed`);
      // Listed only in a project (or by the organization) while its user-scoped install failed: the old user-scoped
      // plugin stays, or every other project would lose its skills.
      ownIn ||= spec === PLUGIN_SPEC && isInstalledForUser(listed, spec);
      continue;
    }
    const why = lastLine(install);
    failed.push(
      `could not install the Claude Code plugin ${spec}${why ? ` (${why})` : ''}: run \`claude plugin install ${spec} --scope user\``,
    );
  }
  // The plugin under its old name goes once the new one is in (never before: see OLD_PLUGIN_SPEC).
  if (ownIn) {
    listed ??= run(['plugin', 'list', '--json']).stdout;
    if (isInstalled(listed, OLD_PLUGIN_SPEC)) {
      const gone = run(['plugin', 'uninstall', OLD_PLUGIN_SPEC, '--scope', 'user']);
      if (gone.ok) said.push(`removed the Claude Code plugin ${OLD_PLUGIN_SPEC} (its old name)`);
      else
        failed.push(
          `could not remove the Claude Code plugin ${OLD_PLUGIN_SPEC} (its old name): run \`claude plugin uninstall ${OLD_PLUGIN_SPEC}\``,
        );
    }
  }
  return failed.length ? { ok: false, message: [...failed, ...said].join('; ') } : { ok: true, message: said.join('; ') };
}

/**
 * The plugin lives in each account's config folder (`~/.claude/plugins`, or the account's own): installed once per account,
 * with that account's `CLAUDE_CONFIG_DIR`. With no account configured it is the single plain run it always was.
 */
export function claudeSkillsWith(
  run: ClaudeRun,
  accounts: () => ClaudeAccount[] = setUpAccounts,
  specs: () => string[] = configuredSpecs,
): AgentSkills {
  return {
    async install() {
      const list = accounts();
      const all = specs();
      if (list.length <= 1) return installFor((args) => run(args), all);
      const results = list.map((a) => {
        // The default account takes any inherited folder out, so it never lands in another account's.
        const env: EnvDelta = a.name === 'default' ? { CLAUDE_CONFIG_DIR: null } : { CLAUDE_CONFIG_DIR: a.dir };
        return { name: a.name, ...installFor((args) => run(args, env), all) };
      });
      return { ok: results.every((r) => r.ok), message: results.map((r) => `${r.name}: ${r.message}`).join('; ') };
    },
  };
}

export const claudeSkills: AgentSkills = claudeSkillsWith(runClaude);

/** Work's plugin into ONE account's folder: a new account (`dirigent account add`), which the install at setup didn't reach. */
export function installClaudeSkillsFor(dir: string, run: ClaudeRun = runClaude): { ok: boolean; message: string } {
  return installFor((args) => run(args, { CLAUDE_CONFIG_DIR: dir }), configuredSpecs());
}
