import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  claudeSkillsWith,
  isInstalled,
  isInstalledForUser,
  MARKETPLACE_NAME,
  MARKETPLACE_REPO,
  OLD_PLUGIN_SPEC,
  PLUGIN_SPEC,
  pluginSpecs,
  type ClaudeRun,
} from '../../../src/core/agents/claude/skills.js';
import { claudeAgent } from '../../../src/core/agents/claude/adapter.js';
import { agentById } from '../../../src/core/agents/index.js';
import type { AgentAdapter } from '../../../src/core/agents/types.js';
import { installSkills, skillsDir } from '../../../src/core/agents/skills.js';
import { SETTING_PATTERNS, SETTINGS } from '../../../src/core/settings/settings-schema.js';
import { PLUGIN_NAME_PATTERN } from '../../../src/core/agents/claude/skills.js';

const ONLY_WORK = () => [PLUGIN_SPEC];

/** work's skills, given to each agent its own way (core/skills.ts, agents/: `skills`). Never runs a real `claude`. */

/** A `claude` CLI that answers from a script, and records what it was asked. */
function fakeClaude(answers: {
  version?: boolean;
  list?: string;
  add?: boolean;
  install?: boolean;
  uninstall?: boolean;
  installed?: string;
  installErr?: string;
}): { run: ClaudeRun; calls: string[][] } {
  const calls: string[][] = [];
  const run: ClaudeRun = (args) => {
    calls.push(args);
    if (args[0] === '--version') return { ok: answers.version ?? true, stdout: '2.1.0' };
    if (args[1] === 'marketplace' && args[2] === 'list') return { ok: true, stdout: answers.list ?? '' };
    if (args[1] === 'marketplace' && args[2] === 'add') return { ok: answers.add ?? true, stdout: '' };
    if (args[1] === 'install') return { ok: answers.install ?? true, stdout: '', stderr: answers.installErr ?? '' };
    if (args[1] === 'list') return { ok: true, stdout: answers.installed ?? '[]' };
    if (args[1] === 'uninstall') return { ok: answers.uninstall ?? true, stdout: '' };
    return { ok: false, stdout: '' };
  };
  return { run, calls };
}

