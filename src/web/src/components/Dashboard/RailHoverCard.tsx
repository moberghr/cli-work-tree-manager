import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import type { SessionSummary } from '../../api/client.js';
import { modalOpen } from '../../state/modal-open.js';
import { placeRailCard, type CardSide, type RailCard } from '../../state/rail-row.js';
import { AllowDenyButtons } from './PermissionAnswer.js';

/**
 * A rail row's card (session-navigation.md, "The card"): beside the rail, what the row has no room for — its name
 * whole, project and branch, its state with its agent's last line, what a permission prompt asks (with Allow / Deny,
 * the Inbox's), every PR with its title and stage, then the details. In every rail view, in place of a tooltip.
 */

/** How long the pointer rests on a row before its card shows: moving down the rail shows none. */
export const CARD_WAIT_MS = 350;
/** How long a card stays after the pointer left its row or itself: time to cross onto it. */
export const CARD_CLOSE_MS = 250;
/** Between the rail and the card, and between the card and the window's edge. */
const CARD_GAP = 8;
/** The card's text (what it is, then its PRs and details): the row it is for points at both while it shows
 *  (`aria-describedby`, `CARD_DESCRIBED_BY`), its buttons apart. One card at a time. */
export const CARD_ID = 'wd-rail-card';
const CARD_MORE_ID = 'wd-rail-card-more';
export const CARD_DESCRIBED_BY = `${CARD_ID} ${CARD_MORE_ID}`;

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
/** The card's row, and where it and the rail were when the card opened (it is placed there). */
export interface CardAt {
  id: string;
  row: Box;
  rail: Box;
}

const box = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
};

/** The focus came from the keyboard (a click's focus shows no card: the pointer's hover does). */
function focusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    // An engine without the selector: treat every focus as the keyboard's.
    return true;
  }
}

/** Keys that alone do nothing: holding one (on the way to a chord) leaves the card. */
const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'Fn', 'OS']);

/**
 * When a row's card opens and closes. It opens after `CARD_WAIT_MS` of the pointer on a row, or at once on the
 * keyboard's focus — never while `blocked()` (a drag, a menu or a dialog up). It stays while the pointer goes from the
 * row onto it (`CARD_CLOSE_MS`, and an unseen strip over the gap) and while a button is held in it (selecting its
 * text). It goes at once on a press anywhere but on it, on a key (bar a modifier alone and a copy), when the window
 * loses focus or resizes, when a menu or dialog opens, and when the caller says (`hide`: a scroll of the rail, a
 * change of view, the rows changing under it). Keys stay the dashboard's: it is no dialog (`modalOpen` doesn't see it).
 */
export function useRailCard(blocked: () => boolean) {
  const [card, setCard] = useState<CardAt | null>(null);
  const cardRef = useRef(card);
  cardRef.current = card;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  const el = useRef<HTMLDivElement>(null);
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overCard = useRef(false);
  const pressedInCard = useRef(false);
  const stop = (t: { current: ReturnType<typeof setTimeout> | null }) => {
    if (t.current) clearTimeout(t.current);
    t.current = null;
  };
  const hide = useCallback(() => {
    stop(openTimer);
    stop(closeTimer);
    overCard.current = false;
    pressedInCard.current = false;
    setCard(null);
  }, []);
  // The card the pointer left goes after a moment — only it: a row the pointer went on to keeps its pending card.
  const closeSoon = useCallback(() => {
    stop(closeTimer);
    closeTimer.current = setTimeout(() => {
      closeTimer.current = null;
      overCard.current = false;
      pressedInCard.current = false;
      setCard(null);
    }, CARD_CLOSE_MS);
  }, []);
  const show = (id: string, row: HTMLElement) => {
    stop(closeTimer);
    // Gone meanwhile (being renamed, archived), or something took the screen: no card.
    if (!row.isConnected || blockedRef.current()) return;
    setCard({ id, row: box(row), rail: box(row.closest('.wd-dash-rail') ?? row) });
  };

  /** A row's handlers: hover, keyboard focus. */
  const rowHandlers = (id: string) => ({
    onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => {
      stop(openTimer);
      // Back on its own row: it stays.
      if (cardRef.current?.id === id) return stop(closeTimer);
      const row = e.currentTarget;
      openTimer.current = setTimeout(() => show(id, row), CARD_WAIT_MS);
    },
    onMouseLeave: () => {
      stop(openTimer);
      // Its own card only: another row's (the focused one's) stays.
      if (cardRef.current?.id === id && !overCard.current) closeSoon();
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      if (!focusVisible(e.currentTarget)) return;
      stop(openTimer);
      show(id, e.currentTarget);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      if (cardRef.current?.id !== id) return;
      // Into the card (a click on Allow), or the pointer is on it: it stays.
      if (overCard.current || (e.relatedTarget instanceof Node && el.current?.contains(e.relatedTarget))) return;
      hide();
    },
  });

  /** The card's own handlers: the pointer on it keeps it, a button held in it (selecting text) too. */
  const cardHandlers = {
    onMouseEnter: () => {
      overCard.current = true;
      stop(closeTimer);
      stop(openTimer);
    },
    onMouseLeave: () => {
      overCard.current = false;
      if (!pressedInCard.current) closeSoon();
    },
    onMouseDown: () => {
      pressedInCard.current = true;
    },
  };

  useEffect(() => {
    const pending = () => cardRef.current !== null || openTimer.current !== null;
    const onKey = (e: KeyboardEvent) => {
      if (!pending() || MODIFIERS.has(e.key)) return;
      // Copying what you selected in it.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') return;
      hide();
    };
    const onDown = (e: MouseEvent) => {
      if (pending() && !(e.target instanceof Node && el.current?.contains(e.target))) hide();
    };
    const onUp = () => {
      if (!pressedInCard.current) return;
      pressedInCard.current = false;
      if (!overCard.current) closeSoon();
    };
    const away = () => pending() && hide();
    // Capture: the dashboard's keys stop a chord they ran (Alt+J) at the window's capture phase.
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', away);
    window.addEventListener('resize', away);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', away);
      window.removeEventListener('resize', away);
      stop(openTimer);
      stop(closeTimer);
    };
  }, [hide, closeSoon]);

  // A menu or a dialog opened (from anywhere: a key, the palette, the app): the card goes. Watched only while it shows.
  const shown = card !== null;
  useEffect(() => {
    if (!shown || typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => {
      if (modalOpen()) hide();
    });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [shown, hide]);

  return { card, hide, rowHandlers, cardHandlers, cardEl: el };
}

