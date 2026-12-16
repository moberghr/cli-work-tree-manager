// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionAttention, SessionSummary } from '../../src/web/src/api/client.js';
import { InboxTab, inboxRestLine } from '../../src/web/src/components/Dashboard/tabs/InboxTab.js';
import { SessionRail } from '../../src/web/src/components/Dashboard/SessionRail.js';
import { TopNav } from '../../src/web/src/components/Dashboard/TopNav.js';
import { ContextChip, OverlapChip, formatTokens } from '../../src/web/src/components/Dashboard/SessionBits.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
function att(state: SessionAttention['state'], seen: boolean, mins: number, summary?: string): SessionAttention {
  return { state, seen, since: minsAgo(mins), updatedAt: minsAgo(mins), summary, stale: false };
}
function session(id: string, attention: SessionAttention | null, lastAccessMins = 100): SessionSummary {
  return {
    id,
    target: 'repo',
    branch: id,
    isGroup: false,
    paths: [`/wt/${id}`],
    createdAt: minsAgo(1000),
    lastAccessedAt: minsAgo(lastAccessMins),
    attention,
    activityState: 'stale',
  };
}

const SESSIONS = [
  session('working-a', att('working', true, 2, 'Refactoring the ledger')),
  session('blocked-new', att('needs_input', false, 1, 'Claude needs your permission to use Bash')),
  session('quiet', att('idle', true, 30)),
  session('done', att('idle', false, 10, 'Added the endpoint and tests')),
  session('blocked-old', att('needs_input', false, 8, 'Claude needs your permission to use Edit')),
  session('untracked', null, 1),
];

