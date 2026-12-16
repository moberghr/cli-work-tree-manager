import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyboard, setKeyPlatform, takeKeysConfig } from '../../src/web/src/state/keyboard.js';
import type { DevServerState, SessionSummary } from '../../src/web/src/api/client.js';
import { contextFooter, sessionHeaderItems, type HeaderMenuActions } from '../../src/web/src/state/session-header-menu.js';
import { prNeedsLine } from '../../src/web/src/state/pr-tab.js';

// A leader set, so the session actions have keys to show (by default they have none: the palette runs them).
// Read as on Windows/Linux whatever runs the test: on a Mac the labels are ⌃ (the host's platform leaked in).
beforeEach(() => {
  setKeyPlatform(false);
  takeKeysConfig({ leader: 'Ctrl+Space', labels: 'auto', bind: {} });
});
afterEach(() => resetKeyboard());

const session = (over: Partial<SessionSummary> = {}) => ({ id: 's1', target: 'api', branch: 'feat/x', ...over }) as SessionSummary;
const actions = (): HeaderMenuActions => ({
  openTerminal: vi.fn(),
  reconnectTerminal: vi.fn(),
  ship: vi.fn(),
  catchUp: vi.fn(),
  copyReply: vi.fn(),
  timeline: vi.fn(),
  sendPrompt: vi.fn(),
  notes: vi.fn(),
  devStart: vi.fn(),
  devStop: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
});
const dev = (over: Partial<DevServerState> = {}): DevServerState => ({
  port: 3028,
  listening: false,
  url: null,
  command: 'npm run dev',
  repo: 'api',
  running: null,
  ...over,
});
const labels = (s: SessionSummary, d: DevServerState | null) => sessionHeaderItems(s, d, actions()).map((i) => i.label + (i.hint ?? ''));

describe('session header ⋯ menu', () => {
  it("Copy Claude's last reply (no key: the palette's) is there for every session, after Catch me up", () => {
    for (const s of [session(), session({ archivedAt: '2026-10-01T00:00:00Z' })]) {
      const a = actions();
      const items = sessionHeaderItems(s, null, a);
      const i = items.findIndex((x) => x.label === 'Copy Claude’s last reply');
      expect(items[i - 1].label).toBe('Catch me up');
      expect(items[i].hint ?? '').toBe('');
      items[i].run();
      expect(a.copyReply).toHaveBeenCalled();
    }
  });

  it('Reconnect terminal (no key) comes first, beside Open in terminal; an archived session has neither', () => {
    const a = actions();
    const items = sessionHeaderItems(session(), null, a);
    expect(items.slice(0, 2).map((i) => `${i.label} ${i.hint ?? ''}`.trim())).toEqual([
      'Reconnect terminal',
      'Open in terminal Ctrl+Space then T',
    ]);
    items[0].run();
    expect(a.reconnectTerminal).toHaveBeenCalled();
    expect(labels(session({ archivedAt: '2026-10-01T00:00:00Z' }), null).some((l) => l.startsWith('Reconnect'))).toBe(false);
  });

  it('a running dev server is stopped from it; one with no command and nothing running is left out', () => {
    expect(labels(session(), dev({ running: { pid: 1, startedAt: '' } }))).toContain('Stop dev server:3028 · Ctrl+Space then D');
    expect(labels(session(), dev({ command: null })).some((l) => l.includes('dev server'))).toBe(false);
    expect(labels(session(), dev({ port: null })).some((l) => l.includes('dev server'))).toBe(false);
    expect(labels(session(), null).some((l) => l.includes('dev server'))).toBe(false);
  });

  it('Notes says when there is one; Delete is red, Rename starts the group', () => {
    const items = sessionHeaderItems(session({ hasNote: true }), null, actions());
    expect(items.find((i) => i.label.startsWith('Notes'))!.label).toBe('Notes •');
    expect(items.find((i) => i.label === 'Delete…')!.danger).toBe(true);
    expect(items.find((i) => i.label === 'Rename')!.separated).toBe(true);
  });

  it('each item runs its own action', () => {
    const a = actions();
    for (const i of sessionHeaderItems(session(), dev(), a)) i.run();
    for (const fn of Object.values(a).filter((f) => f !== a.devStop)) expect(fn).toHaveBeenCalledTimes(1);
    expect(a.devStop).not.toHaveBeenCalled();
  });

  it('Add a repo… (Leader A) for a session folder only, never an archived one', () => {
    const items = (s: SessionSummary) =>
      sessionHeaderItems(s, null, { ...actions(), addRepo: vi.fn() }).map((i) => i.label + (i.hint ?? ''));
    expect(items(session({ isGroup: true, folder: true }))).toContain('Add a repo…Ctrl+Space then A');
    expect(items(session({ isGroup: false, folder: false }))).not.toContain('Add a repo…Ctrl+Space then A');
    expect(items(session({ isGroup: true, folder: true, archivedAt: '2026-10-01T00:00:00Z' }))).not.toContain(
      'Add a repo…Ctrl+Space then A',
    );
  });

  it('footer: how full the conversation is, when known', () => {
    expect(contextFooter(session({ context: { used: 168_400, window: 200_000 } } as Partial<SessionSummary>))).toBe(
      'Context 84% · 168k of 200k tokens',
    );
    expect(contextFooter(session())).toBeUndefined();
  });
});

