import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorktreeSession } from '../../../src/core/sessions/history.js';
import { encodeProjectDir } from '../../../src/core/agents/claude/activity.js';
import {
  archiveSession,
  archivedByOf,
  readArchive,
  readArchivedTranscript,
  restoreArchivedTranscripts,
  lastEntryTime,
  RESTORED_AGE_MS,
  writeArchiveSummary,
  type ArchiveDeps,
} from '../../../src/core/archive/session-archive.js';
import zlib from 'node:zlib';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { isArchiving } from '../../../src/core/archive/archiving.js';

let tmp: string;
let root: string;
let projects: string;
let wt: string;
let session: WorktreeSession;
let transcript: string;

const line = (o: object) => JSON.stringify(o) + '\n';
/** Where Claude looks for a session's conversation under a projects root (its adapter's restoreDir, rooted in the test's folder). */
const claudeDirIn = (projectsRoot: string) => (x: WorktreeSession) =>
  path.join(projectsRoot, encodeProjectDir(x.isGroup ? path.dirname(x.paths[0]) : x.paths[0]));

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-'));
  root = path.join(tmp, 'archive');
  projects = path.join(tmp, 'projects');
  wt = path.join(tmp, 'wt', 'fix-keys');
  fs.mkdirSync(wt, { recursive: true });
  session = {
    target: 'api',
    branch: 'fix/keys',
    isGroup: false,
    paths: [wt],
    createdAt: '2026-09-01T00:00:00Z',
    lastAccessedAt: '2026-09-01T00:00:00Z',
    issueKey: 'PAY-12',
  } as WorktreeSession;
  const pdir = path.join(projects, encodeProjectDir(wt));
  fs.mkdirSync(pdir, { recursive: true });
  transcript = path.join(pdir, 'conv-1.jsonl');
  fs.writeFileSync(
    transcript,
    line({
      type: 'user',
      uuid: 'u1',
      timestamp: '2026-09-01T10:00:00Z',
      message: { role: 'user', content: 'Rotate the encryption keys' },
    }) +
      line({
        type: 'assistant',
        timestamp: '2026-09-01T10:00:05Z',
        message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] },
      }) +
      line({ type: 'user', uuid: 'u2', timestamp: '2026-09-01T11:00:00Z', message: { role: 'user', content: 'Now add a test' } }),
  );
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const deps = (over: Partial<ArchiveDeps> = {}): ArchiveDeps & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    stopClaude: async (id) => {
      calls.push(`stop ${id}`);
    },
    removable: async () => ({ ok: true, reason: 'merged' }),
    removeWorktree: async () => {
      calls.push('remove');
      fs.rmSync(wt, { recursive: true, force: true });
      return true;
    },
    setArchived: async () => {
      calls.push('archived');
      return true;
    },
    transcripts: () => [transcript],
    prs: () => [{ repo: 'api', number: 7, url: 'https://x/7', state: 'MERGED' }],
    lastSummary: () => 'Keys rotated; tests pass.',
    archiveRoot: root,
    now: () => Date.parse('2026-09-30T12:00:00Z'),
    ...over,
  };
};

describe('archiving merged work: nothing waiting in it holds it up, and nothing is lost', () => {
  const kept = {
    replyDrafts: [{ threadId: 'PRRT_1', url: 'https://x/1', reviewer: 'copilot', draft: 'Intentional: …' }],
    notes: [{ id: 'c1', text: 'Fix the CI' }],
    askingYou: 'Squash or merge?',
  };

  it('drafts, notes and a question are kept and listed (archived anyway); a turn in progress still waits', async () => {
    const d = deps({ waiting: () => ['1 reply to post on review threads'], working: () => false, kept: () => kept });
    const out = await archiveSession(session, d, { merged: true });
    expect(out).toMatchObject({
      ok: true,
      kept: '1 reply draft, 1 note for its Claude, its question to you',
      message: expect.stringContaining('; kept for Restore: 1 reply draft, 1 note for its Claude, its question to you'),
    });
    expect(readArchive(sessionIdFor(session), root)?.kept).toEqual(kept);

    const busy = deps({ working: () => true });
    expect(await archiveSession({ ...session, branch: 'fix/other' }, busy, { merged: true })).toMatchObject({
      ok: false,
      blocked: ['its Claude is in the middle of a turn'],
    });
  });

  it('without `merged`, waiting things still hold a plain Archive (it asks first)', async () => {
    const out = await archiveSession(session, deps({ waiting: () => ['1 reply to post on review threads'], kept: () => kept }));
    expect(out).toMatchObject({ ok: false, blocked: ['1 reply to post on review threads'] });
  });
});

