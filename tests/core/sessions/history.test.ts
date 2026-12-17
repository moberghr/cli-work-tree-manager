import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  loadHistory,
  saveHistory,
  upsertSession,
  removeSession,
  findSession,
  getSessionsForTarget,
  getRecentSessions,
  pruneStaleEntries,
  upsertSessionWithPort,
  mergeHydratedSessions,
  appendSessionRepo,
  setOwnRepos,
  touchSession,
  type WorktreeSession,
} from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-history-test-'));
  vi.spyOn(os, 'homedir').mockReturnValue(tmpDir);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('loadHistory', () => {
  it('returns empty array when no history file exists', () => {
    expect(loadHistory()).toEqual([]);
  });

  it('loads valid history', () => {
    const historyDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(historyDir, { recursive: true });

    const sessions: WorktreeSession[] = [
      {
        target: 'api',
        isGroup: false,
        branch: 'feature/test',
        paths: ['/tmp/wt/api/feature-test'],
        createdAt: '2025-01-01T00:00:00.000Z',
        lastAccessedAt: '2025-01-01T00:00:00.000Z',
      },
    ];
    fs.writeFileSync(path.join(historyDir, 'history.json'), JSON.stringify(sessions));

    expect(loadHistory()).toEqual(sessions);
  });

  it('a session from before issues had a name of their own: its jiraKey is read as its issue’s key, Jira’s (no migration)', () => {
    const historyDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(historyDir, { recursive: true });
    const old = {
      target: 'api',
      isGroup: false,
      branch: 'feat/PAY-12',
      paths: ['/tmp/wt/api/feat-PAY-12'],
      createdAt: '2025-01-01T00:00:00.000Z',
      lastAccessedAt: '2025-01-01T00:00:00.000Z',
      jiraKey: 'PAY-12',
    };
    fs.writeFileSync(path.join(historyDir, 'history.json'), JSON.stringify([old, { ...old, branch: 'feat/none', jiraKey: undefined }]));
    const [withKey, without] = loadHistory();
    expect(withKey).toMatchObject({ issueKey: 'PAY-12', issueSource: 'jira' });
    expect(withKey).not.toHaveProperty('jiraKey');
    expect(without).not.toHaveProperty('issueKey');
    expect(without).not.toHaveProperty('issueSource');
  });

  it('a session records its issue’s key, and its system when the text says it (work’s own key); a bare key is the default system’s', async () => {
    await upsertSession('api', false, 'feat/a', ['/tmp/a'], 'PAY-12');
    expect(findSession(loadHistory(), 'api', 'feat/a')).toMatchObject({ issueKey: 'PAY-12' });
    expect(findSession(loadHistory(), 'api', 'feat/a')).not.toHaveProperty('issueSource');
    await upsertSession('api', false, 'feat/b', ['/tmp/b'], 'github:acme/web#12');
    expect(findSession(loadHistory(), 'api', 'feat/b')).toMatchObject({ issueKey: 'acme/web#12', issueSource: 'github' });
    // Coming back with another key and no system: the old system no longer describes it.
    await upsertSession('api', false, 'feat/b', ['/tmp/b'], 'PAY-13');
    const again = findSession(loadHistory(), 'api', 'feat/b')!;
    expect(again.issueKey).toBe('PAY-13');
    expect(again).not.toHaveProperty('issueSource');
    // Coming back with none keeps what it had.
    await upsertSession('api', false, 'feat/a', ['/tmp/a']);
    expect(findSession(loadHistory(), 'api', 'feat/a')?.issueKey).toBe('PAY-12');
  });

  it('returns empty array for invalid JSON', () => {
    const historyDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(historyDir, { recursive: true });
    fs.writeFileSync(path.join(historyDir, 'history.json'), '{bad}');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(loadHistory()).toEqual([]);
  });

  it('a corrupt history.json imports as empty and is kept, not overwritten', () => {
    const historyDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(historyDir, { recursive: true });
    fs.writeFileSync(path.join(historyDir, 'history.json'), '{bad}');

    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(loadHistory()).toEqual([]);

    expect(fs.existsSync(path.join(historyDir, 'history.json'))).toBe(false);
    expect(fs.readFileSync(path.join(historyDir, 'history.json.migrated'), 'utf-8')).toBe('{bad}');
  });

  it('returns empty array for non-array JSON', () => {
    const historyDir = path.join(tmpDir, '.dirigent');
    fs.mkdirSync(historyDir, { recursive: true });
    fs.writeFileSync(path.join(historyDir, 'history.json'), JSON.stringify({ not: 'an array' }));

    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(loadHistory()).toEqual([]);
  });
});

