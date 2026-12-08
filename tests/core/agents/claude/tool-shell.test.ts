import { describe, expect, it } from 'vitest';
import { claudeToolShell } from '../../../../src/core/agents/claude/tool-shell.js';

describe('Claude Code’s tool shells', () => {
  it('are known by their snapshot, and say the command they run (measured on 2.1.323)', () => {
    const cmd =
      "/bin/zsh -c source /Users/me/.claude-admin/shell-snapshots/snapshot-zsh-1795-abc.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval 'dotnet run --project Clanstvo.Api --launch-profile http' < /dev/null && pwd -P >| /tmp/claude-f0ab-cwd";
    expect(claudeToolShell(cmd)).toBe('dotnet run --project Clanstvo.Api --launch-profile http');
  });

  it('undoes the quoting of a quote, and keeps one line', () => {
    const cmd =
      "/bin/bash -c source /home/me/.claude/shell-snapshots/snapshot-bash-1.sh && eval 'echo '\"'\"'hi'\"'\"'\\012sleep 5' < /dev/null";
    expect(claudeToolShell(cmd)).toBe("echo 'hi'");
  });

  it('anything else is not one: an MCP server, a plain shell', () => {
    expect(claudeToolShell('node /Users/me/.npm/_npx/x/node_modules/.bin/mcp-server-atlassian')).toBeNull();
    expect(claudeToolShell('/bin/zsh -l')).toBeNull();
  });
});