describe('archiveSession', () => {
  it('keeps the conversation and a summary, removes a worktree that would lose nothing, marks it archived', async () => {
    const d = deps();
    const out = await archiveSession(session, d);
    expect(out).toMatchObject({ ok: true, worktreeRemoved: true, transcripts: 1 });
    expect(d.calls).toEqual([`stop ${sessionIdFor(session)}`, 'remove', 'archived']);
    expect(fs.existsSync(wt)).toBe(false);

    const rec = readArchive(sessionIdFor(session), root)!;
    expect(rec.summary.prompts.map((p) => p.text)).toEqual(['Rotate the encryption keys', 'Now add a test']);
    expect(rec.summary).toMatchObject({
      promptCount: 2,
      lastSummary: 'Keys rotated; tests pass.',
      issueKey: 'PAY-12',
      prs: [{ number: 7, state: 'MERGED' }],
    });
    expect(fs.readFileSync(path.join(root, sessionIdFor(session), 'transcripts', 'conv-1.jsonl'), 'utf8')).toBe(
      fs.readFileSync(transcript, 'utf8'),
    );
  });

  it('records who archived it; an archive from before (or a value work never writes) says nobody', async () => {
    await archiveSession(session, deps(), { by: 'you' });
    const rec = readArchive(sessionIdFor(session), root)!;
    expect(rec.archivedBy).toBe('you');
    expect(archivedByOf(rec)).toBe('you');
    expect(archivedByOf({})).toBeUndefined();
    expect(archivedByOf({ archivedBy: 'someone' })).toBeUndefined();
    expect(archivedByOf({ archivedBy: 'pr-merged' })).toBe('pr-merged');
  });

  it('keeps a worktree that has work in it, and says why', async () => {
    const d = deps({ removable: async () => ({ ok: false, reason: '3 uncommitted files' }) });
    const out = await archiveSession(session, d);
    expect(out).toMatchObject({ ok: true, worktreeRemoved: false, keptBecause: '3 uncommitted files' });
    expect(d.calls).not.toContain('remove');
    expect(fs.existsSync(wt)).toBe(true);
    expect(readArchive(sessionIdFor(session), root)?.keptBecause).toBe('3 uncommitted files');
  });

  it('every archive that went through is told to its listeners (dirigent web: stacked sessions move onto main); one that failed is not', async () => {
    const { onArchived } = await import('../../../src/core/archive/session-archive.js');
    const seen: string[] = [];
    const off = onArchived((s) => void seen.push(s.branch));
    await archiveSession(session, deps());
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([session.branch]);
    off();
  });

  it("a listener that fails — thrown or rejected — is not the archive's failure", async () => {
    const { onArchived } = await import('../../../src/core/archive/session-archive.js');
    const offA = onArchived(() => {
      throw new Error('sync');
    });
    const offB = onArchived(async () => {
      throw new Error('async');
    });
    const out = await archiveSession(session, deps());
    await new Promise((r) => setTimeout(r, 0));
    expect(out.ok).toBe(true);
    offA();
    offB();
  });

  it('archives nothing when the conversation cannot be copied', async () => {
    const { onArchived } = await import('../../../src/core/archive/session-archive.js');
    const seen: string[] = [];
    const off = onArchived((s) => void seen.push(s.branch));
    const d = deps({ transcripts: () => [path.join(tmp, 'missing.jsonl')] });
    const out = await archiveSession(session, d);
    off();
    expect(seen).toEqual([]);
    expect(out.ok).toBe(false);
    expect(d.calls).not.toContain('remove');
    expect(d.calls).not.toContain('archived');
    expect(fs.existsSync(wt)).toBe(true);
  });
});

