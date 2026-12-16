import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TERMINAL_THEMES } from '../../src/core/settings/terminal-style.js';

/** tokens.css as text: each theme's block, its custom properties by name. */
const css = fs.readFileSync(path.join(__dirname, '../../src/web/src/styles/tokens.css'), 'utf8');

const block = (selector: string): Record<string, string> => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at, css.indexOf('}', at));
  const props: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) props[m[1]!] = m[2]!.trim();
  return props;
};

/** `#rgb` as `#rrggbb` (the light block writes `--bg: #fff`). */
const long = (hex: string): string => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex);

const luminance = (hex: string): number => {
  const n = parseInt(long(hex).slice(1), 16);
  const channel = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

/** A colour as hex: `rgba(r, g, b, a)` laid over `under` (a tint is seen on the page). */
const over = (value: string, under: string): string => {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
  if (!m) return value;
  const a = Number(m[4]);
  const u = parseInt(long(under).slice(1), 16);
  const ch = (i: number, shift: number) => Math.round(Number(m[i]) * a + ((u >> shift) & 255) * (1 - a));
  return `#${[ch(1, 16), ch(2, 8), ch(3, 0)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
};

const dark = block(":root[data-theme='dark']");
const named = ['midnight', 'dracula', 'tokyo-night', 'kanagawa'] as const;
const palette = (id: string) => TERMINAL_THEMES.find((t) => t.id === id)!.palette;
const READABLE = [
  '--fg',
  '--muted',
  '--accent',
  '--add-fg',
  '--del-fg',
  '--warn-fg',
  '--claude-fg',
  '--review-fg',
  '--background-fg',
  '--cue-fg',
];

describe('tokens.css themes', () => {
  it.each(named)('%s defines every property the dark block defines', (id) => {
    const props = block(`:root[data-app-theme='${id}']`);
    expect(Object.keys(dark).length).toBeGreaterThan(20);
    for (const name of Object.keys(dark)) expect(props[name], `${id} ${name}`).toBeDefined();
  });

  it.each(named)('%s reads at 4.5:1 or better on its background', (id) => {
    const props = block(`:root[data-app-theme='${id}']`);
    for (const name of READABLE) expect(contrast(props[name]!, props['--bg']!), `${id} ${name}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(named)("%s's terminal colours are its palette's", (id) => {
    const props = block(`:root[data-app-theme='${id}']`);
    expect(props['--term-bg']).toBe(palette(id).background);
    expect(props['--term-fg']).toBe(palette(id).foreground);
    expect(props['--term-dim']).toBe(palette(id).brightBlack);
    expect(props['--term-error']).toBe(palette(id).red);
  });

  it.each(named)('%s colours highlighted code: every --syn-* hljs.css reads, each at 4.5:1 or better on the page and on code', (id) => {
    const hljs = fs.readFileSync(path.join(__dirname, '../../src/web/src/styles/hljs.css'), 'utf8');
    const used = [...new Set([...hljs.matchAll(/var\((--syn-[\w-]+),/g)].map((m) => m[1]!))];
    expect(used.length).toBeGreaterThanOrEqual(10);
    const props = block(`:root[data-app-theme='${id}']`);
    for (const name of used) {
      expect(props[name], `${id} ${name}`).toBeDefined();
      for (const bg of ['--bg', '--code-bg'])
        expect(contrast(props[name]!, props[bg]!), `${id} ${name} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    // Dark sets none: GitHub's colours, the fallbacks in hljs.css.
    expect(Object.keys(dark).filter((n) => n.startsWith('--syn-'))).toEqual([]);
  });

  it("light's and dark's terminal colours are GitHub Light's and the default palette's", () => {
    const light = block(":root,\n:root[data-theme='light']");
    expect(light['--term-bg']).toBe(palette('github-light').background);
    expect(light['--term-fg']).toBe(palette('github-light').foreground);
    expect(light['--term-dim']).toBe(palette('github-light').brightBlack);
    expect(light['--term-error']).toBe(palette('github-light').red);
    expect(dark['--term-bg']).toBe(palette('default').background);
    expect(dark['--term-fg']).toBe(palette('default').foreground);
    expect(dark['--term-dim']).toBe(palette('default').brightBlack);
    expect(dark['--term-error']).toBe(palette('default').red);
  });
});

describe('the cue: what waits for you (brand coral)', () => {
  const themes: Array<[string, string]> = [
    ['light', ":root,\n:root[data-theme='light']"],
    ['dark', ":root[data-theme='dark']"],
    ...named.map((id): [string, string] => [id, `:root[data-app-theme='${id}']`]),
  ];

  it.each(themes)('%s defines --cue, --cue-fg, --cue-bg and --cue-on', (_id, selector) => {
    const props = block(selector);
    for (const name of ['--cue', '--cue-fg', '--cue-bg', '--cue-on']) expect(props[name], name).toBeDefined();
  });

  it.each(themes)(
    '%s: the glyph at 3:1 on the page and the rail, the text at 4.5:1 on them and its tint, the badge text at 4.5:1',
    (id, selector) => {
      const props = block(selector);
      // A filled glyph (the needs-input icon, the count badge) is a graphic: 3:1 (WCAG 1.4.11), on the page and the rail.
      for (const bg of ['--bg', '--sidebar-bg'])
        expect(contrast(props['--cue']!, props[bg]!), `${id} --cue on ${bg}`).toBeGreaterThanOrEqual(3);
      for (const bg of ['--bg', '--sidebar-bg'])
        expect(contrast(props['--cue-fg']!, props[bg]!), `${id} --cue-fg on ${bg}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(props['--cue-fg']!, over(props['--cue-bg']!, props['--bg']!)), `${id} --cue-fg on --cue-bg`).toBeGreaterThanOrEqual(
        4.5,
      );
      expect(contrast(props['--cue-on']!, props['--cue']!), `${id} --cue-on on --cue`).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("dark themes draw the brand's own coral; light keeps its hue, deeper", () => {
    for (const [id, selector] of themes.slice(1)) expect(block(selector)['--cue'], id).toBe('#ff7a5c');
    const light = block(themes[0]![1]);
    expect(light['--cue']).not.toBe('#ff7a5c');
    const hue = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      expect(max).toBe(r); // a red-orange: red leads
      return (60 * (g - b)) / (max - min);
    };
    for (const name of ['--cue', '--cue-fg']) expect(Math.abs(hue(light[name]!) - hue('#ff7a5c')), name).toBeLessThan(1.5);
  });
});

describe('diff.css under a named theme', () => {
  const diff = fs.readFileSync(path.join(__dirname, '../../src/web/src/styles/diff.css'), 'utf8');
  const at = diff.indexOf('\n:root[data-app-theme] {');
  const body = at < 0 ? '' : diff.slice(at, diff.indexOf('}', at));
  const darkAt = diff.indexOf(":root[data-theme='dark'] {");

  it("tints changed lines from the theme's own green and red, not GitHub Dark's fixed ones", () => {
    expect(at, 'the named-theme block').toBeGreaterThan(darkAt); // after the dark block, so it wins at equal specificity
    for (const [name, from] of [
      ['--add-bg', '--add-fg'],
      ['--add-line-bg', '--add-fg'],
      ['--del-bg', '--del-fg'],
      ['--del-line-bg', '--del-fg'],
      ['--hunk-bg', '--accent'],
    ])
      expect(body, name).toMatch(new RegExp(`${name}: color-mix\\(in srgb, var\\(${from}\\) \\d+%, transparent\\);`));
  });
});
