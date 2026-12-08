import { describe, expect, it } from 'vitest';
import {
  linesRef,
  historyItems,
  inSelection,
  lastTurn,
  pick,
  selectionLabel,
  selectionRange,
  sinceLooked,
  onlyNew,
  lookWhen,
  yourLooks,
  SINCE_BRANCH,
  emptyFallbacks,
  branchGroups,
  allHistoryItems,
  UNCOMMITTED,
} from '../../src/web/src/state/diff-history.js';
import {
  emptyDiffMessage,
  orderRepoTabs,
  preferredRepo,
  repoFilePath,
  repoMenuSections,
  repoMoreButton,
  repoPills,
  repoSwitch,
  sessionRepoNames,
  type RepoSwitchItem,
} from '../../src/web/src/state/diff-view.js';

const entry = (id: number, minute: number, label?: string) => ({
  id,
  ts: `2026-10-06T08:${String(minute).padStart(2, '0')}:00Z`,
  label,
  repos: {},
});
const commit = (repo: string, sha: string, minute: number, subject = `commit ${sha}`) => ({
  repo,
  sha: sha.padEnd(40, '0'),
  subject,
  at: `2026-10-06T08:${String(minute).padStart(2, '0')}:00Z`,
});

describe('onlyNew (the update chip)', () => {
  const entries = [entry(0, 0), entry(1, 10), entry(2, 30)];
  const items = historyItems(entries, [commit('api', 'aaaaaaa', 20)], null);
  const at = (minute: number) => Date.parse(`2026-10-06T08:${String(minute).padStart(2, '0')}:00Z`);

  it('from the newest turn the diff on screen had (taken before it was read) to the working tree, what came after marked', () => {
    const sel = onlyNew(items, entries, at(25))!;
    expect(sel).toMatchObject({ kind: 'range', from: { kind: 'checkpoint', id: 1 }, toKey: 'u', label: 'Only new' });
    expect(selectionRange(items, sel)?.from).toEqual({ kind: 'checkpoint', id: 1 });
    expect(items.filter((i) => i.kind !== 'uncommitted' && inSelection(items, sel, i.key)).map((i) => i.tag)).toEqual([
      'aaaaaaa',
      'Turn 2',
    ]);
  });

  it('read after the last turn: only what is newer than it', () => {
    expect(onlyNew(items, entries, at(45))).toMatchObject({ from: { kind: 'checkpoint', id: 2 }, fromKey: 'u' });
  });

  it('nothing before it, or not known when it was read: none', () => {
    expect(onlyNew(items, entries.slice(1), at(5))).toBeNull();
    expect(onlyNew(items, entries, undefined)).toBeNull();
  });
});

describe('historyItems', () => {
  it('turns and commits by time, oldest first, what is uncommitted last; a commit before a turn of the same minute', () => {
    const items = historyItems(
      [entry(0, 0, 'Initial'), entry(1, 10, 'Wrote it'), entry(2, 30)],
      [commit('api', 'aaaaaaa', 20), commit('api', 'bbbbbbb', 30)],
      null,
    );
    expect(items.map((i) => i.tag)).toEqual(['Turn 1', 'aaaaaaa', 'bbbbbbb', 'Turn 2', 'Uncommitted']);
    expect(items.map((i) => i.title)).toEqual(['Wrote it', 'commit aaaaaaa', 'commit bbbbbbb', '', '']);
    // Each is the tree before it and with it.
    expect(items[0]).toMatchObject({ before: { kind: 'checkpoint', id: 0 }, after: { kind: 'checkpoint', id: 1 } });
    expect(items[1]).toMatchObject({ before: { kind: 'parent', repo: 'api' }, after: { kind: 'commit', repo: 'api' } });
    expect(items[4]).toMatchObject({ before: { kind: 'head' }, after: { kind: 'working' } });
  });

  it('a turn is named by its checkpoint id; one whose predecessor was dropped (past the cap) is not listed alone', () => {
    // 1..4 dropped past MAX_CHECKPOINTS: 5 would diff from Initial and show them all as its own.
    const items = historyItems([entry(0, 0, 'Initial'), entry(5, 10), entry(6, 20), entry(7, 30)], [], null);
    expect(items.map((i) => i.tag)).toEqual(['Turn 6', 'Turn 7', 'Uncommitted']);
    expect(items[0].before).toEqual({ kind: 'checkpoint', id: 5 });
  });

  it("a group lists the commits of the repo on screen (a commit is one repo's); turns cover every repo", () => {
    const commits = [commit('backend', 'aaaaaaa', 5), commit('frontend', 'bbbbbbb', 6)];
    expect(historyItems([entry(0, 0), entry(1, 9)], commits, 'frontend').map((i) => i.tag)).toEqual(['bbbbbbb', 'Turn 1', 'Uncommitted']);
  });
});

