import { describe, expect, it } from 'vitest';
import { claudeAgent } from '../../../../src/core/agents/claude/adapter.js';
import { buildAiLaunchArgs } from '../../../../src/core/platform/ai-launcher.js';

describe('Claude started with more folders of its own', () => {
  const tool = { cmd: 'claude', baseArgs: ['--model', 'opus'], resumeFlag: '--continue', promptFileFlag: '', promptFlag: '' } as never;
  it('is `--add-dir=<folder>` each, one argument, after what it had', () => {
    expect(claudeAgent.launch.withFolders!(tool, ['/a', '/b']).baseArgs).toEqual(['--model', 'opus', '--add-dir=/a', '--add-dir=/b']);
  });
  it('reported: the first prompt is never taken for another folder (`--add-dir` takes any number)', () => {
    const { args } = buildAiLaunchArgs(claudeAgent.launch.withFolders!(tool, ['/scratch']), { initialPrompt: 'You were started by…' });
    expect(args.slice(-2)).toEqual(['--add-dir=/scratch', 'You were started by…']);
    expect(args).not.toContain('--add-dir');
  });
  it('never twice (a restored tool may have them already, in either form), and none: the same tool', () => {
    const once = claudeAgent.launch.withFolders!(tool, ['/a']);
    expect(claudeAgent.launch.withFolders!(once, ['/a']).baseArgs).toEqual(['--model', 'opus', '--add-dir=/a']);
    expect(claudeAgent.launch.withFolders!(once, ['/a'])).toBe(once);
    expect(claudeAgent.launch.withFolders!(tool, [])).toBe(tool);
    // Stored by 2.23.x as a pair: made one argument.
    const old = { ...(tool as object), baseArgs: ['--add-dir', '/a', '--model', 'opus'] } as never;
    expect(claudeAgent.launch.withFolders!(old, ['/a']).baseArgs).toEqual(['--add-dir=/a', '--model', 'opus']);
  });
  it("leaves the user's own `--add-dir` alone", () => {
    const mine = { ...(tool as object), baseArgs: ['--add-dir', '/mine'] } as never;
    expect(claudeAgent.launch.withFolders!(mine, ['/a']).baseArgs).toEqual(['--add-dir', '/mine', '--add-dir=/a']);
  });
});