describe('saveHistory', () => {
  it('round-trips sessions, first entry winning for a duplicate target:branch', () => {
    const one: WorktreeSession = {
      target: 'api',
      isGroup: false,
      branch: 'main',
      paths: ['/tmp/wt'],
      createdAt: '2025-01-01T00:00:00.000Z',
      lastAccessedAt: '2025-01-01T00:00:00.000Z',
    };
    saveHistory([one, { ...one, paths: ['/tmp/other'] }, { ...one, branch: 'dev' }]);
    expect(loadHistory()).toEqual([one, { ...one, branch: 'dev' }]);
    expect(fs.existsSync(path.join(tmpDir, '.dirigent', 'state.db'))).toBe(true);
  });
});

describe('findSession', () => {
  it('finds a matching session', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'api',
        isGroup: false,
        branch: 'feat',
        paths: [],
        createdAt: '',
        lastAccessedAt: '',
      },
      {
        target: 'web',
        isGroup: false,
        branch: 'feat',
        paths: [],
        createdAt: '',
        lastAccessedAt: '',
      },
    ];

    expect(findSession(sessions, 'web', 'feat')?.target).toBe('web');
  });

  it('returns undefined when not found', () => {
    expect(findSession([], 'api', 'feat')).toBeUndefined();
  });
});

describe('the agent a session runs', () => {
  it('is recorded when it is created (the default then), and kept when the default changes', async () => {
    await upsertSession('api', false, 'feat/a', ['/tmp/a']);
    expect(findSession(loadHistory(), 'api', 'feat/a')?.agent).toBe('claude');
    fs.mkdirSync(path.join(tmpDir, '.dirigent'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, '.dirigent', 'config.json'),
      JSON.stringify({ worktreesRoot: '/w', repos: {}, groups: {}, copyFiles: [], aiCommand: 'opencode' }),
    );
    await upsertSession('api', false, 'feat/a', ['/tmp/a']); // coming back to it
    expect(findSession(loadHistory(), 'api', 'feat/a')?.agent).toBe('claude');
    // A tool work has no adapter for isn't recorded: the session follows aiCommand.
    await upsertSessionWithPort('api', false, 'feat/b', ['/tmp/b'], {});
    expect(findSession(loadHistory(), 'api', 'feat/b')).not.toHaveProperty('agent');
  });
});

