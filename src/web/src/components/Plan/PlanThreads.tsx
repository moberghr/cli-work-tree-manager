import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { PlanMessageWire, PlanThreadWire, PlanWire } from '../../../../core/plan/plan-types.js';
import { planDomId, type PlanElementThreadsProps, type PlanSectionProps } from '../../state/plan/common.js';
import {
  CRITIC_EXPLAINER,
  authorName,
  commentButtonLabel,
  elementLabels,
  excerpt,
  resolvedLine,
  threadCounts,
  threadStartsOpen,
  threadState,
} from '../../state/plan/threads.js';
import { platformOf } from '../../state/terminal-links.js';
import { Badge, Button, TextArea } from '../../ui/index.js';
import { timeAgo } from '../../utils/time.js';
import { Markdown } from '../Markdown.js';

/**
 * The Plan tab's threads: an element's comment button and, opened under it, its threads and a composer
 * (`ElementThreads`, the `elementThreads` slot); the side list of every thread is `PlanThreadList.tsx` (the `threadList` slot).
 * What is open and which resolved threads are unfolded are kept by `PlanThreadsProvider` for as long as the tab is
 * mounted, so a section folded and opened again — or a click in the list — finds them as they were; the drafts, for as
 * long as the page is open (`planDrafts`).
 * Comment text goes through the sanitizing Markdown only.
 */

interface ThreadsState {
  /** The current revision's element labels, by id. */
  labels: Map<string, string>;
  /** Elements whose threads are open under them. */
  open: ReadonlySet<string>;
  setOpen(anchor: string, open: boolean): void;
  /** Resolved threads unfolded. */
  unfolded: ReadonlySet<string>;
  setUnfolded(id: string, on: boolean): void;
  /** Text being written, by `new:<anchor>` or `reply:<thread>`; kept when a composer is closed with Esc, or the tab left. */
  drafts: Map<string, string>;
  /** The critic's thread that says what the critic is: the first of them drawn. */
  explainer: { id: string | null };
}

/**
 * Text typed on the Plan tab and not saved yet — a comment being written (`new:<anchor>`, `reply:<thread>`), a note on
 * a decision (`noteDraftKey`) — kept by session for as long as the page is open, so switching to another tab or session
 * and back finds it as it was. Cleared when it is saved; nothing is written anywhere.
 */
const draftsBySession = new Map<string, Map<string, string>>();

/** A session's drafts on the Plan tab (made on first use). */
export function planDrafts(sessionId: string): Map<string, string> {
  let m = draftsBySession.get(sessionId);
  if (!m) {
    m = new Map();
    draftsBySession.set(sessionId, m);
  }
  return m;
}

/** The key a decision's note is kept under among a session's drafts. */
export const noteDraftKey = (decision: string): string => `note:${decision}`;

const ThreadsContext = createContext<ThreadsState | null>(null);

export function useThreadsState(): ThreadsState {
  const s = useContext(ThreadsContext);
  if (!s) throw new Error('A plan thread is drawn outside PlanThreadsProvider.');
  return s;
}

const addTo = (set: ReadonlySet<string>, keys: readonly string[]) => new Set([...set, ...keys]);
const takeFrom = (set: ReadonlySet<string>, key: string) => {
  const next = new Set(set);
  next.delete(key);
  return next;
};

/**
 * Holds the threads' state for the tab. The elements with a thread that starts open (`threadStartsOpen`) are open on
 * load; a thread that later comes to start open (a new one, an agent's reply) opens its element too, and nothing is
 * closed for you.
 */
