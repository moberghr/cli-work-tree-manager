/**
 * The browser tab's icon counts what waits for you, as its title does ("(3) Dirigent", DashboardApp): the static
 * icon (public/favicon.svg) with a coral count badge over its cue — the cue holding a number —, "9+" past 9, and the
 * static icon back at 0. An SVG data URL: no canvas, nothing to load. The desktop app has its own Dock / taskbar
 * badge (use-taskbar.ts); this is only the tab's.
 */

/** public/favicon.svg's tile and mark, as drawn there (tests/web/favicon-badge.test.ts holds them equal). */
export const FAVICON_MARK =
  '<rect width="120" height="120" rx="27" fill="#430cda"/><g transform="translate(13 14) scale(0.8)"><ellipse cx="44" cy="82" rx="25" ry="17" transform="rotate(-24 44 82)" fill="none" stroke="#fff" stroke-width="18"/><path d="M60 93 80 82 103 14 91 10z" fill="#fff"/><circle cx="97" cy="13" r="13" fill="#ff7a5c"/></g>';

/** The cue (the brand's coral) and the text on it: near-black, 7.3:1 (white on coral is 2.6:1). */
const CUE = '#ff7a5c';
const CUE_ON = '#121212';
/** A ring in the tile's blue round the badge, so the white baton under it doesn't run into it. */
const RING = '#430cda';

/** The count as the badge says it: "9+" past 9. */
export function badgeText(n: number): string {
  return n > 9 ? '9+' : String(n);
}

/**
 * The tab's icon for `n` things waiting: an SVG data URL, or null for none (the static icon stays). Pure.
 * The badge sits top right, over the mark's cue, as large as reads at 16 px: a disc for one digit, a pill for "9+".
 */
export function faviconBadgeHref(n: number): string | null {
  if (!Number.isFinite(n) || n < 1) return null;
  const text = badgeText(Math.floor(n));
  // In the 120-unit box: the badge's outer edge (ring included) touches the top and right sides.
  const ring = 6;
  const r = 36 - ring / 2;
  const cy = 36;
  const right = 120 - ring / 2;
  const wide = text.length > 1;
  const shape = wide
    ? `<rect x="${right - 84}" y="${cy - r}" width="84" height="${2 * r}" rx="${r}"`
    : `<circle cx="${right - r}" cy="${cy}" r="${r}"`;
  const tx = wide ? right - 42 : right - r;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">${FAVICON_MARK}` +
    `${shape} fill="${CUE}" stroke="${RING}" stroke-width="${ring}"/>` +
    `<text x="${tx}" y="${cy}" dy="0.36em" text-anchor="middle" fill="${CUE_ON}" font-size="${wide ? 54 : 64}" font-weight="700" ` +
    `font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif">${text}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Where the page's own icon is kept while a badge is shown. */
const STATIC_HREF = 'data-static-href';

/**
 * Shows `n` on the tab's icon (`<link rel="icon">`), or puts the page's own icon back at 0. Sets the href only when
 * it changes, so a refresh with the same count doesn't make the browser load the icon again.
 */
export function showFaviconBadge(n: number, doc: Document = document): void {
  const link = doc.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!link) return;
  if (!link.hasAttribute(STATIC_HREF)) link.setAttribute(STATIC_HREF, link.getAttribute('href') ?? '');
  const href = faviconBadgeHref(n) ?? link.getAttribute(STATIC_HREF)!;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
}
