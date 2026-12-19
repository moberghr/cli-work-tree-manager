import { describe, expect, it } from 'vitest';
import { SetupProgressBoard, SetupProgressTracker } from '../../../src/core/worktree/setup-progress.js';

const ALIASES = ['api', 'web', 'docs'];

describe('SetupProgressTracker', () => {
  it('names what it is doing before any repo starts, with no count; a single repo has no bar', () => {
    expect(new SetupProgressTracker().progress()).toEqual({ text: 'Setting up', log: [] });
    expect(new SetupProgressTracker(['api']).progress()).toEqual({ text: 'Setting up', log: [] });
    // No count before the first repo's turn: the fetch and the preparing have none to give (the bar just moves).
    expect(new SetupProgressTracker(ALIASES).progress()).toEqual({ text: 'Preparing 3 repos', log: [] });
  });

  it('keeps every step in a log, so a quick one is never lost between two asks', () => {
    const t = new SetupProgressTracker(ALIASES);
    t.feed('Creating group worktree: big/feat/x\nDirectory: /w/big\n\nFetching 3 repos…\n');
    t.feed('  Fetched web (1 of 3)\n  Could not fetch docs (2 of 3): it will fetch for itself\n  Fetched api (3 of 3)\n');
    t.feed('[api] (api-repo):\n  Pulling latest changes for main repo (on main)...\n  Created new branch feat/x from main\n');
    t.feed('  Created worktree: /w/big/feat-x/api-repo\n  api ready (1 of 3)\n[web] (web-repo):\n');
    expect(t.progress()).toEqual({
      text: 'Creating worktree for web',
      current: 'web',
      done: 1,
      total: 3,
      log: [
        { kind: 'info', text: 'Creating group worktree big/feat/x' },
        { kind: 'info', text: 'Fetching 3 repos from their remotes' },
        { kind: 'done', text: 'Fetched web (1 of 3)' },
        { kind: 'warn', text: 'Could not fetch docs (2 of 3): it will fetch for itself' },
        { kind: 'done', text: 'Fetched api (3 of 3)' },
        { kind: 'step', text: 'api' },
        { kind: 'info', text: 'Pulling latest changes for main repo (on main)...' },
        { kind: 'done', text: 'Created new branch feat/x from main' },
        { kind: 'done', text: 'Created worktree api-repo' },
        { kind: 'done', text: 'api ready (1 of 3)' },
        { kind: 'step', text: 'web' },
      ],
    });
  });

  it('reads a line that arrives in pieces, and leaves out what tells nothing', () => {
    const t = new SetupProgressTracker(ALIASES);
    t.feed('[ap');
    expect(t.progress().current).toBeUndefined();
    t.feed('i] (api-repo):\n');
    expect(t.progress().text).toBe('Creating worktree for api');
    t.feed('work-setup-warnings []\nWorktree path: /x\n');
    expect(t.progress().log).toEqual([{ kind: 'step', text: 'api' }]);
  });

  it('counts a repo only when it says it is ready: 10 repos, 10% each, the last one included', () => {
    const aliases = Array.from({ length: 10 }, (_, i) => `r${i + 1}`);
    const t = new SetupProgressTracker(aliases);
    expect(t.progress().done).toBeUndefined();
    aliases.forEach((a, i) => {
      t.feed(`[${a}] (${a}):\n`);
      expect(t.progress()).toMatchObject({ done: i, total: 10, current: a });
      t.feed(`  Created worktree: /w/${a}\n  ${a} ready (${i + 1} of 10)\n`);
      expect(t.progress()).toMatchObject({ done: i + 1, total: 10 });
      expect(t.progress().current).toBeUndefined();
    });
    expect(t.progress().text).toBe('Finishing up');
  });

  it('says how many fetches have landed while the fetch runs, with no count for the bar yet', () => {
    const t = new SetupProgressTracker(ALIASES);
    t.feed('Fetching 3 repos…\n  Fetched web (1 of 3)\n  Could not fetch docs (2 of 3): it will fetch for itself\n');
    expect(t.progress().text).toBe('Fetching repos from their remotes (2 of 3)');
    expect(t.progress().done).toBeUndefined();
  });

  it('a repo the project does not list still counts; the log keeps only the latest lines', () => {
    const t = new SetupProgressTracker(['a', 'b']);
    t.feed('[a] (a):\n  a ready (1 of 2)\n[b] (b):\n  b ready (2 of 2)\n[c] (c):\n');
    expect(t.progress()).toMatchObject({ done: 2, total: 3, current: 'c' });
    const many = new SetupProgressTracker(['a', 'b']);
    for (let i = 0; i < 500; i++) many.feed(`line ${i}\n`);
    const log = many.progress().log;
    expect(log).toHaveLength(80);
    expect(log.at(-1)!.text).toBe('line 499');
  });
});

describe('SetupProgressBoard', () => {
  it('keeps a creation under its id while it runs, then lets it go', () => {
    const board = new SetupProgressBoard();
    expect(board.get('op1')).toBeNull();
    const feed = board.start('op1', ['a', 'b', 'c', 'd']);
    feed('[api] (api):\n');
    expect(board.get('op1')).toMatchObject({ text: 'Creating worktree for api', total: 4 });
    expect(board.get('other')).toBeNull();
    board.finish('op1');
    expect(board.get('op1')).toBeNull();
  });
});