const text = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('InboxTab', () => {
  it('only what wants you, in inbox order; the rest is one line pointing to the rail', () => {
    act(() => root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession: () => {} })));
    const sections = [...container.querySelectorAll('.wd-inbox-section')];
    expect(sections.map((s) => text(s.querySelector('h2')))).toEqual(['Needs your input · 2', 'Done · 1']);
    const branches = [...container.querySelectorAll('.wd-inbox-branch')].map((b) => b.textContent);
    expect(branches).toEqual(['blocked-old', 'blocked-new', 'done']);
    expect(text(container.querySelector('h1'))).toBe('Inbox 3 need you');
    expect(text(container)).not.toContain('Press n');
    expect(text(container)).toContain('Claude needs your permission to use Edit');
    expect(text(container.querySelector('.wd-inbox-since'))).toBe('8m');
    expect(text(container.querySelector('.wd-inbox-rest'))).toBe("1 working, 2 quiet — they're in the list on the left."); // the untracked one is in the rail too
  });

  it('the cue’s sound: its switch in the header, beside the notifications, off by default', () => {
    localStorage.removeItem('work-web:cue-sound');
    act(() => root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession: () => {} })));
    const sw = container.querySelector('.wd-tab-header .wd-cue-switch')!;
    expect(text(sw)).toBe('Play a sound when a session needs you');
    expect(sw.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  });

  it('a session in the background is counted apart in the closing line, never in a section or the count', () => {
    const bg = { ...att('working', true, 3), background: { what: '/code-review' } };
    const sessions = [...SESSIONS, session('bg', bg)];
    act(() => root.render(createElement(InboxTab, { sessions, onOpenSession: () => {} })));
    const sections = [...container.querySelectorAll('.wd-inbox-section')];
    expect(sections.map((s) => text(s.querySelector('h2')))).toEqual(['Needs your input · 2', 'Done · 1']);
    expect(text(container.querySelector('h1'))).toBe('Inbox 3 need you');
    expect(text(container.querySelector('.wd-inbox-rest'))).toBe("1 working, 1 in background, 2 quiet — they're in the list on the left.");
  });

  it('an idle session with a background command running counts as in background, not quiet', () => {
    const cmd = { ...att('idle', true, 3), background: { what: 'npm run dev', command: true } };
    act(() => root.render(createElement(InboxTab, { sessions: [...SESSIONS, session('cmd', cmd)], onOpenSession: () => {} })));
    expect(text(container.querySelector('h1'))).toBe('Inbox 3 need you');
    expect(text(container.querySelector('.wd-inbox-rest'))).toBe("1 working, 1 in background, 2 quiet — they're in the list on the left.");
  });

  it('a session with a color: a square before its name', () => {
    act(() =>
      root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession: () => {}, layout: { places: { done: { color: 'red' } } } })),
    );
    const marks = [...container.querySelectorAll('.wd-inbox-name')].map(
      (n) => n.querySelector('.wd-color-mark')?.getAttribute('title') ?? null,
    );
    expect(marks).toEqual([null, null, 'Red']);
  });

  it('one action a row: Open for a question, Review for finished work', () => {
    act(() => root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession: () => {} })));
    const actions = [...container.querySelectorAll('.wd-inbox-actions')].map((a) =>
      [...a.querySelectorAll(':scope > button')].map((b) => b.textContent),
    );
    expect(actions).toEqual([['Open'], ['Open'], ['Review']]);
  });

  it('what waits on you (review threads, replies to post) is the Needs you section, whatever its Claude is doing, and counts', () => {
    const withReview = [
      ...SESSIONS,
      { ...session('reviewed', att('idle', true, 300)), openReviewThreads: 3 },
      { ...session('reviewed-untracked', null), openReviewThreads: 1 },
      // Mid-turn: the threads still wait on you (its icon says it's working).
      { ...session('reviewed-busy', att('working', true, 1)), openReviewThreads: 2 },
      // Only a reply to post (reported: it read Idle, and the Inbox left it out).
      { ...session('reply', att('idle', true, 200)), replyDrafts: 1 },
    ];
    act(() => root.render(createElement(InboxTab, { sessions: withReview, onOpenSession: () => {} })));
    const sections = [...container.querySelectorAll('.wd-inbox-section')].map((s) => text(s.querySelector('h2')));
    expect(sections).toEqual(['Needs your input · 2', 'Done · 1', 'Needs you · 4']);
    const owed = [...container.querySelectorAll('.wd-inbox-section')][2];
    expect(text(owed)).toContain('3 open review threads');
    expect(text(owed)).toContain('1 open review thread');
    expect(text(owed)).toContain('1 reply to post');
    // Each row's icon is what its Claude is doing.
    expect(owed.querySelector('.wd-rail-dot-working')).not.toBeNull();
    expect(owed.querySelector('.wd-rail-dot-quiet')).not.toBeNull();
    expect(text(container.querySelector('h1'))).toBe('Inbox 7 need you');
    expect(text(container.querySelector('.wd-inbox-rest'))).toContain('1 working');
  });

  it('opens blocked sessions on the terminal and finished ones on the diff', () => {
    const onOpen = vi.fn();
    act(() => root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession: onOpen })));
    const rows = [...container.querySelectorAll<HTMLButtonElement>('.wd-inbox-row')];
    act(() => rows[0].click());
    act(() => rows[2].click());
    expect(onOpen.mock.calls).toEqual([
      ['blocked-old', 'term', undefined],
      ['done', 'diff', { lastTurn: true }],
    ]);
  });

  it('explains where status comes from when no session has reported yet', () => {
    act(() => root.render(createElement(InboxTab, { sessions: [session('a', null)], onOpenSession: () => {} })));
    expect(text(container)).toContain('No session has reported its status yet');
  });

  it('says so when nothing needs you: the mark with its cue quiet, the line, and under it what the agents are doing', () => {
    act(() => root.render(createElement(InboxTab, { sessions: [session('q', att('idle', true, 5))], onOpenSession: () => {} })));
    const empty = container.querySelector('.wd-inbox-empty')!;
    expect(text(empty.querySelector('.wd-inbox-empty-line'))).toBe('Nothing waits for your cue.');
    // The mark, its cue an empty ring in the mark's own colour (nothing waits), not the coral.
    const mark = empty.querySelector('svg.wd-inbox-empty-mark')!;
    expect(mark.getAttribute('width')).toBe('40');
    const cue = mark.querySelector('circle')!;
    expect(cue.getAttribute('stroke')).toBe('currentColor');
    expect(cue.getAttribute('fill')).not.toBe('#ff7a5c');
    expect(text(empty.querySelector('.wd-inbox-rest'))).toBe("1 quiet — it's in the list on the left.");
    expect(container.querySelectorAll('.wd-inbox-rest')).toHaveLength(1);
  });
});

