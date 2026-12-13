import { describe, expect, it } from 'vitest';
import type { WorkConfig } from '../../../src/core/platform/config.js';
import {
  DEFAULT_DATA_MODEL_PATTERNS,
  effectiveMode,
  globToRegExp,
  matchesAny,
  modeLabel,
  planModeFor,
  planModeFrom,
  planSettingsFor,
} from '../../../src/core/plan/plan-mode.js';
import { PLAN_MODES, settingAt } from '../../../src/core/settings/settings-schema.js';

describe('the glob matcher', () => {
  it('`**/` matches no folder as well as any number of them', () => {
    const re = globToRegExp('**/Migrations/**');
    expect(re.test('Migrations/0001_init.cs')).toBe(true);
    expect(re.test('src/Data/Migrations/0001_init.cs')).toBe(true);
    expect(re.test('a/b/c/Migrations/x/y.cs')).toBe(true);
    expect(re.test('src/MigrationsHelper.cs')).toBe(false);
    expect(re.test('src/NotMigrations/x.cs')).toBe(false);
  });

  it('`*` stays within a name, `**` crosses folders, `?` is one character', () => {
    expect(matchesAny('db/x.sql', ['db/*.sql'])).toBe(true);
    expect(matchesAny('db/sub/x.sql', ['db/*.sql'])).toBe(false);
    expect(matchesAny('db/sub/x.sql', ['db/**'])).toBe(true);
    expect(matchesAny('db/sub/x.sql', ['db/**.sql'])).toBe(true);
    expect(matchesAny('v1.sql', ['v?.sql'])).toBe(true);
    expect(matchesAny('v10.sql', ['v?.sql'])).toBe(false);
    expect(matchesAny('v/.sql', ['v?.sql'])).toBe(false);
  });

  it('everything else is itself: regex characters are literal', () => {
    expect(matchesAny('a+b(1).sql', ['a+b(1).sql'])).toBe(true);
    expect(matchesAny('aab1Xsql', ['a+b(1).sql'])).toBe(false);
    expect(matchesAny('x.sql', ['x.sql'])).toBe(true);
    expect(matchesAny('xysql', ['x.sql'])).toBe(false);
    expect(matchesAny('[ab]$^.cs', ['[ab]$^.cs'])).toBe(true);
    expect(matchesAny('a.cs', ['[ab]$^.cs'])).toBe(false);
  });

  it('Windows separators, case and a leading ./ or / are all the same path', () => {
    expect(matchesAny('src\\Data\\Migrations\\0001.cs', ['**/Migrations/**'])).toBe(true);
    expect(matchesAny('SRC/DATA/MIGRATIONS/0001.CS', ['**/migrations/**'])).toBe(true);
    expect(matchesAny('prisma/Schema.Prisma', ['**/schema.prisma'])).toBe(true);
    expect(matchesAny('prisma/schema.prisma', ['./prisma/schema.prisma'])).toBe(true);
    expect(matchesAny('prisma/schema.prisma', ['/prisma/schema.prisma'])).toBe(true);
    expect(matchesAny('./prisma/schema.prisma', ['prisma\\schema.prisma'])).toBe(true);
  });

  it('as in .gitignore, a pattern with no slash matches at any depth; one with a slash from the folder', () => {
    expect(matchesAny('db/a.sql', ['*.sql'])).toBe(true);
    expect(matchesAny('a.sql', ['*.sql'])).toBe(true);
    expect(matchesAny('src/Data/AppDbContext.cs', ['*DbContext.cs'])).toBe(true);
    expect(matchesAny('src\\Data\\schema.graphql', ['schema.graphql'])).toBe(true);
    expect(matchesAny('src/myschema.graphql', ['schema.graphql'])).toBe(false);
    expect(matchesAny('x/db/a.sql', ['db/*.sql'])).toBe(false);
    expect(matchesAny('x/schema.graphql', ['/schema.graphql'])).toBe(false);
    expect(matchesAny('x/schema.graphql', ['./schema.graphql'])).toBe(false);
    expect(matchesAny('x/schema.graphql', ['.\\schema.graphql'])).toBe(false);
  });

  it('a newline in a path is a character like any other: `**`, `*` and `?` match across it', () => {
    expect(matchesAny('src/Migra\ntions/Migrations/0001.cs', ['**/Migrations/**'])).toBe(true);
    expect(matchesAny('Migrations/a\nb/0001.cs', ['**/Migrations/**'])).toBe(true);
    expect(matchesAny('db/a\nb.sql', ['*.sql'])).toBe(true);
    expect(matchesAny('db/a\nb.sql', ['db/a?b.sql'])).toBe(true);
    expect(globToRegExp('**/x').flags).toContain('s');
  });

  it('a pattern is matched whole, and an empty one matches nothing', () => {
    expect(matchesAny('src/x.sql.bak', ['**/*.sql'])).toBe(false);
    expect(matchesAny('x.sql', ['', '   '])).toBe(false);
    expect(matchesAny('', [''])).toBe(false);
    expect(matchesAny('x.sql', [])).toBe(false);
  });
});

