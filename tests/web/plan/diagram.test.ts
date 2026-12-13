import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { fitText } from '../../../src/web/src/state/plan/common.js';
import {
  DIAGRAM,
  cardinalityMark,
  diagramLayout,
  endsMany,
  headerPath,
  type DiagramLayout,
} from '../../../src/web/src/state/plan/diagram.js';
import { entity, modelPlan } from './helpers.js';

// ---------------------------------------------------------------------------------------------------------------
// The diagram: what any layout must hold

/** Each path's two ends: `M sx sy C … ex ey`. */
function endsOf(path: string): { s: [number, number]; e: [number, number] } {
  const nums = path.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return { s: [nums[0], nums[1]], e: [nums[nums.length - 2], nums[nums.length - 1]] };
}
const onBorder = (n: DiagramLayout['nodes'][number], [x, y]: [number, number]) =>
  (Math.abs(x - n.x) < 0.01 || Math.abs(x - (n.x + n.w)) < 0.01) && y >= n.y && y <= n.y + n.h;

function expectSound(layout: DiagramLayout) {
  const { nodes, edges } = layout;
  // No two boxes overlap.
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      expect(apart, `${a.name} and ${b.name} overlap`).toBe(true);
    }
  }
  const at = new Map(nodes.map((n) => [n.name, n]));
  for (const e of edges) {
    const { s, e: t } = endsOf(e.path);
    expect(onBorder(at.get(e.from)!, s), `${e.id} starts on ${e.from}'s border`).toBe(true);
    expect(onBorder(at.get(e.to)!, t), `${e.id} ends on ${e.to}'s border`).toBe(true);
  }
  // Everything is inside the picture, with its margin.
  for (const n of nodes) {
    expect(n.x).toBeGreaterThanOrEqual(DIAGRAM.pad);
    expect(n.y).toBeGreaterThanOrEqual(DIAGRAM.pad);
    expect(n.x + n.w).toBeLessThanOrEqual(layout.width);
    expect(n.y + n.h).toBeLessThanOrEqual(layout.height);
    expect(n.h).toBe(DIAGRAM.headH + (n.fields.length + (n.moreFields ? 1 : 0)) * DIAGRAM.rowH + DIAGRAM.footH);
  }
  for (const e of edges) {
    expect(e.labelAt.x).toBeLessThanOrEqual(layout.width);
    expect(e.labelAt.y).toBeLessThanOrEqual(layout.height);
  }
}

