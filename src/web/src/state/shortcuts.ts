/**
 * The open session's actions: what its keys, its header's buttons, its ⋯ menu and the command palette run. Which
 * key runs which is the keymap's (core/settings/keymap.ts, command `session.<action>`), dispatched by
 * state/keyboard.ts; a menu's hint reads it from there (`sessionKey`).
 */
import { keyLabel } from './keyboard.js';

/** What a key does to the open session. */
export type SessionAction =
  | 'tab-term'
  | 'tab-diff'
  | 'tab-pr'
  | 'tab-code'
  | 'tab-branches'
  | 'tab-review'
  | 'tab-plan'
  | 'timeline'
  | 'archive'
  | 'keep'
  | 'snooze'
  | 'block'
  | 'menu'
  | 'prompt'
  | 'catchup'
  | 'notes'
  | 'ship'
  | 'terminal'
  | 'reconnect'
  | 'editor'
  | 'copy'
  | 'copy-reply'
  | 'fork'
  | 'add-repo'
  | 'account'
  | 'dev'
  | 'delete';

/** Every session action (the keymap's command `session.<action>` runs it). */
export const SESSION_ACTIONS: readonly SessionAction[] = [
  'tab-term',
  'tab-diff',
  'tab-pr',
  'tab-code',
  'tab-branches',
  'tab-review',
  'tab-plan',
  'timeline',
  'archive',
  'keep',
  'snooze',
  'block',
  'menu',
  'prompt',
  'catchup',
  'notes',
  'ship',
  'terminal',
  'reconnect',
  'editor',
  'copy',
  'copy-reply',
  'fork',
  'add-repo',
  'account',
  'dev',
  'delete',
];

/** A session action's key, for a menu item's hint (the keymap's, as rebound); '' when it has none. */
export const sessionKey = (a: SessionAction): string => keyLabel(`session.${a}`);

/** The event the dashboard sends the open session's header for the keys it acts on (its menu, Ship, notes…). */
export const SESSION_ACTION_EVENT = 'work:session-action';
export interface SessionActionDetail {
  id: string;
  action: SessionAction;
}

/** What the dashboard does for each of the open session's keys (DashboardApp passes its functions). */
export interface SessionKeyHandlers {
  tab: (sub: 'term' | 'diff' | 'pr' | 'code' | 'branches' | 'review' | 'plan') => void;
  setArchived: (archived: boolean) => void;
  /** Turn Keep after its PR merges on, or off when it is on. */
  toggleKeep: () => void;
  snoozeMenu: () => void;
  blockBy: () => void;
  openEditor: () => void;
  copyBranch: () => void;
  fork: () => void;
  /** Open Add a repo… (a session folder only). */
  addRepo: () => void;
  /** Open Claude account… (more than one account, and a Claude session). */
  account: () => void;
  remove: () => void;
  /** The rest are its header's (its menu, Ship, notes, a prompt, catch-up, the dev server, a terminal). */
  header: (a: SessionAction) => void;
}

/** What an archived session still does: it has no Claude and maybe no folder — only what reads, names or deletes it. */
const ARCHIVED_ACTIONS: ReadonlySet<SessionAction> = new Set<SessionAction>([
  'tab-term',
  'tab-diff',
  'tab-pr',
  'tab-code',
  'tab-branches',
  'tab-review',
  'tab-plan',
  'timeline',
  'archive',
  'menu',
  'catchup',
  'notes',
  'copy',
  'copy-reply',
  'delete',
]);

/** Whether a session action does anything to this session (the command palette lists only those). */
export const sessionActionApplies = (action: SessionAction, s: { archived: boolean }): boolean =>
  !s.archived || ARCHIVED_ACTIONS.has(action);

/** Run a session key; on an archived session only what `sessionActionApplies` allows. */
export function runSessionKey(action: SessionAction, s: { archived: boolean }, h: SessionKeyHandlers): void {
  if (!sessionActionApplies(action, s)) return;
  switch (action) {
    case 'tab-term':
      return h.tab('term');
    case 'tab-diff':
      return h.tab('diff');
    case 'tab-pr':
      return h.tab('pr');
    case 'tab-code':
      return h.tab('code');
    case 'tab-branches':
      return h.tab('branches');
    case 'tab-review':
      return h.tab('review');
    case 'tab-plan':
      return h.tab('plan');
    case 'archive':
      return h.setArchived(!s.archived);
    case 'keep':
      return h.toggleKeep();
    case 'snooze':
      return h.snoozeMenu();
    case 'block':
      return h.blockBy();
    case 'editor':
      return h.openEditor();
    case 'copy':
      return h.copyBranch();
    case 'fork':
      return h.fork();
    case 'add-repo':
      return h.addRepo();
    case 'account':
      return h.account();
    case 'delete':
      return h.remove();
    default:
      return h.header(action);
  }
}
