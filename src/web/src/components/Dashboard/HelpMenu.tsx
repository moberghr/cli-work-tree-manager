import { useEffect, useRef, useState } from 'react';
import { keyLabel } from '../../state/keyboard.js';
import type { AgentsWire, UpdateWire } from '../../../../core/api-types.js';
import { outdatedText, queuedText, restartLabel, type OutdatedName } from '../../state/agent-restart-view.js';
import { OutdatedList } from './AgentsRestartCard.js';
import { CueSoundSwitch } from './CueSoundSwitch.js';
import { VERSION } from '../../version.js';
import { ProgressBar } from './UpdateStrip.js';
import { mismatchText, type VersionMismatch } from '../../../../core/updates/updates.js';

export interface HelpMenuProps {
  updates?: UpdateWire | null;
  onCheck?: () => void;
  checking?: boolean;
  /** How the last check went. */
  note?: string | null;
  onWhatsNew?: () => void;
  onShortcuts?: () => void;
  /** The guided tour, on demo data (guided-tour.md). */
  onTour?: () => void;
  /** The Accounts page (Claude logins). */
  onAccounts?: () => void;
  /** Work's settings (`#/settings`). */
  onSettings?: () => void;
  /** The desktop app has an update downloaded: restart onto it. */
  onRestart?: () => void;
  /** The app and the dirigent web its window shows are different versions (updates.ts versionMismatch). */
  mismatch?: VersionMismatch | null;
  /** Sessions whose agent runs a version from before its tool updated (GET /api/agents), and restarting them. */
  agents?: AgentsWire | null;
  onRestartAgents?: () => void;
  restartingAgents?: boolean;
  agentsNote?: string | null;
  /** Which sessions are outdated (outdatedNames), and opening one. */
  agentNames?: OutdatedName[];
  onOpenSession?: (id: string) => void;
  /** In the desktop app: flash its taskbar button when a session newly needs you (use-taskbar.ts). */
  taskbarFlash?: { on: boolean; set: (on: boolean) => void };
}

/** Where an update stands, in a few words ("2.1.0 is ready to install"), or null when there's nothing to say. Pure. */
export function updateStatus(updates: UpdateWire | null | undefined): string | null {
  const a = updates?.available;
  if (a)
    return a.how === 'restart'
      ? `${a.version} is ready to install`
      : a.how === 'downloading'
        ? `downloading ${a.version}${typeof a.progress === 'number' ? ` (${a.progress}%)` : ''}`
        : `${a.version} is out`;
  const d = updates?.desktop;
  return d?.state === 'failed' ? `couldn't update: ${d.error ?? 'unknown'}` : null;
}

/**
 * The top bar's version, a button (as bearing's Help menu): which work runs and
 * where an update stands, Check for updates, What's new, the keyboard
 * shortcuts. A dot on the button when an update is there. A popover
 * (`data-popover`): Esc or a click elsewhere closes it, shortcuts keep working.
 */
export function HelpMenu({
  updates,
  onCheck,
  checking,
  note,
  onWhatsNew,
  onShortcuts,
  onTour,
  onAccounts,
  onSettings,
  onRestart,
  mismatch,
  agents,
  onRestartAgents,
  restartingAgents,
  agentsNote,
  agentNames = [],
  onOpenSession,
  taskbarFlash,
}: HelpMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);

  const running = updates?.running ?? VERSION;
  const status = updateStatus(updates);
  const canRestart = updates?.available?.how === 'restart' && !!onRestart;
  const agentsText = outdatedText(agents);
  const agentsLabel = agents && agentsText && onRestartAgents ? restartLabel(agents) : null;
  const pick = (fn?: () => void) => () => {
    setOpen(false);
    fn?.();
  };
  return (
    <div className="wd-help" ref={ref}>
      <button
        type="button"
        data-tour="help"
        className={'wd-help-btn' + (updates?.available || agentsText ? ' wd-help-btn-update' : '')}
        aria-expanded={open}
        aria-label={`Help: Dirigent v${running}${status ? `, ${status}` : ''}${mismatch ? `, dirigent web is v${mismatch.server}` : ''}`}
        title={`Dirigent v${running}${status ? ` · ${status}` : ''}${mismatch ? `\n⚠ ${mismatchText(mismatch)}` : ''}\nHelp: updates, what's new, keyboard shortcuts`}
        onClick={() => setOpen((o) => !o)}
      >
        {mismatch && (
          <span className="wd-help-mismatch" aria-hidden="true">
            ⚠
          </span>
        )}
        v{running}
      </button>
      {open && (
        <div className="wd-help-panel" role="dialog" data-popover aria-label="Help">
          <p className="wd-help-version">
            Dirigent v{running}
            {status && <span className="wd-help-status"> · {status}</span>}
          </p>
          {mismatch && (
            <p className="wd-help-mismatch-note" role="note">
              <span aria-hidden="true">⚠ </span>
              {mismatchText(mismatch)}
            </p>
          )}
          {updates?.available?.how === 'downloading' && typeof updates.available.progress === 'number' && (
            <ProgressBar value={updates.available.progress} />
          )}
          {canRestart && (
            <button type="button" className="wd-row-menu-item wd-help-restart" onClick={pick(onRestart)}>
              Restart to update
            </button>
          )}
          {agentsText && <p className="wd-help-note">{agentsText}</p>}
          {agentsText && (
            <OutdatedList
              names={agentNames}
              onOpen={
                onOpenSession &&
                ((id) => {
                  setOpen(false);
                  onOpenSession(id);
                })
              }
            />
          )}
          {agentsLabel && (
            <button type="button" className="wd-row-menu-item" disabled={restartingAgents} onClick={onRestartAgents}>
              {restartingAgents ? 'Restarting…' : `${agentsLabel} — each picks up its conversation`}
            </button>
          )}
          {agents && agentsText && !agentsLabel && <p className="wd-help-note">{queuedText(agents)}</p>}
          {agentsNote && <p className="wd-help-note">{agentsNote}</p>}
          {onCheck && (
            <button type="button" className="wd-row-menu-item" disabled={checking} onClick={onCheck}>
              {checking ? 'Checking…' : 'Check for updates'}
            </button>
          )}
          {note && <p className="wd-help-note">{note}</p>}
          {onWhatsNew && (
            <button type="button" className="wd-row-menu-item" onClick={pick(onWhatsNew)}>
              What&apos;s new
            </button>
          )}
          {taskbarFlash && (
            <label className="wd-help-toggle">
              <input type="checkbox" checked={taskbarFlash.on} onChange={(e) => taskbarFlash.set(e.target.checked)} />
              <span>Flash the taskbar when a session needs you</span>
            </label>
          )}
          <CueSoundSwitch className="wd-help-toggle" />
          {onAccounts && (
            <button type="button" className="wd-row-menu-item" onClick={pick(onAccounts)}>
              Claude accounts <kbd>g a</kbd>
            </button>
          )}
          {onSettings && (
            <button type="button" className="wd-row-menu-item" onClick={pick(onSettings)}>
              Settings {keyLabel('go.settings') && <kbd>{keyLabel('go.settings')}</kbd>}
            </button>
          )}
          {onShortcuts && (
            <button type="button" className="wd-row-menu-item" onClick={pick(onShortcuts)}>
              Keyboard shortcuts {keyLabel('help.shortcuts') && <kbd>{keyLabel('help.shortcuts')}</kbd>}
            </button>
          )}
          {onTour && (
            <button type="button" className="wd-row-menu-item" onClick={pick(onTour)}>
              Take the tour (on demo data)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