describe('inboxRestLine', () => {
  it('says what the Inbox leaves to the rail, or nothing', () => {
    expect(inboxRestLine({ working: 1, inReview: 2, quiet: 3, snoozed: 2, waiting: 1 })).toBe(
      "1 working, 2 in review, 3 quiet, 2 snoozed, 1 waiting on others — they're in the list on the left.",
    );
    expect(inboxRestLine({ working: 0, inReview: 0, quiet: 0, snoozed: 0, waiting: 0 })).toBeNull();
  });

  it('sessions in the background are counted apart from working ones', () => {
    expect(inboxRestLine({ working: 1, background: 2, inReview: 0, quiet: 0, snoozed: 0, waiting: 0 })).toBe(
      "1 working, 2 in background — they're in the list on the left.",
    );
    expect(inboxRestLine({ working: 0, background: 1, inReview: 0, quiet: 0, snoozed: 0, waiting: 0 })).toBe(
      "1 in background — it's in the list on the left.",
    );
  });
});

describe('InboxTab: answering a permission prompt', () => {
  const bash = { tool: 'Bash', detail: 'npm test -- invoices' };
  const blocked = (running: boolean): SessionSummary => ({
    ...session('blocked', { ...att('needs_input', false, 2, 'Claude needs your permission to use Bash'), request: bash }),
    ptyStatus: running ? 'running' : 'idle',
  });
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

  it('shows the command, and Allow / Deny when the session runs in the PTY host', async () => {
    const onAnswer = vi.fn(async () => {});
    act(() => root.render(createElement(InboxTab, { sessions: [blocked(true)], onOpenSession: () => {}, onAnswer })));
    expect(text(container.querySelector('.wd-inbox-request'))).toBe('Bash npm test -- invoices');
    await act(async () => button('Allow')!.click());
    expect(onAnswer).toHaveBeenCalledWith('blocked', { answer: 'allow', request: bash });
    await act(async () => button('Deny')!.click());
    expect(onAnswer).toHaveBeenLastCalledWith('blocked', { answer: 'deny', request: bash });
  });

  it('a session outside the PTY host shows the command but no buttons (answer it in its terminal)', () => {
    act(() => root.render(createElement(InboxTab, { sessions: [blocked(false)], onOpenSession: () => {}, onAnswer: vi.fn() })));
    expect(text(container.querySelector('.wd-inbox-request'))).toContain('npm test -- invoices');
    expect(button('Allow')).toBeUndefined();
    expect(button('Open')).toBeDefined(); // the terminal, where it's answered
  });

  it("shows the server's reason when it refused to type", async () => {
    const onAnswer = vi.fn(async () => {
      throw new Error('The permission prompt is no longer on screen');
    });
    act(() => root.render(createElement(InboxTab, { sessions: [blocked(true)], onOpenSession: () => {}, onAnswer })));
    await act(async () => button('Allow')!.click());
    expect(text(container.querySelector('[role=alert]'))).toBe('The permission prompt is no longer on screen');
    expect(button('Allow')!.disabled).toBe(false); // can try again
  });
});

describe('InboxTab: review queue', () => {
  it('offers "Review all" on the Done section, and opens a done row on its last turn', () => {
    const onReviewAll = vi.fn();
    const onOpenSession = vi.fn();
    act(() => root.render(createElement(InboxTab, { sessions: SESSIONS, onOpenSession, onReviewAll })));
    const done = container.querySelector('.wd-inbox-rank-1')!;
    const btn = done.querySelector<HTMLButtonElement>('.wd-inbox-review-all')!;
    expect(btn.textContent).toBe('Review all');
    expect(container.querySelectorAll('.wd-inbox-review-all')).toHaveLength(1); // not on the other sections
    act(() => btn.click());
    expect(onReviewAll).toHaveBeenCalledOnce();
    act(() => done.querySelector<HTMLButtonElement>('.wd-inbox-row')!.click());
    expect(onOpenSession).toHaveBeenCalledWith('done', 'diff', { lastTurn: true });
  });
});

describe('OverlapChip', () => {
  const withOverlaps = (overlaps: SessionSummary['overlaps']): SessionSummary => ({ ...session('me', null), overlaps });
  const o = (branch: string, count: number) => ({
    sessionId: branch,
    target: 'api',
    branch,
    count,
    files: [{ repo: 'api', path: 'package.json' }],
  });

  it('names the sessions that change the same files, lists them on hover, and links in the header', () => {
    const onOpen = vi.fn();
    act(() => root.render(createElement(OverlapChip, { session: withOverlaps([o('chore/deps', 3)]), onOpen })));
    const chip = container.querySelector('.wd-overlap')!;
    expect(text(chip)).toBe('⚠ Same files as chore/deps (3 files)');
    expect(chip.getAttribute('title')).toContain('Also changed by api · chore/deps:\n  api/package.json, and 2 more');
    act(() => chip.querySelector('button')!.click());
    expect(onOpen).toHaveBeenCalledWith('chore/deps');
  });

  it('is plain text in rows, summarizes past two, and renders nothing without overlaps', () => {
    act(() => root.render(createElement(OverlapChip, { session: withOverlaps([o('a', 1), o('b', 1), o('c', 1)]) })));
    expect(container.querySelector('.wd-overlap button')).toBeNull();
    expect(text(container)).toBe('⚠ Same files as a, b +1 (3 files)');
    act(() => root.render(createElement(OverlapChip, { session: withOverlaps(undefined) })));
    expect(container.innerHTML).toBe('');
  });
});

