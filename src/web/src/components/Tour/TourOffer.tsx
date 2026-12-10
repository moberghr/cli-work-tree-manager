import { useState } from 'react';
import { Button } from '../../ui/index.js';

/**
 * Asked once, in the update card's corner, the first time the dashboard opens after setup (nothing said to the tour
 * yet: `GET /api/tour`): take the two-minute tour on demo data, or Not now. Either answer is remembered for you
 * (state.db), so it isn't asked again on any browser; the version menu always has the tour.
 */
export function TourOffer({ onTake, onLater }: { onTake: () => Promise<void>; onLater: () => void }) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const take = () => {
    setStarting(true);
    setError(null);
    onTake().catch((e: Error) => {
      setStarting(false);
      setError(e.message);
    });
  };
  return (
    <div className="wd-update-strip wd-tour-offer" role="status" aria-label="Guided tour">
      <span className="wd-update-text">Take a 2-minute tour?</span>
      <span className="wd-update-actions">
        <Button variant="link" disabled={starting} onClick={onLater}>
          Not now
        </Button>
        <Button variant="primary" disabled={starting} onClick={take}>
          {starting ? 'Starting…' : 'Take the tour'}
        </Button>
      </span>
      <span className="wd-update-sub">
        On a made-up day of work: an agent asks you something, you review its change and ship it. Nothing of yours is touched. The version
        menu has it any time.
      </span>
      {error && (
        <span className="wd-repos-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/**
 * Across the bottom of a demo world started for the tour: it isn't your work, and the way back.
 */
export function TourBanner({ onLeave, touring }: { onLeave: () => void; touring: boolean }) {
  return (
    <div className="wd-tour-banner" role="note" aria-label="Demo">
      <strong>Demo</strong> — nothing here is real
      <span aria-hidden> · </span>
      <Button variant="link" onClick={onLeave}>
        {touring ? 'Leave tour' : 'Back to your work'}
      </Button>
    </div>
  );
}