describe('archiveSession and a snooze', () => {
  it('archiving clears the session’s snooze (Restore brings it back as it is then)', async () => {
    const { saveSnooze, readSnooze } = await import('../../../src/core/rail/snooze-store.js');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-snooze-'));
    fs.mkdirSync(path.join(home, '.work'), { recursive: true });
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    try {
      const id = sessionIdFor(session);
      saveSnooze(id, { until: null, statusKey: 'x', at: new Date().toISOString() });
      await archiveSession(session, deps());
      expect(readSnooze(id)).toBeNull();
    } finally {
      vi.restoreAllMocks();
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});

describe('archiveSession: nothing starts its Claude meanwhile', () => {
  it('the session counts as being archived from stopping its Claude to the end, also when it fails', async () => {
    const id = sessionIdFor(session);
    const seen: boolean[] = [];
    expect(isArchiving(id)).toBe(false);
    await archiveSession(
      session,
      deps({
        stopClaude: async () => void seen.push(isArchiving(id)),
        removable: async () => (seen.push(isArchiving(id)), { ok: true, reason: 'merged' }),
        setArchived: async () => (seen.push(isArchiving(id)), true),
      }),
    );
    expect(seen).toEqual([true, true, true]);
    expect(isArchiving(id)).toBe(false);
    await expect(
      archiveSession(
        session,
        deps({
          removable: async () => {
            throw new Error('git broke');
          },
        }),
      ),
    ).rejects.toThrow('git broke');
    expect(isArchiving(id)).toBe(false);
  });
});

describe('restoreArchivedTranscripts', () => {
  it('puts the conversation back where Claude looks for it, leaving files that are there', async () => {
    await archiveSession(session, deps());
    fs.rmSync(path.join(projects, encodeProjectDir(wt)), { recursive: true, force: true }); // Claude Code cleaned it up
    expect(restoreArchivedTranscripts(session, root, claudeDirIn(projects))).toBe(1);
    expect(fs.existsSync(transcript)).toBe(true);
    expect(restoreArchivedTranscripts(session, root, claudeDirIn(projects))).toBe(0); // already there
  });

  it('dated a few minutes back: not now (it would read as a Claude at work there), not months back with an old archive (Claude Code would delete it)', async () => {
    await archiveSession(session, deps());
    // Archived 45 days ago: dated then, Claude Code's 30-day cleanup would remove the restored conversation.
    const id = sessionIdFor(session);
    const recFile = path.join(root, id, 'archive.json');
    const rec = JSON.parse(fs.readFileSync(recFile, 'utf-8')) as { archivedAt: string };
    fs.writeFileSync(recFile, JSON.stringify({ ...rec, archivedAt: new Date(Date.now() - 45 * 86_400_000).toISOString() }));
    fs.rmSync(path.join(projects, encodeProjectDir(wt)), { recursive: true, force: true });
    restoreArchivedTranscripts(session, root, claudeDirIn(projects));
    const age = Date.now() - fs.statSync(transcript).mtimeMs;
    expect(age).toBeGreaterThan(RESTORED_AGE_MS - 5_000);
    expect(age).toBeLessThan(RESTORED_AGE_MS + 60_000);
  });

  it('several conversations keep their order: the newest dated latest (what --continue resumes)', async () => {
    await archiveSession(session, deps());
    const id = sessionIdFor(session);
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'transcripts'), { recursive: true });
    const conv = (ts: string) => JSON.stringify({ type: 'user', timestamp: ts }) + '\n';
    // Listed newest first, as nothing promises they are listed in order.
    const files = { 'new.jsonl': '2026-10-10T10:00:00Z', 'mid.jsonl': '2026-10-05T10:00:00Z', 'old.jsonl': '2026-09-01T10:00:00Z' };
    for (const [f, ts] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'transcripts', f), conv(ts));
    fs.writeFileSync(
      path.join(dir, 'archive.json'),
      JSON.stringify({
        ...readArchive(id, root),
        sessionId: id,
        archivedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        transcripts: Object.keys(files).map((file) => ({ file, projectDir: 'p' })),
      }),
    );
    const dest = fs.mkdtempSync(path.join(tmp, 'restore-'));
    expect(restoreArchivedTranscripts(session, root, () => dest)).toBe(3);
    const mtime = (f: string) => fs.statSync(path.join(dest, f)).mtimeMs;
    expect(mtime('old.jsonl')).toBeLessThan(mtime('mid.jsonl'));
    expect(mtime('mid.jsonl')).toBeLessThan(mtime('new.jsonl'));
    expect(Date.now() - mtime('new.jsonl')).toBeLessThan(RESTORED_AGE_MS + 60_000); // not 40 days back
  });

  it('a restored one with no time in it goes first: never the one --continue resumes', async () => {
    await archiveSession(session, deps());
    const id = sessionIdFor(session);
    const dir = path.join(root, id);
    fs.writeFileSync(
      path.join(dir, 'transcripts', 'real.jsonl'),
      JSON.stringify({ type: 'user', timestamp: '2026-10-10T10:00:00Z' }) + '\n',
    );
    fs.writeFileSync(path.join(dir, 'transcripts', 'summary.jsonl'), JSON.stringify({ type: 'summary', summary: 'x' }) + '\n');
    fs.writeFileSync(
      path.join(dir, 'archive.json'),
      JSON.stringify({
        ...readArchive(id, root),
        transcripts: [
          { file: 'real.jsonl', projectDir: 'p' },
          { file: 'summary.jsonl', projectDir: 'p' },
        ],
      }),
    );
    const dest = fs.mkdtempSync(path.join(tmp, 'restore-notime-'));
    expect(restoreArchivedTranscripts(session, root, () => dest)).toBe(2);
    const m = (f: string) => fs.statSync(path.join(dest, f)).mtimeMs;
    expect(m('summary.jsonl')).toBeLessThan(m('real.jsonl'));
  });

  it("a conversation's last time: a small tail first, further back when its last line is big", () => {
    const entries = (lines: readonly unknown[]) =>
      lines.map((l) => ({ at: String((l as { timestamp?: string }).timestamp ?? ''), role: 'other' as const, text: '' }));
    const file = path.join(tmp, 'big-tail.jsonl');
    fs.writeFileSync(
      file,
      JSON.stringify({ timestamp: '2026-10-10T10:00:00Z' }) + '\n' + JSON.stringify({ result: 'x'.repeat(200_000) }) + '\n',
    );
    expect(lastEntryTime(file, entries)).toBe(Date.parse('2026-10-10T10:00:00Z'));
    const none = path.join(tmp, 'no-time.jsonl');
    fs.writeFileSync(none, JSON.stringify({ type: 'summary' }) + '\n');
    expect(lastEntryTime(none, entries)).toBe(0);
  });

  it('one still there that is newer than a restored one stays the newest (Claude Code deleted only the old)', async () => {
    await archiveSession(session, deps());
    const id = sessionIdFor(session);
    const dir = path.join(root, id);
    const conv = (ts: string) => JSON.stringify({ type: 'user', timestamp: ts }) + '\n';
    fs.writeFileSync(path.join(dir, 'transcripts', 'old.jsonl'), conv('2026-09-01T10:00:00Z'));
    fs.writeFileSync(
      path.join(dir, 'archive.json'),
      JSON.stringify({
        ...readArchive(id, root),
        transcripts: [
          { file: 'old.jsonl', projectDir: 'p' },
          { file: 'new.jsonl', projectDir: 'p' },
        ],
      }),
    );
    const dest = fs.mkdtempSync(path.join(tmp, 'restore-kept-'));
    fs.writeFileSync(path.join(dest, 'new.jsonl'), conv('2026-10-10T10:00:00Z')); // kept by Claude Code
    const keptAt = new Date(Date.now() - 3 * 86_400_000);
    fs.utimesSync(path.join(dest, 'new.jsonl'), keptAt, keptAt);
    // Another conversation in the same folder (you ran Claude there yourself): not this session's, keeps its date.
    const mineAt = new Date(Date.now() - 2 * 86_400_000);
    fs.writeFileSync(path.join(dest, 'yours.jsonl'), conv('2026-10-12T10:00:00Z'));
    fs.utimesSync(path.join(dest, 'yours.jsonl'), mineAt, mineAt);
    expect(restoreArchivedTranscripts(session, root, () => dest)).toBe(1);
    const m = (f: string) => fs.statSync(path.join(dest, f)).mtimeMs;
    expect(m('old.jsonl')).toBeLessThan(m('new.jsonl'));
    expect(Math.abs(m('yours.jsonl') - mineAt.getTime())).toBeLessThan(1000);
    // None of the session's anywhere near Claude Code's 30 days, none "written just now".
    for (const f of ['old.jsonl', 'new.jsonl']) {
      expect(Date.now() - m(f)).toBeLessThan(RESTORED_AGE_MS + 60_000);
      expect(Date.now() - m(f)).toBeGreaterThan(RESTORED_AGE_MS - 5_000);
    }
  });

  it('does nothing for a session that was never archived with a copy', () => {
    expect(restoreArchivedTranscripts({ ...session, branch: 'other' }, root, claudeDirIn(projects))).toBe(0);
    expect(vi.isMockFunction(restoreArchivedTranscripts)).toBe(false);
  });
});