describe('ContextChip', () => {
  const at = (used: number): SessionSummary => ({ ...session('me', null), context: { used, window: 200_000, model: 'claude-sonnet-5' } });
  const chip = () => container.querySelector('.wd-ctx');

  it('shows how full the conversation is, and warns as it fills', () => {
    act(() => root.render(createElement(ContextChip, { session: at(40_000) })));
    expect(text(chip())).toBe('Context 20%');
    expect(chip()!.className).toContain('wd-ctx-ok');
    expect(chip()!.getAttribute('title')).toBe('40k of 200k tokens in this conversation (claude-sonnet-5).');
    act(() => root.render(createElement(ContextChip, { session: at(150_000) })));
    expect(chip()!.className).toContain('wd-ctx-warn');
    expect(chip()!.getAttribute('title')).toContain('start fresh');
    act(() => root.render(createElement(ContextChip, { session: at(195_000) })));
    expect(chip()!.className).toContain('wd-ctx-full');
  });

  it('nothing before the first reply', () => {
    act(() => root.render(createElement(ContextChip, { session: { ...session('me', null), context: null } })));
    expect(container.innerHTML).toBe('');
    expect([formatTokens(950), formatTokens(124_400), formatTokens(1_000_000)]).toEqual(['950', '124k', '1.0M']);
  });
});

