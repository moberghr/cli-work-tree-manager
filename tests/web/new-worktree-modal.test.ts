// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ProjectSummary } from '../../src/web/src/api/panes.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  createWorktree: vi.fn(),
  checkBranch: vi.fn(),
  upload: vi.fn(),
  discard: vi.fn(),
  projects: null as unknown,
}));
vi.mock('../../src/web/src/api/panes.js', () => ({
  fetchProjects: async () =>
    api.projects ?? {
      groups: [{ name: 'acme', kind: 'group', members: ['acme-backend', 'acme-frontend'] }],
      singles: [
        { name: 'jobly', kind: 'single', path: 'C:/repos/jobly' },
        { name: 'acme-backend', kind: 'single', path: 'C:/repos/acme-backend-ai' },
        { name: 'work-tree', kind: 'single', path: 'C:/repos/work-tree' },
      ],
    },
  createWorktree: (req: unknown) => api.createWorktree(req),
  fetchBranchCheck: (t: string, b: string) => api.checkBranch(t, b),
  lookupPr: () => Promise.reject(new Error('not in tests: pass findPr')),
  uploadPastedImage: (b: Blob) => api.upload(b),
  discardPastedImage: (id: string) => api.discard(id),
}));
const { NewWorktreeModal, branchNote, moreLabel } = await import('../../src/web/src/components/Sidebar/NewWorktreeModal.js');
const { matchProjects } = await import('../../src/web/src/components/Sidebar/ProjectPicker.js');

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  api.createWorktree.mockReset().mockResolvedValue({ sessionId: 's1', launchDir: 'x', paths: ['x'] });
  // By default every branch is new.
  api.checkBranch
    .mockReset()
    .mockImplementation(async (_t: string, b: string) => ({ branch: b, valid: true, exists: false, session: null, free: b }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const picker = () => container.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...container.querySelectorAll('[role="option"]')].map((o) => o.firstElementChild!.textContent);
const type = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** Text typed where the caret is: over the selection, if there is one. */
const typeAtCaret = (el: HTMLInputElement, text: string) => {
  const start = el.selectionStart ?? el.value.length;
  const end = el.selectionEnd ?? start;
  type(el, el.value.slice(0, start) + text + el.value.slice(end));
};
/** A mouse press on `el`; returns the event, to see whether the browser's own handling was prevented. */
const press = async (el: Element, init: MouseEventInit = {}) => {
  const ev = new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init });
  await act(async () => void el.dispatchEvent(ev));
  return ev;
};
const pointerDown = (pointerType: string) => {
  const ev = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'pointerType', { value: pointerType });
  return ev;
};
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const submit = () =>
  act(async () => void container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

async function open(props: Record<string, unknown> = {}) {
  const onCreated = vi.fn();
  const onClose = vi.fn();
  act(() => root.render(createElement(NewWorktreeModal, { onCreated, onClose, ...props })));
  await flush();
  return { onCreated, onClose };
}

describe('the project field', () => {
  it('every word must match the name, a group’s repos or the folder', () => {
    const all: ProjectSummary[] = [
      { name: 'acme', kind: 'group', members: ['acme-backend', 'acme-frontend'] },
      { name: 'jobly', kind: 'single', path: 'C:/repos/jobly' },
      { name: 'acme-backend', kind: 'single', path: 'C:/repos/acme-backend-ai' },
    ];
    expect(matchProjects(all, 'job').map((p) => p.name)).toEqual(['jobly']);
    expect(matchProjects(all, 'Acme FRONT').map((p) => p.name)).toEqual(['acme']);
    expect(matchProjects(all, 'backend-ai').map((p) => p.name)).toEqual(['acme-backend']);
    expect(matchProjects(all, '  ').length).toBe(3);
  });

  it('opens on the project, nothing picked, its list open; a pick goes on to "What should Claude do?"', async () => {
    await open();
    expect(picker().value).toBe('');
    expect(document.activeElement).toBe(picker());
    expect(options().length).toBeGreaterThan(0);
    await act(async () => void key(picker(), 'Enter'));
    expect(picker().value).toBe('acme (group)');
    expect(document.activeElement?.tagName).toBe('TEXTAREA');
  });

  it('only one project: it is picked, and the cursor starts in "What should Claude do?" — no list dropped open', async () => {
    api.projects = { groups: [], singles: [{ name: 'jobly', kind: 'single', path: 'C:/repos/jobly' }] };
    try {
      await open();
      expect(picker().value).toBe('jobly');
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement?.tagName).toBe('TEXTAREA');
      // Focusing the field with a project in it doesn't open the list either; a click does.
      await act(async () => picker().focus());
      expect(container.querySelector('[role="listbox"]')).toBeNull();
      await act(async () => void picker().dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      expect(options().length).toBeGreaterThan(0);
    } finally {
      api.projects = null;
    }
  });

  it('a click that opens the list selects the name, so typing replaces it; a click in the open list keeps the caret', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => picker().focus());
    picker().setSelectionRange(5, 5); // a caret left at the end
    const opening = await press(picker());
    expect(opening.defaultPrevented).toBe(true); // the browser doesn't put its caret over the selection
    expect([picker().selectionStart, picker().selectionEnd]).toEqual([0, 'jobly'.length]);
    // Typed where the caret is, as a key would: over the selection, or after the name had the click not selected it.
    await act(async () => typeAtCaret(picker(), 'work'));
    expect(picker().value).toBe('work');
    expect(options()).toEqual(['work-tree']);
    const inside = await press(picker());
    expect(inside.defaultPrevented).toBe(false);
  });

  it('a double-click on the name keeps it all selected; once you typed, a double-click is the browser’s', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => picker().focus());
    await press(picker(), { detail: 1 });
    picker().setSelectionRange(2, 2); // as if the browser had moved the caret meanwhile
    const second = await press(picker(), { detail: 2 });
    expect(second.defaultPrevented).toBe(true); // no word selected out of "jobly (group)"
    expect([picker().selectionStart, picker().selectionEnd]).toEqual([0, 'jobly'.length]);
    await act(async () => typeAtCaret(picker(), 'wo'));
    expect((await press(picker(), { detail: 2 })).defaultPrevented).toBe(false);
  });

  it('a right- or middle-click is left to the browser and opens nothing', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => picker().focus());
    picker().setSelectionRange(5, 5);
    for (const button of [1, 2]) {
      expect((await press(picker(), { button })).defaultPrevented).toBe(false);
      expect(container.querySelector('[role="listbox"]')).toBeNull();
    }
    expect([picker().selectionStart, picker().selectionEnd]).toEqual([5, 5]);
  });

  it('a tap is left to the browser (its focus brings the keyboard), and opens the list', async () => {
    await open();
    await act(async () => void picker().dispatchEvent(pointerDown('touch')));
    const tap = await press(picker());
    expect(tap.defaultPrevented).toBe(false);
    expect(options().length).toBeGreaterThan(0);
    // The next mouse press is a mouse's again.
    await act(async () => key(picker(), 'Escape'));
    await act(async () => void picker().dispatchEvent(pointerDown('mouse')));
    expect((await press(picker())).defaultPrevented).toBe(true);
  });

  it('type to narrow, ↓ and Enter to pick (not submitting), Escape closes the list but not the dialog', async () => {
    const { onClose } = await open();
    await act(async () => picker().focus());
    await act(async () => type(picker(), 'work'));
    expect(options()).toEqual(['work-tree']);
    await act(async () => void key(picker(), 'Enter'));
    expect(picker().value).toBe('work-tree');
    expect(api.createWorktree).not.toHaveBeenCalled();
    await act(async () => type(picker(), 'acm'));
    await act(async () => void key(picker(), 'ArrowDown'));
    await act(async () => void key(picker(), 'Enter'));
    expect(picker().value).toBe('acme-backend');
    await act(async () => type(picker(), 'zzz'));
    expect(container.textContent).toContain('No project matches');
    await act(async () => void key(picker(), 'Escape'));
    expect(picker().value).toBe('acme-backend'); // back to what was picked
    expect(onClose).not.toHaveBeenCalled();
  });
});