describe('upsertSession', () => {
  it('creates a new session', async () => {
    await upsertSession('api', false, 'feature/test', ['/tmp/wt']);

    const sessions = loadHistory();
    expect(sessions.length).toBe(1);
    expect(sessions[0].target).toBe('api');
    expect(sessions[0].branch).toBe('feature/test');
    expect(sessions[0].paths).toEqual(['/tmp/wt']);
    expect(sessions[0].createdAt).toBeTruthy();
  });

  it('updates lastAccessedAt on re-entry', async () => {
    await upsertSession('api', false, 'feat', ['/tmp/wt']);

    // Small delay to ensure different timestamp
    vi.spyOn(Date.prototype, 'toISOString').mockReturnValueOnce('2099-01-01T00:00:00.000Z');
    await upsertSession('api', false, 'feat', ['/tmp/wt2']);

    const sessions = loadHistory();
    expect(sessions.length).toBe(1);
    expect(sessions[0].lastAccessedAt).toBe('2099-01-01T00:00:00.000Z');
    expect(sessions[0].paths).toEqual(['/tmp/wt2']);
  });

  it('persists an allocated port and updates it on re-entry', async () => {
    await upsertSession('api', false, 'feat', ['/tmp/wt'], undefined, undefined, 3005);

    let sessions = loadHistory();
    expect(sessions.length).toBe(1);
    expect(sessions[0].port).toBe(3005);

    // Re-entry without a port keeps the existing one.
    await upsertSession('api', false, 'feat', ['/tmp/wt2']);
    sessions = loadHistory();
    expect(sessions[0].port).toBe(3005);

    // Re-entry with a new port updates it.
    await upsertSession('api', false, 'feat', ['/tmp/wt2'], undefined, undefined, 3010);
    sessions = loadHistory();
    expect(sessions[0].port).toBe(3010);
  });

  it('keeps separate entries for different branches', async () => {
    await upsertSession('api', false, 'feat-a', ['/a']);
    await upsertSession('api', false, 'feat-b', ['/b']);

    expect(loadHistory().length).toBe(2);
  });

  it('serializes concurrent upserts without losing entries', async () => {
    // This is the regression test for the bug that wiped 60+ sessions:
    // two parallel upsertSession calls must not clobber each other's writes.
    await Promise.all([
      upsertSession('api', false, 'feat-a', ['/a']),
      upsertSession('api', false, 'feat-b', ['/b']),
      upsertSession('api', false, 'feat-c', ['/c']),
    ]);

    const sessions = loadHistory();
    expect(sessions.length).toBe(3);
    const branches = sessions.map((s) => s.branch).sort();
    expect(branches).toEqual(['feat-a', 'feat-b', 'feat-c']);
  });
});

describe('removeSession', () => {
  it('removes a matching session', async () => {
    await upsertSession('api', false, 'feat', ['/tmp']);
    await upsertSession('web', false, 'feat', ['/tmp2']);

    await removeSession('api', 'feat');

    const sessions = loadHistory();
    expect(sessions.length).toBe(1);
    expect(sessions[0].target).toBe('web');
  });

  it('does nothing when no match', async () => {
    await upsertSession('api', false, 'feat', ['/tmp']);
    await removeSession('web', 'feat');

    expect(loadHistory().length).toBe(1);
  });
});

describe('getSessionsForTarget', () => {
  it('filters by target', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'api',
        isGroup: false,
        branch: 'a',
        paths: [],
        createdAt: '',
        lastAccessedAt: '',
      },
      {
        target: 'web',
        isGroup: false,
        branch: 'b',
        paths: [],
        createdAt: '',
        lastAccessedAt: '',
      },
      {
        target: 'api',
        isGroup: false,
        branch: 'c',
        paths: [],
        createdAt: '',
        lastAccessedAt: '',
      },
    ];

    const result = getSessionsForTarget(sessions, 'api');
    expect(result.length).toBe(2);
    expect(result.every((s) => s.target === 'api')).toBe(true);
  });
});

describe('getRecentSessions', () => {
  it('returns most recent sessions sorted by lastAccessedAt', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'a',
        isGroup: false,
        branch: 'x',
        paths: [],
        createdAt: '',
        lastAccessedAt: '2025-01-01T00:00:00.000Z',
      },
      {
        target: 'b',
        isGroup: false,
        branch: 'y',
        paths: [],
        createdAt: '',
        lastAccessedAt: '2025-03-01T00:00:00.000Z',
      },
      {
        target: 'c',
        isGroup: false,
        branch: 'z',
        paths: [],
        createdAt: '',
        lastAccessedAt: '2025-02-01T00:00:00.000Z',
      },
    ];

    const result = getRecentSessions(sessions, 2);
    expect(result.length).toBe(2);
    expect(result[0].target).toBe('b');
    expect(result[1].target).toBe('c');
  });

  it('returns all when count exceeds sessions', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'a',
        isGroup: false,
        branch: 'x',
        paths: [],
        createdAt: '',
        lastAccessedAt: '2025-01-01T00:00:00.000Z',
      },
    ];

    expect(getRecentSessions(sessions, 10).length).toBe(1);
  });
});

