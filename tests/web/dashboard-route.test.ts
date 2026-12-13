import { describe, it, expect } from 'vitest';
import { DEFAULT_ROUTE, LAST_ROUTE_KEY, initialHash, parseHash, saveLastRoute, toHash } from '../../src/web/src/state/dashboard-route.js';

describe('parseHash', () => {
  it('returns the default route for empty / "#" / "#/"', () => {
    expect(parseHash('')).toEqual(DEFAULT_ROUTE);
    expect(parseHash('#')).toEqual(DEFAULT_ROUTE);
    expect(parseHash('#/')).toEqual(DEFAULT_ROUTE);
  });

  it('parses tab hashes', () => {
    expect(parseHash('#/sessions')).toEqual({
      tab: 'sessions',
      sessionId: null,
      sessionSubTab: 'term',
    });
    expect(parseHash('#/start')).toMatchObject({ tab: 'start', sessionId: null });
    // PRs are on Start now: old links land there. Jira has its own page.
    expect(parseHash('#/prs')).toMatchObject({ tab: 'start', sessionId: null });
    expect(parseHash('#/issues')).toMatchObject({ tab: 'issues' });
    // The page's old name still opens it.
    expect(parseHash('#/jira')).toMatchObject({ tab: 'issues' });
    expect(parseHash('#/today')).toMatchObject({ tab: 'today' });
    expect(parseHash('#/repos')).toMatchObject({ tab: 'repos', sessionId: null });
    expect(parseHash('#/welcome')).toMatchObject({ tab: 'welcome', sessionId: null });
    // Tasks is a panel in the top bar now: an old link lands on Sessions.
    expect(parseHash('#/tasks')).toMatchObject({ tab: 'sessions', sessionId: null });
  });

  it('tolerates a trailing slash on tab hashes', () => {
    expect(parseHash('#/start/')).toMatchObject({ tab: 'start' });
  });

  it('parses session URLs with default sub-tab', () => {
    expect(parseHash('#/s/abc-123')).toEqual({
      tab: 'sessions',
      sessionId: 'abc-123',
      sessionSubTab: 'term',
    });
  });

  it('parses session URLs with an explicit sub-tab', () => {
    expect(parseHash('#/s/abc/term')).toMatchObject({
      sessionId: 'abc',
      sessionSubTab: 'term',
    });
    expect(parseHash('#/s/abc/pr')).toMatchObject({ sessionId: 'abc', sessionSubTab: 'pr' });
    expect(toHash({ tab: 'sessions', sessionId: 'abc', sessionSubTab: 'pr' })).toBe('#/s/abc/pr');
    expect(parseHash('#/s/abc/timeline')).toMatchObject({
      sessionId: 'abc',
      sessionSubTab: 'timeline',
    });
    expect(parseHash('#/s/abc/plan')).toMatchObject({ sessionId: 'abc', sessionSubTab: 'plan' });
    expect(toHash({ tab: 'sessions', sessionId: 'abc', sessionSubTab: 'plan' })).toBe('#/s/abc/plan');
  });

  it('old links land where that tab went: comments on the Diff, chat on the Terminal', () => {
    expect(parseHash('#/s/abc/comments')).toMatchObject({ sessionId: 'abc', sessionSubTab: 'diff' });
    expect(parseHash('#/s/abc/chat')).toMatchObject({ sessionId: 'abc', sessionSubTab: 'term' });
  });

  it('URL-decodes the session id (worktrees can have slashy ids elsewhere)', () => {
    expect(parseHash('#/s/foo%20bar')).toMatchObject({
      sessionId: 'foo bar',
    });
  });

  it('falls back to default for unrecognised hashes (no silent misroute)', () => {
    expect(parseHash('#/garbage')).toEqual(DEFAULT_ROUTE);
    expect(parseHash('#/sessions/extra/junk')).toEqual(DEFAULT_ROUTE);
  });
});

describe('toHash', () => {
  it('serialises tab routes', () => {
    expect(toHash({ tab: 'sessions', sessionId: null, sessionSubTab: 'diff' })).toBe('#/sessions');
    expect(toHash({ tab: 'start', sessionId: null, sessionSubTab: 'diff' })).toBe('#/start');
  });

  it('serialises session routes with the sub-tab', () => {
    expect(toHash({ tab: 'sessions', sessionId: 'abc', sessionSubTab: 'diff' })).toBe('#/s/abc/diff');
    expect(toHash({ tab: 'start', sessionId: 'abc', sessionSubTab: 'term' })).toBe('#/s/abc/term');
  });

  it('URL-encodes the session id', () => {
    expect(toHash({ tab: 'sessions', sessionId: 'foo bar', sessionSubTab: 'diff' })).toBe('#/s/foo%20bar/diff');
  });

  it('round-trips through parseHash for every variant', () => {
    const cases = [
      { tab: 'sessions' as const, sessionId: null, sessionSubTab: 'term' as const },
      { tab: 'start' as const, sessionId: null, sessionSubTab: 'term' as const },
      { tab: 'today' as const, sessionId: null, sessionSubTab: 'term' as const },
      { tab: 'sessions' as const, sessionId: 'xyz', sessionSubTab: 'diff' as const },
      { tab: 'sessions' as const, sessionId: 'xyz', sessionSubTab: 'term' as const },
      { tab: 'sessions' as const, sessionId: 'xyz', sessionSubTab: 'timeline' as const },
    ];
    for (const route of cases) {
      expect(parseHash(toHash(route))).toEqual(route);
    }
  });
});

