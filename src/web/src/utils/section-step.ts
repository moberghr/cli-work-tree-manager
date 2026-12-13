/**
 * Alt+] / Alt+[ on a page of sections (a review's overview): the next or previous section, scrolled to the top and
 * given the focus, so ↑/↓ and PgUp/PgDn scroll on from there.
 */

/** The element that scrolls `el` (its nearest ancestor with a vertical scrollbar), or null: the page. */
export function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
}

/** Move to the next (1) or previous (-1) top-level `section[aria-label]` under `root`; false when there's none. */
export function stepSection(root: Element | null | undefined, by: 1 | -1): boolean {
  if (!root) return false;
  const sections = [...root.querySelectorAll<HTMLElement>('section[aria-label]')].filter(
    (s) => !s.parentElement?.closest('section[aria-label]') || !root.contains(s.parentElement.closest('section[aria-label]')),
  );
  if (sections.length === 0) return false;
  // Where you are: the section holding the focus, else the last one whose top has scrolled past the top.
  const focused = sections.findIndex((s) => s.contains(document.activeElement));
  const top = (scrollParent(sections[0])?.getBoundingClientRect().top ?? 0) + 8;
  // The one nearest the top among those at or past it (a tie: the first — sections not laid out yet share a top).
  let passed = -1;
  let best = -Infinity;
  sections.forEach((s, i) => {
    const t = s.getBoundingClientRect().top;
    if (t <= top && t > best) [passed, best] = [i, t];
  });
  const at = focused >= 0 ? focused : passed;
  const next = at + by;
  if (next < 0 || next >= sections.length) return false;
  const target = sections[next];
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'start' });
  return true;
}