describe('pruneStaleEntries', () => {
  it('removes entries with non-existent paths', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'api',
        isGroup: false,
        branch: 'feat',
        paths: ['/nonexistent/path'],
        createdAt: '',
        lastAccessedAt: '',
      },
      {
        target: 'web',
        isGroup: false,
        branch: 'feat',
        paths: [tmpDir],
        createdAt: '',
        lastAccessedAt: '',
      },
    ];

    const { kept, pruned } = pruneStaleEntries(sessions);
    expect(pruned).toBe(1);
    expect(kept.length).toBe(1);
    expect(kept[0].target).toBe('web');
  });

  it('keeps entries where at least one path exists', () => {
    const sessions: WorktreeSession[] = [
      {
        target: 'api',
        isGroup: true,
        branch: 'feat',
        paths: ['/nonexistent', tmpDir],
        createdAt: '',
        lastAccessedAt: '',
      },
    ];

    const { kept, pruned } = pruneStaleEntries(sessions);
    expect(pruned).toBe(0);
    expect(kept.length).toBe(1);
  });

  it('returns zero pruned when all valid', () => {
    const { kept, pruned } = pruneStaleEntries([]);
    expect(pruned).toBe(0);
    expect(kept).toEqual([]);
  });
});

describe('upsertSessionWithPort (atomic allocate + persist)', () => {
  // Use an uncommon range so the host liveness probe is very unlikely to hit a
  // genuinely-bound port and skew the assertions; tmpDir exists so allocated
  // ports count as held by active sessions on subsequent (locked) allocations.
  const portRange = { start: 51000, end: 51099 };

  it('persists the session together with an allocated port', async () => {
    const { port } = await upsertSessionWithPort('api', false, 'feat', [tmpDir], { portRange });
    expect(port).toBeGreaterThanOrEqual(51000);
    expect(port).toBeLessThanOrEqual(51099);

    const saved = findSession(loadHistory(), 'api', 'feat');
    expect(saved?.port).toBe(port);
  });

  it('keeps an already-allocated port stable on re-run', async () => {
    const first = await upsertSessionWithPort('api', false, 'feat', [tmpDir], { portRange });
    const second = await upsertSessionWithPort('api', false, 'feat', [tmpDir, tmpDir], { portRange });
    expect(second.port).toBe(first.port);
    expect(loadHistory()).toHaveLength(1);
  });

  it('gives concurrent allocations distinct ports (no TOCTOU collision)', async () => {
    // Fire many allocations for distinct worktrees at once. Because allocate +
    // persist happen inside one history lock, each call sees the prior writes
    // and must pick a different port. An unlocked allocate-then-write would let
    // them all read the same empty snapshot and collide.
    const count = 8;
    const results = await Promise.all(
      Array.from({ length: count }, (_, i) => upsertSessionWithPort('api', false, `feat-${i}`, [tmpDir], { portRange })),
    );

    const ports = results.map((r) => r.port);
    expect(ports.every((p) => p !== undefined)).toBe(true);
    expect(new Set(ports).size).toBe(count);

    // History reflects every session with its unique port.
    const history = loadHistory();
    expect(history).toHaveLength(count);
    expect(new Set(history.map((s) => s.port)).size).toBe(count);
  });

  it('persists the session even when the range is exhausted (port undefined)', async () => {
    const tiny = { start: 51200, end: 51200 };
    const a = await upsertSessionWithPort('api', false, 'one', [tmpDir], { portRange: tiny });
    expect(a.port).toBe(51200);
    // Range has a single port, already held by an active session => allocation
    // fails, but the session must still be recorded.
    const b = await upsertSessionWithPort('api', false, 'two', [tmpDir], { portRange: tiny });
    expect(b.port).toBeUndefined();
    expect(findSession(loadHistory(), 'api', 'two')).toBeDefined();
  });
});

