import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sessionFolder, sessionFolderGone } from '../../../src/core/sessions/session-folder.js';

describe('sessionFolder — where its agent works', () => {
  it('a worktree is its own folder; a group is the folder above its repos; none without a path', () => {
    expect(sessionFolder({ paths: [path.join('wt', 'api', 'feat-x')] })).toBe(path.join('wt', 'api', 'feat-x'));
    expect(sessionFolder({ paths: [path.join('wt', 'shop', 'feat-y', 'backend')], isGroup: true })).toBe(path.join('wt', 'shop', 'feat-y'));
    expect(sessionFolder({ paths: [] })).toBeNull();
  });
});

describe('sessionFolderGone (reported: a removed worktree read "Asleep" and its tab tried to start Claude in it)', () => {
  it('gone when that folder is not on disk, back when it is; a session with no path is not "gone"', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-folder-'));
    try {
      const dir = path.join(root, 'feat-x');
      expect(sessionFolderGone({ paths: [dir] })).toBe(true);
      fs.mkdirSync(dir);
      expect(sessionFolderGone({ paths: [dir] })).toBe(false);
      // A group: its own folder decides, whatever one repo in it says.
      expect(sessionFolderGone({ paths: [path.join(dir, 'backend')], isGroup: true })).toBe(false);
      expect(sessionFolderGone({ paths: [path.join(root, 'gone', 'backend')], isGroup: true })).toBe(true);
      expect(sessionFolderGone({ paths: [] })).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