/** The branch field: always there, empty until you type (the suggestion is its placeholder). */
const branchInput = () => container.querySelector<HTMLInputElement>('input[name="branch"]')!;

describe('typing a branch (#60)', () => {
  it('a space becomes a dash as you type or paste, and that is what is created', async () => {
    await open({ initial: { target: 'jobly' } });
    const input = branchInput();
    act(() => type(input, 'fix login  bug'));
    expect(input.value).toBe('fix-login-bug');
    await flush();
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ target: 'jobly', branch: 'fix-login-bug' }));
  });
});

describe('the branch is optional for a repo', () => {
  it('left empty: opens the project as it is (no branch sent)', async () => {
    await open({ initial: { target: 'jobly' } });
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ target: 'jobly', branch: '' }));
  });

  it('the Create button works with no branch: a project is all it needs (reported: stayed disabled)', async () => {
    await open({ initial: { target: 'timesheet' } });
    const create = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(create.disabled).toBe(false);
    await act(async () => create.click());
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ target: 'timesheet', branch: '' }));
  });

  it('the Create button waits for a project (a blank one is none)', async () => {
    await open({ initial: { target: '  ' } });
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it('a group still needs one; and a base needs a branch', async () => {
    await open({ initial: { target: 'acme' } });
    await submit();
    expect(api.createWorktree).not.toHaveBeenCalled();
    expect(container.textContent).toContain('acme is a group: give it a branch');
    act(() => root.unmount());
    root = createRoot(container);
    await open({ initial: { target: 'jobly', base: 'dev' } });
    await submit();
    expect(api.createWorktree).not.toHaveBeenCalled();
    expect(container.textContent).toContain('A base needs a branch');
  });
});