describe('diagramLayout', () => {
  it('lays the example out soundly: changed entities first, their neighbours to the right, the same each time', () => {
    const layout = diagramLayout(examplePlan());
    expectSound(layout);
    const col = Object.fromEntries(layout.nodes.map((n) => [n.name, n.col]));
    expect(col).toEqual({ Message: 0, ScheduledMessage: 0, Channel: 1, User: 1 });
    expect(layout.edges.map((e) => e.id)).toEqual(['r1', 'r2', 'r3']);
    expect(diagramLayout(examplePlan())).toEqual(layout);
    const scheduled = layout.nodes.find((n) => n.name === 'ScheduledMessage')!;
    expect(scheduled.fields).toHaveLength(8);
    expect(scheduled.moreFields).toBe(0);
  });
  it('draws nothing for a plan with no entities', () => {
    expect(diagramLayout(modelPlan([]))).toEqual({ width: 0, height: 0, nodes: [], edges: [] });
  });
  it('one entity: one box inside its margin', () => {
    const layout = diagramLayout(modelPlan([entity('Solo', 'new', 3)]));
    expectSound(layout);
    expect(layout.nodes).toHaveLength(1);
    expect(layout.width).toBe(DIAGRAM.pad * 2 + DIAGRAM.nodeW);
    expect(layout.edges).toEqual([]);
  });
  it('leaves out a relation to an entity the plan doesn’t have', () => {
    const layout = diagramLayout(modelPlan([entity('A', 'new')], [{ id: 'r1', from: 'A', to: 'Ghost', kind: 'n-1' }]));
    expectSound(layout);
    expect(layout.edges).toEqual([]);
  });
  it('a chain of 12: a column each, every edge from one column to the next', () => {
    const names = Array.from({ length: 12 }, (_, i) => `E${String(i).padStart(2, '0')}`);
    const layout = diagramLayout(
      modelPlan(
        names.map((n, i) => entity(n, i === 0 ? 'new' : 'existing')),
        names.slice(1).map((n, i) => ({ id: `r${i}`, from: names[i], to: n, kind: 'n-1' as const })),
      ),
    );
    expectSound(layout);
    expect(layout.nodes.map((n) => n.col)).toEqual(names.map((_, i) => i));
    expect(layout.edges).toHaveLength(11);
    expect(layout.width).toBe(DIAGRAM.pad * 2 + 12 * DIAGRAM.nodeW + 11 * DIAGRAM.colGap);
  });
  it('a relation to itself is a loop beside its box, outside it: left of the first column, right of any other', () => {
    const self = entity('Node', 'changed', 4);
    self.fields[0] = { name: 'id', type: 'uuid', key: 'pk' };
    self.fields[3] = { name: 'parentId', type: 'uuid', key: 'fk', change: 'new' };
    const layout = diagramLayout(
      modelPlan([self], [{ id: 'parent', from: 'Node', to: 'Node', kind: 'n-1', via: 'parentId', change: 'new' }]),
    );
    expectSound(layout);
    const [edge] = layout.edges;
    const node = layout.nodes[0];
    const { s, e } = endsOf(edge.path);
    expect(s[0]).toBe(node.x);
    expect(e[0]).toBe(node.x);
    expect(s[1]).toBe(node.y + DIAGRAM.headH + 3 * DIAGRAM.rowH + DIAGRAM.rowH / 2);
    expect(e[1]).toBe(node.y + DIAGRAM.headH + DIAGRAM.rowH / 2);
    expect(edge.change).toBe('new');
    expect(edge.labelAnchor).toBe('end');
    expect(edge.labelAt.x).toBeLessThan(node.x);
    expect(edge.badgeAt.x - 9).toBeGreaterThanOrEqual(0);
    expect(node.x).toBeGreaterThan(DIAGRAM.pad + DIAGRAM.stub);

    // In a later column (an existing entity a changed one links to): on the right, the picture wider for it.
    const later = { ...self, change: 'existing' as const };
    const two = diagramLayout(
      modelPlan(
        [entity('A', 'new'), later],
        [
          { id: 'r', from: 'A', to: 'Node', kind: 'n-1' },
          { id: 'parent', from: 'Node', to: 'Node', kind: 'n-1', via: 'parentId' },
        ],
      ),
    );
    expectSound(two);
    const loop = two.edges.find((x) => x.id === 'parent')!;
    const box = two.nodes.find((n) => n.name === 'Node')!;
    expect(endsOf(loop.path).s[0]).toBe(box.x + box.w);
    expect(loop.labelAnchor).toBe('start');
    expect(two.width).toBeGreaterThan(loop.badgeAt.x + 9);
  });
  it('a relation meets its via field’s row and the other entity’s key; its ends say which is many', () => {
    const layout = diagramLayout(examplePlan());
    const at = new Map(layout.nodes.map((n) => [n.name, n]));
    const rowY = (n: string, field: string) => {
      const node = at.get(n)!;
      return node.y + DIAGRAM.headH + node.fields.findIndex((f) => f.name === field) * DIAGRAM.rowH + DIAGRAM.rowH / 2;
    };
    const r1 = layout.edges.find((e) => e.id === 'r1')!;
    expect(r1.ends.from).toMatchObject({ y: rowY('ScheduledMessage', 'userId'), dir: 1, many: true });
    expect(r1.ends.to).toMatchObject({ y: rowY('User', 'id'), dir: -1, many: false });
    expect(r1.label).toBe('userId');
    // The neighbour stands level with the row that links to it.
    expect(r1.ends.from.y).toBe(r1.ends.to.y);
    expect(r1.marks).toBe(`${cardinalityMark(r1.ends.from)} ${cardinalityMark(r1.ends.to)}`);
    // Message and ScheduledMessage are both in the first column: their 1-1 is a loop on its left.
    const r3 = layout.edges.find((e) => e.id === 'r3')!;
    expect(r3.ends.from).toMatchObject({ x: at.get('Message')!.x, y: rowY('Message', 'scheduledMessageId'), dir: -1, many: false });
    expect(r3.ends.to).toMatchObject({ x: at.get('ScheduledMessage')!.x, y: rowY('ScheduledMessage', 'id'), dir: -1, many: false });
    // The lines to User and Channel don't cross: User, linked from the higher row, stands higher.
    expect(at.get('User')!.y).toBeLessThan(at.get('Channel')!.y);
  });
  it('no label covers a box or another label, in the example and in a busy plan', () => {
    const labelBox = (e: DiagramLayout['edges'][number]) => {
      const w = e.label ? e.label.length * DIAGRAM.labelCh : 0;
      const x0 = e.labelAnchor === 'middle' ? e.labelAt.x - w / 2 : e.labelAnchor === 'start' ? e.labelAt.x : e.labelAt.x - w;
      return { x0, x1: x0 + w, y0: e.labelAt.y - 6, y1: e.labelAt.y + 6 };
    };
    const hits = (a: ReturnType<typeof labelBox>, b: { x0: number; x1: number; y0: number; y1: number }) =>
      a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const hub = entity('Hub', 'new', 8);
    hub.fields = Array.from({ length: 8 }, (_, i) => ({ name: `ref${i}Id`, type: 'uuid', key: 'fk' as const, change: 'new' as const }));
    const spokes = Array.from({ length: 8 }, (_, i) => {
      const e = entity(`Spoke${i}`, 'existing', 2);
      e.fields[0] = { name: 'id', type: 'uuid', key: 'pk' };
      return e;
    });
    const busy = modelPlan(
      [hub, ...spokes],
      spokes.map((s, i) => ({ id: `r${i}`, from: 'Hub', to: s.name, kind: 'n-1' as const, via: `ref${7 - i}Id` })),
    );
    for (const layout of [diagramLayout(examplePlan()), diagramLayout(busy)]) {
      expectSound(layout);
      const labelled = layout.edges.filter((e) => e.label);
      for (const e of labelled) {
        for (const n of layout.nodes)
          expect(hits(labelBox(e), { x0: n.x, x1: n.x + n.w, y0: n.y, y1: n.y + n.h }), `${e.id} on ${n.name}`).toBe(false);
        for (const o of labelled) if (o !== e) expect(hits(labelBox(e), labelBox(o)), `${e.id} on ${o.id}`).toBe(false);
      }
    }
  });
  it('a box widens for a long name, up to its greatest width; what still doesn’t fit is cut, kept whole beside', () => {
    const long = entity('Ledger', 'changed', 2);
    long.fields[0] = { name: 'reconciliationBatchKey', type: 'uuid', change: 'new' };
    long.fields[1] = { name: 'status', type: "text check (status in ('pending','sending','sent','cancelled','failed'))" };
    const layout = diagramLayout(modelPlan([long, entity('Other', 'new')]));
    expectSound(layout);
    const [a, b] = layout.nodes;
    expect(a.w).toBeGreaterThan(DIAGRAM.nodeW);
    expect(a.w).toBeLessThanOrEqual(DIAGRAM.maxNodeW);
    expect(b.w).toBe(a.w); // one column, one width
    const status = a.fields.find((f) => f.name === 'status')!;
    expect(status.type).toContain('failed');
    expect(status.shownType.endsWith('…')).toBe(true);
    expect(status.shownType.startsWith('text check')).toBe(true);
    expect(a.fields[0].shownName).toBe('reconciliationBatchKey');
    // Past the greatest width, a name is cut too, and kept whole beside.
    const longer = entity('Ledger', 'changed', 1);
    longer.fields[0] = { name: 'reconciliationBatchIdentifierForTheLedger', type: 'uuid' };
    const [c] = diagramLayout(modelPlan([longer])).nodes;
    expect(c.w).toBe(DIAGRAM.maxNodeW);
    expect(c.fields[0].shownName.endsWith('…')).toBe(true);
    expect(c.fields[0].name).toBe('reconciliationBatchIdentifierForTheLedger');
    expect(a.title).toBe('Ledger');
    expect(a.tag).toEqual({ x: a.w - DIAGRAM.tagR - a.tag!.w, w: a.tag!.w });
    expect(a.fieldCount).toBe(2);
  });
  it('a box shows at most its share of fields: the changed and the keys kept, in the entity’s order', () => {
    const e = entity('Wide', 'changed', 12);
    e.fields[11] = { name: 'late', type: 'text', change: 'new' };
    e.fields[10] = { name: 'id', type: 'uuid', key: 'pk' };
    const [node] = diagramLayout(modelPlan([e])).nodes;
    expect(node.fields).toHaveLength(DIAGRAM.maxFields);
    expect(node.moreFields).toBe(4);
    expect(node.fields.map((f) => f.name)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'id', 'late']);
  });
  it('entities no changed one reaches come after, in a column of their own', () => {
    const layout = diagramLayout(modelPlan([entity('A', 'new'), entity('B'), entity('Z')], [{ id: 'r', from: 'A', to: 'B', kind: '1-n' }]));
    expectSound(layout);
    expect(Object.fromEntries(layout.nodes.map((n) => [n.name, n.col]))).toEqual({ A: 0, B: 1, Z: 2 });
  });
});

