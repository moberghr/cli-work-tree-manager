import { useEffect, useRef } from 'react';
import { keyLabel, leaderLabel, shortcutGroups, useKeymap } from '../../state/keyboard.js';
import { Button } from '../../ui/index.js';

/**
 * Every keyboard shortcut, by where it works: the keymap as resolved (core/settings/keymap.ts, the user's keys
 * included). A popover, not a dialog: the shortcuts keep working while it's open, and its own key, Esc or a click
 * elsewhere closes it.
 */
export function ShortcutsHelp({ onClose, onTour }: { onClose: () => void; /** The guided tour (guided-tour.md). */ onTour?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useKeymap(); // re-read when the keys (or their labels) change
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="wd-shortcuts" role="dialog" data-popover aria-label="Keyboard shortcuts">
      <header className="wd-shortcuts-head">
        <h2>Keyboard shortcuts</h2>
        <Button variant="quiet" icon className="wd-modal-close" onClick={onClose} aria-label="Close">
          ×
        </Button>
      </header>
      <p className="wd-shortcuts-note">
        From anywhere, a terminal included; not with a dialog open. Change them in Settings → Keyboard.
        {keyLabel('palette.commands') ? ` Everything else: ${keyLabel('palette.commands')}.` : ''}
        {leaderLabel() ? (
          <>
            {' '}
            <kbd>Leader</kbd> is <kbd>{leaderLabel()}</kbd>.
          </>
        ) : null}
      </p>
      <div className="wd-shortcuts-groups">
        {shortcutGroups().map((g) => (
          <section key={g.title} className="wd-shortcuts-group">
            <h3 className="wd-legend-title">{g.title}</h3>
            <dl>
              {g.rows.map((r) => (
                <div key={r.keys + r.label} className="wd-shortcuts-row">
                  <dt>
                    {r.keys.map((k) => (
                      <kbd key={k}>{k}</kbd>
                    ))}
                  </dt>
                  <dd>{r.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      {onTour && (
        <p className="wd-shortcuts-note">
          New here?{' '}
          <Button variant="link" onClick={onTour}>
            Take the tour
          </Button>{' '}
          — two minutes, on demo data.
        </p>
      )}
    </div>
  );
}