describe('forgetOtherBaseCheckoutEntries', () => {
  it('keeps one entry per base checkout: the one just recorded', async () => {
    const { forgetOtherBaseCheckoutEntries, upsertSession, loadHistory } = await import('../../../src/core/sessions/history.js');
    const repo = path.join(os.tmpdir(), 'dedupe-repo');
    await upsertSession('api', false, 'feat/old', [repo]);
    await upsertSession('api', false, 'feat/older', [repo]);
    await upsertSession('api', false, 'feat/worktree', [path.join(os.tmpdir(), 'wt', 'feat-worktree')]);
    await upsertSession('web', false, 'feat/old', [repo]); // another target: not ours
    await upsertSession('api', false, 'main', [repo]);
    expect((await forgetOtherBaseCheckoutEntries('api', 'main', repo)).sort()).toEqual(['feat/old', 'feat/older']);
    expect(
      loadHistory()
        .map((s) => `${s.target}:${s.branch}`)
        .sort(),
    ).toEqual(['api:feat/worktree', 'api:main', 'web:feat/old']);
  });
});

describe("a session's own repos (repos)", () => {
  const paths = ['/w/shop/feat/api', '/w/shop/feat/web', '/w/shop/feat/docs'];

  it('an upsert given repos records them; one without keeps what the row has', async () => {
    await upsertSessionWithPort('shop', true, 'feat', paths, {}, undefined, undefined, undefined, { repos: ['api', 'web', 'docs'] });
    expect(findSession(loadHistory(), 'shop', 'feat')?.repos).toEqual(['api', 'web', 'docs']);
    await upsertSession('shop', true, 'feat', paths); // `dirigent resume`, `dirigent recent`: the same paths, no repos
    expect(findSession(loadHistory(), 'shop', 'feat')?.repos).toEqual(['api', 'web', 'docs']);
    await upsertSessionWithPort('shop', true, 'feat', paths, {});
    expect(findSession(loadHistory(), 'shop', 'feat')?.repos).toEqual(['api', 'web', 'docs']);
    // A writer that knew only two of them (a copy read before docs was added) doesn't drop the third.
    await upsertSession('shop', true, 'feat', paths.slice(0, 2), undefined, undefined, undefined, ['api', 'web']);
    expect(findSession(loadHistory(), 'shop', 'feat')).toMatchObject({ paths, repos: ['api', 'web', 'docs'] });
  });

  it('a row from before stays without repos when upserted without them', async () => {
    await upsertSession('api', false, 'feat', ['/tmp/wt']);
    expect(findSession(loadHistory(), 'api', 'feat')).not.toHaveProperty('repos');
  });

  it("hydrating keeps a recorded session's order and repos, and adds a folder found on disk at the end", async () => {
    saveHistory([
      { target: 'shop', isGroup: true, branch: 'feat', paths, repos: ['api', 'web', 'docs'], createdAt: 'c', lastAccessedAt: 'l' },
    ]);
    // The disk scan finds only two of them (docs' folder name sorts first), and one more.
    const found = {
      target: 'shop',
      isGroup: true,
      branch: 'feat',
      paths: ['/w/shop/feat/admin', '/w/shop/feat/api'],
      repos: ['admin', 'api'],
      createdAt: 'x',
      lastAccessedAt: 'x',
    };
    expect(await mergeHydratedSessions([found])).toEqual({ added: 0, updated: 1 });
    expect(findSession(loadHistory(), 'shop', 'feat')).toMatchObject({
      paths: [...paths, '/w/shop/feat/admin'],
      repos: ['api', 'web', 'docs', 'admin'],
      createdAt: 'c',
    });
    // Nothing new: nothing changes.
    expect(await mergeHydratedSessions([{ ...found, paths: [paths[1]], repos: ['web'] }])).toEqual({ added: 0, updated: 0 });
  });

  it('hydrating a row from before replaces its paths as it always did', async () => {
    saveHistory([{ target: 'shop', isGroup: true, branch: 'feat', paths, createdAt: 'c', lastAccessedAt: 'l' }]);
    const found = { target: 'shop', isGroup: true, branch: 'feat', paths: ['/w/shop/feat/api'], createdAt: 'x', lastAccessedAt: 'x' };
    expect(await mergeHydratedSessions([found])).toEqual({ added: 0, updated: 1 });
    expect(findSession(loadHistory(), 'shop', 'feat')?.paths).toEqual(['/w/shop/feat/api']);
    expect(findSession(loadHistory(), 'shop', 'feat')).not.toHaveProperty('repos');
  });
});

