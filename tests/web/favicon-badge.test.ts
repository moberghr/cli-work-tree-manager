// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FAVICON_MARK, badgeText, faviconBadgeHref, showFaviconBadge } from '../../src/web/src/state/favicon-badge.js';

const svgOf = (href: string | null): string => {
  expect(href).toMatch(/^data:image\/svg\+xml,/);
  return decodeURIComponent(href!.slice('data:image/svg+xml,'.length));
};

describe('faviconBadgeHref (the tab icon counts what waits for you)', () => {
  it('nothing waiting: no badge, the static icon stays', () => {
    expect(faviconBadgeHref(0)).toBeNull();
    expect(faviconBadgeHref(-1)).toBeNull();
    expect(faviconBadgeHref(Number.NaN)).toBeNull();
  });

  it('says the count, "9+" past 9', () => {
    expect([1, 9, 10, 120].map(badgeText)).toEqual(['1', '9', '9+', '9+']);
    expect(svgOf(faviconBadgeHref(3))).toMatch(/>3<\/text><\/svg>$/);
    expect(svgOf(faviconBadgeHref(9))).toMatch(/>9<\/text>/);
    expect(svgOf(faviconBadgeHref(12))).toMatch(/>9\+<\/text>/);
  });

  it('is the static icon with a coral badge over it, dark text on the coral; a disc for a digit, a pill for "9+"', () => {
    const one = svgOf(faviconBadgeHref(2));
    expect(one).toContain(FAVICON_MARK);
    expect(one.indexOf(FAVICON_MARK)).toBeLessThan(one.indexOf('<circle cx="84"')); // drawn over the mark
    expect(one).toMatch(/<circle cx="84" cy="36" r="33" fill="#ff7a5c"/);
    expect(one).toMatch(/<text [^>]*fill="#121212"/);
    expect(svgOf(faviconBadgeHref(10))).toMatch(/<rect x="33" y="3" width="84" height="66" rx="33" fill="#ff7a5c"/);
  });

  it('is well-formed SVG', () => {
    for (const n of [1, 10]) {
      const doc = new DOMParser().parseFromString(svgOf(faviconBadgeHref(n)), 'image/svg+xml');
      expect(doc.querySelector('parsererror')).toBeNull();
      expect(doc.documentElement.getAttribute('viewBox')).toBe('0 0 120 120');
    }
  });

  it("draws public/favicon.svg's own tile and mark (one geometry: branding.md)", () => {
    const file = fs.readFileSync(path.join(__dirname, '../../src/web/public/favicon.svg'), 'utf8');
    expect(file).toContain(FAVICON_MARK);
  });
});

describe('showFaviconBadge', () => {
  afterEach(() => {
    document.head.innerHTML = '';
  });
  const link = () => document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!;

  it('puts the badge on the page icon, and the page’s own icon back at 0', () => {
    document.head.innerHTML = '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />';
    showFaviconBadge(4);
    expect(link().getAttribute('href')).toBe(faviconBadgeHref(4));
    showFaviconBadge(11);
    expect(link().getAttribute('href')).toBe(faviconBadgeHref(11));
    showFaviconBadge(0);
    expect(link().getAttribute('href')).toBe('/favicon.svg');
    expect(link().getAttribute('type')).toBe('image/svg+xml');
  });

  it('leaves the href alone when the count is the same', () => {
    document.head.innerHTML = '<link rel="icon" href="/favicon.svg" />';
    showFaviconBadge(2);
    const set: string[] = [];
    new MutationObserver((records) => records.forEach((r) => set.push(r.attributeName ?? ''))).observe(link(), { attributes: true });
    showFaviconBadge(2);
    showFaviconBadge(0);
    return Promise.resolve().then(() => expect(set).toEqual(['href']));
  });

  it('does nothing on a page with no icon link', () => {
    expect(() => showFaviconBadge(3)).not.toThrow();
  });
});
