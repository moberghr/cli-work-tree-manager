import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';

/**
 * Batched review: drafts stay put, and submitting sends the whole review
 * to a Claude in our own PTY as ONE message — right away, not on its next
 * turn.
 */

const pty = vi.hoisted(() => ({
  writes: [] as string[],
  // What the PTY host answers to Dirigent's typing (prompt-gate.ts): typed, or why not.
  answer: { typed: true } as { typed: true } | { typed: false; why: string },
}));
vi.mock('../../../src/core/pty/pty-pool.js', () => ({
  peekPty: () => true,
  ptyPids: () => new Set<number>(),
  // The host types the text, then Enter — or refuses and types nothing.
  typeInPty: async (_id: string, text: string) => {
    if (pty.answer.typed) pty.writes.push(text, '\r');
    return pty.answer;
  },
}));
vi.mock('../../../src/core/sessions/web-state.js', () => ({
  findSession: (id: string) =>
    id === 's1'
      ? { target: 'repo', branch: 'b', paths: [] }
      : id === 's2'
        ? { target: 'repo', branch: 'c', paths: [`${process.cwd()}/wt-c`] }
        : undefined,
}));

import {
  UNREADABLE_WARN_MS,
  UNREADABLE_WARN_TEXT,
  deliverNote,
  mountSessionCommentRoutes,
  recheckLater,
} from '../../../src/server/routes/session-comment-routes.js';
import { clearCommentStoreCache } from '../../../src/core/comments/comment-file-store.js';
import { formatPendingForPrompt, NOTE_NUDGE, readPendingForSession } from '../../../src/core/comments/pending-delivery.js';
import { recordStatusEvent } from '../../../src/core/status/session-status.js';
import { getCommentFileStore } from '../../../src/core/comments/comment-file-store.js';
import { scopeStoreIdsForPaths } from '../../../src/core/comments/pending-delivery.js';

