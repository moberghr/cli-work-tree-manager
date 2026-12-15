import { json, withDb } from '../platform/db.js';

/**
 * dirigent web makes sure each agent has work's skills — and the plugins installed with them, the Moberg toolkit (mtk) by
 * default — instead of trusting the install step to have done it (asked for: "can we make our moberg toolkit be
 * shipped with work?"; found then: the Homebrew formula runs npm with install scripts allowed only for
 * better-sqlite3 and node-pty, so work's postinstall never ran and no account had work's plugin). It runs
 * `dirigent install-skills` in a child when work's version or the plugin list changed, and otherwise once a day, which
 * also brings installed plugins up to date. A failure isn't recorded: the next start tries again.
 */

const KEY = 'skills:refreshed';
/** Done again after this long even when nothing changed: the plugins' own updates. */
export const SKILLS_REFRESH_MS = 24 * 3600_000;

/** What it was done for: work's version and the configured plugins. Pure. */
export function skillsKey(version: string, config: { claudePlugins?: unknown } | null | undefined): string {
  return `${version}|${JSON.stringify(config?.claudePlugins ?? null)}`;
}

/** Whether to run it now. Pure. */
export function skillsDue(last: { key: string; at: number } | null, key: string, now: number): boolean {
  return !last || last.key !== key || now - last.at >= SKILLS_REFRESH_MS;
}

export function lastSkillsRefresh(): { key: string; at: number } | null {
  return withDb((d) => {
    const row = d.prepare('SELECT value FROM meta WHERE key = ?').get(KEY) as { value: string } | undefined;
    const v = row ? (json.parse(row.value) as { key?: unknown; at?: unknown } | null) : null;
    return v && typeof v.key === 'string' && typeof v.at === 'number' ? { key: v.key, at: v.at } : null;
  });
}

export function noteSkillsRefresh(key: string, at: number): void {
  withDb((d) => d.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(KEY, JSON.stringify({ key, at })));
}
