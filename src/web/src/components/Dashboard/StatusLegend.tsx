import { useEffect, useRef, useState } from 'react';
import { keyLabel } from '../../state/keyboard.js';
import { StatusIcon } from './StatusIcon.js';
import { DISPLAY_LABEL, DISPLAY_MEANING, LEGEND_KINDS } from '../../state/session-display.js';
import { owedBadgeClass, prChipClass } from './SessionBits.js';

/**
 * "What do the colours mean?" — a "?" beside the sessions list that opens
 * the legend: every status dot with its name and what it means, from the
 * same vocabulary the dots use (session-view.ts), plus the row marks.
 */
export function StatusLegend() {
  // Where the panel opens: beside the button, in the window (the rail clips
  // anything wider than itself).
  const [open, setOpen] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const toggle = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (open) return setOpen(null);
    const r = e.currentTarget.getBoundingClientRect();
    setOpen({ top: r.bottom + 6, left: Math.max(8, r.left - 8) });
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null);
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);
  return (
    <div className="wd-legend" ref={ref}>
      <button
        type="button"
        className="wd-dash-rail-new wd-legend-toggle"
        aria-expanded={!!open}
        aria-controls="wd-legend-panel"
        title="What the icons mean"
        aria-label="What the icons mean"
        onClick={toggle}
      >
        ?
      </button>
      {open && (
        <div
          id="wd-legend-panel"
          className="wd-legend-panel"
          role="dialog"
          data-popover
          aria-label="What the icons mean"
          style={{ top: open.top, left: open.left }}
        >
          <h3 className="wd-legend-title">What its Claude is doing</h3>
          <ul className="wd-legend-list">
            {LEGEND_KINDS.map((k) => (
              <li key={k} className="wd-legend-row">
                <StatusIcon kind={k} />
                <span className="wd-legend-name">{DISPLAY_LABEL[k]}</span>
                <span className="wd-legend-meaning">{DISPLAY_MEANING[k]}</span>
              </li>
            ))}
          </ul>
          <h3 className="wd-legend-title">On a row</h3>
          <ul className="wd-legend-list wd-legend-marks">
            <li>
              <b>Bold</b> — it wants you (its Claude needs input or finished, or something waits on you). The Inbox lists these in order
              {keyLabel('nav.next-wants-you') ? (
                <>
                  ; <kbd>{keyLabel('nav.next-wants-you')}</kbd> jumps to the next
                  {keyLabel('nav.prev-wants-you') && (
                    <>
                      , <kbd>{keyLabel('nav.prev-wants-you')}</kbd> back
                    </>
                  )}
                  .
                </>
              ) : (
                '.'
              )}
            </li>
            <li>
              On the right, what waits on <i>you</i>, whatever its Claude is doing:{' '}
              <span className={owedBadgeClass({ kind: 'turn' })}>review</span> it finished a turn you haven't looked at ·{' '}
              <span className={owedBadgeClass({ kind: 'plan' })}>plan to review</span> its agent waits for you to approve its plan or ask
              for changes · <span className={owedBadgeClass({ kind: 'reply' })}>1 reply</span> a reply to post ·{' '}
              <span className={owedBadgeClass({ kind: 'reply' })}>2 threads</span> review threads with no answer ·{' '}
              <span className={owedBadgeClass({ kind: 'reply' })}>merge</span> its PR is ready to merge ·{' '}
              <span className={owedBadgeClass({ kind: 'reply' })}>CI</span> checks failing ·{' '}
              <span className={owedBadgeClass({ kind: 'reply' })}>conflict</span> a merge conflict
            </li>
            <li>
              Otherwise: <span className="wd-rail-slot-needs">4m</span> waiting that long for you ·{' '}
              <span className="wd-rail-slot-waiting">in review</span> its PR waits on reviewers or checks
            </li>
            <li>
              <span className={prChipClass(null)}>#212</span> an open pull request (click to open it)
            </li>
            <li>
              <span className="wd-legend-overlap">⚠</span> another session changes the same files
            </li>
          </ul>
          {keyLabel('help.shortcuts') && (
            <p className="wd-legend-keys">
              <kbd>{keyLabel('help.shortcuts')}</kbd> lists every keyboard shortcut.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
