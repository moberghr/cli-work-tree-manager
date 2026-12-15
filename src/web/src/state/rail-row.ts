import type { SessionSummary } from '../api/client.js';
import type { PrInfo } from '../api/panes.js';
import { relativeTime } from '../utils/time.js';
import {
  canAnswerPrompt,
  DISPLAY_LABEL,
  lastActiveAt,
  owedBadge,
  waitingOnOthers,
  type DisplayKind,
  type OwedBadge,
} from './session-display.js';
import { prsBeyondStage, stagePhrase, stageTone, type PrStageKind } from '../../../core/pr/pr-stage.js';
import { snoozeLabel } from '../../../core/rail/snooze.js';

/**
 * What a rail row shows, in the same four places on every row (SessionRail draws them): line 1 the name and a time,
 * line 2 the project and one status, then the PR marks. Pure.
 */

/** The name: your title whole, or its branch with the type prefix (`feat/`, up to the first `/`) apart, drawn muted. */
export function railName(s: Pick<SessionSummary, 'title' | 'titleIsYours' | 'branch' | 'target'>): {
  named: boolean;
  prefix: string;
  rest: string;
} {
  if (s.titleIsYours && s.title) return { named: true, prefix: '', rest: s.title };
  if (!s.branch) return { named: false, prefix: '', rest: s.target };
  const i = s.branch.indexOf('/');
  // Only a real prefix: something before the `/` and a slug after it.
  if (i <= 0 || i === s.branch.length - 1) return { named: false, prefix: '', rest: s.branch };
  return { named: false, prefix: s.branch.slice(0, i + 1), rest: s.branch.slice(i + 1) };
}

/**
 * Line 1's right slot, always a time: how long it has been in its state while its agent asks or works, else when it
 * was last used; `archiving…` / `restoring…` while that happens. In monospace, so times line up row under row. A
 * snoozed row's time is quiet, as its icon is.
 */
export function railTime(s: SessionSummary, kind: DisplayKind, now: number = Date.now()): { text: string; cls: string } {
  if (kind === 'archiving') return { text: 'archiving…', cls: 'wd-rail-slot-archiving' };
  if (kind === 'restoring') return { text: 'restoring…', cls: 'wd-rail-slot-archiving' };
  const since = s.attention?.since ?? s.lastAccessedAt;
  const tone =
    kind === 'needs_input'
      ? 'wd-rail-slot-needs'
      : kind === 'working'
        ? 'wd-rail-slot-working'
        : kind === 'background'
          ? 'wd-rail-slot-background'
          : null;
  if (!tone) return { text: relativeTime(lastActiveAt(s), now), cls: 'wd-mono' };
  return { text: relativeTime(since, now), cls: s.snoozed ? 'wd-mono' : `${tone} wd-mono` };
}

/**
 * Line 2's one status, by preference: snoozed (you asked not to hear of it: what it owes meanwhile is in the hover),
 * else what you owe ("review +2", "merge", "CI"), else in review.
 */
export type RailStatus =
  | { kind: 'owed'; text: string; title: string; owed: OwedBadge }
  | { kind: 'snoozed'; text: string; title: string }
  | { kind: 'review'; text: string; title?: string };

export function railStatus(s: SessionSummary, now = new Date()): RailStatus | null {
  const owed = owedBadge(s);
  if (s.snoozed) {
    return { kind: 'snoozed', text: 'snoozed', title: `Snoozed ${snoozeLabel(s.snoozed, now)}` + (owed ? `\n${owed.title}` : '') };
  }
  if (owed) return { kind: 'owed', text: owed.text, title: owed.title, owed };
  if (waitingOnOthers(s)) return { kind: 'review', text: 'in review', title: s.prStage?.text };
  return null;
}

/** One PR as a dot: its stage's tone (the colour its pill has elsewhere) and `repo #number · stage` for its hover. */
export interface RailPrMark {
  key: string;
  url: string;
  tone: ReturnType<typeof stageTone>;
  /** `api #12` */
  ref: string;
  /** `draft`, `waiting for review`… */
  stage: string;
  /** `api #12 · draft`: the two together, for a hover. */
  label: string;
  /** `#12`: its pill's text, when the row has room for every PR's pill. */
  number: string;
  /** Its stage, when the PR watch has looked (the pill's colour); null for one only the dashboard's list has. */
  kind: PrStageKind | null;
  /** A draft the watch hasn't looked at: a dashed pill. */
  draft: boolean;
}

function mark(
  key: string,
  url: string,
  tone: RailPrMark['tone'],
  ref: string,
  stage: string,
  pill: { number: number; kind: PrStageKind | null; draft: boolean },
): RailPrMark {
  return { key, url, tone, ref, stage, label: `${ref} · ${stage}`, number: `#${pill.number}`, kind: pill.kind, draft: pill.draft };
}

/** How many PR dots a row shows before `+N`. */
export const RAIL_PR_MARKS = 5;

/**
 * A row's PR marks: the PR watch's (each with its stage), then the dashboard's list for the rest (all of them before
 * the watch has looked; after, a second PR from the same branch, which the watch doesn't hold). At most `cap` shown,
 * the rest counted.
 */