describe('the diagram’s pieces', () => {
  it('fitText cuts at a space when that keeps a word, else short; text that fits stays', () => {
    expect(fitText('uuid', 10)).toBe('uuid');
    expect(fitText("text check (source in ('composer','api'))", 18)).toBe('text check …');
    expect(fitText('reconciliationBatchIdentifier', 10)).toBe('reconcili…');
    expect(fitText('abc', 1)).toBe('…');
    for (const max of [2, 5, 9, 14, 30]) expect(fitText("text check (status in ('pending','sent'))", max).length).toBeLessThanOrEqual(max);
  });
  it('endsMany and cardinalityMark: a crow’s foot on the many end, toes on the border; a bar across the one end', () => {
    expect(endsMany('n-1')).toEqual({ from: true, to: false });
    expect(endsMany('1-n')).toEqual({ from: false, to: true });
    expect(endsMany('1-1')).toEqual({ from: false, to: false });
    expect(endsMany('n-n')).toEqual({ from: true, to: true });
    expect(cardinalityMark({ x: 100, y: 50, dir: 1, many: true })).toBe('M 112 50 L 100 44 M 112 50 L 100 56');
    expect(cardinalityMark({ x: 100, y: 50, dir: -1, many: true })).toBe('M 88 50 L 100 44 M 88 50 L 100 56');
    expect(cardinalityMark({ x: 100, y: 50, dir: -1, many: false })).toBe('M 91 44 L 91 56');
  });
  it('headerPath: rounded top corners, square bottom', () => {
    expect(headerPath(200, 30, 6)).toBe('M 0 30 V 6 Q 0 0 6 0 H 194 Q 200 0 200 6 V 30 Z');
  });
});