describe('what Claude should do, and the branch it suggests', () => {
  const textarea = () => container.querySelector<HTMLTextAreaElement>('textarea')!;
  const typeArea = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value);
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
  };
  const button = (label: string | RegExp) =>
    [...container.querySelectorAll('button')].find((b) =>
      typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? ''),
    )!;

  it("the suggestion is only the empty field's placeholder: nothing to delete, and an empty field uses it", async () => {
    await open({ initial: { target: 'jobly' } });
    expect(container.querySelectorAll('.wd-modal-row')).toHaveLength(3); // Project, What should Claude do?, Branch
    expect(container.textContent).toContain('Leave it empty to just make the worktree.');
    await act(async () => typeArea('Add CSV export to the invoices endpoint'));
    expect(branchInput().value).toBe('');
    expect(branchInput().placeholder).toBe('feat/csv-export-invoices (suggested; type to name your own)');
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.textContent).toBe('Create and start');
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'jobly', branch: 'feat/csv-export-invoices', prompt: 'Add CSV export to the invoices endpoint' }),
    );
  });

  it('typing names your own (the prompt no longer changes it); emptied, the suggestion is back', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => typeArea('Fix the login redirect'));
    const input = branchInput();
    await act(async () => type(input, 'fix/sso-loop'));
    await act(async () => typeArea('Fix the login redirect, and add a test'));
    expect(input.value).toBe('fix/sso-loop');
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: 'fix/sso-loop' }));
  });

  it('emptied again: the suggestion is used', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => typeArea('Fix the login redirect'));
    await act(async () => type(branchInput(), 'mine'));
    await act(async () => type(branchInput(), ''));
    expect(branchInput().placeholder).toMatch(/^fix\/login-redirect \(suggested/);
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: 'fix/login-redirect' }));
  });

  it('what setting it up warned about is handed on, to be shown', async () => {
    api.createWorktree.mockResolvedValue({ sessionId: 's1', launchDir: 'x', paths: ['x'], warnings: ['docs not set up'] });
    const { onCreated } = await open({ initial: { target: 'jobly' } });
    await submit();
    expect(onCreated).toHaveBeenCalledWith('s1', expect.objectContaining({ warnings: ['docs not set up'] }));
  });

  it('no prompt and an empty field: the placeholder says the project opens as it is', async () => {
    await open({ initial: { target: 'jobly' } });
    expect(branchInput().placeholder).toBe('empty: the project as it is, on its own checkout');
  });

  it('a pick that names its branch (Jira, a PR) keeps it', async () => {
    await open({ initial: { target: 'jobly', branch: 'feat/PAY-12', prompt: 'Work on PAY-12: retries' } });
    expect(branchInput().value).toBe('feat/PAY-12');
  });

  it('asked for: ticking Coordinate is the grant, sent with the create (off by default)', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => button(/More options/).click());
    const tick = [...container.querySelectorAll<HTMLLabelElement>('.wd-modal-row')]
      .find((l) => l.textContent?.startsWith('Coordinate'))!
      .querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(tick.checked).toBe(false);
    await act(async () => tick.click());
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ coordinate: true }));
  });

  it('name and base wait under More options (open when a pick gave a base)', async () => {
    await open({ initial: { target: 'jobly' } });
    expect(container.textContent).not.toContain('Base branch');
    await act(async () => button(/More options/).click());
    expect(container.textContent).toContain('Name (optional)');
    expect(container.textContent).toContain('Base branch (optional)');
    act(() => root.unmount());
    root = createRoot(container);
    await open({ initial: { target: 'jobly', branch: 'feat/x', base: 'dev' } });
    expect(container.textContent).toContain('Base branch (optional)');
  });
});

