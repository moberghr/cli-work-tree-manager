// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  backTarget,
  lastSession,
  noteSessionShown,
  parseRecent,
  pushRecent,
  RECENT_SESSIONS_KEY,
  resetRecentSessions,
  type RecentSession,
} from '../../src/web/src/state/recent-sessions.js';
import { FOCUS_MODE_KEY, focusMode, resetFocusMode, setFocusMode, toggleFocusMode } from '../../src/web/src/state/focus-mode.js';

const all = () => true;

describe('back to the last session (Alt+O)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetRecentSessions();
  });

  it('pushRecent: newest first, once each, with the tab it was last on', () => {
    let list: RecentSession[] = [];
    list = pushRecent(list, { id: 'a', sub: 'term' });
    list = pushRecent(list, { id: 'b', sub: 'diff' });
    list = pushRecent(list, { id: 'a', sub: 'code' });
    expect(list).toEqual([
      { id: 'a', sub: 'code' },
      { id: 'b', sub: 'diff' },
    ]);
  });

  it('toggles between two sessions, as Alt+Tab between two windows', () => {
    noteSessionShown('a', 'term');
    noteSessionShown('b', 'diff');
    expect(lastSession('b', all)).toEqual({ id: 'a', sub: 'term' });
    noteSessionShown('a', 'term'); // gone back
    expect(lastSession('a', all)).toEqual({ id: 'b', sub: 'diff' });
  });

  it('from a page that is no session: the session you were last on', () => {
    noteSessionShown('a', 'term');
    noteSessionShown(null, 'term'); // the Inbox
    expect(lastSession(null, all)).toEqual({ id: 'a', sub: 'term' });
  });

  it('steps over a session archived or removed since, and has nothing when only the open one is left', () => {
    const list = [
      { id: 'c', sub: 'term' as const },
      { id: 'b', sub: 'term' as const },
      { id: 'a', sub: 'diff' as const },
    ];
    expect(backTarget(list, 'c', (id) => id !== 'b')).toEqual({ id: 'a', sub: 'diff' });
    expect(backTarget(list, 'c', (id) => id === 'c')).toBeNull();
    expect(backTarget([], null, all)).toBeNull();
  });

  it('a reload keeps it (sessionStorage), and what another version wrote there is shape-checked', () => {
    noteSessionShown('a', 'term');
    noteSessionShown('b', 'pr');
    resetRecentSessions(); // a reload: memory gone, the window's storage left
    expect(lastSession('b', all)).toEqual({ id: 'a', sub: 'term' });
    expect(JSON.parse(sessionStorage.getItem(RECENT_SESSIONS_KEY)!)).toHaveLength(2);
    expect(parseRecent('{"nope":1}')).toEqual([]);
    expect(parseRecent('not json')).toEqual([]);
    expect(parseRecent('[{"id":"a","sub":"term"},{"id":3},null]')).toEqual([{ id: 'a', sub: 'term' }]);
  });
});

describe('focus mode', () => {
  afterEach(() => {
    localStorage.clear();
    resetFocusMode();
  });

  it('is off until switched on, and is remembered per browser under the work-web: prefix', () => {
    localStorage.clear();
    resetFocusMode();
    expect(focusMode()).toBe(false);
    toggleFocusMode();
    expect(focusMode()).toBe(true);
    expect(localStorage.getItem(FOCUS_MODE_KEY)).toBe('1');
    expect(FOCUS_MODE_KEY.startsWith('work-web:')).toBe(true);
    resetFocusMode(); // a reload
    expect(focusMode()).toBe(true);
    setFocusMode(false);
    expect(localStorage.getItem(FOCUS_MODE_KEY)).toBe('0');
  });
});