describe('SessionRail with attention', () => {
  it('keeps a STABLE order (project, then most recent) and marks what wants you; urgency order is the inbox job', () => {
    act(() =>
      root.render(createElement(SessionRail, { sessions: SESSIONS, activeSessionId: null, onSelect: () => {}, onNewWorktree: () => {} })),
    );
    const names = [...container.querySelectorAll('.wd-dash-rail-name')].map((n) => n.textContent);
    // All target 'repo'; lastAccessedAt all 100m ago except 'untracked' (1m) — recency order, not attention.
    expect(names[0]).toBe('untracked');
    const byName = (n: string) =>
      [...container.querySelectorAll('.wd-dash-rail-item')].find((i) => i.querySelector('.wd-dash-rail-name')?.textContent === n)!;
    const blocked = byName('blocked-old');
    expect(blocked.className).toContain('wd-dash-rail-item-unseen');
    expect(blocked.querySelector('.wd-rail-dot')!.className).toContain('wd-rail-dot-needs_input');
    // What it waits on: no tooltip (the row's card says it), and for a screen reader the row's description.
    expect(blocked.getAttribute('title')).toBeNull();
    expect(document.getElementById(blocked.getAttribute('aria-describedby')!)!.textContent).toContain(
      'Claude needs your permission to use Edit',
    );
    // A finished turn you haven't seen: the icon says idle, the blue review badge (and bold) that it's yours to look at.
    const done = byName('done');
    expect(done.querySelector('.wd-rail-dot')!.className).toContain('wd-rail-dot-quiet');
    expect(done.querySelector('.wd-rail-dot-done')).toBeNull();
    const pill = done.querySelector('.wd-rail-slot-owed')!;
    expect(text(pill)).toBe('review');
    expect(pill.className).toContain('wd-rail-slot-owed-turn');
    expect(done.className).toContain('wd-dash-rail-item-unseen');
  });

  it('two signals on a row: the icon is what its Claude is doing, the pink badge what waits on you', () => {
    const list = [
      { ...session('reviewed', att('idle', true, 300)), openReviewThreads: 2 },
      { ...session('busy', att('working', true, 1)), replyDrafts: 1, openReviewThreads: 1 },
      session('plain', att('idle', true, 300)),
    ];
    act(() =>
      root.render(createElement(SessionRail, { sessions: list, activeSessionId: null, onSelect: () => {}, onNewWorktree: () => {} })),
    );
    const row = (name: string) =>
      [...container.querySelectorAll('.wd-dash-rail-item')].find((r) => text(r.querySelector('.wd-dash-rail-name')) === name)!;
    expect(row('reviewed').querySelector('.wd-rail-dot')!.className).toContain('wd-rail-dot-quiet');
    expect(text(row('reviewed').querySelector('.wd-rail-slot-owed'))).toBe('2 threads');
    expect(row('reviewed').className).toContain('wd-dash-rail-item-unseen'); // bold: it wants you
    // Working, and a reply waits on you: both show.
    expect(row('busy').querySelector('.wd-rail-dot')!.className).toContain('wd-rail-dot-working');
    const busy = row('busy').querySelector('.wd-rail-slot-owed')!;
    expect(text(busy)).toBe('1 reply +1');
    expect(busy.className).not.toContain('wd-rail-slot-owed-turn'); // pink: GitHub's
    // What it owes, whole: in the row's card (no tooltip on the pill: two hovers would cover each other).
    expect(busy.getAttribute('title')).toBeNull();
    vi.useFakeTimers();
    try {
      act(() => {
        row('busy').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        vi.advanceTimersByTime(400);
      });
      expect(document.querySelector('.wd-rail-card')!.textContent).toContain('Needs you: 1 reply to post · 1 review thread with no answer');
    } finally {
      vi.useRealTimers();
    }
    expect(row('plain').querySelector('.wd-rail-slot-owed')).toBeNull();
    expect(row('plain').className).not.toContain('wd-dash-rail-item-unseen');
  });

  it('keeps an old selected session visible even with 40+ current ones', () => {
    // 45 entered in the last few minutes (current) + 3 from a month ago (older).
    const recent = Array.from({ length: 45 }, (_, i) => session(`cur-${i}`, null, 1 + i));
    const old = ['old-a', 'old-b', 'old-c'].map((id) => session(id, null, 60 * 24 * 30));
    act(() =>
      root.render(
        createElement(SessionRail, {
          sessions: [...recent, ...old],
          activeSessionId: 'old-b',
          onSelect: () => {},
          onNewWorktree: () => {},
        }),
      ),
    );
    const names = [...container.querySelectorAll('.wd-dash-rail-name')].map((n) => n.textContent);
    expect(names).toHaveLength(46); // every current one + the selected old one
    expect(names).toContain('old-b');
    const older = [...container.querySelectorAll('.wd-dash-rail-group-toggle')].find((b) => b.textContent?.includes('Older'))!;
    expect(older.querySelector('.wd-dash-rail-group-count')?.textContent).toBe('2'); // the other two, under a folded Older
    expect(older.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('TopNav inbox badge', () => {
  const render = (inboxCount: number) =>
    act(() => root.render(createElement(TopNav, { active: 'sessions', onSelect: () => {}, onHome: () => {}, inboxCount })));

  it('shows the count on the Inbox tab only when something needs you', () => {
    render(3);
    const inbox = [...container.querySelectorAll('.wd-dash-tab')].find((t) => t.textContent?.startsWith('Inbox'))!;
    expect(inbox.querySelector('.wd-dash-tab-badge')?.textContent).toBe('3');
    render(0);
    expect(container.querySelector('.wd-dash-tab-badge')).toBeNull();
  });

  it('is the cue (what waits for you), not the red of a failure', () => {
    render(2);
    const badge = container.querySelector('.wd-dash-tab-badge')!;
    expect(badge.classList.contains('wd-badge-cue')).toBe(true);
    expect(badge.classList.contains('wd-badge-danger')).toBe(false);
  });

  it('the brand keeps its mark: 18 px, its cue coral', () => {
    render(0);
    const svg = container.querySelector('.wd-dash-brand svg')!;
    expect([svg.getAttribute('width'), svg.getAttribute('height'), svg.getAttribute('viewBox')]).toEqual(['18', '18', '0 0 120 120']);
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.querySelector('circle')!.getAttribute('fill')).toBe('#ff7a5c');
    expect(svg.querySelector('circle')!.hasAttribute('opacity')).toBe(false);
    expect(svg.querySelector('ellipse')!.getAttribute('stroke-width')).toBe('16');
  });
});

describe('Follow up from the Inbox (asked for: a finished session could only be answered by opening it)', () => {
  const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  const followLink = () =>
    [...container.querySelectorAll('.wd-inbox-item button')].find((b) => b.textContent === 'Follow up') as HTMLButtonElement;

  it('only a finished row has it; it shows what the agent said in full, and Send hands your words over and marks the row seen', async () => {
    const sent: Array<{ id: string; body: string }> = [];
    const seen: string[] = [];
    act(() =>
      root.render(
        createElement(InboxTab, {
          sessions: SESSIONS,
          onOpenSession: () => {},
          onMarkSeen: async (id: string) => void seen.push(id),
          followUp: {
            load: async (id: string) => `The endpoint is in for ${id}.\n\nTests pass.`,
            send: async (id: string, body: string) => void sent.push({ id, body }),
          },
        }),
      ),
    );
    // One finished session, two blocked ones: one Follow up.
    expect([...container.querySelectorAll('.wd-inbox-item button')].filter((b) => b.textContent === 'Follow up')).toHaveLength(1);
    expect(container.querySelector('.wd-inbox-followup')).toBeNull();
    act(() => followLink().click());
    await flush();
    const panel = container.querySelector('.wd-inbox-followup')!;
    expect(text(panel.querySelector('.wd-inbox-followup-reply'))).toBe('The endpoint is in for done. Tests pass.');
    const send = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Send') as HTMLButtonElement;
    // Nothing typed: nothing to send.
    expect(send.disabled).toBe(true);
    const box = panel.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, '  Now add the docs.  ');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => (send.disabled ? undefined : send.click()));
    await flush();
    expect(sent).toEqual([{ id: 'done', body: 'Now add the docs.' }]);
    expect(seen).toEqual(['done']);
    expect(container.querySelector('.wd-inbox-followup')).toBeNull();
  });

  it('a send that fails says why and keeps your words; Cancel closes it without sending', async () => {
    const seen: string[] = [];
    act(() =>
      root.render(
        createElement(InboxTab, {
          sessions: SESSIONS,
          onOpenSession: () => {},
          onMarkSeen: async (id: string) => void seen.push(id),
          followUp: { load: async () => null, send: async () => Promise.reject(new Error('send failed (502)')) },
        }),
      ),
    );
    act(() => followLink().click());
    await flush();
    const panel = container.querySelector('.wd-inbox-followup')!;
    expect(text(panel.querySelector('.wd-inbox-followup-reply'))).toContain('hasn’t replied in this session yet');
    const box = panel.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Try again');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => ([...panel.querySelectorAll('button')].find((b) => b.textContent === 'Send') as HTMLButtonElement).click());
    await flush();
    expect(text(panel.querySelector('[role="alert"]'))).toBe('send failed (502)');
    expect(box.value).toBe('Try again');
    expect(seen).toEqual([]);
    act(() => ([...panel.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement).click());
    expect(container.querySelector('.wd-inbox-followup')).toBeNull();
  });
});

describe('a session whose review finished (asked for: nothing said it was done)', () => {
  it('is in Needs you with the review’s line, opens on its Review tab, and has its own Mark seen', () => {
    const opened: Array<[string, string]> = [];
    const waiting = {
      ...session('reviewed', att('idle', true, 30)),
      localReview: { status: 'ready' as const, seen: false, line: 'Review ready: Fix first · 3 stories · 7 notes' },
    };
    act(() =>
      root.render(
        createElement(InboxTab, { sessions: [waiting], onOpenSession: (id: string, sub: string) => void opened.push([id, sub]) }),
      ),
    );
    expect([...container.querySelectorAll('.wd-inbox-section h2')].map((h) => text(h))).toEqual(['Needs you · 1']);
    expect(text(container.querySelector('.wd-inbox-owed'))).toBe('Review ready: Fix first · 3 stories · 7 notes');
    act(() => (container.querySelector('.wd-inbox-row') as HTMLButtonElement).click());
    expect(opened).toEqual([['reviewed', 'review']]);
    expect([...container.querySelectorAll('.wd-inbox-more button')].map((b) => b.textContent)).toContain('Mark seen');
  });

  it('once seen, or while it is still being prepared, it isn’t in the Inbox', () => {
    const seen = { ...session('seen', att('idle', true, 30)), localReview: { status: 'ready' as const, seen: true, line: 'Review ready' } };
    const running = {
      ...session('running', att('idle', true, 30)),
      localReview: { status: 'running' as const, seen: true, line: 'Preparing its review…' },
    };
    act(() => root.render(createElement(InboxTab, { sessions: [seen, running], onOpenSession: () => {} })));
    expect(container.querySelectorAll('.wd-inbox-section')).toHaveLength(0);
  });
});
