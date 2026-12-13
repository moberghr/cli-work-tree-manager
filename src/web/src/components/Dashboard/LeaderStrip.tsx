import { useLeaderWait } from '../../state/keyboard.js';

/**
 * While the leader waits (state/keyboard.ts): the keys that can follow it and what each runs. It stays until a key
 * is pressed (Esc: nothing runs). Read-only: a status, not a menu (it never takes the focus).
 */
export function LeaderStrip() {
  const wait = useLeaderWait();
  if (!wait) return null;
  return (
    <div className="wd-leader-strip" role="status" aria-live="polite">
      <span className="wd-leader-strip-typed">{['Leader', ...wait.typed].join(' ')} …</span>
      {wait.next.map((n) => (
        <span key={n.key} className="wd-leader-strip-item">
          <kbd>{n.key}</kbd> {n.title}
        </span>
      ))}
    </div>
  );
}