describe('the built-in data-model patterns', () => {
  const cases: Array<[pattern: string, yes: string, no: string]> = [
    ['**/Migrations/**', 'src/Api/Migrations/20261208_Add.cs', 'src/Api/Migration.cs'],
    ['**/migrations/**', 'app/db/migrations/001_init.py', 'app/db/migrate.py'],
    ['**/*.sql', 'db/views/v_orders.sql', 'db/views/v_orders.sqlite'],
    ['**/schema.prisma', 'prisma/schema.prisma', 'prisma/seed.ts'],
    ['**/drizzle/**', 'drizzle/0000_init.sql', 'src/db/drizzle.config.ts'],
    ['**/*DbContext*.cs', 'src/Data/AppDbContext.cs', 'src/Data/AppContext.cs'],
    ['**/Entities/**', 'src/Domain/Entities/Order.cs', 'src/Domain/Entity.cs'],
    ['**/*.edmx', 'Model/Shop.edmx', 'Model/Shop.edmx.diagram'],
    ['**/alembic/versions/**', 'alembic/versions/abc_add.py', 'alembic/env.py'],
  ];

  it('are the nine the spec names', () => {
    expect([...DEFAULT_DATA_MODEL_PATTERNS]).toEqual(cases.map((c) => c[0]));
  });

  it.each(cases)('%s matches %s and not %s', (pattern, yes, no) => {
    expect(matchesAny(yes, [pattern])).toBe(true);
    expect(matchesAny(no, [pattern])).toBe(false);
    expect(matchesAny(yes, DEFAULT_DATA_MODEL_PATTERNS)).toBe(true);
  });

  it('ordinary code matches none of them', () => {
    for (const p of ['src/api/orders.ts', 'README.md', 'src/Services/OrderService.cs', 'tests/orders.test.ts'])
      expect(matchesAny(p, DEFAULT_DATA_MODEL_PATTERNS)).toBe(false);
  });
});

describe('the effective mode', () => {
  it("the session's own choice wins over everything", () => {
    expect(effectiveMode({ own: 'off', repoModes: ['always'], global: 'always' })).toEqual({ mode: 'off', source: 'session' });
    expect(effectiveMode({ own: 'data-model', repoModes: [], global: undefined })).toEqual({ mode: 'data-model', source: 'session' });
  });

  it("else the strictest of the repos' modes (a group's), all of them set", () => {
    expect(effectiveMode({ own: null, repoModes: ['off', 'data-model'], global: 'always' })).toEqual({
      mode: 'data-model',
      source: 'repo',
    });
    expect(effectiveMode({ own: null, repoModes: ['data-model', 'always', 'off'], global: undefined })).toEqual({
      mode: 'always',
      source: 'repo',
    });
    expect(effectiveMode({ own: null, repoModes: ['off'], global: 'always' })).toEqual({ mode: 'off', source: 'repo' });
  });

  it("a repo that sets none has the global mode, and counts among the repos' (one repo off doesn't turn the others off)", () => {
    expect(effectiveMode({ own: undefined, repoModes: ['off', undefined], global: 'always' })).toEqual({
      mode: 'always',
      source: 'global',
    });
    expect(effectiveMode({ own: null, repoModes: ['always', undefined], global: 'data-model' })).toEqual({
      mode: 'always',
      source: 'repo',
    });
    // A tie: a repo's own setting names the source.
    expect(effectiveMode({ own: null, repoModes: [undefined, 'data-model'], global: 'data-model' })).toEqual({
      mode: 'data-model',
      source: 'repo',
    });
    // With no global mode, a repo that sets none adds nothing.
    expect(effectiveMode({ own: null, repoModes: ['off', undefined], global: undefined })).toEqual({ mode: 'off', source: 'repo' });
  });

  it('else (no repo sets one) the global one, else off', () => {
    expect(effectiveMode({ own: null, repoModes: [undefined, undefined], global: 'data-model' })).toEqual({
      mode: 'data-model',
      source: 'global',
    });
    expect(effectiveMode({ own: null, repoModes: [], global: 'always' })).toEqual({ mode: 'always', source: 'global' });
    expect(effectiveMode({ own: null, repoModes: [], global: undefined })).toEqual({ mode: 'off', source: 'default' });
    expect(effectiveMode({ own: null, repoModes: [undefined], global: undefined })).toEqual({ mode: 'off', source: 'default' });
  });

  it('a value that is no mode counts as not set', () => {
    const bad = 'sometimes' as unknown as 'off';
    expect(effectiveMode({ own: bad, repoModes: [bad], global: bad })).toEqual({ mode: 'off', source: 'default' });
  });
});