describe('a branch that is not new', () => {
  const textarea = () => container.querySelector<HTMLTextAreaElement>('textarea')!;
  const typeArea = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value);
    textarea().dispatchEvent(new Event('input', { bubbles: true }));
  };
  /** Past the dialog's pause before it asks. */
  const settle = () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 300));
    });
  const button = (label: string | RegExp) =>
    [...container.querySelectorAll('button')].find((b) =>
      typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? ''),
    )!;

  it('a suggestion that is taken gives way to a free name, and says why; that name is what is created', async () => {
    api.checkBranch.mockImplementation(async (_t: string, b: string) => ({
      branch: b,
      valid: true,
      exists: true,
      session: null,
      free: `${b}-2`,
    }));
    await open({ initial: { target: 'jobly' } });
    await act(async () => typeArea('Fix tests'));
    await settle();
    expect(api.checkBranch).toHaveBeenCalledWith('jobly', 'fix/tests');
    expect(branchInput().placeholder).toMatch(/^fix\/tests-2 \(suggested/);
    expect(container.querySelector('.wd-modal-branch-note')!.textContent).toBe('fix/tests is taken, so a new one: fix/tests-2.');
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: 'fix/tests-2' }));
  });

  it('created before the check came back: it asks first, so a suggestion never lands on a taken branch', async () => {
    api.checkBranch.mockImplementation(async (_t: string, b: string) => ({
      branch: b,
      valid: true,
      exists: true,
      session: null,
      free: `${b}-2`,
    }));
    await open({ initial: { target: 'jobly' } });
    await act(async () => typeArea('Fix tests'));
    await submit(); // within the pause
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: 'fix/tests-2' }));
  });

  it('a branch you typed that has a session: Create goes on with it, and says so', async () => {
    api.checkBranch.mockImplementation(async (_t: string, b: string) => ({
      branch: b,
      valid: true,
      exists: true,
      session: { id: 'old', archived: false },
      free: `${b}-2`,
    }));
    await open({ initial: { target: 'jobly', branch: 'fix/tests' } });
    await settle();
    expect(branchInput().value).toBe('fix/tests'); // yours stays
    expect(container.querySelector('.wd-modal-branch-note')!.textContent).toContain('already has a session');
  });

  it('a name git refuses: Create waits for another', async () => {
    api.checkBranch.mockImplementation(async (_t: string, b: string) => ({
      branch: b,
      valid: false,
      exists: false,
      session: null,
      free: null,
    }));
    await open({ initial: { target: 'jobly', branch: 'fix/' } });
    await settle();
    expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it('Ctrl+Enter in the prompt creates; Enter is a new line', async () => {
    await open({ initial: { target: 'jobly' } });
    await act(async () => typeArea('Add CSV export'));
    await act(async () => void textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(api.createWorktree).not.toHaveBeenCalled();
    await act(
      async () =>
        void textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })),
    );
    await settle();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ branch: 'feat/csv-export', prompt: 'Add CSV export' }));
  });

  it('folded More options still says what is set in it, and opens when its base is the problem', async () => {
    await open({ initial: { target: 'jobly', base: 'dev' } });
    act(() => button(/More options/).click()); // fold it
    expect(button(/More options/).textContent).toBe('▸ More options: base dev');
    await submit(); // a base and no branch (no prompt)
    expect(container.textContent).toContain('A base needs a branch');
    expect(container.textContent).toContain('Base branch (optional)');
  });
});

