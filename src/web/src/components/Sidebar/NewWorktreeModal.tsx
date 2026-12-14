import { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectPicker } from './ProjectPicker.js';
import {
  createWorktree,
  discardPastedImage,
  fetchBranchCheck,
  fetchProjects,
  lookupPr,
  uploadPastedImage,
  type CreateWorktreeRequest,
  type ProjectSummary,
} from '../../api/panes.js';
import { clipboardImages, imageMarker, imagesToSend, insertAt, withoutMarker, type PastedImage } from '../../state/pasted-images.js';
import type { BranchCheck } from '../../../../core/api-types.js';
import { suggestBranch } from '../../state/branch-suggest.js';
import { onBranchChange } from '../../utils/branch-input.js';
import { useBackdropClose } from '../../hooks/use-backdrop-close.js';
import { fetchAccounts } from '../../api/client.js';
import { accountLabel, accountName } from '../../state/accounts.js';
import type { AccountsWire } from '../../../../core/api-types.js';
import { parsePrRef, workOnPrPrompt, type PrToStart } from '../../../../core/pr/pr-ref.js';
import { Button, Input, Select, TextArea } from '../../ui/index.js';

interface Props {
  /** Pre-fill the modal (e.g. when opened from a PR or Jira issue). */
  initial?: {
    target?: string;
    branch?: string;
    base?: string;
    issueKey?: string;
    /** First message for Claude (Jira / PR picks pre-fill one). */
    prompt?: string;
  };
  /** Title shown in the header. Defaults to "New worktree". */
  title?: string;
  /**
   * Drawn in the page (where a session's terminal goes) rather than as a dialog: no backdrop, Esc doesn't close it,
   * Cancel reads Discard. The form keeps its state while it is hidden (`active` false), so leaving this draft for
   * another session and coming back finds the text and settings as they were.
   */
  page?: boolean;
  /** With `page`: whether it is the one on screen (it is hidden, not unmounted, when it isn't). */
  active?: boolean;
  /** Called with the new session id on successful create; `started` when
   *  Claude was started with the prompt (open its terminal). */
  onCreated: (sessionId: string, result?: { started?: 'started' | 'queued' | 'after-setup'; warnings?: string[] }) => void;
  onClose: () => void;
  /** The Repos page, for a project that isn't in the list yet. */
  onManageRepos?: () => void;
  /** The Accounts page's Add account, from the Claude account pick. */
  onAddAccount?: () => void;
  /** Test seam; defaults to GET /api/branch-check. */
  checkBranch?: (target: string, branch: string) => Promise<BranchCheck>;
  /** Test seam; defaults to GET /api/pr-start. */
  findPr?: (ref: string, target?: string) => Promise<PrToStart>;
  /** Test seam; defaults to GET /api/accounts. */
  loadAccounts?: () => Promise<AccountsWire>;
  /**
   * dirigent web passes this: Create hands the request over and the form closes at once; the creation goes on in the
   * background and the rail shows it (state/creations.ts). Without it the form creates and waits, as it used to.
   */
  start?: (req: CreateWorktreeRequest) => void;
}

/** What a branch check means for what you're about to create; null when it's simply new. Pure. */
export function branchNote(check: BranchCheck, suggested: boolean): { text: string; blocks?: boolean } | null {
  if (!check.valid) return { text: `${check.branch} isn't a branch name git takes.`, blocks: true };
  if (suggested) {
    // A suggestion is swapped for a free name (the dialog shows that one); say why.
    if (check.free && check.free !== check.branch) return { text: `${check.branch} is taken, so a new one: ${check.free}.` };
    if (!check.free) return { text: `${check.branch} and its -2 … -9 are all taken: type a name for the branch.`, blocks: true };
    return null;
  }
  // The branch the project's own folder is on: it can't be checked out twice, so Create opens that folder.
  if (check.ownCheckout)
    return { text: `${check.branch} is the branch the project's own folder is on: Create opens it there (no new worktree).` };
  if (check.session?.archived) return { text: `${check.branch} is an archived session: Create restores it and gives it the prompt.` };
  if (check.session) return { text: `${check.branch} already has a session: Create opens it and gives it the prompt.` };
  if (check.exists) return { text: `${check.branch} exists: Create checks it out, with the commits it has.` };
  return null;
}

