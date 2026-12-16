import { withKey } from '../../state/keyboard.js';
import type { DashboardRoute } from '../../state/dashboard-route.js';
import { ThemeMenu } from '../ThemeMenu.js';
import { Badge, Button, Tab } from '../../ui/index.js';

interface Props {
  active: DashboardRoute['tab'];
  onSelect: (tab: DashboardRoute['tab']) => void;
  /** Click handler for the brand / "work" home link. Resets the route
   *  to the Sessions tab. */
  onHome: () => void;
  /** Sessions that want you now (needs input + finished, unseen). */
  inboxCount?: number;
  /** Reviews ready that you haven't submitted (the Reviews tab's number). */
  reviewsCount?: number;
  /** Narrow layouts: toggles the session drawer (the button only shows
   *  below the breakpoint, via CSS). */
  onToggleRail?: () => void;
  railOpen?: boolean;
  /** Opens / closes the Ctrl+K assistant. */
  onAssistant?: () => void;
  assistantOpen?: boolean;
  /** Plan limits and token use (UsageMeter): a small button with the nearest limit. */
  usage?: React.ReactNode;
  /** What work is doing in the background (ActivityIndicator): a small dot. */
  activity?: React.ReactNode;
  /** The Tasks button and its panel (TasksPanel). */
  tasks?: React.ReactNode;
  /** Help: version, updates, what's new, shortcuts (HelpMenu). */
  help?: React.ReactNode;
  /** Served by the dev server (`dirigent web --dev`): DEV next to the brand. */
  dev?: boolean;
}

interface TabDef {
  key: DashboardRoute['tab'];
  label: string;
  /** Single-key shortcut under the `g` chord (gmail/github style):
   *  pressing `g` then this key navigates here. */
  hotkey: string;
}

const TABS: TabDef[] = [
  { key: 'inbox', label: 'Inbox', hotkey: 'i' },
  { key: 'sessions', label: 'Sessions', hotkey: 's' },
  { key: 'start', label: 'Start', hotkey: 'w' },
  { key: 'issues', label: 'Issues', hotkey: 'j' },
  { key: 'reviews', label: 'Reviews', hotkey: 'v' },
  { key: 'time', label: 'Time', hotkey: 'h' },
];

/** Pages reached from a tab show that tab as current: Today and Clean up are Sessions' views. */
const TAB_OF: Partial<Record<DashboardRoute['tab'], DashboardRoute['tab']>> = {
  today: 'sessions',
  cleanup: 'sessions',
  repos: 'start',
  welcome: 'start',
};

/**
 * Top bar, kept short: brand, the tabs (Inbox, Sessions, Start, Jira), then Tasks, Ask, the background
 * jobs' dot, the version (Help: updates, what's new, shortcuts) and the theme menu (the app's theme, a setting — see
 * ThemeProvider). The session list is the rail beside every page; a
 * session's own page opens from it.
 */
export function TopNav({
  active,
  onSelect,
  onHome,
  inboxCount = 0,
  reviewsCount = 0,
  onToggleRail,
  railOpen = false,
  onAssistant,
  assistantOpen = false,
  usage,
  activity,
  tasks,
  help,
  dev = false,
}: Props) {
  const current = TAB_OF[active] ?? active;
  return (
    <nav className="wd-dash-topnav" role="navigation" aria-label="Dashboard">
      {onToggleRail && (
        <button
          type="button"
          className="wd-dash-rail-toggle"
          onClick={onToggleRail}
          aria-label={railOpen ? 'Close session list' : 'Open session list'}
          aria-expanded={railOpen}
        >
          ☰
        </button>
      )}
      <button type="button" className="wd-dash-brand" onClick={onHome} title="Dirigent — dashboard home">
        {/* The mark: a d that is a half note, its stem a baton, the cue at its tip (docs/assets/dirigent-mark.svg). */}
        <svg viewBox="0 0 120 120" width="18" height="18" aria-hidden="true">
          <ellipse cx="45" cy="83" rx="27" ry="19" transform="rotate(-24 45 83)" fill="none" stroke="currentColor" strokeWidth="16" />
          <path d="M62 91 78 82 101 13 92 11z" fill="currentColor" />
          <circle cx="96.5" cy="12" r="12" fill="#ff7a5c" />
        </svg>
        dirigent
      </button>
      {dev && (
        <span
          className="wd-dash-dev"
          title="This checkout's build on your real sessions (dirigent web --dev), beside the installed Dirigent"
        >
          DEV
        </span>
      )}
      <ul className="wd-dash-tabs" role="tablist">
        {TABS.map((t) => (
          <li key={t.key}>
            <Tab
              active={current === t.key}
              className={'wd-dash-tab' + (current === t.key ? ' wd-dash-tab-active' : '')}
              title={`${t.label}  (press g ${t.hotkey})`}
              onClick={() => onSelect(t.key)}
            >
              {t.label}
              {t.key === 'reviews' && reviewsCount > 0 && (
                <Badge kind="count" tone="danger" className="wd-dash-tab-badge" aria-label={`${reviewsCount} ready for you`}>
                  {reviewsCount}
                </Badge>
              )}
              {t.key === 'inbox' && inboxCount > 0 && (
                <Badge kind="count" tone="danger" className="wd-dash-tab-badge" aria-label={`${inboxCount} need you`}>
                  {inboxCount}
                </Badge>
              )}
            </Tab>
          </li>
        ))}
      </ul>
      <div className="wd-dash-topnav-spacer" />
      {tasks}
      {onAssistant && (
        <Button
          size="sm"
          className={'wd-assistant-toggle' + (assistantOpen ? ' wd-assistant-toggle-on' : '')}
          onClick={onAssistant}
          data-tour="ask"
          aria-pressed={!!assistantOpen}
          title={withKey('Ask Claude about your sessions', 'ask')}
        >
          Ask <kbd>Ctrl K</kbd>
        </Button>
      )}
      {usage}
      {activity}
      {help}
      <ThemeMenu onSettings={() => onSelect('settings')} />
    </nav>
  );
}