describe('archiveSession: what it does around the copy', () => {
  it('refuses while something waits in the session, unless forced', async () => {
    const d = deps({ waiting: () => ['2 replies to post on review threads'] });
    const out = await archiveSession(session, d);
    expect(out).toMatchObject({
      ok: false,
      blocked: ['2 replies to post on review threads'],
      message: 'Not archived: 2 replies to post on review threads.',
    });
    expect(d.calls).toEqual([]); // nothing stopped, nothing removed
    expect((await archiveSession(session, d, { force: true })).ok).toBe(true);
  });

  it('stops the dev server, records the branch tips, and tidies a removed worktree', async () => {
    const stopDev = vi.fn();
    const branch = { repo: 'api', branch: 'feat/x', tip: 'abc123', pr: { number: 12, url: 'u' }, ref: 'refs/work/archive/s/api/branch/1' };
    const tidy = vi.fn(async () => ({ deleted: ['api'], branches: [branch] }));
    const clearBuildFolders = vi.fn(async () => ({ folders: 1, bytes: 10 }));
    const out = await archiveSession(session, deps({ stopDev, tips: async () => ({ api: 'abc123' }), tidy, clearBuildFolders }));
    expect(stopDev).toHaveBeenCalledWith(sessionIdFor(session));
    expect(tidy).toHaveBeenCalled();
    expect(clearBuildFolders).not.toHaveBeenCalled(); // the folder is gone anyway
    expect(readArchive(sessionIdFor(session), root)).toMatchObject({
      tips: { api: 'abc123' },
      branchesDeleted: ['api'],
      deletedBranches: [branch],
    });
    // Which branch went, and why.
    expect(out.branches).toBe('feat/x in api (merged via PR #12)');
    expect(out.message).toContain('; deleted the local branch feat/x in api (merged via PR #12)');
  });

  it('unasked (the PR watch): something you run from the worktree keeps it — nothing is stopped', async () => {
    const stopRunningFrom = vi.fn(async () => ['x']);
    const removeWorktree = vi.fn(async () => true);
    const runningFrom = vi.fn(async () => ['node …\\server.js (PID 9)']);
    const clearBuildFolders = vi.fn(async () => ({ folders: 1, bytes: 10 }));
    const out = await archiveSession(session, deps({ stopRunningFrom, removeWorktree, runningFrom, clearBuildFolders }), {
      merged: true,
      unattended: true,
    });
    expect(out.ok).toBe(true);
    expect(out.worktreeRemoved).toBe(false);
    expect(out.keptBecause).toBe('still running from it: node …\\server.js (PID 9)');
    expect(stopRunningFrom).not.toHaveBeenCalled();
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(clearBuildFolders).not.toHaveBeenCalled(); // its node_modules is what the dev server runs from
    // Nothing running: it goes as usual.
    const out2 = await archiveSession(session, deps({ stopRunningFrom, removeWorktree, runningFrom: async () => [] }), {
      merged: true,
      unattended: true,
    });
    expect(out2.worktreeRemoved).toBe(true);
    // Unasked, nothing is ever stopped — not even what started after the look.
    expect(stopRunningFrom).not.toHaveBeenCalled();
    // A process list that didn't answer: kept, as for something running.
    const out3 = await archiveSession(
      session,
      deps({
        stopRunningFrom,
        removeWorktree: vi.fn(async () => true),
        runningFrom: async () => {
          throw new Error("couldn't read the running processes");
        },
      }),
      { merged: true, unattended: true },
    );
    expect(out3.worktreeRemoved).toBe(false);
    expect(out3.keptBecause).toMatch(/couldn't tell/);
  });

  it('stops what still runs from its folders (a dev server its Claude left) before the worktree goes, and says so', async () => {
    const stopRunningFrom = vi.fn(async () => ['node …/vite/bin/vite.js --mode demo (PID 35464)']);
    const removeWorktree = vi.fn(async () => true);
    const out = await archiveSession(session, deps({ stopRunningFrom, removeWorktree }));
    expect(stopRunningFrom).toHaveBeenCalledWith(session);
    expect(stopRunningFrom.mock.invocationCallOrder[0]).toBeLessThan(removeWorktree.mock.invocationCallOrder[0]);
    expect(out.message).toContain('stopped what still ran from it: node …/vite/bin/vite.js --mode demo (PID 35464)');
    // A worktree that stays (its folder isn't removed): what runs there is left alone.
    const keptStop = vi.fn(async () => []);
    await archiveSession(
      session,
      deps({ stopRunningFrom: keptStop, removable: async () => ({ ok: false, reason: '2 unpushed commits' }) }),
    );
    expect(keptStop).not.toHaveBeenCalled();
    // One that fails to look stops nothing else from happening.
    const failing = vi.fn(async () => {
      throw new Error('no process list');
    });
    expect((await archiveSession(session, deps({ stopRunningFrom: failing }))).ok).toBe(true);
  });

  it('a kept worktree gets its build output cleared, not a repo’s own checkout', async () => {
    const clear = vi.fn(async () => ({ folders: 2, bytes: 3_000_000 }));
    const tidy = vi.fn(async () => ({ deleted: [], branches: [] }));
    await archiveSession(
      session,
      deps({ removable: async () => ({ ok: false, reason: '2 uncommitted files' }), clearBuildFolders: clear, tidy }),
    );
    expect(clear).toHaveBeenCalledTimes(1);
    expect(tidy).not.toHaveBeenCalled();
    expect(readArchive(sessionIdFor(session), root)?.buildFolders).toEqual({ folders: 2, bytes: 3_000_000 });
    const clear2 = vi.fn(async () => ({ folders: 1, bytes: 1 }));
    await archiveSession(
      session,
      deps({ removable: async () => ({ ok: false, reason: "it is the repo's own checkout" }), clearBuildFolders: clear2 }),
    );
    expect(clear2).not.toHaveBeenCalled();
  });

  it('writes the summary of what was done, once', async () => {
    const summarize = vi.fn(async () => 'Rotated the terminal encryption keys and added a test; PR #7 merged.');
    await archiveSession(session, deps());
    const id = sessionIdFor(session);
    expect(await writeArchiveSummary(id, summarize, root)).toBe('Rotated the terminal encryption keys and added a test; PR #7 merged.');
    expect(readArchive(id, root)?.summary.written).toContain('Rotated the terminal');
    await writeArchiveSummary(id, summarize, root);
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('a compressed transcript still reads, and restores', async () => {
    await archiveSession(session, deps());
    const id = sessionIdFor(session);
    const plain = path.join(root, id, 'transcripts', 'conv-1.jsonl');
    const text = fs.readFileSync(plain, 'utf8');
    fs.writeFileSync(`${plain}.gz`, zlib.gzipSync(text));
    fs.rmSync(plain);
    expect(readArchivedTranscript(id, 'conv-1.jsonl', root)).toBe(text);
    fs.rmSync(transcript);
    expect(restoreArchivedTranscripts(session, root, claudeDirIn(projects))).toBe(1);
    expect(fs.readFileSync(transcript, 'utf8')).toBe(text);
  });
});

describe('archiveSession: setup and archive scripts (SC11)', () => {
  const failed = 'The archive script of api exited with code 3 — see /x/archive.log';
  /** Every step that touches the folder, in order, with a script that ran and failed. */
  const scripted = (over: Partial<ArchiveDeps> = {}): ArchiveDeps & { calls: string[] } => {
    const d = deps();
    const calls = d.calls; // the same list stopClaude, removeWorktree and setArchived write to
    const steps: Partial<ArchiveDeps> = {
      cancelSetup: (id) => void calls.push(`cancel ${id}`),
      runArchiveScript: async () => {
        calls.push('script');
        return { ran: true, warnings: [failed] };
      },
      removable: async () => {
        calls.push('verdict');
        return { ok: true, reason: 'merged' };
      },
      saveIgnored: async () => {
        calls.push('saveIgnored');
        return {};
      },
      stopRunningFrom: async () => {
        calls.push('stopRunningFrom');
        return [];
      },
    };
    return Object.assign(d, steps, over);
  };

  it('cancels a setup run first, runs the script after the verdict and before saveIgnored, and archives anyway with its warning', async () => {
    const d = scripted();
    const out = await archiveSession(session, d);
    const id = sessionIdFor(session);
    expect(d.calls).toEqual([`stop ${id}`, `cancel ${id}`, 'verdict', 'script', 'stopRunningFrom', 'saveIgnored', 'remove', 'archived']);
    expect(out).toMatchObject({ ok: true, worktreeRemoved: true, warnings: [failed] });
    // What Archive saves does not change: the warning is the answer's, not the record's.
    expect(readArchive(id, root)).not.toHaveProperty('warnings');
  });

  it("waits for the setup script's tree to be gone (the cancel's promise) before anything touches the folder", async () => {
    const d = scripted({
      cancelSetup: (id) => {
        d.calls.push(`cancel ${id}`);
        return new Promise<void>((r) =>
          setTimeout(() => {
            d.calls.push('setup gone');
            r();
          }, 150),
        );
      },
    });
    const out = await archiveSession(session, d);
    const id = sessionIdFor(session);
    expect(d.calls.slice(0, 4)).toEqual([`stop ${id}`, `cancel ${id}`, 'setup gone', 'verdict']);
    expect(d.calls.indexOf('setup gone')).toBeLessThan(d.calls.indexOf('script'));
    expect(out).toMatchObject({ ok: true, worktreeRemoved: true });
    // One that rejects is not the archive's failure either.
    const rejects = scripted({ cancelSetup: () => Promise.reject(new Error('database is locked')) });
    expect(await archiveSession(session, rejects)).toMatchObject({ ok: true, worktreeRemoved: true });
  });

  it('a worktree that stays runs no script; a running setup is still cancelled', async () => {
    const kept = scripted({ removable: async () => ({ ok: false, reason: '2 unpushed commits' }) });
    const out = await archiveSession(session, kept);
    expect(kept.calls).not.toContain('script');
    expect(kept.calls).toContain(`cancel ${sessionIdFor(session)}`);
    expect(out.warnings).toBeUndefined();
    // Unattended with something running from it: kept, no script.
    const busy = scripted({ runningFrom: async () => ['node server.js (PID 9)'] });
    await archiveSession(session, busy, { merged: true, unattended: true });
    expect(busy.calls).not.toContain('script');
  });

  it('unattended (the PR watch) with nothing running there: the script runs too, and its failure never fails the archive', async () => {
    const d = scripted({ runningFrom: async () => [] });
    const out = await archiveSession(session, d, { merged: true, unattended: true, by: 'pr-merged' });
    expect(d.calls).toContain('script');
    expect(out).toMatchObject({ ok: true, worktreeRemoved: true, warnings: [failed] });
  });

  it('a script dep or a cancel that throws is a warning (or nothing), never the archive’s failure', async () => {
    const d = scripted({
      cancelSetup: () => {
        throw new Error('database is locked');
      },
      runArchiveScript: async () => {
        throw new Error('no config');
      },
    });
    const out = await archiveSession(session, d);
    expect(out).toMatchObject({ ok: true, worktreeRemoved: true, warnings: ['The archive script could not run: no config'] });
  });

  it('git refusing the removal after the script ran: kept as before, and the warning says the script already ran', async () => {
    const refused = scripted({ removeWorktree: async () => false });
    const out = await archiveSession(session, refused);
    expect(out).toMatchObject({ ok: true, worktreeRemoved: false, keptBecause: 'git refused to remove the worktree' });
    expect(out.warnings).toEqual([
      failed,
      'Its archive script already ran, but the worktree was kept (git refused to remove the worktree)',
    ]);
    // No script configured (none ran): nothing to say.
    const none = scripted({ removeWorktree: async () => false, runArchiveScript: async () => ({ ran: false, warnings: [] }) });
    expect((await archiveSession(session, none)).warnings).toBeUndefined();
  });

  it('a script that ran clean adds nothing to the answer', async () => {
    const out = await archiveSession(session, scripted({ runArchiveScript: async () => ({ ran: true, warnings: [] }) }));
    expect(out.ok).toBe(true);
    expect(out).not.toHaveProperty('warnings');
  });
});
