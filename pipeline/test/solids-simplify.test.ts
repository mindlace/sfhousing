import { describe, expect, it } from 'vitest';
import { pieceSolid, solidEdgeUse, type GridBox } from '../../src/lib/solids/piece';
import { ringArea, ringOps } from '../../src/lib/solids/rings';
import { simplifyPiece } from '../lib/solids/simplify.js';

type Pt = [number, number];

/** A grid origin like a real one: the shapes below sit at (X0 + x, Y0 + y). */
const [X0, Y0] = [42935709, 103738707];
const at = (ring: Pt[]): Pt[] => ring.map(([x, y]): Pt => [X0 + x, Y0 + y]);
const local = (ring: Pt[]): Pt[] => ring.map(([x, y]): Pt => [x - X0, y - Y0]);

/** Clipper calls that meet odd rings get a bound: a hang fails the test instead of spinning. */
const MESH_TEST = { timeout: 10_000 };

/**
 * A 45° staircase of `treads` treads `tread` steps long from (x, y), each tread east then a riser
 * south (y grows): its corners in order, both ends included.
 */
function stair(x: number, y: number, treads: number, tread = 2): Pt[] {
  const out: Pt[] = [[x, y]];
  for (let i = 0; i < treads; i++) {
    out.push([x + (i + 1) * tread, y + i * tread]);
    out.push([x + (i + 1) * tread, y + (i + 1) * tread]);
  }
  return out;
}

const box = (rings: Pt[][], heightM = 10, baseM = 0): GridBox => ({
  rings: rings.map(at),
  baseM,
  heightM
});

const keyOf = ([x, y]: Pt): string => `${x},${y}`;