let home: string;
let app: Hono;
const scopeNotes: { hash: string; data: Record<string, unknown> }[] = [];
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'scr-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  clearCommentStoreCache();
  pty.writes.length = 0;
  pty.answer = { typed: true };
  app = new Hono();
  scopeNotes.length = 0;
  mountSessionCommentRoutes(app, { broadcast: () => {}, notifyScope: (data) => void scopeNotes.push({ hash: data.scopeHash, data }) });
});
afterEach(() => {
  clearCommentStoreCache();
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

const post = (p: string, body: unknown) =>
  app.request(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('submit-review', () => {
  it('holds drafts, then nudges an idle Claude; the whole review rides on that prompt via the hook', async () => {
    await post('/api/sessions/s1/comments', { repo: 'repo', file: 'a.ts', line: 3, side: 'right', body: 'rename this', status: 'draft' });
    await post('/api/sessions/s1/comments', { repo: 'repo', file: 'b.ts', line: 9, side: 'right', body: 'add a test', status: 'draft' });
    await settle();
    expect(pty.writes).toEqual([]);

    const res = await post('/api/sessions/s1/submit-review', { summary: 'Nearly there' });
    expect(((await res.json()) as { count: number }).count).toBe(2);
    await vi.waitFor(() => expect(pty.writes).toHaveLength(2), { timeout: 2000 });
    // One short line, then Enter (\r; a \n only adds a line to the prompt).
    // Never the note itself: typed in, a long note got mangled into lost
    // "[Pasted text]" placeholders.
    expect(pty.writes).toEqual([NOTE_NUDGE, '\r']);
    // Still pending: the UserPromptSubmit hook claims and attaches them.
    const text = formatPendingForPrompt(readPendingForSession('s1'));
    expect(text).toContain('rename this');
    expect(text).toContain('add a test');
    expect(text).toContain('Nearly there');

    // Submitting again with no drafts types nothing.
    await post('/api/sessions/s1/submit-review', {});
    await new Promise((r) => setTimeout(r, 400));
    expect(pty.writes).toHaveLength(2);
  });
});

describe('what the route did with a note (`delivery`, which `dirigent send` reports)', () => {
  it('typed into an idle host Claude; nothing for a draft or a Claude’s own reply', async () => {
    const res = await post('/api/sessions/s1/comments', { side: 'general', body: 'run the tests', status: 'published' });
    expect(((await res.json()) as { delivery: string | null }).delivery).toBe('typed');
    await vi.waitFor(() => expect(pty.writes).toEqual([NOTE_NUDGE, '\r']), { timeout: 2000 });
    const draft = await post('/api/sessions/s1/comments', { side: 'general', body: 'later', status: 'draft' });
    expect(((await draft.json()) as { delivery: string | null }).delivery).toBeNull();
    const own = await post('/api/sessions/s1/comments', { side: 'general', body: 'done', status: 'published', author: 'claude' });
    expect(((await own.json()) as { delivery: string | null }).delivery).toBeNull();
  });
});

describe('a Claude mid-turn', () => {
  it('gets nothing typed: the Stop hook delivers at the end of its turn', async () => {
    await recordStatusEvent('s1', { kind: 'prompt' }); // working
    const res = await post('/api/sessions/s1/comments', { side: 'general', body: 'also check the logs', status: 'published' });
    expect(((await res.json()) as { delivery: string | null }).delivery).toBe('next-turn');
    await new Promise((r) => setTimeout(r, 400));
    expect(pty.writes).toEqual([]);
    expect(readPendingForSession('s1').map((c) => c.body)).toEqual(['also check the logs']);
  });
});

describe('a note to an idle Claude whose prompt is not free (you are typing, or a draft is there)', () => {
  it('is not typed; the sender is told it is held and why, and the note stays pending', async () => {
    pty.answer = { typed: false, why: 'draft' };
    const res = await post('/api/sessions/s1/comments', { side: 'general', body: 'run the tests', status: 'published' });
    expect(await res.json()).toMatchObject({ delivery: 'held', held: 'draft' });
    expect(pty.writes).toEqual([]);
    expect(readPendingForSession('s1').map((c) => c.body)).toEqual(['run the tests']);
  });

  it('Dirigent typed into it a moment ago: that turn carries this one (next-turn); a terminal gone: null', async () => {
    pty.answer = { typed: false, why: 'dirigent' };
    const a = await post('/api/sessions/s1/comments', { side: 'general', body: 'a', status: 'published' });
    expect(await a.json()).toMatchObject({ delivery: 'next-turn' });
    pty.answer = { typed: false, why: 'gone' };
    const b = await post('/api/sessions/s1/comments', { side: 'general', body: 'b', status: 'published' });
    expect(await b.json()).toMatchObject({ delivery: null });
  });
});

describe('a note that waits is watched until it is delivered (recheckLater)', () => {
  type Answer = { typed: true } | { typed: false; why: 'typing' | 'draft' | 'unreadable' | 'dirigent' | 'gone' | 'old-host' };
  const io = (answers: Answer[], decide: () => 'typed' | 'next-turn' | null = () => 'typed') => {
    const tries: string[] = [];
    const waits: string[] = [];
    return {
      tries,
      waits,
      io: {
        decide,
        type: async (id: string) => (tries.push(id), answers.shift() ?? ({ typed: false, why: 'draft' } as const)),
        wait: (kind: 'next-turn' | 'held', n: number) => (waits.push(`${kind}${n}`), 2),
      },
    };
  };

  it('a held note is typed once the prompt is free, however long that takes (no cap)', async () => {
    const answers: Answer[] = [...Array.from({ length: 12 }, () => ({ typed: false, why: 'draft' }) as const), { typed: true }];
    const h = io(answers);
    expect(await deliverNote('h1', 'user', h.io)).toEqual({ delivery: 'held', held: 'draft' });
    await vi.waitFor(() => expect(answers).toEqual([]), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 30));
    expect(h.tries).toHaveLength(13);
    expect(h.waits.slice(0, 3)).toEqual(['held0', 'held1', 'held2']);
    // Typed: the chain ends — nothing more is tried.
    await new Promise((r) => setTimeout(r, 30));
    expect(h.tries).toHaveLength(13);
  });

  it('held 10 min with its prompt not found on screen: said once in the session’s Activity (a screen Dirigent no longer reads?)', async () => {
    let now = 0;
    const warned: Array<[string, string]> = [];
    const answers: Answer[] = Array.from({ length: 6 }, () => ({ typed: false, why: 'unreadable' }) as const);
    const h = io([...answers, { typed: true }]);
    const clocked = {
      ...h.io,
      now: () => (now += UNREADABLE_WARN_MS / 3),
      warn: (id: string, text: string) => void warned.push([id, text]),
    };
    await deliverNote('h9', 'user', clocked);
    await vi.waitFor(() => expect(h.tries).toHaveLength(7), { timeout: 3000 });
    expect(warned).toEqual([['h9', UNREADABLE_WARN_TEXT]]);
  });

  it('stops once nothing is pending (handed over with your message) or the terminal is gone', async () => {
    let state: 'typed' | 'next-turn' | null = 'typed';
    const h = io(
      [
        { typed: false, why: 'typing' },
        { typed: false, why: 'typing' },
      ],
      () => state,
    );
    await deliverNote('h2', 'user', h.io);
    await vi.waitFor(() => expect(h.tries.length).toBeGreaterThanOrEqual(2), { timeout: 2000 });
    state = null;
    await new Promise((r) => setTimeout(r, 40));
    const settled = h.waits.length;
    await new Promise((r) => setTimeout(r, 40));
    expect(h.waits.length).toBe(settled);
  });

  it('a note left for a turn end is typed once the agent is idle; one chain per session', async () => {
    const states: Array<'typed' | 'next-turn'> = ['next-turn', 'next-turn', 'typed'];
    const h = io([{ typed: true }], () => states.shift() ?? 'typed');
    await deliverNote('h3', 'user', h.io);
    recheckLater('h3', 'user', h.io); // a second note meanwhile: the chain under way covers it
    await vi.waitFor(() => expect(h.tries).toEqual(['h3']), { timeout: 2000 });
    expect(h.waits.slice(0, 2)).toEqual(['next-turn0', 'next-turn1']);
    await new Promise((r) => setTimeout(r, 40));
    expect(h.tries).toEqual(['h3']);
  });
});

describe("the browser diff page's comments on the Diff tab (one worktree, two stores)", () => {
  type Listed = { comments: { id: string; body: string; status: string; resolved?: boolean }[] };
  // The scope `wd` registers for s2's worktree: the browser page (`/diff/<hash>`) posts there.
  const scopeStore = () => getCommentFileStore(scopeStoreIdsForPaths([`${process.cwd()}/wt-c`])[0]);
  const scopeHash = () => scopeStoreIdsForPaths([`${process.cwd()}/wt-c`])[0].slice('scope-'.length);
  const list = async () => ((await (await app.request('/api/sessions/s2/comments')).json()) as Listed).comments;

  it("lists them beside the session's own, but not the page's unsent drafts", async () => {
    const onPage = scopeStore().post({ side: 'general', body: 'from the page' });
    scopeStore().post({ side: 'general', body: 'page draft', status: 'draft' });
    await post('/api/sessions/s2/comments', { side: 'general', body: 'from the tab', status: 'published', author: 'claude' });
    expect((await list()).map((c) => c.body)).toEqual(['from the page', 'from the tab']);
    expect((await list())[0].id).toBe(onPage.id);
  });

  it('resolves, answers and deletes one where it is kept, and tells the page', async () => {
    const onPage = scopeStore().post({ side: 'general', body: 'from the page' });

    let res = await post(`/api/sessions/s2/comments/${onPage.id}/resolve`, { resolved: true });
    expect(((await res.json()) as Listed).comments[0].resolved).toBe(true);
    expect(scopeStore().snapshot()[0].resolved).toBe(true);
    expect(scopeNotes.map((n) => n.hash)).toEqual([scopeHash()]);

    // A reply joins its thread in the page's store, sent (a draft there would show on neither view).
    res = await post('/api/sessions/s2/comments', { parentId: onPage.id, body: 'on it', status: 'draft', author: 'claude' });
    expect(res.status).toBe(200);
    expect(
      scopeStore()
        .snapshot()
        .map((c) => [c.body, c.status]),
    ).toEqual([
      ['from the page', 'published'],
      ['on it', 'published'],
    ]);
    expect(getCommentFileStore('s2').snapshot()).toEqual([]);

    res = await app.request(`/api/sessions/s2/comments/${onPage.id}`, { method: 'DELETE' });
    expect(((await res.json()) as Listed).comments.map((c) => c.body)).toEqual(['on it']);
    expect(
      scopeStore()
        .snapshot()
        .map((c) => c.body),
    ).toEqual(['on it']);
  });

  it('a reply on the tab to a thread from the page is typed into an idle Claude, like any note', async () => {
    const onPage = scopeStore().post({ side: 'general', body: 'from the page' });
    const res = await post('/api/sessions/s2/comments', { parentId: onPage.id, body: 'and this too', status: 'published' });
    expect(((await res.json()) as { delivery: string | null }).delivery).toBe('typed');
    await vi.waitFor(() => expect(pty.writes).toEqual([NOTE_NUDGE, '\r']), { timeout: 2000 });
  });

  it("tells the page when the tab's own comments change", async () => {
    await post('/api/sessions/s2/comments', { side: 'general', body: 'mine', status: 'published', author: 'claude' });
    expect(scopeNotes).toEqual([{ hash: scopeHash(), data: expect.objectContaining({ scopeHash: scopeHash() }) }]);
    expect(
      getCommentFileStore('s2')
        .snapshot()
        .map((c) => c.body),
    ).toEqual(['mine']);
  });
});

describe("noteThroughComments (dirigent web's way to tell a session's Claude)", () => {
  it('posts a published general comment through the real route, and throws when the route refuses', async () => {
    const { noteThroughComments } = await import('../../../src/server/session-note.js');
    const note = noteThroughComments(app);
    await note('s1', 'Added repo web to this session.');
    const posted = getCommentFileStore('s1').list();
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ side: 'general', status: 'published', body: 'Added repo web to this session.' });
    await expect(note('nope', 'x')).rejects.toThrow(/posting the note failed: 4\d\d/);
  });

  it('noteThroughCommentsDelivered says whether it was typed into its agent now, or waits for its next turn', async () => {
    const { noteThroughCommentsDelivered } = await import('../../../src/server/session-note.js');
    const note = noteThroughCommentsDelivered(app);
    expect(await note('s1', 'Approved: build it.')).toEqual({ delivery: 'typed' }); // an idle host Claude
    await recordStatusEvent('s1', { kind: 'prompt' }); // working: the Stop hook delivers it
    expect(await note('s1', 'One more thing.')).toEqual({ delivery: 'next-turn' });
    await expect(note('nope', 'x')).rejects.toThrow(/posting the note failed: 4\d\d/);
  });
});