/** "More options" with what's set in it, so a value folded away is never a surprise. Pure. */
export function moreLabel(name: string, base: string, account = '', coordinate = false): string {
  const set = [
    name.trim() ? `name “${name.trim()}”` : '',
    base.trim() ? `base ${base.trim()}` : '',
    accountLabel(account),
    coordinate ? 'coordinates' : '',
  ].filter(Boolean);
  return set.length ? `More options: ${set.join(' · ')}` : 'More options: name, base branch';
}

/**
 * Modal for creating a worktree: a project and what Claude should do. The
 * branch field starts empty, the name suggested from that (branch-suggest.ts)
 * only its placeholder — used when it's left empty with a prompt; typing names your own,
 * and a name and a base branch are under "More options". Nothing for
 * Claude: just the worktree; no branch either: the project's own checkout.
 *
 * Reused by every "create worktree from X" flow — PRs (prefill target +
 * branch), Jira (prefill issueKey + branch slug), Tasks (prefill branch
 * as `todo/<slug>`), and the standalone "+ New" button.
 */
/**
 * The branch field's placeholder: the branch an empty field makes — the suggestion (or the free
 * name it gave way to) when there is a prompt, else the project's own checkout. Pure.
 */
/**
 * What Create does with no branch name, said under the empty field: it opens the project's own folder, on whatever
 * branch that folder is on now — which may not be main. Null for a group (it needs a name) or a branch that is set. Pure.
 */
export function ownFolderNote(project: Pick<ProjectSummary, 'name' | 'kind' | 'ownBranch'> | undefined, branch: string): string | null {
  if (!project || project.kind !== 'single' || branch.trim()) return null;
  if (project.ownBranch)
    return `No branch: opens ${project.name}’s own folder, which is on ${project.ownBranch} now (no new worktree). For another branch, type its name.`;
  return project.ownBranch === null ? `No branch: opens ${project.name}’s own folder as it is (it is on no branch now).` : null;
}

export function branchPlaceholder(branch: string, suggested: boolean, isGroup: boolean, hasPrompt: boolean): string {
  if (suggested && branch && hasPrompt) return `${branch} (suggested; type to name your own)`;
  return isGroup ? 'feat/whatever (a group needs one)' : 'empty: the project as it is, on its own checkout';
}

