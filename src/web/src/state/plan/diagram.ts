import type { EntityChange, FieldKey, MemberChange, Plan, PlanEntity, PlanField, RelationKind } from '../../../../core/plan/plan-types.js';
import { fitText } from './common.js';

/** PURE — The entity diagram, laid out: measures, boxes, relations, cardinality marks. */

/**
 * The diagram's measures, in the SVG's own units (px when drawn 1:1). Text can't be measured here, so a
 * character's advance is estimated, a little wide: a box is never too narrow for what it shows.
 */
export const DIAGRAM = {
  pad: 16,
  /** A box's least width, and its greatest: past that a type, then a name, is cut short (the card has it whole). */
  nodeW: 200,
  maxNodeW: 280,
  /** The least room between two columns (more when a relation's label or a loop needs it). */
  colGap: 112,
  rowGap: 28,
  headH: 30,
  rowH: 20,
  footH: 6,
  maxFields: 8,
  /** How far a loop (a relation inside one column, or to itself) bulges out of its column, at the least. */
  loop: 36,
  /** The straight bit at each end of a relation, where its cardinality mark sits. */
  stub: 16,
  /** A row's parts, from the box's left: the +/~/− mark's centre, the key (PK/FK/UQ), the name; the type ends `typeR` from the right. */
  symX: 11,
  keyX: 21,
  nameX: 44,
  typeR: 10,
  /** The header's name, from the left; its change tag ends `tagR` from the right. */
  titleX: 10,
  tagR: 8,
  /** A character's advance (plan-diagram.css): a field's name and type (12 px mono), the entity's name (14 px, 600), a tag and a relation's label (12 px mono). */
  nameCh: 7.4,
  typeCh: 7.3,
  titleCh: 8.8,
  tagCh: 7.2,
  labelCh: 7.3,
  /** The least the picture is scaled down to fit its column before it scrolls instead: its text (12 px and up) stays about 11 px. */
  minScale: 0.9,
} as const;

/** A relation's label (its `via`) is cut past this many characters. */
const LABEL_MAX = 24;
/** Room kept after a label for a comment mark. */
const BADGE = 22;

interface DiagramField {
  name: string;
  type: string;
  /** What the row shows: the name and the type, cut short with … when they don't fit (`name` and `type` whole, for its tooltip). */
  shownName: string;
  shownType: string;
  change?: MemberChange;
  key?: FieldKey;
}

export interface DiagramNode {
  name: string;
  /** The name as the header shows it (cut short when it doesn't fit). */
  title: string;
  change: EntityChange;
  /** Its column: the distance from the changed entities. */
  col: number;
  x: number;
  y: number;
  w: number;
  h: number;
  /** The change tag in the header (new, changed, removed), from the box's left; null for an existing one. */
  tag: { x: number; w: number } | null;
  fields: DiagramField[];
  /** Every field it has, shown or not. */
  fieldCount: number;
  /** Fields not shown (past `DIAGRAM.maxFields`). */
  moreFields: number;
}

/** An end of a relation: where it meets its box's border, which way it leaves it (1: right), and whether it is the "many" end. */
interface DiagramEnd {
  x: number;
  y: number;
  dir: 1 | -1;
  many: boolean;
}

export interface DiagramEdge {
  id: string;
  from: string;
  to: string;
  kind: RelationKind;
  /** Its `via`, as its label says it (cut short past 24 characters). */
  label?: string;
  change?: EntityChange;
  /** An SVG path's `d`: a straight stub out of each border, a cubic between. */
  path: string;
  /** Its cardinality marks at both ends, as one SVG path (`cardinalityMark`). */
  marks: string;
  ends: { from: DiagramEnd; to: DiagramEnd };
  /** Where its label sits, and how it hangs from there: centred on its line, or (a loop's) outwards from the bulge. */
  labelAt: { x: number; y: number };
  labelAnchor: 'start' | 'middle' | 'end';
  /** Where a comment mark on it goes: just past its label, or on the line when it has none. */
  badgeAt: { x: number; y: number };
}

