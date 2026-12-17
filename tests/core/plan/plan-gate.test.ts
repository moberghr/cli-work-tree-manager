import { describe, expect, it } from 'vitest';
import type { WorkConfig } from '../../../src/core/platform/config.js';
import { DEFAULT_DATA_MODEL_PATTERNS } from '../../../src/core/plan/plan-mode.js';
import { editGate, gateDecision, gateReason, type GateDenial } from '../../../src/core/plan/plan-gate.js';
import { emptyRecord } from '../../../src/core/plan/plan-state.js';
import type { PlanMode, PlanRecord, PlanStatus } from '../../../src/core/plan/plan-types.js';

/** SC2 (the gate over a session's folders) and SC3 (data-model mode holds only data-model paths). */

const WT = '/Users/me/wt/api/feat-x';
const OTHER = '/Users/me/wt/web/feat-x';
const SCRATCH = '/tmp/claude-501/-Users-me-wt-api-feat-x/plan.json';

const decide = (o: Partial<Parameters<typeof gateDecision>[0]> = {}, platform: NodeJS.Platform = 'linux') =>
  gateDecision(
    {
      mode: 'always',
      patterns: DEFAULT_DATA_MODEL_PATTERNS,
      status: 'none',
      filePath: `${WT}/src/orders.ts`,
      sessionFolders: [WT],
      ...o,
    },
    platform,
  );