export function PlanThreadsProvider({ sessionId, wire, children }: { sessionId: string; wire: PlanWire; children: ReactNode }) {
  const labels = useMemo(() => elementLabels(wire), [wire]);
  const [open, setOpenSet] = useState<ReadonlySet<string>>(() => new Set(wire.threads.filter(threadStartsOpen).map((t) => t.anchor)));
  const [unfolded, setUnfoldedSet] = useState<ReadonlySet<string>>(() => new Set());
  const startedOpen = useRef(new Map(wire.threads.map((t) => [t.id, threadStartsOpen(t)])));
  useEffect(() => {
    const was = startedOpen.current;
    const opening: string[] = [];
    for (const t of wire.threads) {
      const now = threadStartsOpen(t);
      if (now && !was.get(t.id)) opening.push(t.anchor);
      was.set(t.id, now);
    }
    if (opening.length) setOpenSet((s) => addTo(s, opening));
  }, [wire.threads]);
  const drafts = planDrafts(sessionId);
  // The tab goes: a session with no draft left keeps no entry.
  useEffect(
    () => () => {
      if (drafts.size === 0 && draftsBySession.get(sessionId) === drafts) draftsBySession.delete(sessionId);
    },
    [sessionId, drafts],
  );
  const explainer = useRef<{ id: string | null }>({ id: null });
  const setOpen = useCallback((anchor: string, on: boolean) => setOpenSet((s) => (on ? addTo(s, [anchor]) : takeFrom(s, anchor))), []);
  const setUnfolded = useCallback((id: string, on: boolean) => setUnfoldedSet((s) => (on ? addTo(s, [id]) : takeFrom(s, id))), []);
  const value = useMemo<ThreadsState>(
    () => ({ labels, open, setOpen, unfolded, setUnfolded, drafts, explainer: explainer.current }),
    [labels, open, setOpen, unfolded, setUnfolded, drafts],
  );
  return <ThreadsContext.Provider value={value}>{children}</ThreadsContext.Provider>;
}

// ---------------------------------------------------------------------------------------------------------------
// An element's threads

