import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { github } from '../../../src/core/hosts/github/adapter.js';
import { azure } from '../../../src/core/hosts/azure/adapter.js';
import { RUN_TIMED_OUT, type CommandRunner } from '../../../src/core/platform/command-runner.js';

/** A comment on a PR's conversation, on each host: what reaches its CLI (argv only; the text through a temp file). */

function recorder(answer: () => { code: number; stdout: string; stderr: string }) {
  const calls: Array<{ cmd: string; args: string[]; file?: unknown }> = [];
  const run: CommandRunner = async (cmd, args) => {
    const i = args.findIndex((a) => a === '--input' || a === '--in-file');
    calls.push({ cmd, args, ...(i >= 0 ? { file: JSON.parse(fs.readFileSync(args[i + 1], 'utf8')) } : {}) });
    return answer();
  };
  return { run, calls };
}

const text = 'Thanks — "fixed" in abc; see `a & b` @someone\n--body x';

describe('GitHub: an issue comment on the PR', () => {
  it('posts the text through a temp file (never on argv) and answers its link; the file goes', async () => {
    const { run, calls } = recorder(() => ({
      code: 0,
      stdout: JSON.stringify({ html_url: 'https://github.com/a/b/pull/7#issuecomment-1' }),
      stderr: '',
    }));
    expect(await github.comment(run, '/repo', 7, text)).toEqual({ ok: true, url: 'https://github.com/a/b/pull/7#issuecomment-1' });
    expect(calls[0].cmd).toBe('gh');
    expect(calls[0].args.slice(0, 4)).toEqual(['api', '--method', 'POST', 'repos/{owner}/{repo}/issues/7/comments']);
    expect(calls[0].file).toEqual({ body: text });
    expect(calls[0].args.some((a) => a.includes('fixed'))).toBe(false);
    expect(fs.existsSync(calls[0].args[calls[0].args.indexOf('--input') + 1])).toBe(false);
  });

  it('a clear refusal is said; a timeout may have gone out (inDoubt)', async () => {
    const refused = recorder(() => ({ code: 1, stdout: '', stderr: 'HTTP 404: Not Found\nmore' }));
    expect(await github.comment(refused.run, '/repo', 7, 'x')).toEqual({ ok: false, error: 'HTTP 404: Not Found' });
    const timedOut = recorder(() => ({ code: RUN_TIMED_OUT, stdout: '', stderr: '' }));
    expect(await github.comment(timedOut.run, '/repo', 7, 'x')).toEqual({ ok: false, error: 'gh timed out', inDoubt: true });
  });
});

describe('Azure DevOps: a thread with no file', () => {
  let repo: string;
  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'az-comment-'));
    fs.mkdirSync(path.join(repo, '.git'));
    fs.writeFileSync(path.join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://dev.azure.com/acme/Shop/_git/api\n');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('posts one active general thread and links to it', async () => {
    const { run, calls } = recorder(() => ({ code: 0, stdout: JSON.stringify({ id: 42 }), stderr: '' }));
    expect(await azure.comment(run, repo, 7, text)).toEqual({
      ok: true,
      url: 'https://dev.azure.com/acme/Shop/_git/api/pullrequest/7?discussionId=42',
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual(
      expect.arrayContaining(['devops', 'invoke', '--resource', 'pullRequestThreads', '--http-method', 'POST']),
    );
    expect(calls[0].file).toEqual({ comments: [{ parentCommentId: 0, content: text, commentType: 1 }], status: 'active' });
  });

  it('a timeout may have gone out (inDoubt); a repo not on Azure DevOps asks nothing', async () => {
    const timedOut = recorder(() => ({ code: RUN_TIMED_OUT, stdout: '', stderr: '' }));
    expect(await azure.comment(timedOut.run, repo, 7, 'x')).toMatchObject({ ok: false, inDoubt: true });
    const none = recorder(() => ({ code: 0, stdout: '{}', stderr: '' }));
    expect(await azure.comment(none.run, os.tmpdir(), 7, 'x')).toMatchObject({ ok: false });
    expect(none.calls).toHaveLength(0);
  });
});
