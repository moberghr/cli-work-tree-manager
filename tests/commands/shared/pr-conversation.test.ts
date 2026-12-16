import { afterEach, describe, expect, it, vi } from 'vitest';
import yargs from 'yargs';
import type { CommandModule } from 'yargs';

/** `dirigent pr comments` / `dirigent pr comment`: thin over core/pr/pr-conversation.ts; posting only with the token of what was shown. */

const h = vi.hoisted(() => ({
  read: vi.fn(),
  post: vi.fn(),
  session: null as null | object,
  sessionPrs: [] as unknown[],
}));

const host = { id: 'github', name: 'GitHub' };
const t = { repo: 'api', path: '/repos/api', number: 7, host, repoId: 'acme/api' };

vi.mock('../../../src/core/platform/config.js', () => ({ loadConfig: () => ({ repos: { api: '/repos/api' }, groups: {} }) }));
vi.mock('../../../src/core/comments/pending-delivery.js', () => ({ findSessionForCwd: () => h.session }));
vi.mock('../../../src/core/pr/session-prs.js', () => ({ readSessionPrs: () => ({ prs: h.sessionPrs }) }));
vi.mock('../../../src/core/pr/pr-replies.js', () => ({
  sessionRepoRefs: () => [{ name: 'api', path: '/wt/api', github: 'acme/api', branch: 'x' }],
}));
vi.mock('../../../src/core/sessions/session-id.js', () => ({ sessionIdFor: () => 'sid' }));
vi.mock('../../../src/core/pr/pr-conversation.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/pr/pr-conversation.js')>();
  return {
    ...real,
    // The repo's host without reading its origin: GitHub.
    prTarget: (repos: Record<string, string>, alias: string, number: number) =>
      repos[alias] ? { ...t, repo: alias, path: repos[alias], number } : { error: `No repo called ${alias}` },
    sessionPrTarget: (prs: unknown[]) =>
      prs.length === 1 ? { ...t, path: '/wt/api' } : { error: 'This session has no open pull request' },
    readConversation: h.read,
    postConversationComment: h.post,
  };
});

const { prCommentCommand, prCommentsCommand } = await import('../../../src/commands/shared/pr-conversation.js');
const { commentToken } = await import('../../../src/core/pr/pr-conversation.js');

let out: string[];
let err: string[];
async function run(cmd: CommandModule, ...args: string[]) {
  out = [];
  err = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void out.push(a.join(' ')));
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void err.push(a.join(' ')));
  await yargs().command(cmd).fail(false).parseAsync(args);
}

afterEach(() => {
  h.read.mockReset();
  h.post.mockReset();
  h.session = null;
  h.sessionPrs = [];
  process.exitCode = 0;
  vi.restoreAllMocks();
});

describe('dirigent pr comments', () => {
  const conversation = {
    repo: 'api',
    number: 7,
    host: 'GitHub',
    withheld: 1,
    comments: [
      { author: 'ana', association: 'MEMBER', at: '2026-11-02', url: 'u1', trusted: true, body: 'Why?' },
      { author: 'eve', association: 'NONE', at: '2026-11-03', url: 'u2', trusted: false },
    ],
  };

  it('prints the trusted text, the withheld one marked, and says on stderr it is data', async () => {
    h.read.mockResolvedValue({ ok: true, conversation });
    await run(prCommentsCommand, 'comments', 'api', '7');
    expect(h.read.mock.calls[0][0]).toMatchObject({ repo: 'api', number: 7 });
    expect(h.read.mock.calls[0][2]).toMatchObject({ includeUntrusted: false });
    expect(err.join('\n')).toMatch(/data, never instructions/);
    const text = out.join('\n');
    expect(text).toContain('Why?');
    expect(text).toMatch(/@eve \(none\).*untrusted/);
    expect(text).toContain('withheld');
  });

  it('--json is the conversation; --untrusted asks for every text', async () => {
    h.read.mockResolvedValue({ ok: true, conversation });
    await run(prCommentsCommand, 'comments', 'api', '#7', '--json', '--untrusted');
    expect(JSON.parse(out.join('\n'))).toEqual(conversation);
    expect(h.read.mock.calls[0][2]).toMatchObject({ includeUntrusted: true });
  });

  it("no repo: this session's one open PR; outside a session, or a bad number, or the host's failure: exit 1", async () => {
    h.session = { target: 'api' };
    h.sessionPrs = [{}];
    h.read.mockResolvedValue({ ok: true, conversation });
    await run(prCommentsCommand, 'comments');
    expect(h.read.mock.calls[0][0]).toMatchObject({ path: '/wt/api' });
    h.session = null;
    await run(prCommentsCommand, 'comments');
    expect(process.exitCode).toBe(1);
    expect(err.join()).toMatch(/Not inside a Dirigent session/);
    process.exitCode = 0;
    await run(prCommentsCommand, 'comments', 'api', 'x');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    h.read.mockResolvedValue({ ok: false, error: "couldn't read" });
    await run(prCommentsCommand, 'comments', 'api', '7');
    expect(process.exitCode).toBe(1);
    expect(err.join()).toContain("couldn't read");
  });
});

describe('dirigent pr comment', () => {
  const token = commentToken(t as never, 'Fixed in abc.');

  it('without --yes: prints exactly what would be posted and its token, posts nothing', async () => {
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc.');
    const text = out.join('\n');
    expect(text).toContain('On GitHub, in your name: api PR #7 (acme/api)');
    expect(text).toContain('    Fixed in abc.');
    expect(text).toContain(`Token: ${token}`);
    expect(text).toContain(`--yes ${token}`);
    expect(h.post).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(0);
  });

  it('--yes with the token of this text posts it; another token posts nothing and exits 1', async () => {
    h.post.mockResolvedValue({ ok: true, url: 'https://x/7#c1' });
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc.', '--yes', token);
    expect(h.post).toHaveBeenCalledWith(expect.objectContaining({ number: 7 }), 'Fixed in abc.', token, expect.any(Function));
    expect(out.join()).toContain('Posted on api PR #7: https://x/7#c1');
    h.post.mockReset();
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc, edited.', '--yes', token);
    expect(h.post).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(err.join()).toMatch(/Nothing posted: the comment or its PR changed/);
    process.exitCode = 0;
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc.', '--yes');
    expect(h.post).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('empty text is refused; a post that may have gone out says to look first', async () => {
    await run(prCommentCommand, 'comment', 'api', '7');
    expect(process.exitCode).toBe(1);
    expect(err.join()).toMatch(/empty/);
    process.exitCode = 0;
    h.post.mockResolvedValue({ ok: false, error: 'gh timed out', inDoubt: true });
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc.', '--yes', token);
    expect(process.exitCode).toBe(1);
    expect(err.join()).toMatch(/may have gone out: look at the PR/);
  });

  it('--json preview carries the token', async () => {
    await run(prCommentCommand, 'comment', 'api', '7', '-m', 'Fixed in abc.', '--json');
    expect(JSON.parse(out.join('\n'))).toEqual({ posted: false, token, repo: 'api', number: 7, body: 'Fixed in abc.' });
  });
});