export function railPrMarks(
  s: Pick<SessionSummary, 'prStage'>,
  prs: readonly PrInfo[],
  cap = RAIL_PR_MARKS,
): { shown: RailPrMark[]; more: RailPrMark[] } {
  const all: RailPrMark[] = [
    ...(s.prStage?.prs ?? []).map((p) =>
      mark(`${p.repo}#${p.number}`, p.url, stageTone(p.kind), `${p.repo} #${p.number}`, stagePhrase(p.kind), {
        number: p.number,
        kind: p.kind,
        draft: false,
      }),
    ),
    ...prsBeyondStage(s.prStage, [...prs]).map((p) =>
      mark(
        `${p.repoAlias}#${p.number}`,
        p.url,
        p.isDraft ? 'draft' : 'plain',
        `${p.repoAlias} #${p.number}`,
        p.isDraft ? 'draft' : 'open',
        {
          number: p.number,
          kind: null,
          draft: p.isDraft,
        },
      ),
    ),
  ];
  return { shown: all.slice(0, cap), more: all.slice(cap) };
}

/**
 * Whether a row shows every PR as a numbered pill instead of dots: only when all of them fit and the row's text (its
 * project, or its name on a one-line row) stays whole. `slack` is the room the text has beyond its own width, `current`
 * what the marks take now (dots or pills), `pills` what every pill together would take. Nothing measured (no layout):
 * dots.
 */
export function railPillsFit(m: { slack: number; current: number; pills: number }): boolean {
  if (m.pills <= 0) return false;
  return m.slack + m.current >= m.pills;
}

/** Every PR of a row for its tooltip, since the row shows dots: "PR api #12 · draft", "PRs api #12 · …, web #3 · …". */
export function railPrsText(marks: { shown: RailPrMark[]; more: RailPrMark[] }): string {
  const all = [...marks.shown, ...marks.more];
  if (all.length === 0) return '';
  return `${all.length === 1 ? 'PR' : 'PRs'} ${all.map((m) => m.label).join(', ')}`;
}

/** One PR on the card: `api #12` (a link to it), its title when the dashboard's PR list has it, and where it stands. */
export interface RailCardPr {
  key: string;
  tone: RailPrMark['tone'];
  label: string;
  url: string;
  title: string | null;
  stage: string;
}

/** What a row's card says: what the row has no room for, in every rail view (SessionRail's `RailHoverCard`). */
export interface RailCard {
  name: string;
  /** `api · feat/x`: the project and branch, whole. */
  where: string;
  /** `Needs input — Claude needs your permission to use Bash`: its status, with its agent's last line. */
  state: string;
  /** Its agent asks for your input (not snoozed): the card is drawn in the cue, the one state that waits for you. */
  cue: boolean;
  /** A permission prompt: what it asks to run, as the Inbox's row shows it (`Bash` `npm test -- invoices`). */
  request: { tool: string; detail: string } | null;
  /** Allow / Deny answer it from the card, as from the Inbox (`canAnswerPrompt`). */
  answerable: boolean;
  prs: RailCardPr[];
}

/**
 * The card of a row: its name, where it is, its state, what a permission prompt asks (and whether the card can answer
 * it), and every PR (the watch's with its stage, then the dashboard's others: `railPrMarks`' list, uncapped) with its
 * title, which only the dashboard's list (`prs`) has.
 */
export function railCard(s: SessionSummary, kind: DisplayKind, prs: readonly PrInfo[]): RailCard {
  const name = railName(s);
  const marks = railPrMarks(s, prs, Infinity).shown;
  const titles = new Map(prs.map((p) => [`${p.repoAlias}#${p.number}`, p.title]));
  const summary = s.attention?.summary;
  const asks = kind === 'needs_input' ? (s.attention?.request ?? null) : null;
  return {
    name: name.prefix + name.rest,
    where: s.branch ? `${s.target} · ${s.branch}` : s.target,
    state: DISPLAY_LABEL[kind] + (summary ? ` — ${summary}` : ''),
    cue: kind === 'needs_input' && !s.snoozed,
    request: asks ? { tool: asks.tool, detail: asks.detail } : null,
    answerable: kind === 'needs_input' && canAnswerPrompt(s),
    prs: marks.map((m) => ({ key: m.key, tone: m.tone, label: m.ref, url: m.url, title: titles.get(m.key) || null, stage: m.stage })),
  };
}

/** Where a card goes: beside the rail, else under its row, else over it — never on the row it is about. */
export type CardSide = 'right' | 'below' | 'above';

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Where a row's card is placed (`position: fixed`), so that it never covers its row: to the right of the rail at the
 * row's top (moved up to stay in the window), else — the narrow window's drawer, where the rail is most of the
 * window — under the row, else over it, kept inside the window's sides. `bridge`: the gap between the rail's edge and
 * a card on its right, which the card covers with an unseen strip so the pointer crossing it stays on the card. Pure.
 */
export function placeRailCard(
  row: Box,
  rail: Box,
  card: { width: number; height: number },
  win: { width: number; height: number },
  gap: number,
): { x: number; y: number; side: CardSide; bridge: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, hi));
  const right = rail.right + gap;
  if (right + card.width + gap <= win.width) {
    return { x: right, y: clamp(row.top, gap, win.height - card.height - gap), side: 'right', bridge: gap };
  }
  const x = clamp(row.left, gap, win.width - card.width - gap);
  if (row.bottom + gap + card.height + gap <= win.height) return { x, y: row.bottom + gap, side: 'below', bridge: 0 };
  return { x, y: Math.max(gap, row.top - gap - card.height), side: 'above', bridge: 0 };
}