describe('a pick', () => {
  const items = historyItems([entry(0, 0), entry(1, 10, 'Wrote it'), entry(2, 30, 'Fixed')], [commit('api', 'aaaaaaa', 20)], null);

  it('one row: the diff of that one; a span: from before its first to its last', () => {
    expect(selectionRange(items, pick('t:2'))).toEqual({ from: { kind: 'checkpoint', id: 1 }, to: { kind: 'checkpoint', id: 2 } });
    // Either order: Shift+click upwards or downwards.
    const span = { from: { kind: 'checkpoint', id: 0 }, to: { kind: 'working' } };
    expect(selectionRange(items, pick('u', 't:1'))).toEqual(span);
    expect(selectionRange(items, pick('t:1', 'u'))).toEqual(span);
    expect(selectionLabel(items, pick('u', 't:1'))).toBe('Turn 1 → Uncommitted');
    expect(selectionLabel(items, pick('t:1'))).toBe('Turn 1 · Wrote it');
  });

  it('what is uncommitted alone is the Uncommitted scope; a scope has no range and marks what it covers', () => {
    expect(pick('u')).toEqual(UNCOMMITTED);
    expect(selectionRange(items, UNCOMMITTED)).toBeNull();
    expect(items.filter((i) => inSelection(items, UNCOMMITTED, i.key)).map((i) => i.key)).toEqual(['u']);
    expect(items.every((i) => inSelection(items, SINCE_BRANCH, i.key))).toBe(true);
    expect(items.filter((i) => inSelection(items, pick('t:2', 'c:' + 'aaaaaaa'.padEnd(40, '0')), i.key)).map((i) => i.tag)).toEqual([
      'aaaaaaa',
      'Turn 2',
    ]);
  });

  it('a span whose rows are gone (a commit rewritten by a rebase) has no range: the view falls back', () => {
    expect(selectionRange(items, pick('c:' + 'f'.repeat(40)))).toBeNull();
  });

  it('Last turn: the newest turn alone; none before the first', () => {
    expect(selectionRange(items, lastTurn(items)!)).toEqual({ from: { kind: 'checkpoint', id: 1 }, to: { kind: 'checkpoint', id: 2 } });
    expect(lastTurn(historyItems([entry(0, 0)], [], null))).toBeNull();
  });

  it('"Last turn" is its name only while it is: a newer turn and it says which turn it shows (the diff stays put)', () => {
    const sel = lastTurn(items)!;
    expect(selectionLabel(items, sel)).toBe('Last turn');
    const later = historyItems([entry(0, 0), entry(1, 10, 'Wrote it'), entry(2, 30, 'Fixed'), entry(3, 40, 'More')], [], null);
    expect(selectionRange(later, sel)).toEqual({ from: { kind: 'checkpoint', id: 1 }, to: { kind: 'checkpoint', id: 2 } });
    expect(selectionLabel(later, sel)).toBe('Turn 2 · Fixed');
  });

  it('Since you looked: from the turn seen to the working tree, marking every turn and commit after it', () => {
    const entries = [entry(0, 0), entry(1, 10), entry(2, 30)];
    const sel = sinceLooked(items, entries, 1)!;
    expect(selectionRange(items, sel)).toEqual({ from: { kind: 'checkpoint', id: 1 }, to: { kind: 'working' } });
    expect(items.filter((i) => inSelection(items, sel, i.key)).map((i) => i.tag)).toEqual(['aaaaaaa', 'Turn 2', 'Uncommitted']);
    expect(selectionLabel(items, sel)).toBe('Since you looked');
    // Nothing after it, or never looked: not offered.
    expect(sinceLooked(items, entries, 2)).toBeNull();
    expect(sinceLooked(items, entries, null)).toBeNull();
  });
});