describe('branchNote and moreLabel', () => {
  const c = (over: object) => ({ branch: 'b', valid: true, exists: false, session: null, free: 'b', ...over });
  it('says what Create will do with a branch that is not new', () => {
    expect(branchNote(c({}), true)).toBeNull();
    expect(branchNote(c({}), false)).toBeNull();
    expect(branchNote(c({ free: null, exists: true }), true)).toMatchObject({ blocks: true });
    expect(branchNote(c({ session: { id: 's', archived: true } }), false)!.text).toContain('restores it');
    expect(branchNote(c({ exists: true }), false)!.text).toContain('checks it out');
    // The branch the project's own folder is on (reported: "main" was refused as already checked out): it opens that folder.
    expect(branchNote(c({ branch: 'main', exists: true, ownCheckout: true }), false)).toEqual({
      text: "main is the branch the project's own folder is on: Create opens it there (no new worktree).",
    });
    expect(branchNote(c({ valid: false, free: null }), false)).toMatchObject({ blocks: true });
  });
  it('names what a folded More options holds', () => {
    expect(moreLabel('', '')).toBe('More options: name, base branch');
    expect(moreLabel('PDF speed', 'dev')).toBe('More options: name “PDF speed” · base dev');
    expect(moreLabel('', '', '', true)).toBe('More options: coordinates');
  });
});

