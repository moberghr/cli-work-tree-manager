import { beforeEach, describe, expect, it, vi } from 'vitest';

// acli, answering as it is told to: signed in, or failing with acli's own words.
const acli = vi.hoisted(() => ({
  calls: [] as string[][],
  auth: { err: null as (Error & { code?: unknown; killed?: boolean }) | null, stdout: 'Site: example.atlassian.net\n', stderr: '' },
}));
vi.mock('node:child_process', () => ({
  execFile: (_cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, stdout: string, stderr: string) => void) => {
    acli.calls.push(args);
    if (args.includes('auth')) return cb(acli.auth.err, acli.auth.stdout, acli.auth.stderr);
    cb(null, '[]', '');
  },
}));

const { fetchJiraPane, fetchMyIssuesOrThrow, lastAcliProbe, lastAcliProbeAt, onAcliState, probeAcli, resetAcliProbe } =
  await import('../../../src/core/jira/jira.js');
const { AcliDownError } = await import('../../../src/core/jira/acli-state.js');
const { jiraSource } = await import('../../../src/core/issues/jira-source.js');

/** The probe of acli that everything about Jira shares: it says why, and whoever asked last is what the others see. */
const signOut = () => {
  acli.auth = {
    err: Object.assign(new Error('Command failed'), { code: 1 }),
    stdout: '',
    stderr: "✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n",
  };
};
beforeEach(() => {
  acli.calls.length = 0;
  acli.auth = { err: null, stdout: 'Site: example.atlassian.net\n', stderr: '' };
  resetAcliProbe();
  onAcliState(null);
});

describe('the probe', () => {
  it('signed out: says so (acli’s stderr is read), and the issue list, the watch and the connector carry the reason and the fix', async () => {
    signOut();
    expect(await probeAcli()).toEqual({ available: false, state: 'signed-out', siteUrl: '', detail: 'signed out' });
    expect(await fetchJiraPane()).toEqual({ available: false, issues: [], state: 'signed-out', detail: 'signed out' });
    const err = await fetchMyIssuesOrThrow().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AcliDownError);
    expect((err as Error).message).toBe('Jira: signed out');
    expect(await jiraSource().mine()).toMatchObject({
      available: false,
      state: 'signed-out',
      detail: 'signed out',
      fix: { command: 'acli jira auth login --web', login: true },
    });
    // Nothing was searched for while signed out.
    expect(acli.calls.some((a) => a.includes('search'))).toBe(false);
  });

  it('signed in: connected, and nothing to fix', async () => {
    expect(await probeAcli()).toMatchObject({ available: true, state: 'connected', siteUrl: 'https://example.atlassian.net' });
    expect(await jiraSource().mine()).toMatchObject({ available: true, state: 'connected' });
    expect((await jiraSource().mine()).fix).toBeUndefined();
  });

  it('the last answer is shared while fresh (Settings never disagrees with the Issues tab); older than asked for: a new probe', async () => {
    expect(lastAcliProbeAt()).toBeNull();
    await probeAcli();
    expect(lastAcliProbeAt()).not.toBeNull();
    const before = acli.calls.length;
    signOut();
    expect((await lastAcliProbe(60_000)).state).toBe('connected'); // the kept one
    expect(acli.calls.length).toBe(before);
    expect((await lastAcliProbe(-1)).state).toBe('signed-out'); // too old: asked again
  });

  it('whoever probes, a change of state is told once (the first probe too); the same state again is not', async () => {
    const heard: string[] = [];
    onAcliState((p) => void heard.push(p.state));
    await probeAcli();
    await probeAcli();
    expect(heard).toEqual(['connected']);
    signOut();
    await fetchJiraPane();
    await probeAcli();
    expect(heard).toEqual(['connected', 'signed-out']);
  });

  it('a listener that throws does not fail the probe', async () => {
    onAcliState(() => {
      throw new Error('listener');
    });
    expect((await probeAcli()).state).toBe('connected');
  });
});
