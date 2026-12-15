import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The PTY host is faked: no real agent is ever started here.
const { ensurePty, peekPty } = vi.hoisted(() => ({
  ensurePty: vi.fn(async (..._a: unknown[]): Promise<string | null> => 'ws://host/attach'),
  peekPty: vi.fn((_id: string) => false),
}));
vi.mock('../../../src/core/pty/pty-pool.js', () => ({ ensurePty, peekPty }));

import { promptAfterSetup, startAgentsAfterSetup, startSessionWithPrompt } from '../../../src/core/sessions/session-start.js';
import {
  cancelSetup,
  isSettingUp,
  runSetup,
  setupFailureNote,
  setupLogFile,
  setupState,
  stopSetup,
  type ScriptRun,
} from '../../../src/core/worktree/repo-scripts.js';
import { collectingReporter, withReporter } from '../../../src/core/platform/report.js';
import { pastedImagePath, savePastedImage } from '../../../src/core/sessions/pasted-images.js';
import { readStoreComments } from '../../../src/core/comments/comment-file-store.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import type { WorktreeSession } from '../../../src/core/sessions/session-types.js';
import { killTree, runAll } from '../../functional/fixtures/processes.js';

/**
 * A session's first prompt while its setup script runs (SC5): it waits on the run ('after-setup'), and the agent
 * starts with it — through the (faked) PTY host, once — when the script ends, told what failed after a failed run.
 * Real short scripts: a node probe that exits after a moment with a given code, or sleeps until it is stopped.
 */

const PROBE = `
const fs = require('fs');
const [mode, a, b] = process.argv.slice(2);
if (mode === 'exit') setTimeout(() => process.exit(Number(b)), Number(a));
else if (mode === 'sleep') { fs.writeFileSync(a, String(process.pid)); setTimeout(() => {}, 60000); }
`;

let home: string;
let probe: string;
let off: () => void = () => {};
const pids: number[] = [];
const runs: Promise<unknown>[] = [];
const node = `"${process.execPath}"`;
const exitScript = (ms: number, code: number) => `${node} "${probe}" exit ${ms} ${code}`;
const sleepScript = (pidFile: string) => `${node} "${probe}" sleep "${pidFile}"`;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'session-start-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  probe = path.join(home, 'probe.cjs');
  fs.writeFileSync(probe, PROBE);
  ensurePty.mockReset().mockResolvedValue('ws://host/attach');
  peekPty.mockReset().mockReturnValue(false);
});

afterEach(async () => {
  await runAll([
    () => off(),
    () => {
      for (const p of pids.splice(0)) killTree(p);
    },
    async () => {
      await Promise.allSettled(runs.splice(0));
    },
    () => vi.restoreAllMocks(),
    () => fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  ]);
  off = () => {};
});

async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
}

function session(): WorktreeSession {
  const folder = path.join(home, 'wt', 'web');
  fs.mkdirSync(folder, { recursive: true });
  return { target: 'web', branch: 'feat/x', isGroup: false, paths: [folder], createdAt: '', lastAccessedAt: '' };
}

const configWith = (script: string) => ({ repos: { web: path.join(home, 'src', 'web') }, groups: {}, setupScripts: { web: script } });

/** A setup run of the session in this process, tracked for cleanup. */
function setup(s: WorktreeSession, script: string): Promise<ScriptRun> {
  const p = runSetup(s, configWith(script));
  runs.push(p);
  return p;
}

/** Two images kept as New worktree keeps them: their files. */
function pasted(): string[] {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  return [savePastedImage(png), savePastedImage(png)].map((r) => {
    if (!r.ok) throw new Error(r.error);
    return pastedImagePath(r.id)!;
  });
}

