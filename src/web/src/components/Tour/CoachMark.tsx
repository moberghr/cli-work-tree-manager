import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../ui/index.js';
import { nextLabel, placeCard, type Rect, type TourStop } from '../../state/tour.js';

interface Props {
  stop: TourStop;
  index: number;
  total: number;
  /** Where its anchor is on screen; null: no anchor (the card in the middle, the page dimmed). */
  rect: Rect | null;
  onNext: () => void;
  onBack: () => void;
  onSkip: () => void;
}

/** Room around the anchor inside the spotlight. */
const PAD = 4;

/**
 * One stop of the guided tour: a spotlight round the real element (the rest of the page dimmed, still there to click)
 * and a card beside it — a short title, a sentence, Skip, Back, Next (n/N). The keys are the Tour's (Enter / → next,
 * ← back, Esc skip); Next has the focus, so Enter also works the way a button does.
 */
export function CoachMark({ stop, index, total, rect, onNext, onBack, onSkip }: Props) {
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({ width: 340, height: 160 });
  // The card's own size, measured once it is drawn (its words differ per stop), for placing it.
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.width && r.height && (Math.abs(r.width - size.width) > 1 || Math.abs(r.height - size.height) > 1))
      setSize({ width: r.width, height: r.height });
  }, [stop.id, stop.text, size.width, size.height]);
  // Each stop takes the focus to its Next (out of a terminal or a field), so the keys reach the tour.
  useLayoutEffect(() => nextRef.current?.focus({ preventScroll: true }), [stop.id]);
  const view = { width: window.innerWidth, height: window.innerHeight };
  const spot = rect && { top: rect.top - PAD, left: rect.left - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2 };
  const at = placeCard(spot, size, view);
  return (
    <div className="wd-tour" data-tour-stop={stop.id}>
      {spot ? (
        <div className="wd-tour-spot" style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }} aria-hidden />
      ) : (
        <div className="wd-tour-dim" aria-hidden />
      )}
      <div
        ref={cardRef}
        className={`wd-tour-card wd-tour-card-${at.side}`}
        style={{ top: at.top, left: at.left }}
        role="dialog"
        aria-modal="false"
        aria-labelledby="wd-tour-title"
        aria-describedby="wd-tour-text"
      >
        <p className="wd-tour-count" aria-hidden>
          {index + 1} / {total}
        </p>
        <h2 id="wd-tour-title" className="wd-tour-title">
          {stop.title}
        </h2>
        <p id="wd-tour-text" className="wd-tour-text">
          {stop.text}
        </p>
        <div className="wd-tour-actions">
          <Button variant="link" tone="muted" onClick={onSkip} title="Leave the tour (Esc)">
            Skip
          </Button>
          <span className="wd-tour-actions-spacer" />
          {index > 0 && (
            <Button onClick={onBack} title="The stop before (←)">
              Back
            </Button>
          )}
          <Button
            ref={nextRef}
            variant="primary"
            onClick={onNext}
            title={index >= total - 1 ? 'End the tour (Enter)' : 'Next stop (Enter or →)'}
          >
            {nextLabel(index, total)}
          </Button>
        </div>
      </div>
    </div>
  );
}