describe('Needs you (the header line, from the session row: no fetch)', () => {
  const pr = (repo: string, number: number, kind: string) => ({ repo, number, url: `u${number}`, kind });
  it("says what waits on GitHub: drafts to post, open threads, a PR's failing checks, conflict or merge — the rail badge's list", () => {
    expect(
      prNeedsLine({
        openReviewThreads: 6,
        replyDrafts: 2,
        prStage: {
          kind: 'checks_failing',
          text: '',
          key: '',
          prs: [pr('frontend', 1927, 'checks_failing'), pr('backend', 3509, 'in_review')],
        },
        isGroup: true,
      } as never),
    ).toBe('2 replies to post · 6 open review threads · frontend #1927 checks failing');
    expect(
      prNeedsLine({ openReviewThreads: 1, prStage: { kind: 'conflict', text: '', key: '', prs: [pr('api', 7, 'conflict')] } } as never),
    ).toBe('1 open review thread · #7 merge conflict');
    // Ready to merge is something you do too (it was left out, so the line and the rail disagreed).
    expect(prNeedsLine({ prStage: { kind: 'ready', text: '', key: '', prs: [pr('api', 9, 'ready')] } } as never)).toBe('#9 ready to merge');
    // A finished turn to review is the Diff's, not GitHub's: not on this line.
    const unseen = { state: 'idle', seen: false, since: new Date().toISOString(), updatedAt: new Date().toISOString() };
    expect(prNeedsLine({ attention: unseen } as never)).toBeNull();
    expect(prNeedsLine({ attention: unseen, replyDrafts: 1 } as never)).toBe('1 reply to post');
  });

  it("a draft's failing checks count too: its stage says draft, its checks say failing", () => {
    expect(
      prNeedsLine({ prStage: { kind: 'draft', text: '', key: '', prs: [{ ...pr('api', 7, 'draft'), checks: 'fail' }] } } as never),
    ).toBe('#7 checks failing');
    // …not a merged one's.
    expect(
      prNeedsLine({ prStage: { kind: 'merged', text: '', key: '', prs: [{ ...pr('api', 7, 'merged'), checks: 'fail' }] } } as never),
    ).toBeNull();
  });

  it('nothing waiting (a PR in review, checks running): nothing', () => {
    expect(prNeedsLine({ prStage: { kind: 'in_review', text: '', key: '', prs: [pr('api', 7, 'in_review')] } } as never)).toBeNull();
    expect(prNeedsLine({})).toBeNull();
  });
});

describe('Keep after its PR merges, from the header too', () => {
  it('after Ship, with the way back once kept; not without the action, never for an archived session', () => {
    const keep = vi.fn();
    const off = sessionHeaderItems(session(), null, { ...actions(), keep });
    const at = off.findIndex((i) => i.label.startsWith('Ship'));
    expect(off[at + 1].label).toBe('Keep after its PR merges');
    off[at + 1].run();
    expect(keep).toHaveBeenLastCalledWith(true);
    const on = sessionHeaderItems(session({ keepAfterMerge: true }), null, { ...actions(), keep });
    const kept = on.find((i) => i.label === 'Archive after its PR merges')!;
    kept.run();
    expect(keep).toHaveBeenLastCalledWith(false);
    const has = (items: Array<{ label: string }>) => items.some((i) => i.label.includes('PR merges'));
    expect(has(sessionHeaderItems(session(), null, actions()))).toBe(false);
    expect(has(sessionHeaderItems(session({ archivedAt: '2026-11-01T00:00:00Z' }), null, { ...actions(), keep }))).toBe(false);
  });

  it('Focus mode, with its key, for any session; once on, the way out', () => {
    const toggle = vi.fn();
    const item = (on: boolean, over: Partial<SessionSummary> = {}) =>
      sessionHeaderItems(session(over), null, { ...actions(), focus: { on, toggle } }).find((i) => /focus mode/i.test(i.label))!;
    expect(item(false)).toMatchObject({ label: 'Focus mode: only this session', hint: 'Alt+H' });
    expect(item(true).label).toBe('Leave focus mode');
    expect(item(false, { archivedAt: '2026-11-01T00:00:00Z' })).toBeDefined();
    item(false).run();
    expect(toggle).toHaveBeenCalled();
    expect(sessionHeaderItems(session(), null, actions()).some((i) => /focus mode/i.test(i.label))).toBe(false);
  });

  it('Processes… is offered for a live session when the header can open it', () => {
    const processes = vi.fn();
    const items = sessionHeaderItems(session(), null, { ...actions(), processes });
    items.find((i) => i.label === 'Processes…')!.run();
    expect(processes).toHaveBeenCalled();
    expect(sessionHeaderItems(session(), null, actions()).some((i) => i.label === 'Processes…')).toBe(false);
    expect(
      sessionHeaderItems(session({ archivedAt: '2026-11-01T00:00:00Z' }), null, { ...actions(), processes }).some(
        (i) => i.label === 'Processes…',
      ),
    ).toBe(false);
  });
});

describe('Restart Claude (asked for: a way to restart a session from the app, to pick up changes)', () => {
  it('says what happened: restarted now, after its turn, refused, or not running', async () => {
    const { restartNote } = await import('../../src/web/src/state/agent-restart-view.js');
    expect(restartNote({ now: ['s1'], later: [], failed: [] }, 's1').text).toContain('Its Claude restarted');
    expect(restartNote({ now: [], later: ['s1'], failed: [] }, 's1').text).toContain('restarts when this turn ends');
    expect(restartNote({ now: [], later: [], failed: [{ id: 's1', error: 'no host' }] }, 's1')).toEqual({
      text: 'Couldn’t restart its Claude: no host',
      error: true,
    });
    expect(restartNote({ now: ['other'], later: [], failed: [] }, 's1').text).toContain('is not running');
  });
});