describe('your looks', () => {
  const entries = [entry(0, 0), entry(1, 10, 'Wrote it'), entry(2, 30), entry(3, 40), entry(4, 50)];
  const items = historyItems(entries, [commit('api', 'aaaaaaa', 20)], null);
  const look = (from: number, to: number, startedAt: string) => ({ from, to, startedAt, at: startedAt });
  const now = new Date('2026-10-06T15:00:00');

  it('each is the span it showed: after the turn you had seen, to the one you looked as far as; newest first', () => {
    const [newer, older] = yourLooks(items, entries, [look(1, 2, '2026-10-05T17:40:00'), look(2, 4, '2026-10-06T14:05:00')], now);
    expect(newer).toMatchObject({
      when: `Today ${new Date('2026-10-06T14:05:00').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
      turns: 'Turns 3–4',
    });
    expect(selectionRange(items, newer.selection)).toEqual({ from: { kind: 'checkpoint', id: 2 }, to: { kind: 'checkpoint', id: 4 } });
    expect(items.filter((i) => inSelection(items, newer.selection, i.key)).map((i) => i.tag)).toEqual(['Turn 3', 'Turn 4']);
    // A commit made between the two turns is in it; nothing after the last turn is.
    expect(items.filter((i) => inSelection(items, older.selection, i.key)).map((i) => i.tag)).toEqual(['aaaaaaa', 'Turn 2']);
    expect(older.turns).toBe('Turn 2');
    expect(older.when.startsWith('Yesterday ')).toBe(true);
    expect(selectionLabel(items, newer.selection)).toBe(`Your look · ${newer.when}`);
  });

  it('a look whose turn numbers now name other turns (a re-baseline) is left out; so is Since you looked', () => {
    const fresh = look(2, 4, '2026-10-06T14:05:00');
    expect(yourLooks(items, entries, [{ ...fresh, fromTs: entries[2].ts, toTs: entries[4].ts }], now)).toHaveLength(1);
    expect(yourLooks(items, entries, [{ ...fresh, fromTs: entries[2].ts, toTs: '2026-10-01T00:00:00Z' }], now)).toEqual([]);
    expect(sinceLooked(items, entries, 2, entries[2].ts)).not.toBeNull();
    expect(sinceLooked(items, entries, 2, '2026-10-01T00:00:00Z')).toBeNull();
  });

  it('one whose turns are gone is left out; none, nothing', () => {
    expect(yourLooks(items, entries, [look(7, 9, '2026-10-06T14:05:00')], now)).toEqual([]);
    expect(yourLooks(items, entries, undefined, now)).toEqual([]);
  });

  it('lookWhen: today, yesterday, else the day', () => {
    expect(lookWhen('2026-10-06T09:00:00', now).startsWith('Today ')).toBe(true);
    expect(lookWhen('2026-10-05T09:00:00', now).startsWith('Yesterday ')).toBe(true);
    expect(lookWhen('2026-10-01T09:00:00', now)).toMatch(/1/);
  });
});

describe('the repo tabs', () => {
  const repos = [
    { name: 'backend', files: [] },
    { name: 'frontend', files: [1] },
  ];

  it('open on the first repo with changes (not "No changes in backend"); a tab you clicked stays yours', () => {
    expect(preferredRepo(repos, null, null)).toBe('frontend');
    expect(preferredRepo(repos, 'backend', null)).toBe('frontend');
    expect(preferredRepo(repos, 'backend', 'backend')).toBe('backend');
    // Nothing anywhere: the first.
    expect(preferredRepo([{ name: 'a', files: [] }], null, null)).toBe('a');
  });

  it('repos with changes first, the empty ones after', () => {
    expect(orderRepoTabs(repos).map((r) => r.name)).toEqual(['frontend', 'backend']);
  });
});

describe('emptyDiffMessage', () => {
  it('says what was asked for', () => {
    expect(emptyDiffMessage(UNCOMMITTED, 'HEAD')).toBe('No uncommitted changes.');
    expect(emptyDiffMessage(SINCE_BRANCH, 'origin/main')).toMatch(/No commits since `origin\/main`/);
    expect(emptyDiffMessage(SINCE_BRANCH, 'HEAD')).toMatch(/Couldn't find this branch's parent/);
    expect(emptyDiffMessage(pick('t:1'), undefined)).toBe('This changed no files.');
    expect(emptyDiffMessage(pick('t:1', 'u'), undefined)).toBe('Nothing changed in this span.');
    expect(emptyDiffMessage(pick('t:1'), undefined, 'Since you looked')).toBe('Nothing changed since you last looked.');
  });
});

describe('linesRef: where the lines between hunks are read from', () => {
  it("the working tree for what isn't committed; HEAD, a commit, the commit before it, or a turn's snapshot otherwise", () => {
    expect(linesRef(undefined, undefined, 'api')).toBeUndefined(); // Uncommitted / Since branch
    expect(linesRef({ kind: 'working' }, undefined, 'api')).toBeUndefined();
    expect(linesRef({ kind: 'head' }, undefined, 'api')).toBe('HEAD');
    expect(linesRef({ kind: 'commit', repo: 'api', sha: 'abc1234' }, undefined, 'api')).toBe('abc1234');
    expect(linesRef({ kind: 'parent', repo: 'api', sha: 'abc1234' }, undefined, 'api')).toBe('abc1234^');
    expect(linesRef({ kind: 'checkpoint', id: 3 }, { api: 'def5678', web: null }, 'api')).toBe('def5678');
    // A turn with no commit for this repo then: nothing to read (the arrows say so), not the working tree.
    expect(linesRef({ kind: 'checkpoint', id: 3 }, { api: 'def5678', web: null }, 'web')).toBeNull();
  });

  it("finds a turn's snapshot under its repo's full path, as the manifest keeps it (the diff names the folder)", () => {
    const repos = { 'C:/wt/shop/feat-x/api': 'def5678', '/home/me/wt/shop/feat-x/web': null };
    expect(linesRef({ kind: 'checkpoint', id: 3 }, repos, 'api')).toBe('def5678');
    expect(linesRef({ kind: 'checkpoint', id: 3 }, { 'C:\\wt\\shop\\feat-x\\api': 'abc' }, 'api')).toBe('abc');
    expect(linesRef({ kind: 'checkpoint', id: 3 }, repos, 'web')).toBeNull();
    expect(linesRef({ kind: 'checkpoint', id: 3 }, repos, 'docs')).toBeNull();
  });
});

describe("the Diff toolbar's repo switch", () => {
  it("names a group's repos by folder, in the session's order, whatever the diff has", () => {
    expect(sessionRepoNames(['C:\\wt\\grp\\straumur-backend-ai', '/wt/grp/frontend/'])).toEqual(['straumur-backend-ai', 'frontend']);
    const f = (added: number, deleted: number) => ({ added, deleted });
    expect(repoSwitch(['backend', 'frontend'], [{ name: 'frontend', files: [f(3, 1), f(2, 0)] }])).toEqual([
      { name: 'backend', files: null, added: 0, deleted: 0 }, // not in this pick (a commit of frontend)
      { name: 'frontend', files: 2, added: 5, deleted: 1, paths: [] },
    ]);
    expect(repoSwitch(['a', 'b'], undefined).map((r) => r.files)).toEqual([null, null]); // still loading
  });

  it("carries each changed file's path, named as repo/path, and a search finds a repo by one", () => {
    const items = repoSwitch(
      ['billing', 'catalog'],
      [
        { name: 'billing', files: [{ path: 'src/rate-limit.ts', added: 4, deleted: 0 }] },
        { name: 'catalog', files: [{ path: 'src/search/index.ts', added: 1, deleted: 1 }] },
      ],
    );
    expect(items[0].paths).toEqual(['src/rate-limit.ts']);
    expect(repoFilePath('billing', 'src/rate-limit.ts')).toBe('billing/src/rate-limit.ts');
    expect(repoMenuSections(items, 'search/index').flatMap((s) => s.repos.map((r) => r.name))).toEqual(['catalog']);
    expect(repoMenuSections(items, 'billing/src').flatMap((s) => s.repos.map((r) => r.name))).toEqual(['billing']);
  });
});

describe('a group of many repos in the switch: the pills that fit, the rest in a list', () => {
  const item = (name: string, files: number | null): RepoSwitchItem => ({ name, files, added: files ?? 0, deleted: 0 });
  // Ten pixels a letter; the list's button 30 counting the rest, 50 naming the repo on screen.
  const width = (name: string) => name.length * 10;
  const btn = { count: 30, named: 50 };
  const names = (r: { pills: RepoSwitchItem[]; more: boolean }) => [...r.pills.map((p) => p.name), ...(r.more ? ['▾'] : [])];

  const few = [item('api', 0), item('web', 2)];
  it("every repo, in the session's order, while they all fit — a group of a few looks as it always did", () => {
    expect(names(repoPills(few, 'web', 60, width, btn))).toEqual(['api', 'web']);
  });

  const many = [item('aaa', 0), item('bbb', 3), item('ccc', 0), item('ddd', 1), item('eee', 2), item('fff', 0)];
  it("else the ones with changes, in the session's order, as many as fit beside the list's button", () => {
    // 100 − 30 for the button: two of the three with changes.
    expect(names(repoPills(many, 'bbb', 100, width, btn))).toEqual(['bbb', 'ddd', '▾']);
    expect(names(repoPills(many, 'bbb', 150, width, btn))).toEqual(['bbb', 'ddd', 'eee', '▾']);
  });

  it('the repo on screen is always a pill — one with no changes too — in its place, the last ones taken giving way', () => {
    expect(names(repoPills(many, 'eee', 100, width, btn))).toEqual(['bbb', 'eee', '▾']);
    expect(names(repoPills(many, 'fff', 100, width, btn))).toEqual(['bbb', 'fff', '▾']);
    expect(names(repoPills(many, 'aaa', 150, width, btn))).toEqual(['aaa', 'bbb', 'ddd', 'eee', '▾']);
  });

  it('a changed repo too wide to fit is skipped, not the end: the ones after it still get their pill', () => {
    const items = [item('shared-infrastructure', 1), item('api', 1), item('web', 0)];
    // 100 − 30 for the button − 30 for web, on screen: shared-infrastructure (210) can't fit, api (30) can.
    expect(names(repoPills(items, 'web', 100, width, btn))).toEqual(['api', 'web', '▾']);
  });

  it('the repo on screen taken first, the changed ones fill what it leaves', () => {
    const items = [item('aaaaaaaaaa', 1), item('bbbb', 1), item('ccccc', 0)];
    // 170 − 30 − 50 for ccccc = 90: aaaaaaaaaa (100) is skipped, bbbb (40) fits. Giving way from the end showed ccccc alone.
    expect(names(repoPills(items, 'ccccc', 170, width, btn))).toEqual(['bbbb', 'ccccc', '▾']);
  });

  it('the repo on screen too wide for the room: the changed ones still fill it, beside the button naming it', () => {
    const items = [item('aaaaaaa', 1), item('bbbbbbb', 1), item('ccccccc', 1), item('frontend-admin-portal', 0)];
    // 200 − 50 for the button naming frontend-admin-portal (210, no pill): two of the three 70 px pills.
    const r = repoPills(items, 'frontend-admin-portal', 200, width, btn);
    expect(names(r)).toEqual(['aaaaaaa', 'bbbbbbb', '▾']);
    expect(repoMoreButton(items, r.pills, 'frontend-admin-portal')).toMatchObject({ label: 'frontend-admin-portal', current: true });
  });

  it("the changed ones fit beside the button as wide as it shows: naming the repo on screen, not '+N'", () => {
    const items = [item('api', 1), item('frontend-admin-portal', 0)];
    // 100 − 50 holds api (30)…
    expect(names(repoPills(items, 'frontend-admin-portal', 100, width, btn))).toEqual(['api', '▾']);
    // …75 − 50 doesn't, though beside '+N' (75 − 30) it would.
    expect(names(repoPills(items, 'frontend-admin-portal', 75, width, btn))).toEqual(['▾']);
  });

  it("the repo on screen the button names is not also taken as a pill, even when '+N' would be wider than that button", () => {
    const items = [item('bbbb', 1), item('a', 1), item('dddddddddd', 0)];
    // Not pinned (40 > 90 − 60), so the room is budgeted beside the 30 px button naming bbbb: it must not become a pill too.
    const r = repoPills(items, 'bbbb', 90, width, { count: 60, named: 30 });
    expect(names(r)).toEqual(['a', '▾']);
    expect(repoMoreButton(items, r.pills, 'bbbb')).toMatchObject({ label: 'bbbb', current: true });
  });

  it("no room even for the one on screen: the list's button alone, naming it", () => {
    const r = repoPills(many, 'bbb', 40, width, btn);
    expect(names(r)).toEqual(['▾']);
    expect(repoMoreButton(many, r.pills, 'bbb')).toEqual({ label: 'bbb', current: true, hidden: 6, hiddenChanged: 2 });
  });

  it('the button says how many have no pill, and whether changes are among them', () => {
    const r = repoPills(many, 'bbb', 100, width, btn);
    expect(repoMoreButton(many, r.pills, 'bbb')).toEqual({ label: '+4', current: false, hidden: 4, hiddenChanged: 1 });
    const all = repoPills(many, 'bbb', 150, width, btn);
    expect(repoMoreButton(many, all.pills, 'bbb')).toMatchObject({ label: '+3', hiddenChanged: 0 });
  });

  it('the list: every repo, the changed first, then none, then not in this pick; found by every word typed, any case', () => {
    const repos = [item('shop-api', 0), item('shop-web', 4), item('billing', null), item('docs', 1), item('infra', 0)];
    expect(repoMenuSections(repos, '').map((s) => [s.title, s.repos.map((r) => r.name)])).toEqual([
      ['Changed', ['shop-web', 'docs']],
      ['No changes', ['shop-api', 'infra']],
      ['Not in this pick', ['billing']],
    ]);
    expect(repoMenuSections(repos, 'SHOP').map((s) => [s.title, s.repos.map((r) => r.name)])).toEqual([
      ['Changed', ['shop-web']],
      ['No changes', ['shop-api']],
    ]);
    // One section: no heading.
    expect(repoMenuSections(repos, 'shop api')).toEqual([{ title: '', repos: [repos[0]] }]);
    expect(repoMenuSections(repos, 'nothing')).toEqual([]);
  });
});

describe('emptyFallbacks: where an empty pick of the tab’s own goes, until the session really changed nothing', () => {
  const entry = (id: number, branch?: string) => ({
    id,
    ts: `2026-09-01T00:0${id}:00Z`,
    label: `t${id}`,
    repos: { repo: null },
    ...(branch ? { branches: { repo: branch } } : {}),
  });
  it('the branch, the last turn, every turn — in that order', () => {
    const items = allHistoryItems([entry(0), entry(1), entry(2)] as never, [], null);
    const f = emptyFallbacks(items);
    expect(f.map((x) => x.why)).toEqual([
      'Nothing uncommitted: showing everything on the branch',
      'Nothing on the branch: showing the last turn',
      'The last turn changed nothing: showing every turn',
    ]);
    expect(f[0].to).toEqual(SINCE_BRANCH);
    expect(f[1].to).toMatchObject({ label: 'Last turn' });
    expect(f[2].to).toMatchObject({ kind: 'range', label: 'Every turn' });
    expect(f[2].to).not.toEqual(f[1].to);
  });

  it('no turns: only the branch; one turn: no "every turn" (it is the last turn)', () => {
    expect(emptyFallbacks([]).map((x) => x.to)).toEqual([SINCE_BRANCH]);
    expect(emptyFallbacks(allHistoryItems([entry(0), entry(1)] as never, [], null)).length).toBe(2);
  });

  it('then what it did on each other branch (one merged and deleted is only there)', () => {
    const commits = [{ sha: 'a1', short: 'a1', subject: 'Fix', at: '2026-09-01T00:00:00Z', repo: 'repo', branch: 'fix/old' }];
    const items = allHistoryItems([], commits as never, null);
    const groups = branchGroups(commits as never, null, []);
    const f = emptyFallbacks(items, groups);
    expect(f.at(-1)?.why).toBe('Nothing here: showing what it did on fix/old');
    expect(f.at(-1)?.to.kind).toBe('range');
  });
});