describe('Claude Code’s skills: its plugin marketplace', () => {
  it('registers the marketplace when it isn’t, then installs the plugin, user-wide', async () => {
    const { run, calls } = fakeClaude({});
    expect(await claudeSkillsWith(run, undefined, ONLY_WORK).install({ skillsDir: '/x' })).toEqual({
      ok: true,
      message: `installed the Claude Code plugin ${PLUGIN_SPEC}`,
    });
    expect(calls).toEqual([
      ['--version'],
      ['plugin', 'marketplace', 'list'],
      ['plugin', 'marketplace', 'add', MARKETPLACE_REPO, '--scope', 'user', '--sparse', '.claude-plugin'],
      ['plugin', 'install', PLUGIN_SPEC, '--scope', 'user'],
      ['plugin', 'list', '--json'], // is the plugin under its old name there?
    ]);
  });

  it('a known marketplace is not added again; an install that fails because it is installed already is fine', async () => {
    const { run, calls } = fakeClaude({
      list: `${MARKETPLACE_NAME}  github:${MARKETPLACE_REPO}`,
      install: false,
      installed: JSON.stringify([{ id: 'other@x' }, { id: PLUGIN_SPEC, scope: 'user' }]),
    });
    expect(await claudeSkillsWith(run, undefined, ONLY_WORK).install({ skillsDir: '/x' })).toEqual({
      ok: true,
      message: `the Claude Code plugin ${PLUGIN_SPEC} is installed`,
    });
    expect(calls.some((c) => c[2] === 'add')).toBe(false);
    expect(calls.at(-1)).toEqual(['plugin', 'list', '--json']);
  });

  it('an install that fails and isn’t there is a failure, with its reason and how to do it by hand', async () => {
    const { run } = fakeClaude({
      install: false,
      installErr: 'npm WARN x\nError: network unreachable\n',
      installed: JSON.stringify([{ id: 'other@x' }]),
    });
    const r = await claudeSkillsWith(run, undefined, ONLY_WORK).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('(Error: network unreachable)');
    expect(r.message).toContain(`claude plugin install ${PLUGIN_SPEC} --scope user`);
  });

  it('the plugin under its old name (work-tree) is removed once the new one is in, and only then', async () => {
    const both = JSON.stringify([{ id: OLD_PLUGIN_SPEC }, { id: PLUGIN_SPEC }]);
    const moved = fakeClaude({ list: MARKETPLACE_NAME, installed: both });
    expect(await claudeSkillsWith(moved.run, undefined, ONLY_WORK).install({ skillsDir: null })).toEqual({
      ok: true,
      message: `installed the Claude Code plugin ${PLUGIN_SPEC}; removed the Claude Code plugin ${OLD_PLUGIN_SPEC} (its old name)`,
    });
    expect(moved.calls.at(-1)).toEqual(['plugin', 'uninstall', OLD_PLUGIN_SPEC, '--scope', 'user']);

    // The marketplace doesn't list the new name yet: the old plugin stays, so the account keeps its skills.
    const notYet = fakeClaude({ list: MARKETPLACE_NAME, install: false, installed: JSON.stringify([{ id: OLD_PLUGIN_SPEC }]) });
    expect((await claudeSkillsWith(notYet.run, undefined, ONLY_WORK).install({ skillsDir: null })).ok).toBe(false);
    expect(notYet.calls.some((c) => c[1] === 'uninstall')).toBe(false);

    // The new one is there only in a project and its user-scoped install failed: the old user-scoped one stays —
    // removing it would take the skills from every other project.
    const elsewhere = (scope: string) =>
      fakeClaude({
        list: MARKETPLACE_NAME,
        install: false,
        installed: JSON.stringify([
          { id: OLD_PLUGIN_SPEC, scope: 'user' },
          { id: PLUGIN_SPEC, scope },
        ]),
      });
    for (const scope of ['project', 'local', 'managed']) {
      const only = elsewhere(scope);
      await claudeSkillsWith(only.run, undefined, ONLY_WORK).install({ skillsDir: null });
      expect(only.calls.some((c) => c[1] === 'uninstall')).toBe(false);
    }
    // Installed before for the user (the install call failed, the list says it is there): then it goes.
    const before = elsewhere('user');
    await claudeSkillsWith(before.run, undefined, ONLY_WORK).install({ skillsDir: null });
    expect(before.calls.at(-1)).toEqual(['plugin', 'uninstall', OLD_PLUGIN_SPEC, '--scope', 'user']);
    expect(isInstalledForUser(JSON.stringify([{ id: PLUGIN_SPEC }]))).toBe(false); // no scope said: not assumed
    expect(isInstalledForUser('not json')).toBe(false);

    // Never there: nothing to remove.
    const fresh = fakeClaude({ list: MARKETPLACE_NAME });
    await claudeSkillsWith(fresh.run, undefined, ONLY_WORK).install({ skillsDir: null });
    expect(fresh.calls.some((c) => c[1] === 'uninstall')).toBe(false);

    // It can't be removed: said, with how to do it by hand.
    const stuck = fakeClaude({ list: MARKETPLACE_NAME, installed: both, uninstall: false });
    const r = await claudeSkillsWith(stuck.run, undefined, ONLY_WORK).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toContain(`claude plugin uninstall ${OLD_PLUGIN_SPEC}`);
  });

  it('reads `claude plugin list --json`', () => {
    expect(isInstalled(JSON.stringify([{ id: PLUGIN_SPEC }]))).toBe(true);
    expect(isInstalled(JSON.stringify([{ id: 'dirigent@elsewhere' }]))).toBe(false);
    expect(isInstalled('not json')).toBe(false);
    expect(isInstalled('{}')).toBe(false);
  });

  it('no `claude` CLI, or a marketplace it can’t add: says so, installs nothing', async () => {
    const none = fakeClaude({ version: false });
    expect(await claudeSkillsWith(none.run, undefined, ONLY_WORK).install({ skillsDir: '/x' })).toEqual({
      ok: false,
      message: 'Claude Code (the `claude` CLI) is not installed',
    });
    expect(none.calls).toEqual([['--version']]);
    const refused = fakeClaude({ add: false });
    expect(await claudeSkillsWith(refused.run, undefined, ONLY_WORK).install({ skillsDir: '/x' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('marketplace add'),
    });
    expect(refused.calls.some((c) => c[1] === 'install')).toBe(false);
  });
});

describe('the Moberg toolkit shipped with work (asked for)', () => {
  it('mtk comes with work’s plugin by default; the setting names others from moberg-plugins, or none', () => {
    expect(pluginSpecs(null)).toEqual([PLUGIN_SPEC, 'mtk@moberg-plugins']);
    expect(pluginSpecs({ claudePlugins: ['mtk', 'docume'] })).toEqual([PLUGIN_SPEC, 'mtk@moberg-plugins', 'docume@moberg-plugins']);
    expect(pluginSpecs({ claudePlugins: [] })).toEqual([PLUGIN_SPEC]);
    // Never another marketplace, never a bad name, never Dirigent's own twice, nor under its old name.
    expect(pluginSpecs({ claudePlugins: ['evil@elsewhere', 'Bad Name', 'work-tree', 'dirigent', 'mtk'] })).toEqual([
      PLUGIN_SPEC,
      'mtk@moberg-plugins',
    ]);
    expect(SETTINGS.find((f) => f.path === 'claudePlugins')!.default).toEqual(['mtk']);
    expect(SETTING_PATTERNS.pluginName).toBe(PLUGIN_NAME_PATTERN);
  });

  it('installs each into the account; one installed already is updated (the marketplace refreshed first)', async () => {
    const calls: string[][] = [];
    const run: ClaudeRun = (args) => {
      calls.push(args);
      if (args[1] === 'marketplace' && args[2] === 'list') return { ok: true, stdout: MARKETPLACE_NAME };
      if (args[1] === 'install') return { ok: args[2] !== 'mtk@moberg-plugins', stdout: '' };
      if (args[1] === 'list') return { ok: true, stdout: JSON.stringify([{ id: 'mtk@moberg-plugins' }]) };
      return { ok: true, stdout: '' };
    };
    const r = await claudeSkillsWith(run, undefined, () => pluginSpecs(null)).install({ skillsDir: null });
    expect(r).toEqual({
      ok: true,
      message: `installed the Claude Code plugin ${PLUGIN_SPEC}; the Claude Code plugin mtk@moberg-plugins is installed`,
    });
    expect(calls).toContainEqual(['plugin', 'marketplace', 'update', MARKETPLACE_NAME]);
    expect(calls).toContainEqual(['plugin', 'update', 'mtk@moberg-plugins']);
  });

  it('one that can’t be installed fails the whole, saying which and how by hand; the others still are', async () => {
    const run: ClaudeRun = (args) => {
      if (args[1] === 'install') return args[2] === PLUGIN_SPEC ? { ok: true, stdout: '' } : { ok: false, stdout: '', stderr: 'not found' };
      if (args[1] === 'list') return { ok: true, stdout: '[]' };
      return { ok: true, stdout: MARKETPLACE_NAME };
    };
    const r = await claudeSkillsWith(run, undefined, () => pluginSpecs(null)).install({ skillsDir: null });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('could not install the Claude Code plugin mtk@moberg-plugins (not found)');
    expect(r.message).toContain(`installed the Claude Code plugin ${PLUGIN_SPEC}`);
  });

  it('an install that succeeds on one installed before changes nothing, so it is updated too (measured: the second install said "installed" again)', async () => {
    const calls: string[][] = [];
    const run: ClaudeRun = (args) => (calls.push(args), { ok: true, stdout: MARKETPLACE_NAME });
    await claudeSkillsWith(run, undefined, () => pluginSpecs(null)).install({ skillsDir: null });
    expect(calls).toContainEqual(['plugin', 'update', 'mtk@moberg-plugins']);
    expect(calls).not.toContainEqual(['plugin', 'update', PLUGIN_SPEC]);
  });
});

describe('installSkills: every agent that takes them, each its own way', () => {
  it('the shipped skills folder is found, with the three skills', () => {
    const dir = skillsDir();
    expect(dir).not.toBeNull();
    expect(fs.existsSync(path.join(dir!, 'dirigent-sessions', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir!, 'dg-review', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir!, 'dirigent-plan', 'SKILL.md'))).toBe(true);
    expect(claudeAgent.skills).toBeDefined();
  });

  it('the dirigent-plan skill is named, teaches the agent commands, and names only real `dirigent plan` subcommands', () => {
    const text = fs.readFileSync(path.join(skillsDir()!, 'dirigent-plan', 'SKILL.md'), 'utf8');
    expect(text).toMatch(/^---\nname: dirigent-plan\n/);
    for (const c of ['submit', 'schema', 'status', 'reply', 'export']) expect(text).toContain(`dirigent plan ${c}`);
    const real = new Set(['submit', 'status', 'reply', 'schema', 'export', 'mode', 'approve', 'request-changes']);
    const planCommand = fs.readFileSync(path.resolve(__dirname, '../../../src/commands/plan.ts'), 'utf8');
    for (const sub of real) expect(planCommand).toMatch(new RegExp(`command: ['\`"]${sub}[ '\`"<\\[]|act: '${sub}'|actCommand\\('${sub}'`));
    const named = [...text.matchAll(/dirigent plan ([a-z][a-z-]*)/g)];
    expect(named.length).toBeGreaterThan(4);
    for (const m of named) expect(real.has(m[1]!)).toBe(true);
  });

  it('hands each the folder; an agent without skills is skipped; one that throws is reported, the rest still run', async () => {
    const got: Array<string | null> = [];
    const agent = (name: string, skills?: AgentAdapter['skills']): AgentAdapter => ({
      ...agentById(name),
      name,
      ...(skills ? { skills } : {}),
    });
    const out = await installSkills(
      [
        agent('Echo', { install: async ({ skillsDir }) => (got.push(skillsDir), { ok: true, message: 'copied' }) }),
        agent('Plain'),
        agent('Broken', {
          install: async () => {
            throw new Error('disk full');
          },
        }),
        agent('Late', { install: async () => ({ ok: true, message: 'linked' }) }),
      ],
      '/pkg/plugins/dirigent/skills',
    );
    expect(got).toEqual(['/pkg/plugins/dirigent/skills']);
    expect(out).toEqual([
      { agent: 'Echo', ok: true, message: 'copied' },
      { agent: 'Broken', ok: false, message: 'disk full' },
      { agent: 'Late', ok: true, message: 'linked' },
    ]);
    // No folder next to work: each agent judges (Claude's come from its marketplace and don't need it).
    const seen: Array<string | null> = [];
    expect(
      await installSkills(
        [agent('Echo', { install: async ({ skillsDir }) => (seen.push(skillsDir), { ok: true, message: 'from its marketplace' }) })],
        null,
      ),
    ).toEqual([{ agent: 'Echo', ok: true, message: 'from its marketplace' }]);
    expect(seen).toEqual([null]);
  });
});

describe('the skills speak to any agent', () => {
  it('no skill tells the agent it is Claude', () => {
    const dir = skillsDir()!;
    for (const name of ['dirigent-sessions', 'dg-review']) {
      const text = fs.readFileSync(path.join(dir, name, 'SKILL.md'), 'utf8').replace('(Claude Code, or another agent)', '');
      expect(text, name).not.toMatch(/Claude/);
    }
  });
});
