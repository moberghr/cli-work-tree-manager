import { describe, expect, it } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';

describe('Claude started with more folders of its own', () => {
  const tool = { cmd: 'claude', baseArgs: ['--model', 'opus'], resumeFlag: '--continue' } as never;
  it('is `--add-dir <folder>` each, after what it had', () => {
    expect(claudeAgent.launch.withFolders!(tool, ['/a', '/b']).baseArgs).toEqual(['--model', 'opus', '--add-dir', '/a', '--add-dir', '/b']);
  });
  it('never twice (a restored tool may have them already), and none: the same tool', () => {
    const once = claudeAgent.launch.withFolders!(tool, ['/a']);
    expect(claudeAgent.launch.withFolders!(once, ['/a']).baseArgs).toEqual(['--model', 'opus', '--add-dir', '/a']);
    expect(claudeAgent.launch.withFolders!(tool, [])).toBe(tool);
  });
});
