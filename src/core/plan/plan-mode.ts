import type { WorkConfig } from '../platform/config.js';
import { PLAN_MODES } from '../settings/settings-schema.js';
import type { PlanMode } from './plan-types.js';

/**
 * Which plan mode holds for a session, and which files count as its data model. Pure: the config and the session's
 * own choice are passed in; nothing here reads the disk. `planModeFor` is what every front-end asks (the edit gate, the
 * routes, `dirigent plan`, the SessionStart intro).
 *
 * Precedence: the session's own choice (its Plan tab, `dirigent plan mode`), else the strictest of its repos' modes (a
 * group session has several), each repo's being its own setting or, unset, the global `plan.mode`; else `off`.
 */

/** The files that are a data model in most stacks: migrations, SQL, Prisma, Drizzle, EF Core, SQLAlchemy's Alembic. */
export const DEFAULT_DATA_MODEL_PATTERNS: readonly string[] = [
  '**/Migrations/**',
  '**/migrations/**',
  '**/*.sql',
  '**/schema.prisma',
  '**/drizzle/**',
  '**/*DbContext*.cs',
  '**/Entities/**',
  '**/*.edmx',
  '**/alembic/versions/**',
];

const MODE_LABEL: Record<PlanMode, string> = {
  off: 'Off',
  'data-model': 'When the data model is touched',
  always: 'Always',
};

/** A mode in words, as the settings name it. */
export function modeLabel(mode: PlanMode): string {
  return MODE_LABEL[mode];
}

const isPlanMode = (v: unknown): v is PlanMode => typeof v === 'string' && (PLAN_MODES as readonly string[]).includes(v);

/** Strictness: off < data-model < always (`PLAN_MODES` lists them strictest last). */
const rank = (m: PlanMode) => PLAN_MODES.indexOf(m);

/** `/`-separated, without a leading `./` or `/`. */
const normalizeRel = (p: string) => p.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');

/**
 * A glob as a regular expression over a `/`-separated relative path, case-insensitive (macOS and Windows file systems
 * are; on Linux this holds a little more, never less). `**` crosses folders, and `**` before a slash also matches no
 * folder at all (the built-in Migrations pattern matches `Migrations/x.cs` as well as `src/Data/Migrations/x.cs`); `*`
 * stays within a folder's name; `?` is one character of one; everything else is itself. A leading `./` or `/` on the
 * pattern is ignored. As in .gitignore, a pattern with no `/` (nor `\`) in it matches at any depth (`*.sql` matches
 * `db/a.sql`); one with a slash is matched from the session folder.
 */
export function globToRegExp(pattern: string): RegExp {
  const anywhere = !/[\\/]/.test(pattern);
  const p = normalizeRel(pattern);
  let out = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    if (c === '*' && p[i + 1] === '*') {
      i++;
      if (p[i + 1] === '/') {
        i++;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  // `s`: `.` spans a newline too — a file name may hold one, and `**` must still cross it.
  return new RegExp(`^${anywhere ? '(?:.*/)?' : ''}${out}$`, 'is');
}

/** Whether `relPath` (relative to a session folder; `\` or `/`) matches any of `patterns`. An empty pattern matches nothing. */
export function matchesAny(relPath: string, patterns: readonly string[]): boolean {
  const rel = normalizeRel(relPath);
  return patterns.some((pattern) => !!pattern.trim() && globToRegExp(pattern.trim()).test(rel));
}

export type PlanModeSource = 'session' | 'repo' | 'global' | 'default';

/**
 * The mode that holds and where it came from: the session's own choice; else the strictest of its repos' modes, each
 * repo's being its own setting or, where it has none, the global one (repo A `off`, repo B unset, global `always`:
 * `always`, from the global setting); with no repos, the global one; else `off`. On a tie a repo's own setting names
 * the source. A value that is no mode counts as not set.
 */
export function effectiveMode(input: {
  own: PlanMode | null | undefined;
  repoModes: ReadonlyArray<PlanMode | undefined>;
  global: PlanMode | undefined;
}): { mode: PlanMode; source: PlanModeSource } {
  if (isPlanMode(input.own)) return { mode: input.own, source: 'session' };
  const global = isPlanMode(input.global) ? input.global : undefined;
  const each = input.repoModes.flatMap((m): Array<{ mode: PlanMode; source: PlanModeSource }> =>
    isPlanMode(m) ? [{ mode: m, source: 'repo' }] : global ? [{ mode: global, source: 'global' }] : [],
  );
  if (each.length)
    return each.reduce((a, b) => (rank(b.mode) > rank(a.mode) || (rank(b.mode) === rank(a.mode) && b.source === 'repo') ? b : a));
  if (global) return { mode: global, source: 'global' };
  return { mode: 'off', source: 'default' };
}

/** An own entry of a by-alias map (never one Object's prototype has: an alias may be any word). */
function byAlias<T>(map: Record<string, T> | undefined, alias: string): T | undefined {
  return map && Object.prototype.hasOwnProperty.call(map, alias) ? map[alias] : undefined;
}

/**
 * What the config says for a session over `aliases` (its repos): each repo's own mode (`plan.modes[alias]`, undefined
 * where unset), the global mode (`plan.mode`), and the data-model patterns — the built-in ones and every listed repo's
 * `plan.paths`, each once.
 */
export function planSettingsFor(
  config: WorkConfig | null | undefined,
  aliases: readonly string[],
): { repoModes: Array<PlanMode | undefined>; global: PlanMode | undefined; patterns: string[] } {
  const plan = config?.plan;
  const repoPatterns = aliases.flatMap((a) => {
    const list = byAlias(plan?.paths, a);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
  });
  return {
    repoModes: aliases.map((a) => {
      const m = byAlias(plan?.modes, a);
      return isPlanMode(m) ? m : undefined;
    }),
    global: isPlanMode(plan?.mode) ? plan.mode : undefined,
    patterns: [...new Set([...DEFAULT_DATA_MODEL_PATTERNS, ...repoPatterns])],
  };
}

/** A session's plan mode as every front-end shows it: the mode that holds, where it came from, in words, and the data-model patterns. */
interface SessionPlanMode {
  mode: PlanMode;
  source: PlanModeSource;
  label: string;
  patterns: string[];
}

/**
 * The plan mode that holds for a session (`effectiveMode`): its record's own choice (`record`: null or undefined when
 * it has none, or it can't be read — then the repos' or the global setting holds) over what the config says for its
 * repos `aliases` (`planSettingsFor`).
 */
export function planModeFor(
  record: { mode: PlanMode | null } | null | undefined,
  config: WorkConfig | null | undefined,
  aliases: readonly string[],
): SessionPlanMode {
  return planModeFrom(record?.mode, planSettingsFor(config, aliases));
}

/** `planModeFor` from settings already gathered (the demo's come from its settings in memory, not a config). */
export function planModeFrom(
  own: PlanMode | null | undefined,
  settings: { repoModes: ReadonlyArray<PlanMode | undefined>; global: PlanMode | undefined; patterns: readonly string[] },
): SessionPlanMode {
  const { mode, source } = effectiveMode({ own, repoModes: settings.repoModes, global: settings.global });
  return { mode, source, label: modeLabel(mode), patterns: [...settings.patterns] };
}