/** A speech bubble, drawn in the text's colour. */
function CommentIcon() {
  return (
    <svg className="plan-comment-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden focusable="false">
      <path
        d="M2.5 3.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5V10.5h-.5a1 1 0 0 1-1-1z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * An element's threads: its comment button (quiet until pointed at while it has none; with how many it has, and a mark
 * while the critic has a doubt open on it), and, opened, its threads and a composer under the element, the row's full
 * width. Its first child is the button: the element's row places it at its end (plan-threads.css / plan-data-model.css, "Threads").
 */
export function ElementThreads(p: PlanElementThreadsProps) {
  const s = useThreadsState();
  const list = p.threads.get(p.anchor) ?? [];
  const isOpen = s.open.has(p.anchor);
  const [composing, setComposing] = useState(false);
  if (p.readOnly && list.length === 0) return null;
  const label = s.labels.get(p.anchor) ?? list[0]?.label ?? p.anchor;
  const { open, critic: criticOpen } = threadCounts(list);
  const critic = criticOpen > 0;
  const panelId = `${planDomId(p.anchor)}-threads`;
  const toggle = () => {
    if (isOpen) {
      s.setOpen(p.anchor, false);
      setComposing(false);
    } else {
      s.setOpen(p.anchor, true);
      if (list.length === 0) setComposing(true);
    }
  };
  const closeComposer = () => {
    setComposing(false);
    if (list.length === 0) s.setOpen(p.anchor, false);
  };
  const cls = [
    'plan-comment',
    list.length === 0 ? 'plan-comment-empty' : '',
    isOpen ? 'plan-comment-on' : '',
    critic ? 'plan-comment-critic' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <>
      <span className={cls}>
        <Button
          variant="link"
          tone={list.length === 0 || open === 0 ? 'muted' : undefined}
          className="plan-comment-btn"
          aria-expanded={isOpen}
          {...(isOpen ? { 'aria-controls': panelId } : {})}
          aria-label={commentButtonLabel(label, list.length, critic)}
          title={list.length === 0 ? 'Comment' : isOpen ? 'Hide the comments' : 'Show the comments'}
          onClick={toggle}
        >
          <CommentIcon />
          {list.length > 0 && <span className="plan-comment-n">{list.length}</span>}
          {critic && <span className="plan-comment-dot" aria-hidden />}
        </Button>
      </span>
      {isOpen && (
        <div className="plan-thread-panel" id={panelId}>
          {list.map((t) => (
            <ThreadView key={t.id} thread={t} readOnly={p.readOnly} onComment={p.onComment} onResolve={p.onResolve} />
          ))}
          {!p.readOnly &&
            (composing ? (
              <PlanComposer
                draftKey={`new:${p.anchor}`}
                placeholder={`Comment on ${label}…`}
                sendLabel="Comment"
                onSend={(body) => p.onComment(p.anchor, body)}
                onSent={() => setComposing(false)}
                onCancel={closeComposer}
              />
            ) : (
              <Button variant="link" tone="muted" className="plan-thread-new" onClick={() => setComposing(true)}>
                + Add a comment
              </Button>
            ))}
        </div>
      )}
    </>
  );
}

type ThreadCalls = Pick<PlanSectionProps, 'onComment' | 'onResolve'>;

/** One message: who, when, the text. */
function Message({ m, level }: { m: PlanMessageWire; level?: PlanThreadWire['level'] }) {
  return (
    <div className={`plan-msg plan-msg-${m.author}`}>
      <div className="plan-msg-head">
        <span className={`plan-author plan-author-${m.author}`}>{authorName(m.author)}</span>
        {level && (
          <Badge
            kind="status"
            tone={level === 'blocking' ? 'danger' : 'neutral'}
            title={level === 'blocking' ? 'The critic calls it blocking' : 'A question'}
          >
            {level}
          </Badge>
        )}
        <time className="plan-msg-time" dateTime={m.at} title={new Date(m.at).toLocaleString()}>
          {timeAgo(m.at)}
        </time>
      </div>
      <div className="plan-msg-body">
        <Markdown source={m.body} />
      </div>
    </div>
  );
}

/**
 * A thread: its first message, the replies indented, a line saying whether it went to the agent, and Reply and
 * Resolve / Reopen. Resolved, it is one line until unfolded. `listed`: drawn in the side list (an element no longer in
 * the plan), where the list's rows find it by its id.
 */
export function ThreadView({
  thread: t,
  readOnly,
  listed,
  ...calls
}: ThreadCalls & { thread: PlanThreadWire; readOnly: boolean; listed?: boolean }) {
  const s = useThreadsState();
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The first of the critic's open doubts drawn says once what the critic is. Resolved or gone, it hands that on to
  // the next one drawn (on the tab's next render: the plan read again).
  let explain = false;
  if (t.author === 'critic' && t.resolved && s.explainer.id === t.id) s.explainer.id = null;
  if (t.author === 'critic' && !t.resolved) {
    if (s.explainer.id === null) s.explainer.id = t.id;
    explain = s.explainer.id === t.id;
  }
  const explainer = s.explainer;
  useEffect(
    () => () => {
      if (explainer.id === t.id) explainer.id = null;
    },
    [explainer, t.id],
  );
  const id = listed ? `plan-thread-${t.id}` : undefined;
  const unfolded = s.unfolded.has(t.id);
  if (t.resolved && !unfolded && !replying) {
    return (
      <div className="plan-thread plan-thread-folded" id={id}>
        <span className="plan-thread-check" aria-hidden>
          ✓
        </span>
        <span className="plan-thread-folded-line">{resolvedLine(t)}</span>
        <span className="plan-thread-folded-text">{excerpt(t.body, 60)}</span>
        <Button
          variant="link"
          tone="muted"
          className="plan-thread-show"
          onClick={() => s.setUnfolded(t.id, true)}
          aria-label={`Show the resolved thread: ${excerpt(t.body, 60)}`}
        >
          show
        </Button>
      </div>
    );
  }
  const state = threadState(t);
  const resolve = () => {
    setBusy(true);
    setError(null);
    calls.onResolve(t.id, !t.resolved).then(
      () => {
        if (!t.resolved) s.setUnfolded(t.id, false);
        setBusy(false);
      },
      (e: Error) => {
        setError(e.message);
        setBusy(false);
      },
    );
  };
  return (
    <div className={`plan-thread plan-thread-${t.author}${t.resolved ? ' plan-thread-resolved' : ''}`} id={id}>
      {explain && <p className="plan-thread-explain">{CRITIC_EXPLAINER}</p>}
      <Message m={t} level={t.level} />
      {t.replies.length > 0 && (
        <div className="plan-thread-replies">
          {t.replies.map((r) => (
            <Message key={r.id} m={r} />
          ))}
        </div>
      )}
      <div className="plan-thread-foot">
        {t.resolved && (
          <span className="plan-thread-state plan-thread-state-resolved">
            <span aria-hidden>✓ </span>Resolved
          </span>
        )}
        {state && <span className={`plan-thread-state plan-thread-state-${state.kind}`}>{state.text}</span>}
        <span className="plan-thread-actions">
          {!readOnly && !replying && (
            <Button variant="link" tone="muted" onClick={() => setReplying(true)}>
              Reply
            </Button>
          )}
          {!readOnly && (
            <Button variant="link" tone="muted" disabled={busy} onClick={resolve}>
              {t.resolved ? 'Reopen' : 'Resolve'}
            </Button>
          )}
          {t.resolved && unfolded && (
            <Button variant="link" tone="muted" onClick={() => s.setUnfolded(t.id, false)}>
              Hide
            </Button>
          )}
        </span>
      </div>
      {error && (
        <p className="plan-thread-error" role="alert">
          {error}
        </p>
      )}
      {replying && (
        <PlanComposer
          draftKey={`reply:${t.id}`}
          placeholder="Reply…"
          sendLabel="Reply"
          onSend={(body) => calls.onComment(t.anchor, body, t.id)}
          onSent={() => setReplying(false)}
          onCancel={() => setReplying(false)}
        />
      )}
    </div>
  );
}

const MAC = typeof navigator !== 'undefined' && platformOf(navigator.userAgent) === 'mac';

/**
 * A comment or a reply being written: ⌘/Ctrl+Enter sends, Esc closes it (what was written stays, for the next time it
 * opens while the tab is open); Comment is off while there is nothing to send or it is being sent; the server's
 * refusal shows under it.
 */
function PlanComposer({
  draftKey,
  placeholder,
  sendLabel,
  onSend,
  onSent,
  onCancel,
}: {
  draftKey: string;
  placeholder: string;
  sendLabel: string;
  onSend: (body: string) => Promise<void>;
  onSent: () => void;
  onCancel: () => void;
}) {
  const s = useThreadsState();
  const [value, setValue] = useState(() => s.drafts.get(draftKey) ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const change = (v: string) => {
    setValue(v);
    if (v) s.drafts.set(draftKey, v);
    else s.drafts.delete(draftKey);
  };
  const send = () => {
    const body = value.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    onSend(body).then(
      () => {
        // Typed meanwhile: kept. Only what was sent is cleared.
        if ((s.drafts.get(draftKey) ?? '').trim() === body) s.drafts.delete(draftKey);
        setValue((now) => (now.trim() === body ? '' : now));
        setSending(false);
        onSent();
      },
      (e: Error) => {
        setError(e.message);
        setSending(false);
      },
    );
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="plan-composer">
      <TextArea
        ref={ref}
        rows={3}
        className="plan-composer-input"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder.replace(/…$/, '')}
        onChange={(e) => change(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {error && (
        <p className="plan-composer-error" role="alert">
          {error}
        </p>
      )}
      <div className="plan-composer-actions">
        <span className="plan-composer-hint">
          {MAC ? '⌘↵' : 'Ctrl+Enter'} · Esc to close · nothing reaches the agent until Request changes
        </span>
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" disabled={!value.trim() || sending} onClick={send}>
          {sending ? 'Saving…' : sendLabel}
        </Button>
      </div>
    </div>
  );
}