export function NewWorktreeModal({
  initial,
  title = 'New worktree',
  page = false,
  active = true,
  onCreated,
  onClose,
  onManageRepos,
  onAddAccount,
  checkBranch = fetchBranchCheck,
  findPr = lookupPr,
  loadAccounts = fetchAccounts,
  start,
}: Props) {
  const [projects, setProjects] = useState<{
    singles: ProjectSummary[];
    groups: ProjectSummary[];
  } | null>(null);
  const [target, setTarget] = useState(initial?.target ?? '');
  // The branch follows what Claude should do until you edit it (or a pick named one).
  const [branchTyped, setBranchTyped] = useState<string | null>(initial?.branch ?? null);
  const [base, setBase] = useState(initial?.base ?? '');
  const [prompt, setPrompt] = useState(initial?.prompt ?? '');
  // Images pasted into the prompt, `[Image #N]` where each went (as Claude Code shows them); kept by dirigent web at once,
  // so the clipboard is yours again, until the session's agent starts and takes them in.
  const [images, setImages] = useState<PastedImage[]>([]);
  const imageCount = useRef(0);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const created = useRef(false);
  // Closed without creating: the kept ones go (and their previews).
  useEffect(
    () => () => {
      for (const i of imagesRef.current) {
        URL.revokeObjectURL(i.url);
        if (i.id && !created.current) discardPastedImage(i.id);
      }
    },
    [],
  );
  const pasteImages = (files: File[], el: HTMLTextAreaElement) => {
    const added = files.map((f) => ({ file: f, n: ++imageCount.current }));
    const { text, caret } = insertAt(el.value, el.selectionStart, el.selectionEnd, added.map((a) => imageMarker(a.n) + ' ').join(''));
    setPrompt(text);
    requestAnimationFrame(() => el.setSelectionRange(caret, caret));
    setImages((cur) => [...cur, ...added.map((a) => ({ n: a.n, url: URL.createObjectURL(a.file) }))]);
    for (const a of added) {
      uploadPastedImage(a.file).then(
        (id) => {
          // Removed while it was on its way: it goes again.
          if (!imagesRef.current.some((i) => i.n === a.n)) return discardPastedImage(id);
          setImages((cur) => cur.map((i) => (i.n === a.n ? { ...i, id } : i)));
        },
        (e: Error) => setImages((cur) => cur.map((i) => (i.n === a.n ? { ...i, error: e.message } : i))),
      );
    }
  };
  const removeImage = (n: number) => {
    const gone = images.find((i) => i.n === n);
    if (!gone) return;
    URL.revokeObjectURL(gone.url);
    if (gone.id) discardPastedImage(gone.id);
    setImages((cur) => cur.filter((i) => i.n !== n));
    setPrompt((p) => withoutMarker(p, n));
  };
  const imagesPending = images.some((i) => !i.id && !i.error && prompt.includes(imageMarker(i.n)));
  const [name, setName] = useState('');
  // It may start and drive sessions of its own: ticking it is the grant (`dirigent coordinate --on`).
  const [coordinate, setCoordinate] = useState(false);
  const [more, setMore] = useState(!!initial?.base);
  // Claude accounts: a pick shows only when there is more than one (the default is preselected); with one, a link to add another.
  const [accounts, setAccounts] = useState<AccountsWire | null>(null);
  const [onlyAccount, setOnlyAccount] = useState(false);
  const [account, setAccount] = useState('');
  useEffect(() => {
    let live = true;
    loadAccounts().then(
      (a) => {
        if (!live) return;
        if (a.accounts.length < 2) return setOnlyAccount(a.accounts.length === 1);
        setAccounts(a);
        setAccount((cur) => cur || (a.accounts.find((x) => x.isDefault) ?? a.accounts[0]).name);
      },
      () => {
        /* no answer: no account to pick, the default is used */
      },
    );
    return () => {
      live = false;
    };
    // Read once, when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const defaultAccount = accounts?.accounts.find((x) => x.isDefault)?.name ?? '';
  const otherAccount = accounts && account && account !== defaultAccount ? account : '';
  // Starting on someone's PR: its link or number, looked up (gh pr view), then
  // its repo, branch and first prompt filled in — on their branch, pushes land in their PR.
  const [prOpen, setPrOpen] = useState(false);
  const [prRef, setPrRef] = useState('');
  const [prLooking, setPrLooking] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);
  const [fromPr, setFromPr] = useState<PrToStart | null>(null);
  const lookUpPr = () => {
    if (!prRef.trim() || prLooking) return;
    setPrLooking(true);
    setPrError(null);
    // A link names its repo (the project follows it); a bare number is the picked project's.
    const ref = prRef.trim();
    findPr(ref, parsePrRef(ref)?.repo ? undefined : target.trim() || undefined).then(
      (pr) => {
        setFromPr(pr);
        setTarget(pr.alias);
        setBranchTyped(pr.branch);
        setBase('');
        setPrompt(workOnPrPrompt(pr));
        setPrOpen(false);
        setPrLooking(false);
      },
      (e: Error) => {
        setPrError(e.message);
        setPrLooking(false);
      },
    );
  };
  const suggestion = suggestBranch(prompt);
  const suggested = branchTyped === null;
  const wanted = branchTyped ?? suggestion;
  // Is the branch new for this project? Asked as you type (a pause), and again right before creating.
  const [check, setCheck] = useState<(BranchCheck & { target: string }) | null>(null);
  const checkFor = check && check.target === target.trim() && check.branch === wanted.trim() ? check : null;
  // A suggestion that's taken gives way to a free name: new work never lands on an old branch unasked.
  const branch = suggested && checkFor?.free ? checkFor.free : wanted;
  const ownNote = ownFolderNote(
    projects?.singles.find((p) => p.name === target.trim()),
    branch,
  );
  const note = checkFor ? branchNote(checkFor, suggested) : ownNote ? { text: ownNote } : null;
  const checkRef = useRef(checkBranch);
  checkRef.current = checkBranch;
  useEffect(() => {
    const t = target.trim();
    const b = wanted.trim();
    if (!t || !b) return;
    let live = true;
    const timer = setTimeout(() => {
      checkRef.current(t, b).then(
        (r) => live && setCheck({ ...r, target: t }),
        () => {
          /* no answer: create as asked; the server still resolves the branch */
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [target, wanted]);
  const formRef = useRef<HTMLFormElement>(null);
  // Created, but Claude didn't start: say so here, then let them go on.
  const [createdNoStart, setCreatedNoStart] = useState<{ id: string; reason: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstFocusRef = useRef<HTMLSelectElement | HTMLInputElement | HTMLTextAreaElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    fetchProjects().then(
      (p) => {
        setProjects(p);
        // Nothing prefilled: the project is yours to pick (the first in the list was a guess you typed past),
        // unless there is only one.
        const only = p.singles.length + p.groups.length === 1 ? (p.singles[0] ?? p.groups[0]) : undefined;
        if (only) setTarget((t) => t || only.name);
      },
      () => setProjects({ singles: [], groups: [] }),
    );
  }, []);

  // Auto-focus the first non-prefilled field once projects are loaded.
  // The effect body runs after React commits the DOM for the freshly-
  // populated <select>, so firstFocusRef is guaranteed to point at the
  // real element. (The previous setTimeout(0) raced against the commit
  // and would focus a stale ref or nothing when fetchProjects was slow.)
  useEffect(() => {
    if (!projects) return;
    // A project already there (prefilled, or the only one): what to do is what's left to say; else the project first.
    (target && promptRef.current ? promptRef.current : firstFocusRef.current)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the projects have come
  }, [projects]);

  // A page form shown again (back from another session): the keyboard is where Claude's prompt would be.
  const wasActive = useRef(active);
  useEffect(() => {
    if (page && active && !wasActive.current) promptRef.current?.focus();
    wasActive.current = active;
  }, [page, active]);

  const targetOptions = useMemo(() => {
    if (!projects) return [] as ProjectSummary[];
    return [...projects.groups, ...projects.singles];
  }, [projects]);
  const isGroup = !!projects?.groups.some((g) => g.name === target);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!target.trim()) {
      setError('Pick a project.');
      return;
    }
    // No branch: the project as it is, on its own checkout (`dirigent tree <repo>`).
    if (!branch.trim() && isGroup) {
      setError(`${target} is a group: give it a branch (a group has no one checkout to open).`);
      return;
    }
    if (!branch.trim() && base.trim()) {
      setMore(true);
      setError('A base needs a branch to fork. Leave both empty to open the project as it is.');
      return;
    }
    if (note?.blocks) {
      setError(note.text);
      return;
    }
    // Ctrl+Enter doesn't wait for the button: an image still on its way would be left out.
    if (imagesPending) {
      setError('An image is still being kept: a moment.');
      return;
    }
    setSubmitting(true);
    setError(null);
    // A suggestion not checked yet (created within the pause): ask now, so it can't land on a taken branch.
    let finalBranch = branch.trim();
    if (suggested && finalBranch && !checkFor) {
      const r = await checkBranch(target.trim(), finalBranch).catch(() => null);
      if (r?.free) finalBranch = r.free;
    }
    const toSend = imagesToSend(prompt, images);
    const req: CreateWorktreeRequest = {
      target: target.trim(),
      branch: finalBranch,
      base: base.trim() || undefined,
      issueKey: initial?.issueKey,
      prompt: toSend.prompt.trim() || undefined,
      ...(toSend.ids.length && toSend.prompt.trim() ? { images: toSend.ids } : {}),
      name: name.trim() || undefined,
      // Only a pick other than the configured default is sent: without one the server uses the default.
      account: otherAccount || undefined,
      ...(coordinate ? { coordinate: true } : {}),
    };
    // In dirigent web: the creation goes on in the rail, so there is nothing to wait for here. The session takes the kept images.
    if (start) {
      start(req);
      created.current = true;
      onClose();
      return;
    }
    try {
      const res = await createWorktree(req);
      created.current = true;
      if (res.startError) {
        setCreatedNoStart({ id: res.sessionId, reason: res.startError });
        setSubmitting(false);
        return;
      }
      onCreated(res.sessionId, { started: res.started, ...(res.warnings?.length ? { warnings: res.warnings } : {}) });
    } catch (err) {
      setError((err as Error).message);
      setSubmitting(false);
    }
  }

  const backdrop = useBackdropClose(onClose);

  const form = (
    <form className={page ? 'wd-new-session-form' : 'wd-modal wd-new-worktree'} onSubmit={submit} ref={formRef}>
      <header className="wd-modal-header">
        <h2>{title}</h2>
        {!page && (
          <Button variant="quiet" icon className="wd-modal-close" onClick={onClose} aria-label="Close">
            ×
          </Button>
        )}
      </header>
      <div className="wd-modal-body">
        <label className="wd-modal-row">
          <span>Project</span>
          <ProjectPicker
            projects={targetOptions}
            value={target}
            onChange={(name) => {
              setTarget(name);
              // Picked: on to what to do.
              promptRef.current?.focus();
            }}
            disabled={submitting || prLooking}
            inputRef={(el) => {
              if (!initial?.target) firstFocusRef.current = el;
            }}
          />
        </label>
        {onManageRepos && (
          <Button variant="link" className="wd-modal-aside" onClick={onManageRepos}>
            Not in the list? Repos & groups…
          </Button>
        )}
        {fromPr && fromPr.alias === target && fromPr.branch === branch ? (
          <p className="wd-modal-pr" role="status">
            PR #{fromPr.number} by @{fromPr.author || 'its author'}: {fromPr.title}. On their branch <code>{fromPr.branch}</code>: what you
            push lands in their PR.
          </p>
        ) : prOpen ? (
          <label className="wd-modal-row">
            <span>Pull request: its link, or # in the project above</span>
            <span className="wd-modal-pr-row">
              <Input
                autoFocus
                value={prRef}
                onChange={(e) => setPrRef(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    lookUpPr();
                  }
                }}
                placeholder="A pull request link, or #123"
                disabled={submitting || prLooking}
              />
              <Button onClick={lookUpPr} disabled={submitting || prLooking || !prRef.trim()}>
                {prLooking ? 'Looking…' : 'Use it'}
              </Button>
            </span>
            {prError && (
              <span className="wd-modal-error" role="alert">
                {prError}
              </span>
            )}
          </label>
        ) : (
          <Button variant="link" className="wd-modal-aside" onClick={() => setPrOpen(true)} disabled={submitting}>
            Start from a pull request…
          </Button>
        )}
        <label className="wd-modal-row">
          <span>What should Claude do?</span>
          <TextArea
            ref={(el) => {
              promptRef.current = el;
              if (initial?.target) firstFocusRef.current = el;
            }}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onPaste={(e) => {
              const files = clipboardImages(e.clipboardData);
              if (!files.length) return;
              e.preventDefault();
              pasteImages(files, e.currentTarget);
            }}
            onKeyDown={(e) => {
              // Enter is a new line here; Ctrl+Enter (⌘+Enter) creates.
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                formRef.current?.requestSubmit();
              }
            }}
            placeholder="Add CSV export to the invoices endpoint"
            rows={prompt.split('\n').length > 3 ? 8 : 4}
            disabled={submitting || prLooking}
          />
          {images.length > 0 && (
            <span className="wd-modal-images">
              {images.map((i) => (
                <span key={i.n} className="wd-modal-image" title={i.error ?? (i.id ? undefined : 'Keeping it…')}>
                  <img src={i.url} alt={imageMarker(i.n)} className={i.error ? 'wd-modal-image-bad' : i.id ? '' : 'wd-modal-image-wait'} />
                  <span>{i.error ? `#${i.n} failed` : `#${i.n}`}</span>
                  <Button variant="quiet" icon onClick={() => removeImage(i.n)} disabled={submitting} aria-label={`Remove image #${i.n}`}>
                    ×
                  </Button>
                </span>
              ))}
            </span>
          )}
          <span className="wd-modal-hint">Leave it empty to just make the worktree. Ctrl+Enter creates. Paste images with Ctrl+V.</span>
        </label>
        <label className="wd-modal-row">
          <span>Branch</span>
          {/* Empty until you type: the suggestion is only its placeholder (nothing to delete to name your own). */}
          <Input
            name="branch"
            value={branchTyped ?? ''}
            onChange={onBranchChange((b) => setBranchTyped(b === '' ? null : b))}
            placeholder={branchPlaceholder(branch, suggested, isGroup, prompt.trim() !== '')}
            disabled={submitting}
          />
        </label>
        {note && (
          <p className={'wd-modal-branch-note' + (note.blocks ? ' wd-modal-branch-note-bad' : '')} role="status">
            {note.text}
          </p>
        )}
        <Button variant="link" className="wd-modal-more" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          {more ? '▾' : '▸'} {more ? 'More options: name, base branch' : moreLabel(name, base, otherAccount, coordinate)}
        </Button>
        {more && (
          <>
            <label className="wd-modal-row">
              <span>Name (optional)</span>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="shown instead of the branch, e.g. PDF generation speed"
                maxLength={120}
                disabled={submitting}
              />
            </label>
            {accounts && (
              <label className="wd-modal-row">
                <span>Claude account</span>
                <Select value={account} onChange={(e) => setAccount(e.target.value)} disabled={submitting}>
                  {accounts.accounts.map((a) => (
                    <option key={a.name} value={a.name} disabled={a.loggedIn === false}>
                      {accountName(a)}
                      {a.loggedIn === false ? ' — not logged in' : ''}
                    </option>
                  ))}
                </Select>
                {onAddAccount && (
                  <Button variant="link" onClick={onAddAccount} disabled={submitting}>
                    Add account…
                  </Button>
                )}
              </label>
            )}
            {!accounts && onlyAccount && onAddAccount && (
              <p className="wd-modal-row wd-modal-hint">
                <span>Claude account</span>
                <span>
                  one login (~/.claude) ·{' '}
                  <Button variant="link" onClick={onAddAccount} disabled={submitting}>
                    Add another account…
                  </Button>
                </span>
              </p>
            )}
            <label className="wd-modal-row">
              <span>Coordinate</span>
              <span>
                <input type="checkbox" checked={coordinate} onChange={(e) => setCoordinate(e.target.checked)} disabled={submitting} /> its
                Claude may start, message and finish sessions of its own without asking (their permission prompts still come to you)
              </span>
            </label>
            <label className="wd-modal-row">
              <span>Base branch (optional)</span>
              <Input
                value={base}
                onChange={(e) => setBase(e.target.value)}
                placeholder="leave blank to use the default"
                disabled={submitting}
              />
            </label>
          </>
        )}
        {error && <p className="wd-modal-error">{error}</p>}
        {createdNoStart && (
          <p className="wd-modal-error" role="alert">
            The worktree was created, but Claude didn&apos;t start: {createdNoStart.reason}. Open the session and start it from its Terminal
            tab.
          </p>
        )}
      </div>
      <footer className="wd-modal-footer">
        <Button onClick={onClose} disabled={submitting}>
          {page ? 'Discard' : 'Cancel'}
        </Button>
        {createdNoStart ? (
          <Button variant="primary" onClick={() => onCreated(createdNoStart.id)}>
            Open session
          </Button>
        ) : (
          <Button
            variant="primary"
            type="submit"

            // Only a project is needed: an empty branch opens a repo as it is,
            // and submit explains the cases that do need one (a group, a base).
            disabled={submitting || imagesPending || !target.trim() || !!note?.blocks}
          >
            {submitting ? 'Creating…' : prompt.trim() ? 'Create and start' : 'Create'}
          </Button>
        )}
      </footer>
    </form>
  );
  if (page) return form;
  return (
    <div
      className="wd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      onMouseDown={backdrop.onMouseDown}
      onClick={backdrop.onClick}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      {form}
    </div>
  );
}