describe('start from a pull request', () => {
  const pr = {
    alias: 'jobly',
    number: 1927,
    title: 'Faster payouts',
    url: 'https://github.com/acme/jobly/pull/1927',
    branch: 'feat/payouts',
    base: 'main',
    author: 'ana',
  };
  const link = () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Start from a pull request…')!;
  const prInput = () => container.querySelector<HTMLInputElement>('input[placeholder^="A pull request link"]')!;

  it('a link fills in its repo, their branch and a first prompt saying whose branch it is; Create sends them', async () => {
    const findPr = vi.fn(async () => pr);
    await open({ findPr });
    await act(async () => link().click());
    await act(async () => type(prInput(), pr.url));
    await act(async () => void key(prInput(), 'Enter'));
    await flush();
    expect(findPr).toHaveBeenCalledWith(pr.url, undefined); // a link names its repo: the picked project isn't sent
    expect(picker().value).toBe('jobly');
    expect(container.querySelector('[role="status"]')!.textContent).toContain(
      'PR #1927 by @ana: Faster payouts. On their branch feat/payouts: what you push lands in their PR',
    );
    expect(container.querySelector('textarea')!.value).toContain("@ana's branch: what you commit and push lands in their PR");
    expect(api.createWorktree).not.toHaveBeenCalled(); // Enter in the PR field looks it up; it doesn't create
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'jobly', branch: 'feat/payouts', prompt: expect.stringContaining('Work on PR #1927 by @ana') }),
    );
  });

  it('a number is looked up in the project picked; a refusal shows why and changes nothing', async () => {
    const findPr = vi.fn(async () => {
      throw new Error("PR #12 comes from a fork (stranger): its branch isn't on origin, so a session couldn't push to it.");
    });
    await open({ findPr, initial: { target: 'work-tree' } });
    await act(async () => link().click());
    await act(async () => type(prInput(), '#12'));
    await act(async () => [...container.querySelectorAll('button')].find((b) => b.textContent === 'Use it')!.click());
    await flush();
    expect(findPr).toHaveBeenCalledWith('#12', 'work-tree');
    expect(container.querySelector('[role="alert"]')!.textContent).toContain('comes from a fork');
    expect(picker().value).toBe('work-tree');
    expect(container.querySelector('textarea')!.value).toBe('');
  });

  it('while it looks the PR up, the project and prompt wait (an answer would overwrite them)', async () => {
    let answer: (v: typeof pr) => void = () => {};
    await open({ findPr: vi.fn(() => new Promise<typeof pr>((r) => (answer = r))) });
    await act(async () => link().click());
    await act(async () => type(prInput(), '#1927'));
    await act(async () => void key(prInput(), 'Enter'));
    expect(picker().disabled).toBe(true);
    expect(container.querySelector('textarea')!.disabled).toBe(true);
    await act(async () => answer(pr));
    await flush();
    expect(picker().disabled).toBe(false);
    expect(container.querySelector('textarea')!.disabled).toBe(false);
  });

  it('the note goes when the project no longer matches the PR', async () => {
    await open({ findPr: vi.fn(async () => pr) });
    await act(async () => link().click());
    await act(async () => type(prInput(), '#1927'));
    await act(async () => void key(prInput(), 'Enter'));
    await flush();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    await act(async () => picker().focus());
    await act(async () => type(picker(), 'work'));
    await act(async () => void key(picker(), 'Enter'));
    expect(container.querySelector('[role="status"]')).toBeNull();
  });
});