/**
 * The card, `position: fixed` beside the rail at its row's top (placeRailCard: else under or over the row, never on
 * it). Its text can be selected, a PR's link followed, and a permission prompt answered (Allow / Deny, as from the
 * Inbox); a refusal is said in it.
 */
export function RailHoverCard({
  at,
  card,
  notes,
  session,
  answering,
  answerError,
  onAnswer,
  cardEl,
  handlers,
}: {
  at: CardAt;
  card: RailCard;
  notes: string[];
  session: SessionSummary;
  answering: 'allow' | 'deny' | undefined;
  answerError: string | undefined;
  onAnswer: (s: SessionSummary, choice: 'allow' | 'deny') => void;
  cardEl: RefObject<HTMLDivElement | null>;
  handlers: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onMouseDown: () => void;
  };
}) {
  const [place, setPlace] = useState<{ x: number; y: number; side: CardSide; bridge: number }>({
    x: at.rail.right + CARD_GAP,
    y: at.row.top,
    side: 'right',
    bridge: CARD_GAP,
  });
  // Measured again when what it says can change its size.
  const size = `${card.prs.length}:${notes.join('|').length}:${card.state.length}:${card.request?.detail.length ?? 0}:${card.answerable}:${answerError ?? ''}`;
  useLayoutEffect(() => {
    const node = cardEl.current;
    if (!node) return;
    setPlace(
      placeRailCard(
        at.row,
        at.rail,
        { width: node.offsetWidth, height: node.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        CARD_GAP,
      ),
    );
  }, [at, size, cardEl]);
  return (
    <div
      ref={cardEl}
      role="group"
      aria-label={`About ${card.name}`}
      className={'wd-rail-card' + (card.cue ? ' wd-rail-card-cue' : '')}
      data-side={place.side}
      style={{ top: place.y, left: place.x, ['--rail-card-bridge' as string]: `${place.bridge}px` }}
      {...handlers}
    >
      <div id={CARD_ID}>
        <div className="wd-rail-card-name">{card.name}</div>
        <div className="wd-rail-card-where">{card.where}</div>
        <div className="wd-rail-card-state">{card.state}</div>
        {card.request && (
          <code className="wd-rail-card-request">
            <span className="wd-rail-card-request-tool">{card.request.tool}</span> {card.request.detail}
          </code>
        )}
      </div>
      {card.answerable && (
        <div className="wd-rail-card-actions">
          {answerError && (
            <span className="wd-rail-card-error" role="alert">
              {answerError}
            </span>
          )}
          <AllowDenyButtons session={session} answering={answering} onAnswer={onAnswer} />
        </div>
      )}
      <div id={CARD_MORE_ID} className="wd-rail-card-more">
        {card.prs.length > 0 && (
          <ul className="wd-rail-card-prs">
            {card.prs.map((p) => (
              <li key={p.key}>
                <span className={`wd-rail-pr-mark wd-rail-pr-mark-${p.tone}`} aria-hidden="true" />
                <span className="wd-rail-card-pr">
                  <a className="wd-rail-card-pr-ref" href={p.url} target="_blank" rel="noopener noreferrer">
                    {p.label}
                  </a>
                  {p.title && <span className="wd-rail-card-pr-title">{p.title}</span>}
                  <span className="wd-rail-card-pr-stage">{p.stage}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {notes.map((n) => (
          <div key={n} className="wd-rail-card-note">
            {n}
          </div>
        ))}
      </div>
    </div>
  );
}
