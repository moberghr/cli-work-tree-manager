import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
  isArchiving,
  isRestoring,
  noClaudeBecause,
  onArchivingChange,
  SETTING_UP,
  whileArchiving,
  whileRestoring,
} from '../../../src/core/archive/archiving.js';
import { withDb } from '../../../src/core/platform/db.js';
import { processName } from '../../../src/core/platform/process.js';
import { cancelSetup } from '../../../src/core/worktree/repo-scripts.js';
import { killTree } from '../../functional/fixtures/processes.js';

describe('sessions being archived', () => {
  it('listeners hear the start and the end, a failed archive included; isArchiving holds in between', async () => {
    const heard: Array<[string, string, boolean, boolean]> = [];
    const off = onArchivingChange((id, what, on) => heard.push([id, what, on, what === 'archiving' ? isArchiving(id) : isRestoring(id)]));
    try {
      await whileArchiving('s1', async () => {
        expect(noClaudeBecause(null, 's1')).toBe('This session is being archived.');
      });
      await expect(
        whileArchiving('s2', async () => {
          throw new Error('nope');
        }),
      ).rejects.toThrow('nope');
      await whileRestoring('s5', async () => {
        expect(isRestoring('s5')).toBe(true);
        expect(isArchiving('s5')).toBe(false);
      });
    } finally {
      off();
    }
    expect(heard).toEqual([
      ['s1', 'archiving', true, true],
      ['s1', 'archiving', false, false],
      ['s2', 'archiving', true, true],
      ['s2', 'archiving', false, false],
      ['s5', 'restoring', true, true],
      ['s5', 'restoring', false, false],
    ]);
    await whileArchiving('s3', async () => {});
    expect(heard).toHaveLength(6); // unsubscribed
  });

  it('nothing starts the agent while its setup script runs — a run another live work process watches included; once it ends, as before (SC5)', async () => {
    // Another work process that watches the run (a `dirigent tree` in a terminal): its row is all this process sees.
    const watcher = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      const pid = watcher.pid!;
      const end = Date.now() + 8000;
      while (processName(pid) === null && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      const run = { state: 'running', owner: pid, ownerImage: processName(pid), startedAt: new Date().toISOString(), repos: [] };
      withDb((d) => d.prepare('INSERT OR REPLACE INTO script_runs (session_id, data) VALUES (?, ?)').run('s6', JSON.stringify(run)));

      expect(noClaudeBecause({}, 's6')).toBe(SETTING_UP);
      expect(SETTING_UP).toBe('Setting up: the agent starts when the setup script ends.');
      expect(noClaudeBecause({ archivedAt: '2026-12-01T10:00:00Z' }, 's6')).toMatch(/archived\. Restore it/); // said first
      expect(noClaudeBecause({}, 'another')).toBeNull();

      cancelSetup('s6'); // archived, deleted: the run is over
      expect(noClaudeBecause({}, 's6')).toBeNull();
    } finally {
      killTree(watcher.pid!);
    }
  });

  it("a listener that throws doesn't stop the archive", async () => {
    const off = onArchivingChange(() => {
      throw new Error('listener');
    });
    try {
      await expect(whileArchiving('s4', async () => 'done')).resolves.toBe('done');
    } finally {
      off();
    }
  });
});