/** Distance from p to the segment a-b. */
function toSegment([px, py]: Pt, [ax, ay]: Pt, [bx, by]: Pt): number {
  const [dx, dy] = [bx - ax, by - ay];
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

const toRing = (p: Pt, ring: Pt[]): number =>
  Math.min(...ring.map((a, i) => toSegment(p, a, ring[(i + 1) % ring.length])));

const ops = ringOps(0);
const unionArea = (rings: Pt[][]): number => ops.area(ops.union(rings.map((r) => local(r))));

/** The mesh's wall triangles (a level normal), and those facing no compass point. */
function wallTriangles(boxes: readonly GridBox[]): { walls: number; diagonal: number } {
  const m = pieceSolid(boxes);
  const out = { walls: 0, diagonal: 0 };
  for (let t = 0; t < m.indices.length; t += 3) {
    const v = m.indices[t];
    if (m.normals[3 * v + 2] !== 0) continue;
    out.walls++;
    if (m.normals[3 * v] !== 0 && m.normals[3 * v + 1] !== 0) out.diagonal++;
  }
  return out;
}

/** The staircase ring: 40 treads of 2 steps from (0, 0) to (80, 80), closed by (0, 80). */
const STAIR_RING: Pt[] = [...stair(0, 0, 40), [0, 80]];

describe('simplifyPiece', () => {
  it('gives the same boxes back at 0 steps', () => {
    const boxes = [box([STAIR_RING])];
    const out = simplifyPiece(boxes, { steps: 0, lot: null, insideSteps: 1 });
    expect(out.boxes).toBe(boxes);
    expect(out.ringsSimplified).toBe(0);
    expect(out.cornersBefore).toBe(STAIR_RING.length);
    expect(out.cornersAfter).toBe(STAIR_RING.length);
  });

  it(
    'makes a staircase of 40 two-step treads one straight edge, its wall one quad',
    MESH_TEST,
    () => {
      const boxes = [box([STAIR_RING])];
      const out = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
      const ring = local(out.boxes[0].rings[0]);
      expect(ring.map(keyOf).sort()).toEqual(['0,0', '0,80', '80,80']);
      expect(out.ringsSimplified).toBe(1);
      expect(out.cornersBefore).toBe(STAIR_RING.length);
      expect(out.cornersAfter).toBe(3);
      // 82 wall quads before; after, three walls, the straight one a single quad
      expect(wallTriangles(boxes)).toEqual({ walls: 164, diagonal: 0 });
      expect(wallTriangles(out.boxes)).toEqual({ walls: 6, diagonal: 2 });
      expect(solidEdgeUse(pieceSolid(out.boxes)).open).toBe(0);
    }
  );

  it('keeps a real corner exactly', () => {
    // an L: a staircase run, then a 90° turn with legs of 10 and 30 steps
    const ring: Pt[] = [...stair(0, 0, 10), [20, 30], [-10, 30]];
    const out = simplifyPiece([box([ring])], { steps: 2, lot: null, insideSteps: 1 });
    const kept = local(out.boxes[0].rings[0]).map(keyOf);
    expect(kept).toContain('20,30');
    expect(kept).toContain('-10,30');
  });

  it('keeps only original corners, every one within the steps of the new outline', () => {
    // seeded rings of staircases and corners, each a box of its own piece
    let seed = 7;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let trial = 0; trial < 40; trial++) {
      const treads = 3 + next(20);
      const tread = 1 + next(3);
      const ring: Pt[] = [...stair(0, 0, treads, tread)];
      const end = treads * tread;
      ring.push([end, end + 5 + next(20)], [-5 - next(20), end + 5 + next(20)]);
      const out = simplifyPiece([box([ring])], { steps: 2, lot: null, insideSteps: 1 });
      const after = local(out.boxes[0].rings[0]);
      const original = new Set(ring.map(keyOf));
      expect(after.every((p) => original.has(keyOf(p)))).toBe(true);
      expect(after.length).toBeGreaterThanOrEqual(3);
      for (const p of ring) expect(toRing(p, after)).toBeLessThanOrEqual(2);
      expect(Math.sign(ringArea(after))).toBe(Math.sign(ringArea(ring)));
    }
  });

  it('never takes a ring under three corners or to no area', () => {
    // a 2 × 2 square: both corners off the diagonal are within 2 steps of it; one must stay
    const square: Pt[] = [
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2]
    ];
    const out = simplifyPiece([box([square])], { steps: 2, lot: null, insideSteps: 1 });
    const ring = local(out.boxes[0].rings[0]);
    expect(ring).toHaveLength(3);
    expect(Math.abs(ringArea(ring))).toBe(2);
    expect(out.chainsKept).toBe(1);
  });

  it('leaves a chain whose simplification would touch another ring of the piece', () => {
    // the staircase's straight edge would pass through the hole's corner at (41, 41)
    const outer: Pt[] = [...stair(0, 0, 40), [0, 80]];
    const hole: Pt[] = [
      [41, 41],
      [20, 60],
      [10, 60],
      [10, 40]
    ];
    const boxes = [box([outer, hole])];
    const out = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
    expect(local(out.boxes[0].rings[0])).toEqual(outer);
    expect(local(out.boxes[0].rings[1])).toEqual(hole);
    expect(out.chainsKept).toBe(1);
  });

  it('checks every new edge of a ring cut at one fixed corner against the lot', () => {
    // b touches a only at (10, 10), a's one fixed corner, so a is one chain from it back to it;
    // straight, a's top edge would close the notch, 2 steps outside the lot
    const a: Pt[] = [
      [0, 0],
      [20, 0],
      [20, 10],
      [16, 10],
      [16, 8],
      [12, 8],
      [12, 10],
      [9, 10],
      [0, 10]
    ];
    const b: Pt[] = [
      [10, 10],
      [14, 16],
      [6, 16]
    ];
    const boxes = [box([a]), box([b], 20)];
    const lot = [[at(a)], [at(b)]];
    const free = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
    expect(free.boxes[0].rings[0]).toHaveLength(4);
    const held = simplifyPiece(boxes, { steps: 2, lot, insideSteps: 1 });
    expect(local(held.boxes[0].rings[0])).toEqual(a);
    expect(held.chainsKept).toBe(1);
  });

  it('checks the closing edge of a ring cut at its anchors against the lot', () => {
    // no fixed corner: cut at (0, 0) and (20, 10); the notch lies on the chain that closes the ring
    const a: Pt[] = [
      [0, 0],
      [20, 0],
      [20, 10],
      [16, 10],
      [16, 8],
      [12, 8],
      [12, 10],
      [0, 10]
    ];
    const held = simplifyPiece([box([a])], { steps: 2, lot: [[at(a)]], insideSteps: 1 });
    expect(local(held.boxes[0].rings[0])).toEqual(a);
    expect(held.chainsKept).toBe(1);
  });

  it("leaves a chain whose straight edge would cross another box's edge", () => {
    // a notch 2 steps deep in a's south side, a spike of b standing in it
    const a: Pt[] = [
      [0, 0],
      [20, 0],
      [20, 2],
      [24, 2],
      [24, 0],
      [40, 0],
      [40, 20],
      [0, 20]
    ];
    const b: Pt[] = [
      [19, -6],
      [25, -6],
      [22, 1]
    ];
    const out = simplifyPiece([box([a]), box([b], 20)], { steps: 2, lot: null, insideSteps: 1 });
    expect(local(out.boxes[0].rings[0])).toEqual(a);
    expect(out.chainsKept).toBe(1);
    const alone = simplifyPiece([box([a])], { steps: 2, lot: null, insideSteps: 1 });
    expect(alone.boxes[0].rings[0]).toHaveLength(4);
  });

  it("lets a box's notch fall onto its neighbour's straight edge", MESH_TEST, () => {
    // b pokes a step into a between (40, 8) and (40, 12); simplified, it runs along a's edge
    const a: Pt[] = [
      [0, 0],
      [40, 0],
      [40, 20],
      [0, 20]
    ];
    const b: Pt[] = [
      [40, 0],
      [80, 0],
      [80, 20],
      [40, 20],
      [40, 12],
      [39, 12],
      [39, 8],
      [40, 8]
    ];
    const boxes = [box([a], 10), box([b], 20)];
    const out = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
    expect(out.boxes[0]).toBe(boxes[0]);
    const after = local(out.boxes[1].rings[0]).map(keyOf);
    expect(after).not.toContain('39,12');
    expect(after).not.toContain('39,8');
    expect(out.chainsKept).toBe(0);
    expect(solidEdgeUse(pieceSolid(out.boxes)).open).toBe(0);
  });

  it('keeps heights and bases, and boxes with nothing to drop as they were', () => {
    const plain = box(
      [
        [
          [200, 0],
          [230, 0],
          [230, 20],
          [200, 20]
        ]
      ],
      21.5,
      10
    );
    const stairs = box([STAIR_RING], 33, 4);
    const out = simplifyPiece([plain, stairs], { steps: 2, lot: null, insideSteps: 1 });
    expect(out.boxes[0]).toBe(plain);
    expect(out.boxes[1]).toMatchObject({ heightM: 33, baseM: 4 });
  });

  it('simplifies a staircase two boxes share once, so it stays shared', MESH_TEST, () => {
    // side by side at 10 m and 30 m; between them (40, -10) to (40, 0), a staircase to (80, 40)
    // and (80, 50)
    const shared: Pt[] = [[40, -10], ...stair(40, 0, 20), [80, 50]];
    const left: Pt[] = [[0, -10], ...shared, [0, 50]];
    const right: Pt[] = [[40, -10], [120, -10], [120, 50], ...[...shared].reverse().slice(0, -1)];
    const boxes = [box([left], 10), box([right], 30)];
    const out = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
    const [a, b] = out.boxes.map((x) => x.rings[0]);
    // (80, 38), the last tread's end, lies farthest from the first chord and stays
    const straight = ['40,-10', '40,0', '80,38', '80,50'];
    expect(local(a).map(keyOf).sort()).toEqual([...straight, '0,-10', '0,50'].sort());
    expect(local(b).map(keyOf).sort()).toEqual([...straight, '120,-10', '120,50'].sort());
    // no gap and no overlap between them: the two areas sum to their union's
    expect(Math.abs(ringArea(a)) + Math.abs(ringArea(b))).toBeCloseTo(unionArea([a, b]), 6);
    expect(unionArea([a, b])).toBe(unionArea([left, right].map(at)));
    expect(solidEdgeUse(pieceSolid(out.boxes)).open).toBe(0);
  });

  it('simplifies a tower on the edge of its podium as one with it', MESH_TEST, () => {
    // the podium's diagonal is a staircase; the tower stands on it from (20, 20) to (60, 60)
    const diagonal = stair(0, 0, 50);
    const podium: Pt[] = [...diagonal, [0, 100]];
    const towerSteps = stair(20, 20, 20);
    const tower: Pt[] = [...towerSteps, [20, 60]];
    const boxes = [box([podium], 10), box([tower], 60, 10)];
    const out = simplifyPiece(boxes, { steps: 2, lot: null, insideSteps: 1 });
    const [p, t] = out.boxes.map((x) => x.rings[0]);
    expect(local(t).map(keyOf).sort()).toEqual(['20,20', '20,60', '60,60']);
    expect(local(p).map(keyOf)).toEqual(expect.arrayContaining(['20,20', '60,60', '0,100']));
    // the tower stays on the podium: no ledge outside it, no gap inside
    expect(unionArea([p, t])).toBe(Math.abs(ringArea(p)));
    expect(solidEdgeUse(pieceSolid(out.boxes)).open).toBe(0);
  });

  it('leaves a chain whose straight edge would leave the lot by more than insideSteps', () => {
    // the staircase is the lot line: its straight edge fills the notches, up to a step out
    const ring: Pt[] = [...stair(0, 0, 20), [50, 40], [50, -10], [0, -10]];
    const lot = [[at(ring)]];
    const free = simplifyPiece([box([ring])], { steps: 2, lot: null, insideSteps: 0.5 });
    expect(free.boxes[0].rings[0].length).toBeLessThan(ring.length);
    const held = simplifyPiece([box([ring])], { steps: 2, lot, insideSteps: 0.5 });
    expect(local(held.boxes[0].rings[0])).toEqual(ring);
    expect(held.chainsKept).toBe(1);
    // a lot two steps wider all round lets it go
    const wide = [
      [
        at([
          [-2, -12],
          [52, -12],
          [52, 42],
          [-2, 42]
        ])
      ]
    ];
    const roomy = simplifyPiece([box([ring])], { steps: 2, lot: wide, insideSteps: 0.5 });
    expect(roomy.boxes[0].rings[0].length).toBeLessThan(ring.length);
  });
});
