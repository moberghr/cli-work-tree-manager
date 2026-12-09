import type { PlanThreadWire, PlanWire } from '../../../../core/plan/plan-types.js';
import { count, fitText } from './common.js';

/** PURE — Threads: the threads by element and their groups, what each says, the critic's explainer, the comment button's words. */

/** The threads by the element they are on, each list in the order they were started. */
export function threadsByAnchor(threads: readonly PlanThreadWire[]): Map<string, PlanThreadWire[]> {
  const out = new Map<string, PlanThreadWire[]>();
  for (const t of threads) {
    const list = out.get(t.anchor);
    if (list) list.push(t);
    else out.set(t.anchor, [t]);
  }
  return out;
}

/** The threads counted: open (not resolved), and the critic's among them. What Request changes would send is the wire's `unsent`. */
export function threadCounts(threads: readonly PlanThreadWire[]): { open: number; critic: number } {
  let open = 0;
  let critic = 0;
  for (const t of threads) {
    if (t.resolved) continue;
    open++;
    if (t.author === 'critic') critic++;
  }
  return { open, critic };
}

/** The threads on elements the current revision no longer has. */
export function orphanThreads(threads: readonly PlanThreadWire[]): PlanThreadWire[] {
  return threads.filter((t) => !t.inPlan);
}

/**
 * How many of a thread's messages Request changes would send (the server's rule, `unsentForAgent`): its first one
 * when it is the user's, or the critic's left unresolved, not sent yet; and the user's replies not sent yet. Kept for
 * `threadGroup`, which must tell per thread whether something in it goes; a total is the wire's `unsent`.
 */
export function unsentIn(t: PlanThreadWire): number {
  let n = !t.sent && (t.author === 'user' || (t.author === 'critic' && !t.resolved)) ? 1 : 0;
  for (const r of t.replies) if (r.author === 'user' && !r.sent) n++;
  return n;
}

/** Where a thread stands, as the list groups them. */
type ThreadGroupKey = 'send' | 'waiting' | 'replied' | 'resolved';

/**
 * Where a thread stands: something in it goes with Request changes (`send` — even resolved: the server sends a
 * user's comment either way); else resolved; else the agent spoke last (`replied`: it waits on you); else it waits on
 * the agent.
 */
export function threadGroup(t: PlanThreadWire): ThreadGroupKey {
  if (unsentIn(t) > 0) return 'send';
  if (t.resolved) return 'resolved';
  const last = t.replies.length ? t.replies[t.replies.length - 1] : t;
  return last.author === 'agent' ? 'replied' : 'waiting';
}

/** A thread starts open on the page: unresolved, and the critic's, or with something to send, or the agent's answer waiting on you. */
export function threadStartsOpen(t: PlanThreadWire): boolean {
  if (t.resolved) return false;
  const g = threadGroup(t);
  return t.author === 'critic' || g === 'send' || g === 'replied';
}

interface ThreadGroupView {
  key: ThreadGroupKey;
  title: string;
  /** What its title counts: for `send`, the messages Request changes would send (the wire's `unsent`); else threads. */
  count: number;
  threads: PlanThreadWire[];
  /** It starts folded (the resolved ones). */
  folded: boolean;
}

const GROUP_TITLES: Record<ThreadGroupKey, string> = {
  send: 'To send',
  waiting: 'Waiting on the agent',
  replied: 'Agent replied',
  resolved: 'Resolved',
};

/** Every thread in the side list's groups — to send, waiting on the agent, the agent replied, resolved — empty ones left out, each in the order started. `unsent`: the wire's count of what Request changes would send. */
export function threadGroups(threads: readonly PlanThreadWire[], unsent: number): ThreadGroupView[] {
  const by: Record<ThreadGroupKey, PlanThreadWire[]> = { send: [], waiting: [], replied: [], resolved: [] };
  for (const t of threads) by[threadGroup(t)].push(t);
  return (['send', 'waiting', 'replied', 'resolved'] as const)
    .filter((k) => by[k].length > 0)
    .map((key) => ({
      key,
      title: GROUP_TITLES[key],
      count: key === 'send' ? unsent : by[key].length,
      threads: by[key],
      folded: key === 'resolved',
    }));
}

/** What a thread's state line says: it goes with Request changes, it went, or (a critic's doubt you resolved) it was kept back. */
export function threadState(t: PlanThreadWire): { text: string; kind: 'send' | 'sent' | 'kept' } | null {
  const g = threadGroup(t);
  if (g === 'send') return { text: 'Not sent yet — goes with Request changes', kind: 'send' };
  if (t.author === 'critic' && !t.sent) return { text: 'Resolved — kept back from the agent', kind: 'kept' };
  if (t.sent && t.author !== 'agent')
    return { text: g === 'replied' ? 'Sent to the agent · it replied' : 'Sent to the agent', kind: 'sent' };
  return null;
}

/** Who wrote a message, as its chip says it. */
export function authorName(author: PlanThreadWire['author']): 'You' | 'Agent' | 'Critic' {
  return author === 'user' ? 'You' : author === 'agent' ? 'Agent' : 'Critic';
}

/** A resolved thread folded to a line: `Resolved · 2 messages`. */
export function resolvedLine(t: PlanThreadWire): string {
  return `Resolved · ${count(1 + t.replies.length, 'message')}`;
}

/**
 * A body's first line with text, as plain text — without its Markdown lead (`# `, `> `, `- `), emphasis, code ticks
 * or a link's address (a word's own `_`, as in `send_after`, stays) — cut to `max` characters.
 */
export function excerpt(body: string, max = 80): string {
  const line =
    body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '') ?? '';
  const plain = line
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,;:!?]|$)/g, '$1$2');
  return fitText(plain, max);
}

/**
 * What the comment button says to a screen reader: `Comment on Message.sendAt`, `2 comments on Message.sendAt`, and
 * `, a doubt from the critic` while one of them is the critic's, open.
 */
export function commentButtonLabel(label: string, threads: number, criticOpen = false): string {
  const base = threads === 0 ? `Comment on ${label}` : `${count(threads, 'comment')} on ${label}`;
  return criticOpen ? `${base}, a doubt from the critic` : base;
}

/** Where the side list of threads stands beside the plan rather than above it (plan-threads.css has the same width). */
export const THREADS_SIDE_QUERY = '(min-width: 1500px)';

/** Said once, with the first of the critic's doubts shown. */
export const CRITIC_EXPLAINER =
  'A second agent read the plan before you. Resolve a doubt to drop it; unresolved ones go to the agent with your comments.';

/** The current revision's elements' labels, by id (an earlier revision's element, or an unknown one, is its id). */
export function elementLabels(wire: PlanWire): Map<string, string> {
  return new Map((wire.current?.elements ?? []).map((e) => [e.id, e.label]));
}
