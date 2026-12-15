import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  claudeInstallOf,
  keepClaudeUpdated,
  latestClaudeVersion,
  RETRY_SAME_MS,
  updateCheckText,
  type ToolUpdateIo,
} from '../../../../src/core/agents/claude/tool-update.js';

/** Asked for: "Update available! Run: brew upgrade claude-code — i don't want to run it, work should keep it up to date". */
describe('how Claude Code was installed, and how dirigent updates it that way', () => {
  it('a Homebrew cask (yours): <prefix>/bin/brew upgrade --cask claude-code', () => {
    expect(claudeInstallOf('/opt/homebrew/Caskroom/claude-code/2.1.323/claude', 'darwin')).toEqual({
      kind: 'brew-cask',
      file: '/opt/homebrew/Caskroom/claude-code/2.1.323/claude',
      update: { cmd: path.join('/opt/homebrew', 'bin', 'brew'), args: ['upgrade', '--cask', 'claude-code'] },
    });
  });
  it('a Homebrew formula, Claude’s own installer, npm, and one work does not know', () => {
    expect(claudeInstallOf('/usr/local/Cellar/claude-code/2.1.300/bin/claude').update).toEqual({
      cmd: path.join('/usr/local', 'bin', 'brew'),
      args: ['upgrade', 'claude-code'],
    });
    expect(claudeInstallOf('/Users/me/.local/share/claude/versions/2.1.323')).toMatchObject({
      kind: 'native',
      update: { cmd: '/Users/me/.local/share/claude/versions/2.1.323', args: ['update'] },
    });
    expect(claudeInstallOf('/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js', 'darwin').update).toEqual({
      cmd: path.join('/opt/homebrew', 'bin', 'npm'),
      args: ['install', '-g', '@anthropic-ai/claude-code@latest'],
    });
    expect(claudeInstallOf('/somewhere/odd/claude')).toMatchObject({ kind: 'unknown', update: null });
  });
});

describe('keeping it up to date', () => {
  const io = (over: Partial<ToolUpdateIo> & { versions?: string[] } = {}): ToolUpdateIo & { ran: string[][] } => {
    const versions = [...(over.versions ?? ['2.1.323', '2.1.330'])];
    const ran: string[][] = [];
    let tried: { version: string; at: number } | null = null;
    return {
      ran,
      find: () => '/opt/homebrew/Caskroom/claude-code/2.1.323/claude',
      installed: async () => (versions.length > 1 ? versions.shift()! : versions[0]),
      latest: async () => '2.1.330',
      run: async (cmd, args) => (ran.push([cmd, ...args]), { ok: true, output: '' }),
      tried: () => tried,
      noteTried: (version, at) => void (tried = { version, at }),
      now: () => 1_000_000,
      ...over,
    };
  };

  it('older than npm’s newest: updated the way it was installed, and said so only when the version really changed', async () => {
    const x = io();
    const r = await keepClaudeUpdated(x);
    expect(r).toEqual({ kind: 'updated', from: '2.1.323', to: '2.1.330' });
    expect(x.ran).toEqual([[path.join('/opt/homebrew', 'bin', 'brew'), 'upgrade', '--cask', 'claude-code']]);
    expect(updateCheckText(r)).toContain('2.1.323 → 2.1.330');
  });

  it('up to date: nothing run', async () => {
    const x = io({ versions: ['2.1.330'] });
    expect(await keepClaudeUpdated(x)).toEqual({ kind: 'up-to-date', installed: '2.1.330' });
    expect(x.ran).toEqual([]);
  });

  it('Homebrew’s cask not there yet: said so, and the same version is not tried again for a while', async () => {
    const x = io({ versions: ['2.1.323'] });
    expect(await keepClaudeUpdated(x)).toMatchObject({ kind: 'not-yet', latest: '2.1.330' });
    expect(await keepClaudeUpdated(x)).toMatchObject({ kind: 'waiting' });
    expect(x.ran).toHaveLength(1);
    const later = { ...x, now: () => 1_000_000 + RETRY_SAME_MS + 1 };
    await keepClaudeUpdated(later);
    expect(x.ran).toHaveLength(2);
  });

  it('a failed update says why; nothing on PATH, no version or no answer from npm: nothing run', async () => {
    const failed = io({ versions: ['2.1.323'], run: async () => ({ ok: false, output: 'Error: permission denied' }) });
    const r = await keepClaudeUpdated(failed);
    expect(r).toMatchObject({ kind: 'not-yet' });
    expect(updateCheckText(r)).toContain('the update failed: Error: permission denied');
    for (const over of [{ find: () => null }, { installed: async () => null }, { latest: async () => null }]) {
      const x = io(over as Partial<ToolUpdateIo>);
      expect((await keepClaudeUpdated(x)).kind).toBe('cannot');
      expect(x.ran).toEqual([]);
    }
  });

  it('the newest version comes from npm’s latest tag; a bad answer is none', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ version: '2.1.330' })));
    expect(await latestClaudeVersion(ok as never)).toBe('2.1.330');
    expect(String((ok.mock.calls[0] as unknown[])[0])).toBe('https://registry.npmjs.org/@anthropic-ai%2Fclaude-code/latest');
    expect(await latestClaudeVersion((async () => new Response('{}')) as never)).toBeNull();
    expect(await latestClaudeVersion((async () => new Response('x', { status: 500 })) as never)).toBeNull();
    expect(await latestClaudeVersion((async () => Promise.reject(new Error('offline'))) as never)).toBeNull();
  });
});