describe('appendSessionRepo (a repo added to a session)', () => {
  const config = {
    worktreesRoot: '/w',
    repos: { api: '/r/api', web: '/r/web', docs: '/r/docs' },
    groups: { shop: ['api', 'web'] },
    copyFiles: [],
  };
  const id = sessionIdFor({ target: 'shop', branch: 'feat' });

  it('appends the path, the alias and its base; a second add of the same alias changes nothing', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api', '/w/shop/feat/web'], undefined, undefined, undefined, ['api', 'web']);
    const r = appendSessionRepo(id, 'docs', '/w/shop/feat/docs', 'main', config);
    // `before`: the paths it had, read in the same transaction (the scope its turns move from).
    expect(r?.before).toEqual(['/w/shop/feat/api', '/w/shop/feat/web']);
    expect(r?.session.paths).toEqual(['/w/shop/feat/api', '/w/shop/feat/web', '/w/shop/feat/docs']);
    expect(r?.session.repos).toEqual(['api', 'web', 'docs']);
    expect(r?.session.baseBranches).toEqual({ '/w/shop/feat/docs': 'main' });
    appendSessionRepo(id, 'docs', '/w/shop/feat/docs-again', 'dev', config);
    expect(findSession(loadHistory(), 'shop', 'feat')?.paths).toHaveLength(3);
  });

  it('one base for the group stands only while every repo has it: a repo on its own branch makes it per repo', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api', '/w/shop/feat/web'], undefined, 'main', undefined, ['api', 'web']);
    appendSessionRepo(id, 'docs', '/w/shop/feat/docs', undefined, config);
    const s = findSession(loadHistory(), 'shop', 'feat');
    expect(s?.baseBranch).toBeUndefined();
    // The ones that had it keep it, each; the added one has none (no base known: detected).
    expect(s?.baseBranches).toEqual({ '/w/shop/feat/api': 'main', '/w/shop/feat/web': 'main' });
  });

  it('an added repo made from the same base keeps the one base', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api'], undefined, 'main', undefined, ['api']);
    appendSessionRepo(id, 'docs', '/w/shop/feat/docs', 'main', config);
    expect(findSession(loadHistory(), 'shop', 'feat')).toMatchObject({ baseBranch: 'main', baseBranches: { '/w/shop/feat/docs': 'main' } });
  });

  it('an added repo made from another base: each repo its own', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api'], undefined, 'main', undefined, ['api']);
    appendSessionRepo(id, 'docs', '/w/shop/feat/docs', 'dev', config);
    const s = findSession(loadHistory(), 'shop', 'feat');
    expect(s?.baseBranch).toBeUndefined();
    expect(s?.baseBranches).toEqual({ '/w/shop/feat/api': 'main', '/w/shop/feat/docs': 'dev' });
  });

  it('a row from before with a folder no repo of its group has: refused, nothing written (no made-up alias)', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api', '/w/shop/feat/mystery']);
    expect(() => appendSessionRepo(id, 'docs', '/w/shop/feat/docs', undefined, config)).toThrow(/mystery/);
    const s = findSession(loadHistory(), 'shop', 'feat');
    expect(s?.repos).toBeUndefined();
    expect(s?.paths).toHaveLength(2);
  });

  it('a row from before gets its list recorded (as derived) before the new repo', async () => {
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api', '/w/shop/feat/web']);
    expect(findSession(loadHistory(), 'shop', 'feat')?.repos).toBeUndefined();
    appendSessionRepo(id, 'docs', '/w/shop/feat/docs', undefined, config);
    const s = findSession(loadHistory(), 'shop', 'feat');
    expect(s?.repos).toEqual(['api', 'web', 'docs']);
    expect(s?.baseBranches).toBeUndefined();
  });

  it('a session that is gone: null', () => {
    expect(appendSessionRepo(id, 'docs', '/w/x', undefined, config)).toBeNull();
  });
});