describe('the gate decision (SC2)', () => {
  it('with mode off: every edit is allowed', () => {
    expect(decide({ mode: 'off' })).toEqual({ allow: true });
    expect(decide({ mode: 'off', filePath: `${WT}/Migrations/1.cs` })).toEqual({ allow: true });
  });

  it('a call that names no file is allowed', () => {
    expect(decide({ filePath: null })).toEqual({ allow: true });
    expect(decide({ filePath: '' })).toEqual({ allow: true });
    expect(decide({ filePath: '   ' })).toEqual({ allow: true });
  });

  it('with the plan approved: allowed', () => {
    expect(decide({ status: 'approved' })).toEqual({ allow: true });
    expect(decide({ status: 'approved', mode: 'data-model', filePath: `${WT}/db/x.sql` })).toEqual({ allow: true });
  });

  it("a file outside the session's folders (the scratch folder the plan is written in) is allowed", () => {
    expect(decide({ filePath: SCRATCH })).toEqual({ allow: true });
    expect(decide({ filePath: '/etc/hosts' })).toEqual({ allow: true });
    expect(decide({ sessionFolders: [] })).toEqual({ allow: true });
  });

  it('a file inside one, with no approved plan, is refused, why from the status', () => {
    const why: Array<[PlanStatus, GateDenial]> = [
      ['none', 'no-plan'],
      ['review', 'in-review'],
      ['changes', 'changes-asked'],
    ];
    for (const [status, w] of why) expect(decide({ status })).toEqual({ allow: false, why: w, dataModel: false });
  });

  it("any of a group session's folders counts; the folder itself and deep files too", () => {
    expect(decide({ sessionFolders: [WT, OTHER], filePath: `${OTHER}/src/app.tsx` })).toMatchObject({ allow: false });
    expect(decide({ filePath: `${WT}/a/b/c/d.ts` })).toMatchObject({ allow: false });
    expect(decide({ filePath: WT })).toMatchObject({ allow: false });
    expect(decide({ sessionFolders: [`${WT}/`], filePath: `${WT}/x.ts` })).toMatchObject({ allow: false });
  });

  it('containment is by whole folder names: /a/b does not hold /a/bc', () => {
    expect(decide({ filePath: `${WT}-other/src/orders.ts` })).toEqual({ allow: true });
    expect(decide({ filePath: `${WT}x/orders.ts` })).toEqual({ allow: true });
  });

  it('the path is resolved first: .. that leaves the folder is outside, .. that stays is inside', () => {
    expect(decide({ filePath: `${WT}/../feat-y/x.ts` })).toEqual({ allow: true });
    expect(decide({ filePath: `${WT}/src/../lib/x.ts` })).toMatchObject({ allow: false });
    expect(decide({ filePath: `${WT}/./src//x.ts` })).toMatchObject({ allow: false });
  });

  it('a relative path is taken from the folder the tool ran in', () => {
    expect(decide({ filePath: 'src/x.ts', cwd: WT })).toMatchObject({ allow: false });
    expect(decide({ filePath: '../../web/feat-x/x.ts', cwd: WT })).toEqual({ allow: true });
  });

  it('case-blind on macOS and Windows, not on Linux', () => {
    const shouted = `${WT.toUpperCase()}/SRC/x.ts`;
    expect(decide({ filePath: shouted }, 'darwin')).toMatchObject({ allow: false });
    expect(decide({ filePath: shouted }, 'linux')).toEqual({ allow: true });
  });

  it('Windows paths: either separator, any case, drive and folder boundary', () => {
    const win = (filePath: string) => decide({ filePath, sessionFolders: ['C:\\Users\\me\\wt\\api\\feat-x'] }, 'win32');
    expect(win('C:\\Users\\me\\wt\\api\\feat-x\\src\\a.ts')).toMatchObject({ allow: false });
    expect(win('c:/users/ME/wt/api/feat-x/src/a.ts')).toMatchObject({ allow: false });
    expect(win('C:\\Users\\me\\wt\\api\\feat-xy\\a.ts')).toEqual({ allow: true });
    expect(win('D:\\Users\\me\\wt\\api\\feat-x\\a.ts')).toEqual({ allow: true });
  });

  it('with `real`, the file and the folders are compared as given and with their links followed, either way round', () => {
    // macOS: the session recorded under /var, the agent writing under /private/var (or the other way round).
    const real = (p: string) => p.replace(/^\/var\//, '/private/var/');
    const recorded = '/var/folders/x/wt/api';
    expect(decide({ sessionFolders: [recorded], filePath: '/private/var/folders/x/wt/api/src/a.ts' })).toEqual({ allow: true });
    expect(decide({ sessionFolders: [recorded], filePath: '/private/var/folders/x/wt/api/src/a.ts', real })).toMatchObject({
      allow: false,
    });
    expect(decide({ sessionFolders: ['/private/var/folders/x/wt/api'], filePath: `${recorded}/src/a.ts`, real })).toMatchObject({
      allow: false,
    });
    // Outside stays outside, in either form.
    expect(decide({ sessionFolders: [recorded], filePath: '/private/var/folders/x/scratch/plan.json', real })).toEqual({ allow: true });
  });

  it('with `real`, data-model patterns are matched relative to the deepest folder holding the file, whatever its form', () => {
    const real = (p: string) => p.replace(/^\/var\//, '/private/var/');
    const root = '/var/x/shop';
    const decision = decide({
      mode: 'data-model',
      patterns: ['db/*.sql'],
      sessionFolders: [root, `${root}/api`],
      filePath: '/private/var/x/shop/api/db/a.sql',
      real,
    });
    expect(decision).toEqual({ allow: false, why: 'no-plan', dataModel: true });
  });

  it('a record that could not be read: refused as unreadable whatever status was passed (none is assumed)', () => {
    expect(decide({ unreadable: true, status: 'approved' })).toEqual({ allow: false, why: 'unreadable', dataModel: false });
    expect(decide({ unreadable: true, mode: 'off' })).toEqual({ allow: true });
    expect(decide({ unreadable: true, filePath: SCRATCH })).toEqual({ allow: true });
  });
});

describe('data-model mode (SC3)', () => {
  const dm = (filePath: string, patterns: readonly string[] = DEFAULT_DATA_MODEL_PATTERNS, folders = [WT]) =>
    decide({ mode: 'data-model', filePath, patterns, sessionFolders: folders });

  it('holds a file that matches a built-in pattern, relative to its session folder', () => {
    for (const rel of ['src/Data/Migrations/20261208_Add.cs', 'db/schema.sql', 'prisma/schema.prisma', 'src/Data/AppDbContext.cs'])
      expect(dm(`${WT}/${rel}`)).toEqual({ allow: false, why: 'no-plan', dataModel: true });
  });

  it('lets every other file of the session through', () => {
    for (const rel of ['src/orders.ts', 'README.md', 'src/Services/OrderService.cs']) expect(dm(`${WT}/${rel}`)).toEqual({ allow: true });
  });

  it("a repo's own patterns, relative to the repo's folder (the deepest one holding the file)", () => {
    const patterns = [...DEFAULT_DATA_MODEL_PATTERNS, 'db/model/*.json'];
    const groupRoot = '/Users/me/wt/shop/feat-x';
    const api = `${groupRoot}/api`;
    expect(dm(`${api}/db/model/order.json`, patterns, [groupRoot, api])).toMatchObject({ allow: false, dataModel: true });
    expect(dm(`${api}/db/model/sub/order.json`, patterns, [groupRoot, api])).toEqual({ allow: true });
    expect(dm(`${api}/db/model/order.json`, DEFAULT_DATA_MODEL_PATTERNS, [groupRoot, api])).toEqual({ allow: true });
  });

  it('a data-model file outside the session is not held either', () => {
    expect(dm('/tmp/scratch/Migrations/1.cs')).toEqual({ allow: true });
  });
});

describe('what the agent is told', () => {
  const MODES: PlanMode[] = ['always', 'data-model'];

  it('no plan: write it outside the folders, the format from `dirigent plan schema`, `dirigent plan submit`, then wait', () => {
    const r = gateReason({ why: 'no-plan', dataModel: false }, 'always');
    expect(r).toContain('`dirigent plan schema`');
    expect(r).toContain('`dirigent plan submit <file>`');
    expect(r).toContain('dirigent-plan skill');
    expect(r).toContain('outside the session');
    expect(r).toContain('end your turn and wait');
    expect(r).toContain('Plan tab');
    expect(r).toContain('Always');
  });

  it('in review: it waits on the user', () => {
    const r = gateReason({ why: 'in-review', dataModel: false }, 'always');
    expect(r).toContain('with the user');
    expect(r).toContain('end your turn and wait');
    expect(r).toContain('`dirigent plan submit <file>`');
    expect(r).toContain('`dirigent plan schema`');
  });

  it('changes asked: read the comments, reply, revise, submit again', () => {
    const r = gateReason({ why: 'changes-asked', dataModel: false }, 'always');
    expect(r).toContain('asked for changes');
    expect(r).toContain('`dirigent plan status`');
    expect(r).toContain('reply in their threads');
    expect(r).toContain('`dirigent plan submit <file>`');
    expect(r).toContain('`dirigent plan schema`');
  });

  it('in data-model mode: only data-model files are held, other files may be edited', () => {
    for (const why of ['no-plan', 'in-review', 'changes-asked'] as const) {
      expect(gateReason({ why, dataModel: true }, 'data-model')).toContain('Only data-model files (migrations, schema, entities) are held');
      expect(gateReason({ why, dataModel: true }, 'data-model')).toContain('When the data model is touched');
      expect(gateReason({ why, dataModel: false }, 'always')).not.toContain('Only data-model files');
    }
  });

  it('unreadable: the record cannot be read by this work, so wait and tell the user — no text of the record in it', () => {
    const r = gateReason({ why: 'unreadable', dataModel: false }, 'always');
    expect(r).toContain('cannot be read by this version of Dirigent');
    expect(r).toContain('tell the user');
    expect(r).toContain('Always');
  });

  it('says nothing else: the same words whatever the session', () => {
    for (const mode of MODES) expect(gateReason({ why: 'no-plan', dataModel: mode === 'data-model' }, mode)).not.toMatch(/undefined|null/);
  });
});

describe('the gate for one tool call (editGate)', () => {
  const record = (o: Partial<PlanRecord>): PlanRecord => ({ ...emptyRecord(), ...o });
  const gate = (o: Partial<Parameters<typeof editGate>[0]>) =>
    editGate({ record: null, config: null, aliases: ['api'], sessionFolders: [WT], filePath: `${WT}/src/orders.ts`, ...o }, 'linux');

  it('no record and no setting: off, allowed', () => {
    expect(gate({})).toEqual({ allow: true });
  });

  it('the global mode holds; refused with the reason', () => {
    const out = gate({ config: { plan: { mode: 'always' } } as unknown as WorkConfig });
    expect(out.allow).toBe(false);
    expect(!out.allow && out.reason).toContain('`dirigent plan submit <file>`');
  });

  it("the repo's mode over the global one, the session's own over both", () => {
    const config = { plan: { mode: 'always', modes: { api: 'off' } } } as unknown as WorkConfig;
    expect(gate({ config })).toEqual({ allow: true });
    expect(gate({ config, record: record({ mode: 'always' }) }).allow).toBe(false);
    expect(gate({ config: { plan: { mode: 'always' } } as unknown as WorkConfig, record: record({ mode: 'off' }) })).toEqual({
      allow: true,
    });
  });

  it("the status is the record's: approved opens it, a plan in review says so", () => {
    const config = { plan: { mode: 'always' } } as unknown as WorkConfig;
    expect(gate({ config, record: record({ status: 'approved' }) })).toEqual({ allow: true });
    const out = gate({ config, record: record({ status: 'review' }) });
    expect(!out.allow && out.reason).toContain('with the user');
  });

  it("data-model mode uses the repo's own patterns too", () => {
    const config = { plan: { modes: { api: 'data-model' }, paths: { api: ['graph/*.graphql'] } } } as unknown as WorkConfig;
    expect(gate({ config })).toEqual({ allow: true });
    expect(gate({ config, filePath: `${WT}/graph/schema.graphql` }).allow).toBe(false);
    expect(gate({ config, filePath: `${WT}/db/Migrations/1.cs` }).allow).toBe(false);
    const out = gate({ config, filePath: `${WT}/db/Migrations/1.cs` });
    expect(!out.allow && out.reason).toContain('Only data-model files');
  });

  it("an unreadable record: the repo's or global mode holds (its own mode can't be seen), refused saying why", () => {
    expect(gate({ record: 'unreadable' })).toEqual({ allow: true }); // no mode set anywhere: off
    const out = gate({ record: 'unreadable', config: { plan: { modes: { api: 'always' } } } as unknown as WorkConfig });
    expect(!out.allow && out.reason).toContain('cannot be read by this version of Dirigent');
  });

  it("a group session: the strictest of its repos' modes", () => {
    const config = { plan: { modes: { api: 'data-model', web: 'always' } } } as unknown as WorkConfig;
    expect(gate({ config, aliases: ['api', 'web'] }).allow).toBe(false);
    expect(gate({ config, aliases: ['api'] })).toEqual({ allow: true });
  });
});