describe('last-route resume', () => {
  const store = (initial: Record<string, string> = {}) => {
    const m = new Map(Object.entries(initial));
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };

  it('resumes the saved route when the URL has no hash', () => {
    const s = store({ [LAST_ROUTE_KEY]: '#/s/abc/term' });
    expect(initialHash('', s)).toBe('#/s/abc/term');
    expect(initialHash('#', s)).toBe('#/s/abc/term');
    expect(initialHash('#/', s)).toBe('#/s/abc/term');
  });

  it('never overrides an explicit hash', () => {
    const s = store({ [LAST_ROUTE_KEY]: '#/s/abc/term' });
    expect(initialHash('#/start', s)).toBe('#/start');
  });

  it('ignores garbage or default saved values, missing and throwing storage', () => {
    expect(initialHash('', store({ [LAST_ROUTE_KEY]: 'nonsense' }))).toBe('');
    expect(initialHash('', store())).toBe('');
    expect(initialHash('', null)).toBe('');
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(initialHash('', throwing)).toBe('');
    expect(() => saveLastRoute(DEFAULT_ROUTE, throwing)).not.toThrow();
  });

  it('round-trips through saveLastRoute', () => {
    const s = store();
    saveLastRoute({ tab: 'sessions', sessionId: 'x y', sessionSubTab: 'diff' }, s);
    expect(parseHash(initialHash('', s))).toEqual({ tab: 'sessions', sessionId: 'x y', sessionSubTab: 'diff' });
  });
});

describe('a review on the Reviews tab', () => {
  it('the overview, a story, a comment — the k in the URL is 1-based, kept 0-based', () => {
    expect(parseHash('#/reviews/api/231')).toEqual({
      tab: 'reviews',
      review: { repo: 'api', number: 231, mode: 'overview', at: 0 },
      sessionId: null,
      sessionSubTab: 'term',
    });
    expect(parseHash('#/reviews/api/231/story/2').review).toEqual({ repo: 'api', number: 231, mode: 'story', at: 1 });
    expect(parseHash('#/reviews/api/231/comments/10/').review).toEqual({ repo: 'api', number: 231, mode: 'comments', at: 9 });
  });

  it('the Files view, with a file to scroll to (its path encoded whole: slashes too)', () => {
    expect(parseHash('#/reviews/api/231/files').review).toEqual({ repo: 'api', number: 231, mode: 'files', at: 0 });
    const route = {
      tab: 'reviews' as const,
      review: { repo: 'api', number: 231, mode: 'files' as const, at: 0, file: 'src/Shop Api/Program.cs' },
      sessionId: null,
      sessionSubTab: 'term' as const,
    };
    expect(toHash(route)).toBe('#/reviews/api/231/files/src%2FShop%20Api%2FProgram.cs');
    expect(parseHash(toHash(route))).toEqual(route);
    expect(parseHash('#/reviews/api/231/files/%E0%A4%A')).toEqual(DEFAULT_ROUTE);
  });

  it('a repo with odd characters round-trips; a bad position is the first; garbage is no review', () => {
    const route = {
      tab: 'reviews' as const,
      review: { repo: 'my repo/x', number: 7, mode: 'story' as const, at: 3 },
      sessionId: null,
      sessionSubTab: 'term' as const,
    };
    expect(toHash(route)).toBe('#/reviews/my%20repo%2Fx/7/story/4');
    expect(parseHash(toHash(route))).toEqual(route);
    expect(parseHash('#/reviews/api/231/story/0').review!.at).toBe(0);
    expect(parseHash('#/reviews/api/0')).toEqual(DEFAULT_ROUTE);
    expect(parseHash('#/reviews/%E0%A4%A/1')).toEqual(DEFAULT_ROUTE);
    expect(parseHash('#/reviews')).toEqual({ tab: 'reviews', sessionId: null, sessionSubTab: 'term' });
    expect(
      toHash({ tab: 'reviews', review: { repo: 'api', number: 1, mode: 'overview', at: 5 }, sessionId: null, sessionSubTab: 'term' }),
    ).toBe('#/reviews/api/1');
  });

  it('a reload resumes it (the saved route keeps the review)', () => {
    const mem = new Map<string, string>();
    const s = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    saveLastRoute(parseHash('#/reviews/api/231/comments/3'), s);
    expect(parseHash(initialHash('', s)).review).toEqual({ repo: 'api', number: 231, mode: 'comments', at: 2 });
  });
});