describe("a writer's stale copy never drops a repo added meanwhile (setOwnRepos, touchSession)", () => {
  const rec = (): WorktreeSession => ({
    target: 'shop',
    isGroup: true,
    branch: 'feat',
    paths: ['/w/shop/feat/api', '/w/shop/feat/web', '/w/shop/feat/docs'],
    repos: ['api', 'web', 'docs'],
    createdAt: 'c',
    lastAccessedAt: 'l',
  });

  it('a writer that knew two of the three repos: the third (added since) stays, after them', () => {
    const s = rec();
    setOwnRepos(s, ['/w/shop/feat/api', '/w/shop/feat/web'], ['api', 'web']);
    expect(s.paths).toEqual(['/w/shop/feat/api', '/w/shop/feat/web', '/w/shop/feat/docs']);
    expect(s.repos).toEqual(['api', 'web', 'docs']);
  });

  it('a writer that knows only the folders: same number, the recorded aliases by place; fewer, the row as it is', () => {
    const s = rec();
    setOwnRepos(s, ['/x/api', '/x/web', '/x/docs']);
    expect(s.paths).toEqual(['/x/api', '/x/web', '/x/docs']);
    expect(s.repos).toEqual(['api', 'web', 'docs']);
    const t = rec();
    setOwnRepos(t, ['/w/shop/feat/api']);
    expect(t.paths).toEqual(rec().paths);
    expect(t.repos).toEqual(rec().repos);
  });

  it('a row from before (no list) takes what it is given, as always', () => {
    const { repos: _r, ...legacy } = rec();
    const s: WorktreeSession = legacy;
    setOwnRepos(s, ['/w/shop/feat/api']);
    expect(s.paths).toEqual(['/w/shop/feat/api']);
    expect(s).not.toHaveProperty('repos');
  });

  it('upsert from a copy read before an add keeps the added repo (the row as it is now wins)', async () => {
    saveHistory([rec()]);
    await upsertSession('shop', true, 'feat', ['/w/shop/feat/api', '/w/shop/feat/web'], undefined, undefined, undefined, ['api', 'web']);
    expect(findSession(loadHistory(), 'shop', 'feat')).toMatchObject({ paths: rec().paths, repos: rec().repos });
  });

  it('touchSession marks it used (and un-archives it), its folders as they are', () => {
    saveHistory([{ ...rec(), archivedAt: 'a' }]);
    touchSession('shop', 'feat');
    const s = findSession(loadHistory(), 'shop', 'feat')!;
    expect(s.lastAccessedAt).not.toBe('l');
    expect(s).not.toHaveProperty('archivedAt');
    expect(s.paths).toEqual(rec().paths);
    touchSession('nope', 'x'); // a session that is gone: nothing
  });
});

describe('upsertSessionWithPort keeps a repo added meanwhile (the writer that races with Add a repo)', () => {
  it("re-entry's copy knew two of the three: the third stays, after them", async () => {
    const paths = ['/w/shop/feat/api', '/w/shop/feat/web', '/w/shop/feat/docs'];
    saveHistory([
      { target: 'shop', isGroup: true, branch: 'feat', paths, repos: ['api', 'web', 'docs'], createdAt: 'c', lastAccessedAt: 'l' },
    ]);
    await upsertSessionWithPort('shop', true, 'feat', paths.slice(0, 2), {}, undefined, undefined, undefined, { repos: ['api', 'web'] });
    expect(findSession(loadHistory(), 'shop', 'feat')).toMatchObject({ paths, repos: ['api', 'web', 'docs'] });
  });
});