describe("the config's plan settings for a session's repos", () => {
  const config = {
    plan: {
      mode: 'data-model',
      modes: { api: 'always', web: 'off' },
      paths: { api: ['db/**', '**/*.sql'], web: ['schema/*.graphql'], other: ['never/**'] },
    },
  } as unknown as WorkConfig;

  it("each repo's mode in order (unset: undefined), the global one, the built-in patterns and the listed repos' own, each once", () => {
    const s = planSettingsFor(config, ['api', 'web', 'lib']);
    expect(s.repoModes).toEqual(['always', 'off', undefined]);
    expect(s.global).toBe('data-model');
    expect(s.patterns).toEqual([...DEFAULT_DATA_MODEL_PATTERNS, 'db/**', 'schema/*.graphql']);
    expect(s.patterns).not.toContain('never/**');
  });

  it('no config, or no plan in it: nothing set, the built-in patterns', () => {
    for (const c of [null, undefined, {} as WorkConfig])
      expect(planSettingsFor(c, ['api'])).toEqual({
        repoModes: [undefined],
        global: undefined,
        patterns: [...DEFAULT_DATA_MODEL_PATTERNS],
      });
  });

  it("an alias that is a name Object's prototype has reads as unset", () => {
    expect(planSettingsFor(config, ['constructor', 'toString'])).toEqual({
      repoModes: [undefined, undefined],
      global: 'data-model',
      patterns: [...DEFAULT_DATA_MODEL_PATTERNS],
    });
  });
});

describe('the modes in words', () => {
  it("are the settings' own words", () => {
    const field = settingAt('plan.mode');
    const options = field?.kind.type === 'choice' ? field.kind.options : [];
    for (const m of PLAN_MODES) expect(modeLabel(m)).toBe(options.find((o) => o.value === m)?.label);
  });
});

describe('planModeFor: the mode every front-end shows', () => {
  const config = { plan: { mode: 'data-model', modes: { web: 'always' }, paths: { api: ['db/**'] } } } as unknown as WorkConfig;

  it("the record's own choice holds, in words, with the data-model patterns of the repos", () => {
    const m = planModeFor({ mode: 'off' }, config, ['api']);
    expect(m).toEqual({ mode: 'off', source: 'session', label: modeLabel('off'), patterns: [...DEFAULT_DATA_MODEL_PATTERNS, 'db/**'] });
  });

  it("no record (or one that cannot be read): the strictest of the repos' modes, each its own or the global one", () => {
    expect(planModeFor(null, config, ['api', 'web'])).toMatchObject({ mode: 'always', source: 'repo', label: modeLabel('always') });
    expect(planModeFor(undefined, config, ['api'])).toMatchObject({ mode: 'data-model', source: 'global' });
    expect(planModeFor({ mode: null }, null, ['api'])).toEqual({
      mode: 'off',
      source: 'default',
      label: modeLabel('off'),
      patterns: [...DEFAULT_DATA_MODEL_PATTERNS],
    });
  });

  it('is effectiveMode over planSettingsFor', () => {
    const settings = planSettingsFor(config, ['api', 'web']);
    const m = effectiveMode({ own: undefined, repoModes: settings.repoModes, global: settings.global });
    expect(planModeFor(null, config, ['api', 'web'])).toEqual({ ...m, label: modeLabel(m.mode), patterns: settings.patterns });
    expect(planModeFrom(undefined, settings)).toEqual(planModeFor(null, config, ['api', 'web']));
  });
});