export interface DiagramLayout {
  width: number;
  height: number;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const round = (v: number) => Math.round(v * 10) / 10;

/** Whether each end of a relation of this kind is its "many" end (`n-1`: the from end). */
export function endsMany(kind: RelationKind): { from: boolean; to: boolean } {
  return { from: kind === 'n-1' || kind === 'n-n', to: kind === '1-n' || kind === 'n-n' };
}

/** A cardinality mark as an SVG path: a crow's foot for the "many" end (its toes on the border), a bar across the line for the "one" end. */
export function cardinalityMark(end: DiagramEnd): string {
  const { x, y, dir } = end;
  if (end.many) {
    const heel = round(x + dir * 12);
    return `M ${heel} ${y} L ${x} ${round(y - 6)} M ${heel} ${y} L ${x} ${round(y + 6)}`;
  }
  const bar = round(x + dir * 9);
  return `M ${bar} ${round(y - 6)} L ${bar} ${round(y + 6)}`;
}

/** A box's header as an SVG path: `w` wide, `h` tall, its top corners rounded by `r`, its bottom square. */
export function headerPath(w: number, h: number, r: number): string {
  return `M 0 ${h} V ${r} Q 0 0 ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h} Z`;
}

/** The fields a node shows: when they don't all fit, the changed ones first, then the keys, then the rest — in the entity's order. */
function shownFields(fields: readonly PlanField[]): { fields: PlanField[]; more: number } {
  if (fields.length <= DIAGRAM.maxFields) return { fields: [...fields], more: 0 };
  const rank = (f: PlanField) => (f.change ? 0 : f.key ? 1 : 2);
  const order = fields.map((f, i) => ({ f, i })).sort((a, b) => rank(a.f) - rank(b.f) || a.i - b.i);
  const keep = new Set(order.slice(0, DIAGRAM.maxFields).map((o) => o.i));
  return { fields: fields.filter((_, i) => keep.has(i)), more: fields.length - DIAGRAM.maxFields };
}

/** A change tag's width in the header (its text and padding); 0 for an existing entity, which has none. */
const tagWidth = (change: EntityChange) => (change === 'existing' ? 0 : Math.ceil(change.length * DIAGRAM.tagCh) + 12);

type Pt = { x: number; y: number };
type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** A cubic Bézier's point at t. */
function bezier([p0, p1, p2, p3]: [Pt, Pt, Pt, Pt], t: number): Pt {
  const u = 1 - t;
  const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

/**
 * The entity diagram, laid out. Entities stand in columns by their distance over relations from the new, changed
 * and removed ones (those in the first column, their existing neighbours further right; entities no changed one
 * reaches after them), each column ordered to cross fewer lines (a barycenter pass each way, by the rows the lines
 * meet). A box is as tall as the fields it shows and as wide as its longest row needs (within `nodeW`…`maxNodeW`;
 * a column takes its widest box's width), and stands as near as it can to the rows it is linked to in the column
 * before. A relation meets its `via` field's row on the side that has the field and the other entity's primary key on
 * the other (else the header), leaves the border straight (its cardinality mark sits there) and curves to the other
 * end; one inside a column (or to itself) is a loop — left of the first column, right of any other. Columns are
 * spaced so labels fit; a label slides along its line until it covers no other label and no box. Deterministic: names
 * sorted, so the same plan is the same picture. A relation to an entity the plan doesn't have is left out.
 */
export function diagramLayout(plan: Plan): DiagramLayout {
  const entities = new Map<string, PlanEntity>();
  for (const e of plan.dataModel.entities) if (!entities.has(e.name)) entities.set(e.name, e);
  if (entities.size === 0) return { width: 0, height: 0, nodes: [], edges: [] };
  const names = [...entities.keys()].sort(byName);

  // Who is next to whom (a relation to itself, or to an entity not in the plan, links nothing).
  const relations = plan.dataModel.relations.filter((r) => entities.has(r.from) && entities.has(r.to));
  const near = new Map<string, Set<string>>(names.map((n) => [n, new Set<string>()]));
  for (const r of relations) {
    if (r.from === r.to) continue;
    near.get(r.from)!.add(r.to);
    near.get(r.to)!.add(r.from);
  }
  const neighbours = (n: string) => [...near.get(n)!].sort(byName);

  // Columns: breadth first from the changed entities; what they don't reach, component by component after them.
  const col = new Map<string, number>();
  const bfs = (start: string[], base: number) => {
    const queue = [...start];
    for (const s of start) col.set(s, base);
    while (queue.length) {
      const n = queue.shift()!;
      for (const m of neighbours(n)) {
        if (col.has(m)) continue;
        col.set(m, col.get(n)! + 1);
        queue.push(m);
      }
    }
  };
  bfs(
    names.filter((n) => entities.get(n)!.change !== 'existing'),
    0,
  );
  const reached = col.size ? Math.max(...col.values()) + 1 : 0;
  for (const n of names) if (!col.has(n)) bfs([n], reached);

  const cols: string[][] = [];
  for (const n of names) (cols[col.get(n)!] ??= []).push(n);
  for (let c = 0; c < cols.length; c++) cols[c] ??= [];

  // What each box shows, and the row each end of a relation meets (-1: the header).
  const shown = new Map(names.map((n) => [n, shownFields(entities.get(n)!.fields)]));
  const rowsIn = (n: string) => shown.get(n)!.fields.length + (shown.get(n)!.more ? 1 : 0);
  const fieldRow = (n: string, field: string | undefined) =>
    field === undefined ? -1 : shown.get(n)!.fields.findIndex((f) => f.name === field);
  const keyRow = (n: string) => shown.get(n)!.fields.findIndex((f) => f.key === 'pk');
  const rowsOf = relations.map((r) => {
    const atFrom = fieldRow(r.from, r.via);
    if (atFrom >= 0) return { from: atFrom, to: keyRow(r.to) };
    const atTo = fieldRow(r.to, r.via);
    if (atTo >= 0) return { from: keyRow(r.from), to: atTo };
    return { from: -1, to: -1 };
  });

  // Fewer crossings: each column by the mean place of the rows its lines meet in the column before (then after), twice.
  const frac = (n: string, row: number) => (row < 0 ? 0 : (row + 1) / (rowsIn(n) + 1));
  const place = (c: number, from: number) => {
    const at = new Map(cols[from].map((n, i) => [n, i]));
    const key = new Map(
      cols[c].map((n, i) => {
        const ps: number[] = [];
        relations.forEach((r, k) => {
          if (r.from === r.to) return;
          if (r.from === n && at.has(r.to)) ps.push(at.get(r.to)! + frac(r.to, rowsOf[k].to));
          if (r.to === n && at.has(r.from)) ps.push(at.get(r.from)! + frac(r.from, rowsOf[k].from));
        });
        return [n, ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : i];
      }),
    );
    cols[c].sort((a, b) => key.get(a)! - key.get(b)! || byName(a, b));
  };
  for (let sweep = 0; sweep < 2; sweep++) {
    for (let c = 1; c < cols.length; c++) place(c, c - 1);
    for (let c = cols.length - 2; c >= 0; c--) place(c, c + 1);
  }

  // Heights and places down: the first column stacked; a box further right as near as it can be to the rows it is
  // linked to in the column before, below the box above it.
  const hOf = (n: string) => DIAGRAM.headH + rowsIn(n) * DIAGRAM.rowH + DIAGRAM.footH;
  const rowOffset = (row: number) => (row < 0 ? DIAGRAM.headH / 2 : DIAGRAM.headH + row * DIAGRAM.rowH + DIAGRAM.rowH / 2);
  const yOf = new Map<string, number>();
  cols.forEach((list, c) => {
    let next: number = DIAGRAM.pad;
    for (const n of list) {
      const wants: number[] = [];
      if (c > 0) {
        relations.forEach((r, k) => {
          if (r.from === r.to) return;
          if (r.from === n && col.get(r.to) === c - 1) wants.push(yOf.get(r.to)! + rowOffset(rowsOf[k].to) - rowOffset(rowsOf[k].from));
          if (r.to === n && col.get(r.from) === c - 1) wants.push(yOf.get(r.from)! + rowOffset(rowsOf[k].from) - rowOffset(rowsOf[k].to));
        });
      }
      const want = wants.length ? wants.reduce((a, b) => a + b, 0) / wants.length : next;
      const y = round(Math.max(next, want));
      yOf.set(n, y);
      next = y + hOf(n) + DIAGRAM.rowGap;
    }
  });

  // Ports: each end on its box's right or left border, at the row it meets; ends sharing a row spread across it.
  type End = { edge: number; end: 'from' | 'to'; node: string; side: 'right' | 'left'; row: number; other: number };
  const loopSide = (c: number): 'left' | 'right' => (c === 0 ? 'left' : 'right');
  const rowY = (n: string, row: number) => yOf.get(n)! + rowOffset(row);
  const slots = new Map<string, End[]>();
  const add = (e: End) => {
    const k = `${e.node}|${e.side}|${e.row}`;
    (slots.get(k) ?? slots.set(k, []).get(k)!).push(e);
  };
  relations.forEach((r, i) => {
    const ca = col.get(r.from)!;
    const cb = col.get(r.to)!;
    const [sa, sb]: Array<'right' | 'left'> = ca === cb ? [loopSide(ca), loopSide(ca)] : ca < cb ? ['right', 'left'] : ['left', 'right'];
    const { from: ra, to: rb } = rowsOf[i];
    add({ edge: i, end: 'from', node: r.from, side: sa, row: ra, other: rowY(r.to, rb) });
    add({ edge: i, end: 'to', node: r.to, side: sb, row: rb, other: rowY(r.from, ra) });
  });
  const port = new Map<string, { y: number; side: 'right' | 'left' }>();
  for (const list of slots.values()) {
    const { node, row, side } = list[0];
    list.sort((p, q) => p.other - q.other || p.edge - q.edge || (p.end === q.end ? 0 : p.end === 'from' ? -1 : 1));
    const centre = rowY(node, row);
    const half = (row < 0 ? DIAGRAM.headH : DIAGRAM.rowH) / 2 - 4;
    list.forEach((p, j) => {
      const y = list.length === 1 ? centre : centre - half + (2 * half * j) / (list.length - 1);
      port.set(`${p.edge}|${p.end}`, { y: round(y), side });
    });
  }

  // Loops bulge more the further apart their ends are; labels are cut to fit.
  const isLoop = relations.map((r) => col.get(r.from) === col.get(r.to));
  const bulge = relations.map((_, i) =>
    isLoop[i] ? round(DIAGRAM.loop + Math.min(40, Math.abs(port.get(`${i}|to`)!.y - port.get(`${i}|from`)!.y) * 0.12)) : 0,
  );
  const labels = relations.map((r) => (r.via ? fitText(r.via, LABEL_MAX) : undefined));
  const textW = labels.map((t) => (t ? Math.ceil(t.length * DIAGRAM.labelCh) : 0));
  const loopRoom = (i: number) => DIAGRAM.stub + 0.75 * bulge[i] + 6 + textW[i] + BADGE + 4;

  // Widths: each box as its longest row and header need; a column as its widest box.
  const widthOf = (n: string) => {
    const e = entities.get(n)!;
    const head = DIAGRAM.titleX + n.length * DIAGRAM.titleCh + 12 + tagWidth(e.change) + DIAGRAM.tagR;
    const rows = shown
      .get(n)!
      .fields.map((f) => DIAGRAM.nameX + f.name.length * DIAGRAM.nameCh + 12 + f.type.length * DIAGRAM.typeCh + DIAGRAM.typeR);
    return Math.min(DIAGRAM.maxNodeW, Math.max(DIAGRAM.nodeW, Math.ceil(head), ...rows.map(Math.ceil)));
  };
  const colW = cols.map((list) => Math.max(DIAGRAM.nodeW, ...list.map(widthOf)));

  // Room between columns: a label (with its comment mark) fits in its gap; a loop (and its label) in its own.
  const gaps: number[] = cols.slice(1).map(() => DIAGRAM.colGap);
  let leftRoom = 0;
  let trailing = 0;
  relations.forEach((r, i) => {
    const ca = col.get(r.from)!;
    const cb = col.get(r.to)!;
    if (isLoop[i]) {
      const room = Math.ceil(loopRoom(i));
      if (loopSide(ca) === 'left') leftRoom = Math.max(leftRoom, room);
      else if (ca < cols.length - 1) gaps[ca] = Math.max(gaps[ca], room + 16);
      else trailing = Math.max(trailing, room);
    } else {
      const g = Math.min(ca, cb);
      gaps[g] = Math.max(gaps[g], textW[i] + 2 * BADGE + 2 * DIAGRAM.stub + 8);
    }
  });
  const xs: number[] = [DIAGRAM.pad + leftRoom];
  for (let c = 1; c < cols.length; c++) xs[c] = xs[c - 1] + colW[c - 1] + gaps[c - 1];

  // The boxes, with what they show cut to their width.
  const nodes = new Map<string, DiagramNode>();
  cols.forEach((list, c) => {
    const w = colW[c];
    for (const n of list) {
      const e = entities.get(n)!;
      const { fields, more } = shown.get(n)!;
      const tw = tagWidth(e.change);
      const title = fitText(n, Math.floor((w - DIAGRAM.titleX - 12 - tw - DIAGRAM.tagR) / DIAGRAM.titleCh));
      const room = w - DIAGRAM.nameX - 12 - DIAGRAM.typeR;
      nodes.set(n, {
        name: n,
        title,
        change: e.change,
        col: c,
        x: xs[c],
        y: yOf.get(n)!,
        w,
        h: hOf(n),
        tag: tw ? { x: w - DIAGRAM.tagR - tw, w: tw } : null,
        fields: fields.map((f) => {
          const shownName = fitText(f.name, Math.floor((room - Math.min(f.type.length, 6) * DIAGRAM.typeCh) / DIAGRAM.nameCh));
          return {
            name: f.name,
            type: f.type,
            shownName,
            shownType: fitText(f.type, Math.floor((room - shownName.length * DIAGRAM.nameCh) / DIAGRAM.typeCh)),
            ...(f.change ? { change: f.change } : {}),
            ...(f.key ? { key: f.key } : {}),
          };
        }),
        fieldCount: e.fields.length,
        moreFields: more,
      });
    }
  });

  // The lines: a stub out of each border, a cubic between; labels placed where they cover nothing.
  const boxes: Box[] = [...nodes.values()].map((n) => ({ x0: n.x - 4, y0: n.y - 4, x1: n.x + n.w + 4, y1: n.y + n.h + 4 }));
  const placed: Box[] = [];
  const endOf = (i: number, which: 'from' | 'to', many: boolean): DiagramEnd => {
    const p = port.get(`${i}|${which}`)!;
    const n = nodes.get(relations[i][which])!;
    return { x: p.side === 'right' ? n.x + n.w : n.x, y: p.y, dir: p.side === 'right' ? 1 : -1, many };
  };
  const curves = relations.map((r, i) => {
    const many = endsMany(r.kind);
    const s = endOf(i, 'from', many.from);
    const t = endOf(i, 'to', many.to);
    const s1 = { x: round(s.x + s.dir * DIAGRAM.stub), y: s.y };
    const t1 = { x: round(t.x + t.dir * DIAGRAM.stub), y: t.y };
    const reach = isLoop[i] ? bulge[i] : Math.max(24, Math.abs(t1.x - s1.x) / 2);
    const c1 = { x: round(s1.x + s.dir * reach), y: s1.y };
    const c2 = { x: round(t1.x + t.dir * reach), y: t1.y };
    return { s, t, pts: [s1, c1, c2, t1] as [Pt, Pt, Pt, Pt] };
  });
  const labelOf: Array<{ at: Pt; anchor: 'start' | 'middle' | 'end'; badge: Pt }> = [];
  // Loops first: their labels hang outwards from the bulge, where nothing else goes.
  relations.forEach((_, i) => {
    if (!isLoop[i]) return;
    const { s, pts } = curves[i];
    const apex = bezier(pts, 0.5);
    const tw = textW[i];
    const at = { x: round(apex.x + s.dir * 6), y: round(apex.y) };
    const badge = tw ? { x: round(at.x + s.dir * (tw + 12)), y: at.y } : { x: round(apex.x), y: round(apex.y) };
    const x0 = Math.min(at.x, at.x + s.dir * (tw + 22));
    placed.push({ x0, y0: at.y - 9, x1: x0 + tw + 22, y1: at.y + 9 });
    labelOf[i] = { at, anchor: s.dir === 1 ? 'start' : 'end', badge };
  });
  relations.forEach((_, i) => {
    if (isLoop[i]) return;
    const { pts } = curves[i];
    const tw = textW[i];
    const boxAt = (p: Pt): Box =>
      tw
        ? { x0: p.x - tw / 2 - 3, y0: p.y - 9, x1: p.x + tw / 2 + BADGE, y1: p.y + 9 }
        : { x0: p.x - 10, y0: p.y - 10, x1: p.x + 10, y1: p.y + 10 };
    const tries = [0.5, 0.4, 0.6, 0.3, 0.7].map((t) => bezier(pts, t));
    const free = tries.find((p) => {
      const b = boxAt(p);
      return !placed.some((q) => overlaps(b, q)) && !boxes.some((q) => overlaps(b, q));
    });
    const p = free ?? tries[0];
    placed.push(boxAt(p));
    const at = { x: round(p.x), y: round(p.y) };
    labelOf[i] = { at, anchor: 'middle', badge: tw ? { x: round(p.x + tw / 2 + 11), y: at.y } : at };
  });

  const edges: DiagramEdge[] = relations.map((r, i) => {
    const { s, t, pts } = curves[i];
    const [s1, c1, c2, t1] = pts;
    const label = labels[i];
    return {
      id: r.id,
      from: r.from,
      to: r.to,
      kind: r.kind,
      ...(label ? { label } : {}),
      ...(r.change ? { change: r.change } : {}),
      path: `M ${s.x} ${s.y} L ${s1.x} ${s1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${t1.x} ${t1.y} L ${t.x} ${t.y}`,
      marks: `${cardinalityMark(s)} ${cardinalityMark(t)}`,
      ends: { from: s, to: t },
      labelAt: labelOf[i].at,
      labelAnchor: labelOf[i].anchor,
      badgeAt: labelOf[i].badge,
    };
  });

  let maxX = 0;
  let maxY = 0;
  for (const n of nodes.values()) {
    maxX = Math.max(maxX, n.x + n.w);
    maxY = Math.max(maxY, n.y + n.h);
  }
  return {
    width: Math.ceil(maxX + trailing + DIAGRAM.pad),
    height: Math.ceil(maxY + DIAGRAM.pad),
    nodes: [...nodes.values()].sort((p, q) => p.col - q.col || p.y - q.y),
    edges,
  };
}
