/**
 * The guided tour's stops and how you move between them (guided-tour.md). Pure: the Tour component owns the page
 * (navigating, finding the anchors, the keys); this says which stop comes next and what it says.
 *
 * Each stop names its anchor by a `data-tour` attribute on the real element (never a CSS class: a restyle must not
 * break the tour) and, when the anchor lives on another page, the route that shows it. The stops tell one story on
 * the demo world's sessions (server/demo/scenario.ts): an agent works, asks you something, you review and ship.
 */

export interface TourStop {
  id: string;
  /** The `data-tour` value of the element it points at; absent: a card in the middle of the screen. */
  anchor?: string;
  /** The hash that shows the anchor (`#/inbox`, a session's tab); absent: wherever you are. */
  route?: string;
  title: string;
  text: string;
}

/** The demo sessions the stops show (scenario.ts seeds them; demo-separation.test.ts checks they still exist). */
export const TOUR_SESSIONS = {
  /** Its agent asks to run `npm test -- invoices`: a permission prompt. */
  asks: 'demo-api-feat-invoice-export',
  /** Finished, with a diff and your comment on a line. */
  review: 'demo-web-fix-login-redirect',
  /** An open PR whose checks fail, with review threads. */
  pr: 'demo-api-chore-deps-update',
} as const;

/** The stops, for this keyboard (⌘ on a Mac, Ctrl elsewhere). */
export function tourStops(mac: boolean): TourStop[] {
  const mod = mac ? '⌘' : 'Ctrl+';
  return [
    {
      id: 'intro',
      title: 'A two-minute tour',
      text: 'This is a made-up day of work: the sessions, agents and pull requests here are simulated, and they move while you watch. Enter or → for the next stop, ← to go back, Esc to leave.',
    },
    {
      id: 'rail',
      anchor: 'rail',
      route: '#/sessions',
      title: 'Your sessions',
      text: 'Each piece of work is a session: its own worktree and its own agent. The rail lists them by project or by section; the colour says how each is doing — working, waiting on you, done.',
    },
    {
      id: 'inbox',
      anchor: 'inbox',
      route: '#/inbox',
      title: 'What waits on you',
      text: 'The Inbox gathers what needs you, most urgent first: an agent asking a question or for permission, finished work to review, a pull request with failing checks.',
    },
    {
      id: 'terminal',
      anchor: 'terminal',
      route: `#/s/${TOUR_SESSIONS.asks}/term`,
      title: 'An agent asks',
      text: 'A session’s page shows its agent in its terminal. This one wants to run the invoice tests: answer it here (1 for Yes), or from the Inbox without opening it.',
    },
    {
      id: 'dictate',
      anchor: 'dictate',
      route: `#/s/${TOUR_SESSIONS.asks}/term`,
      title: 'Speak instead of typing',
      text: `Dictate (${mod}') opens a box over the terminal: speak, fix what it heard, Enter sends it to the agent.`,
    },
    {
      id: 'diff',
      anchor: 'diff',
      route: `#/s/${TOUR_SESSIONS.review}/diff`,
      title: 'Review what it changed',
      text: 'The Diff tab shows the session’s changes, turn by turn. Comment on a line and the comment goes to its agent, which answers and fixes.',
    },
    {
      id: 'pr',
      anchor: 'pr',
      route: `#/s/${TOUR_SESSIONS.pr}/pr`,
      title: 'Ship it, and watch the PR',
      text: 'Ship pushes, opens the pull request and merges it. The PR watch follows it after that: failing checks and review threads come back here, and Ask Claude to fix hands them to its agent.',
    },
    {
      id: 'ask',
      anchor: 'ask',
      title: 'Ask about your work',
      text: `Ask (${mod}K) is an assistant that knows your sessions: “what is waiting on me?”, “which sessions touch payments?”.`,
    },
    {
      id: 'help',
      anchor: 'help',
      title: 'Settings and help',
      text: 'The version menu has Settings, the keyboard shortcuts (?) and this tour, whenever you want it again.',
    },
  ];
}

/** Where the tour goes from `index` in direction `dir`: the next stop whose anchor can be shown, or `end` past the last. */
export type TourMove = { to: number } | { end: true };

/**
 * The next stop from `index` in `dir` (+1 next, -1 back) that `usable` says can be shown, skipping the rest — a stop
 * never points at nothing. Back from the first usable stop stays put; next past the last ends the tour.
 */
export function moveFrom(stops: readonly TourStop[], index: number, dir: 1 | -1, usable: (s: TourStop) => boolean): TourMove {
  for (let i = index + dir; i >= 0 && i < stops.length; i += dir) if (usable(stops[i])) return { to: i };
  return dir === 1 ? { end: true } : { to: index };
}

/** The first stop to show (the first usable one), or `end` when none is. */
export function firstStop(stops: readonly TourStop[], usable: (s: TourStop) => boolean): TourMove {
  return moveFrom(stops, -1, 1, usable);
}

/** "Next (3/9)", or "Done" on the last stop. */
export function nextLabel(index: number, total: number): string {
  return index >= total - 1 ? 'Done' : `Next (${index + 2}/${total})`;
}

/** What a key does on a stop: Enter and → next, ← back, Esc leaves. Others: nothing (the page keeps them). */
export function tourKey(key: string): 'next' | 'back' | 'skip' | null {
  if (key === 'Enter' || key === 'ArrowRight') return 'next';
  if (key === 'ArrowLeft') return 'back';
  if (key === 'Escape') return 'skip';
  return null;
}

export interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

/**
 * Where the card goes beside its anchor: below it when it fits, else above, else to its right, else its left, else
 * over it at the bottom of the screen — always inside the window, `gap` px from the anchor. Null anchor: centred.
 */
export function placeCard(
  anchor: Rect | null,
  card: { width: number; height: number },
  view: { width: number; height: number },
  gap = 12,
): { top: number; left: number; side: 'below' | 'above' | 'right' | 'left' | 'center' } {
  const clampX = (x: number) => Math.max(gap, Math.min(x, view.width - card.width - gap));
  const clampY = (y: number) => Math.max(gap, Math.min(y, view.height - card.height - gap));
  if (!anchor) return { top: clampY((view.height - card.height) / 2), left: clampX((view.width - card.width) / 2), side: 'center' };
  const bottom = anchor.top + anchor.height;
  const right = anchor.left + anchor.width;
  if (bottom + gap + card.height + gap <= view.height) return { top: bottom + gap, left: clampX(anchor.left), side: 'below' };
  if (anchor.top - gap - card.height >= gap) return { top: anchor.top - gap - card.height, left: clampX(anchor.left), side: 'above' };
  if (right + gap + card.width + gap <= view.width) return { top: clampY(anchor.top), left: right + gap, side: 'right' };
  if (anchor.left - gap - card.width >= gap) return { top: clampY(anchor.top), left: anchor.left - gap - card.width, side: 'left' };
  // A tall, wide anchor (the terminal, the diff): over it, near the bottom.
  return { top: clampY(view.height - card.height - gap * 2), left: clampX(right - card.width - gap), side: 'center' };
}

/** `?tour=1` (start the tour on this page) / `?tour=done` (back from it) in a page's query. */
export function tourParam(search: string): 'start' | 'done' | null {
  const v = new URLSearchParams(search).get('tour');
  return v === '1' ? 'start' : v === 'done' ? 'done' : null;
}