describe('startSessionWithPrompt', () => {
  it('with no setup running: starts the agent in the PTY host with the prompt; one already running gets it queued', async () => {
    off = startAgentsAfterSetup(() => {});
    expect(await startSessionWithPrompt('s1', 'hello')).toBe('started');
    expect(ensurePty).toHaveBeenCalledWith('s1', { initialPrompt: 'hello' });

    peekPty.mockReturnValue(true);
    expect(await startSessionWithPrompt('s1', 'again')).toBe('queued');
    expect(ensurePty).toHaveBeenCalledTimes(1);
    expect(readStoreComments('s1')).toEqual([expect.objectContaining({ side: 'general', status: 'published', body: 'again' })]);
  });

  it('a host that could not be asked is a failed start, never a silent one', async () => {
    ensurePty.mockResolvedValue(null);
    await expect(startSessionWithPrompt('s1', 'hello')).rejects.toThrow('could not start the session');
  });

  it('while its setup script runs: answers after-setup at once and starts nothing; when it ends, the agent starts once with the prompt and its images', async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    const s = session();
    const id = sessionIdFor(s);
    const done = setup(s, exitScript(400, 0));
    const images = pasted();

    expect(await startSessionWithPrompt(id, 'fix the bug', { images })).toBe('after-setup');
    // A second prompt meanwhile: added to the first, never a second start.
    expect(await startSessionWithPrompt(id, 'and add a test')).toBe('after-setup');
    expect(ensurePty).not.toHaveBeenCalled();
    expect(isSettingUp(id)).toBe(true);
    expect(images.every((f) => fs.existsSync(f))).toBe(true); // kept for the start

    expect((await done).state).toBe('done');
    await until(() => changed.mock.calls.length > 0);
    expect(ensurePty).toHaveBeenCalledTimes(1);
    expect(ensurePty).toHaveBeenCalledWith(id, { initialPrompt: 'fix the bug\n\nand add a test', pasteImages: images });
    expect(changed).toHaveBeenCalledWith(id);
    expect(setupState(id)?.pendingStart).toBeUndefined();
    expect(images.every((f) => fs.existsSync(f))).toBe(true); // the host removes them once pasted
  });

  it('after a failed setup the agent still starts, its prompt saying which repo failed, with what code, and where the log is', async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    const s = session();
    const id = sessionIdFor(s);
    const done = setup(s, exitScript(200, 3));
    expect(await startSessionWithPrompt(id, 'go')).toBe('after-setup');
    const run = await done;
    expect(run.state).toBe('failed');
    await until(() => changed.mock.calls.length > 0);
    const prompt = (ensurePty.mock.calls[0][1] as { initialPrompt: string }).initialPrompt;
    expect(prompt.startsWith('go\n\nNote from Dirigent:')).toBe(true);
    expect(prompt).toContain('web: exited with code 3');
    expect(prompt).toContain(setupLogFile(id));
  });

  it("the user's Stop: the agent that waited starts once its script has exited, told the setup was stopped", async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    const s = session();
    const id = sessionIdFor(s);
    const pidFile = path.join(home, 'sleep.pid');
    void setup(s, sleepScript(pidFile));
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8') !== '');
    pids.push(Number(fs.readFileSync(pidFile, 'utf-8')));
    expect(await startSessionWithPrompt(id, 'go')).toBe('after-setup');
    stopSetup(id);
    await until(() => changed.mock.calls.length > 0);
    expect(ensurePty).toHaveBeenCalledTimes(1);
    expect((ensurePty.mock.calls[0][1] as { initialPrompt: string }).initialPrompt).toContain('stopped before it finished');
  });

  it('a run that failed before the start arrived (a fork awaiting its summary): the first start is told what failed, once; a new run clears it', async () => {
    off = startAgentsAfterSetup(() => {});
    const s = session();
    const id = sessionIdFor(s);
    const failed = await setup(s, exitScript(100, 3));
    expect(failed.state).toBe('failed');
    const note = setupFailureNote(failed)!;

    expect(await startSessionWithPrompt(id, 'go')).toBe('started');
    expect(ensurePty).toHaveBeenLastCalledWith(id, { initialPrompt: `go\n\n${note}` });
    // Told once: a later start (its agent exited meanwhile) is not told again.
    expect(await startSessionWithPrompt(id, 'again')).toBe('started');
    expect(ensurePty).toHaveBeenLastCalledWith(id, { initialPrompt: 'again' });

    // A new run clears it; a prompt that already says it (`dirigent fork` adds it itself) is not told twice.
    const second = await setup(s, exitScript(100, 3));
    const prompt = `fork\n\n${setupFailureNote(second)!}`;
    expect(await startSessionWithPrompt(id, prompt)).toBe('started');
    expect(ensurePty).toHaveBeenLastCalledWith(id, { initialPrompt: prompt });
    expect(await startSessionWithPrompt(id, 'later')).toBe('started');
    expect(ensurePty).toHaveBeenLastCalledWith(id, { initialPrompt: 'later' });
  });

  it('a start the setup starter made after a failed run told the note: a later start is not told it again', async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    const s = session();
    const id = sessionIdFor(s);
    const done = setup(s, exitScript(200, 3));
    expect(await startSessionWithPrompt(id, 'go')).toBe('after-setup');
    await done;
    await until(() => changed.mock.calls.length > 0);
    expect(ensurePty).toHaveBeenCalledTimes(1);
    expect((ensurePty.mock.calls[0][1] as { initialPrompt: string }).initialPrompt).toContain('web: exited with code 3');
    expect(await startSessionWithPrompt(id, 'again')).toBe('started');
    expect(ensurePty).toHaveBeenLastCalledWith(id, { initialPrompt: 'again' });
  });

  it('a start that fails after setup is reported, its pasted images removed, and told as a change', async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    ensurePty.mockRejectedValue(new Error('the PTY host is down'));
    const s = session();
    const id = sessionIdFor(s);
    const reports = collectingReporter();
    const images = pasted();
    await withReporter(reports, async () => {
      const done = setup(s, exitScript(200, 0));
      expect(await startSessionWithPrompt(id, 'go', { images })).toBe('after-setup');
      await done;
      await until(() => changed.mock.calls.length > 0);
    });
    // Not in the history here: named by its id.
    expect(reports.errors()).toEqual([`The agent of ${id} did not start after its setup script: the PTY host is down`]);
    expect(images.some((f) => fs.existsSync(f))).toBe(false);
  });

  it('a start that fails after setup keeps its prompt: posted as a note, with what failed, for the agent’s next start', async () => {
    const changed = vi.fn((_id: string) => {});
    off = startAgentsAfterSetup(changed);
    ensurePty.mockRejectedValue(new Error('the PTY host is down'));
    const s = session();
    const id = sessionIdFor(s);
    const reports = collectingReporter();
    await withReporter(reports, async () => {
      const done = setup(s, exitScript(200, 3));
      expect(await startSessionWithPrompt(id, 'fix the bug')).toBe('after-setup');
      await done;
      await until(() => changed.mock.calls.length > 0);
    });
    expect(reports.errors()).toHaveLength(1);
    const notes = readStoreComments(id);
    expect(notes).toEqual([expect.objectContaining({ side: 'general', status: 'published', author: 'user' })]);
    expect(notes[0].body.startsWith('fix the bug\n\nNote from Dirigent:')).toBe(true);
    expect(notes[0].body).toContain('web: exited with code 3');
    expect(changed).toHaveBeenCalledWith(id);
  });

  it('in a process that starts no agents after setup (a CLI), a start does not wait: the PTY host decides (it refuses while setting up)', async () => {
    const s = session();
    const id = sessionIdFor(s);
    const pidFile = path.join(home, 'cli.pid');
    void setup(s, sleepScript(pidFile));
    await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf-8') !== '');
    pids.push(Number(fs.readFileSync(pidFile, 'utf-8')));
    expect(await startSessionWithPrompt(id, 'go')).toBe('started');
    expect(ensurePty).toHaveBeenCalledWith(id, { initialPrompt: 'go' });
    cancelSetup(id);
  });

  it('with no setup script, nothing changes', async () => {
    off = startAgentsAfterSetup(() => {});
    const s = session();
    const id = sessionIdFor(s);
    const run = await runSetup(s, { repos: { web: path.join(home, 'src', 'web') }, groups: {} });
    expect(run).toMatchObject({ state: 'done', repos: [] });
    expect(await startSessionWithPrompt(id, 'go')).toBe('started');
  });
});

describe('promptAfterSetup', () => {
  const run = (over: Partial<ScriptRun>): ScriptRun => ({ state: 'done', startedAt: '', repos: [], ...over });

  it('a run that did not fail leaves the prompt as it is; a failed one adds its note after it, or is the note alone', () => {
    expect(promptAfterSetup({ prompt: 'go' }, run({}))).toBe('go');
    const failed = run({ state: 'failed', log: '/l/setup.log', repos: [{ alias: 'api', command: 'npm ci', exitCode: 1 }] });
    const note = setupFailureNote(failed)!;
    expect(promptAfterSetup({ prompt: 'go' }, failed)).toBe(`go\n\n${note}`);
    expect(promptAfterSetup({ prompt: '  ' }, failed)).toBe(note);
  });
});
