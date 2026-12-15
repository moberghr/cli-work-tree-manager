import { describe, expect, it } from 'vitest';
import { lastSkillsRefresh, noteSkillsRefresh, SKILLS_REFRESH_MS, skillsDue, skillsKey } from '../../../src/core/agents/skills-refresh.js';

/** Found while shipping the Moberg toolkit: Homebrew runs none of work's install scripts, so no account had work's plugin. */
describe('dirigent web makes sure the skills and plugins are installed', () => {
  it('when work’s version or the plugin list changed, else once a day; never yet: now', () => {
    const key = skillsKey('2.23.4', { claudePlugins: ['mtk'] });
    const now = 1_000_000_000;
    expect(skillsDue(null, key, now)).toBe(true);
    expect(skillsDue({ key, at: now - 1000 }, key, now)).toBe(false);
    expect(skillsDue({ key, at: now - SKILLS_REFRESH_MS }, key, now)).toBe(true);
    expect(skillsDue({ key: skillsKey('2.23.3', { claudePlugins: ['mtk'] }), at: now }, key, now)).toBe(true);
    expect(skillsDue({ key: skillsKey('2.23.4', null), at: now }, key, now)).toBe(true);
  });

  it('remembers the last one that worked', () => {
    expect(lastSkillsRefresh()).toBeNull();
    noteSkillsRefresh('k', 42);
    expect(lastSkillsRefresh()).toEqual({ key: 'k', at: 42 });
  });
});