describe('closing on the backdrop', () => {
  const backdrop = () => container.querySelector<HTMLElement>('[role="dialog"]')!;
  const prompt = () => container.querySelector('textarea')!;
  const click = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

  it('a press in the dialog let go outside it (a drag over the prompt) keeps it open', async () => {
    const { onClose } = await open();
    await act(async () => type(prompt(), 'Add CSV export'));
    await press(prompt());
    await click(backdrop()); // the browser sends the click to where press and release meet: the backdrop
    expect(onClose).not.toHaveBeenCalled();
    expect(prompt().value).toBe('Add CSV export');
  });

  it('a click on the backdrop itself closes it', async () => {
    const { onClose } = await open();
    await press(backdrop());
    await click(backdrop());
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('no branch name (reported: a session meant for main started on a feature branch the folder was left on)', () => {
  it('says which branch the project’s own folder is on, only while the field is empty and the project is a repo', async () => {
    const { ownFolderNote } = await import('../../src/web/src/components/Sidebar/NewWorktreeModal.js');
    const repo = { name: 'inventhor', kind: 'single' as const, ownBranch: 'feat/access-overview' };
    expect(ownFolderNote(repo, '')).toBe(
      'No branch: opens inventhor’s own folder, which is on feat/access-overview now (no new worktree). For another branch, type its name.',
    );
    expect(ownFolderNote(repo, '  ')).not.toBeNull();
    expect(ownFolderNote(repo, 'main')).toBeNull();
    expect(ownFolderNote({ ...repo, ownBranch: null }, '')).toBe(
      'No branch: opens inventhor’s own folder as it is (it is on no branch now).',
    );
    // An older server says nothing of it; a group needs a name; no project picked yet.
    expect(ownFolderNote({ name: 'inventhor', kind: 'single' }, '')).toBeNull();
    expect(ownFolderNote({ name: 'shop', kind: 'group' }, '')).toBeNull();
    expect(ownFolderNote(undefined, '')).toBeNull();
  });
});

describe('images pasted into "What should Claude do?" (as Claude Code shows them)', () => {
  /** A paste of `text` and/or image files; returns the event, to see whether the browser's own paste was prevented. */
  const paste = async (el: Element, { text = '', images = 0 }: { text?: string; images?: number }) => {
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    const file = new File([new Uint8Array([0x89, 0x50])], 'x.png', { type: 'image/png' });
    const items = Array.from({ length: images }, () => ({ kind: 'file', type: 'image/png', getAsFile: () => file }));
    Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : ''), items } });
    await act(async () => void el.dispatchEvent(ev));
    await flush();
    return ev;
  };
  const textarea = () => container.querySelector('textarea')!;
  let kept = 0;
  beforeEach(() => {
    kept = 0;
    api.upload.mockReset().mockImplementation(async () => `id-${++kept}`);
    api.discard.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
  });

  it('each paste puts [Image #N] where it went and is kept at once; Create sends them, in order', async () => {
    await open({ initial: { target: 'jobly' } });
    const ev = await paste(textarea(), { images: 1 });
    expect(ev.defaultPrevented).toBe(true);
    act(() => type(textarea(), textarea().value + 'and '));
    await paste(textarea(), { images: 1 });
    expect(textarea().value).toBe('[Image #1] and [Image #2] ');
    expect(api.upload).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.wd-modal-image')).toHaveLength(2);
    act(() => type(textarea(), textarea().value + 'fix these'));
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: '[Image #1] and [Image #2] fix these', images: ['id-1', 'id-2'] }),
    );
    expect(api.discard).not.toHaveBeenCalled(); // the session takes them
  });

  it('× takes an image and its marker out (and forgets it); the rest are renumbered as Claude will number them', async () => {
    await open({ initial: { target: 'jobly' } });
    await paste(textarea(), { images: 2 });
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove image #1"]')!;
    await act(async () => remove.click());
    expect(api.discard).toHaveBeenCalledWith('id-1');
    expect(textarea().value).toBe('[Image #2] ');
    act(() => type(textarea(), textarea().value + 'go'));
    await submit();
    expect(api.createWorktree).toHaveBeenCalledWith(expect.objectContaining({ prompt: '[Image #1] go', images: ['id-2'] }));
  });

  it('text wins over an image (the terminal rule)', async () => {
    await open({ initial: { target: 'jobly' } });
    expect((await paste(textarea(), { text: 'hello', images: 1 })).defaultPrevented).toBe(false);
    expect(api.upload).not.toHaveBeenCalled();
  });

  it('closed without creating: the kept images are forgotten', async () => {
    await open({ initial: { target: 'jobly' } });
    await paste(textarea(), { images: 1 });
    act(() => root.unmount());
    expect(api.discard).toHaveBeenCalledWith('id-1');
    root = createRoot(container); // afterEach unmounts again
  });
});

describe('in work web: Create hands the creation over and the dialog closes at once', () => {
  it('calls start with the request and closes; it neither waits for the server nor creates by itself', async () => {
    const start = vi.fn();
    const { onClose, onCreated } = await open({ start, initial: { target: 'jobly' } });
    act(() => type(container.querySelector<HTMLTextAreaElement>('textarea')!, 'Add CSV export'));
    await flush();
    await submit();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][0]).toMatchObject({ target: 'jobly', prompt: 'Add CSV export' });
    expect(start.mock.calls[0][0].branch).toBeTruthy();
    expect(api.createWorktree).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
  });
});
