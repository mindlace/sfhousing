// A piece's box outlines simplified before meshing, so a LiDAR staircase is drawn as the straight
// wall it stands for: every ring of the piece's boxes together, each stretch of outline between two
// fixed corners simplified once (Ramer–Douglas–Peucker) and written back into every ring that runs
// along it, so a boundary two boxes share stays shared.
import type { GridBox } from '../../../src/lib/solids/piece';
import { distanceToEdges, insideLot } from './lot';

type Pt = [number, number];
type Bbox = [number, number, number, number];

export interface SimplifyOptions {
  /** How far, in grid steps, a dropped corner may lie from the simplified outline; 0: none. */
  steps: number;
  /** The piece's lot on the grid; a simplified edge stays within `insideSteps` of it. */
  lot: Pt[][][] | null;
  insideSteps: number;
}

export interface SimplifiedPiece {
  /** The boxes, in order; a box none of whose rings changed is the same object. */
  boxes: readonly GridBox[];
  /** Rings that lost at least one of their corners. */
  ringsSimplified: number;
  cornersBefore: number;
  cornersAfter: number;
  /** Stretches whose simplification was refused (a ring crossed or touched, a ring under three
   *  corners or of no area, an edge out of the lot), left as they were. */
  chainsKept: number;
}

/** The cell of the spatial index, in grid steps. */
const CELL = 32;
/**
 * The spacing, in steps, of the points a simplified edge is checked at against its lot. The
 * distance to the lot changes by at most a step a step along the edge, so the limit at the points
 * is `insideSteps` less half the spacing: no point between two of them can be farther out.
 */
const LOT_SPACING = 1 / 32;

const keyOf = (p: Pt): string => `${p[0]},${p[1]}`;
const samePoint = (a: Pt, b: Pt): boolean => a[0] === b[0] && a[1] === b[1];

/** The sign of cross(b − a, c − a); exact on the small whole numbers of the piece's frame. */
const turn = (a: Pt, b: Pt, c: Pt): number =>
  Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));

/** A ring without its closing repeat or consecutive repeats. */
function openRing(ring: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of ring) if (!out.length || !samePoint(out[out.length - 1], p)) out.push(p);
  while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
  return out;
}

/** Twice the signed area the chain adds to its ring's shoelace sum. */
function chainCross(points: readonly Pt[]): number {
  let sum = 0;
  for (let i = 0; i + 1 < points.length; i++)
    sum += points[i][0] * points[i + 1][1] - points[i + 1][0] * points[i][1];
  return sum;
}

/** The squared distance from p to the segment a-b. */
function distance2ToSegment(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  const [ex, ey] = [p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)];
  return ex * ex + ey * ey;
}

/**
 * Ramer–Douglas–Peucker: which corners of the chain stay, its ends always; a corner goes when it
 * is within `steps` of the segment that replaces its stretch. Ties go to the first corner.
 */
function rdpKeep(points: readonly Pt[], steps: number): boolean[] {
  const keep = points.map((_, i) => i === 0 || i === points.length - 1);
  const limit = steps * steps;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let best = -1;
    let bestD = limit;
    for (let k = i + 1; k < j; k++) {
      const d = distance2ToSegment(points[k], points[i], points[j]);
      if (d > bestD) {
        best = k;
        bestD = d;
      }
    }
    if (best < 0) continue;
    keep[best] = true;
    stack.push([i, best], [best, j]);
  }
  return keep;
}

/** Whether c lies on the segment a-b, given the three are on one line. */
const within = (a: Pt, b: Pt, c: Pt): boolean =>
  Math.min(a[0], b[0]) <= c[0] &&
  c[0] <= Math.max(a[0], b[0]) &&
  Math.min(a[1], b[1]) <= c[1] &&
  c[1] <= Math.max(a[1], b[1]);

type Meeting = Pt | 'cross' | 'overlap' | null;

/**
 * Where segments a-b and c-d meet: null when they do not, the point when at one point, 'cross'
 * when they pass through each other, 'overlap' when they run together along a stretch.
 */
function meet(a: Pt, b: Pt, c: Pt, d: Pt): Meeting {
  const d1 = turn(c, d, a);
  const d2 = turn(c, d, b);
  const d3 = turn(a, b, c);
  const d4 = turn(a, b, d);
  if (d1 * d2 < 0 && d3 * d4 < 0) return 'cross';
  if (d1 === 0 && d2 === 0) {
    const axis = a[0] !== b[0] ? 0 : 1;
    const lo = Math.max(Math.min(a[axis], b[axis]), Math.min(c[axis], d[axis]));
    const hi = Math.min(Math.max(a[axis], b[axis]), Math.max(c[axis], d[axis]));
    if (hi > lo) return 'overlap';
    if (hi < lo) return null;
    for (const p of [a, b]) if (p[axis] === lo && within(c, d, p)) return p;
    return null;
  }
  if (d1 === 0 && within(c, d, a)) return a;
  if (d2 === 0 && within(c, d, b)) return b;
  if (d3 === 0 && within(a, b, c)) return c;
  if (d4 === 0 && within(a, b, d)) return d;
  return null;
}

const overlaps = (a: Bbox, b: Bbox): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

const segmentBox = (a: Pt, b: Pt): Bbox => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1])
];

function bboxOf(points: readonly Pt[]): Bbox {
  const box: Bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** Calls `visit` with each cell key a bbox covers. */
function forCells(box: Bbox, visit: (key: string) => void): void {
  for (let cx = Math.floor(box[0] / CELL); cx <= Math.floor(box[2] / CELL); cx++)
    for (let cy = Math.floor(box[1] / CELL); cy <= Math.floor(box[3] / CELL); cy++)
      visit(`${cx},${cy}`);
}

/** A stretch of outline between two fixed corners, one way round, as every ring using it has it. */
interface Chain {
  points: Pt[];
  bbox: Bbox;
  /** The rings that run along it, and whether against its direction. */
  uses: { ring: number; reversed: boolean }[];
}

/**
 * Every corner of every ring that another ring's corner lies on the edge of gets that corner, so
 * two rings running along one boundary have the same corners on it.
 */
function nodeRings(rings: Pt[][]): Pt[][] {
  const cells = new Map<string, Pt[]>();
  const seen = new Set<string>();
  for (const ring of rings)
    for (const p of ring) {
      const key = keyOf(p);
      if (seen.has(key)) continue;
      seen.add(key);
      const cell = `${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`;
      const list = cells.get(cell);
      if (list) list.push(p);
      else cells.set(cell, [p]);
    }
  return rings.map((ring) => {
    const out: Pt[] = [];
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      out.push(a);
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const length2 = dx * dx + dy * dy;
      const on: [number, Pt][] = [];
      forCells(segmentBox(a, b), (cell) => {
        for (const p of cells.get(cell) ?? []) {
          if (turn(a, b, p) !== 0) continue;
          const t = (p[0] - a[0]) * dx + (p[1] - a[1]) * dy;
          if (t > 0 && t < length2) on.push([t, p]);
        }
      });
      on.sort((u, v) => u[0] - v[0]);
      for (const [, p] of on) out.push(p);
    }
    return out;
  });
}

const edgeKey = (a: Pt, b: Pt): string => {
  const [ka, kb] = [keyOf(a), keyOf(b)];
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
};

const sameIds = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The fixed corners of each noded ring: a corner is fixed unless the same rings, each once and two
 * at most, run through it along both its edges. So a corner where a ring parts from another, where
 * another ring only touches, where three rings meet or where a ring meets itself stays.
 */
function fixedCorners(noded: Pt[][]): boolean[][] {
  const users = new Map<string, number[]>();
  const owners = new Map<string, number[]>();
  noded.forEach((ring, r) => {
    for (let i = 0; i < ring.length; i++) {
      const p = keyOf(ring[i]);
      users.set(p, [...(users.get(p) ?? []), r]);
      const e = edgeKey(ring[i], ring[(i + 1) % ring.length]);
      owners.set(e, [...(owners.get(e) ?? []), r]);
    }
  });
  for (const list of [...users.values(), ...owners.values()]) list.sort((a, b) => a - b);
  return noded.map((ring) =>
    ring.map((p, i) => {
      const used = users.get(keyOf(p))!;
      if (used.length >= 3) return true;
      const before = owners.get(edgeKey(ring[(i + ring.length - 1) % ring.length], p))!;
      const after = owners.get(edgeKey(p, ring[(i + 1) % ring.length]))!;
      return !sameIds(before, used) || !sameIds(after, used);
    })
  );
}

/**
 * The ring without the corners noding gave it (not in `own`) that lie on the straight line between
 * their neighbours, between them: the outline is the same, and the ring has no corner it did not
 * have before but where its edge now turns.
 */
function withoutPassedThrough(ring: Pt[], own: ReadonlySet<string>): Pt[] {
  const out = [...ring];
  for (let changed = true; changed && out.length > 3;) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const p = out[i];
      if (own.has(keyOf(p))) continue;
      const a = out[(i + out.length - 1) % out.length];
      const b = out[(i + 1) % out.length];
      const forward = (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1]);
      if (turn(a, p, b) === 0 && forward > 0) {
        out.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  return out;
}

/**
 * The two corners a ring with no fixed corner is cut at: its least corner (x, then y) and the
 * corner farthest from it (ties to the least), the same whichever way round or wherever it starts.
 */
function anchorsOf(ring: Pt[]): number[] {
  const less = (p: Pt, q: Pt): boolean => p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]);
  let first = 0;
  for (let i = 1; i < ring.length; i++) if (less(ring[i], ring[first])) first = i;
  const [fx, fy] = ring[first];
  let far = first;
  let farD = -1;
  ring.forEach((p, i) => {
    const d = (p[0] - fx) ** 2 + (p[1] - fy) ** 2;
    if (d > farD || (d === farD && less(p, ring[far]))) {
      far = i;
      farD = d;
    }
  });
  return [first, far].sort((a, b) => a - b);
}

/**
 * The piece's boxes with their outlines simplified (see the head of this file): rings are noded
 * against each other, cut into chains at their fixed corners (`fixedCorners`; a ring with none at
 * its two anchors), and each chain is simplified once at `steps` (`rdpKeep`), its corners a subset
 * of its own. A chain's simplification is refused, and the chain kept as it was, when a ring using
 * it would fall under three corners, to no area or turn over; when a new edge would cross, overlap
 * or touch an edge of its own box, or cross an edge of another box, that the old chain did not
 * (other than at the chain's own ends); or when a new edge would pass more than `insideSteps`
 * outside the lot. Heights and bases are untouched; a ring none of whose chains changed is the
 * same array. At 0 steps the boxes come back as given.
 */
export function simplifyPiece(boxes: readonly GridBox[], o: SimplifyOptions): SimplifiedPiece {
  const cornersBefore = boxes.reduce(
    (s, b) => s + b.rings.reduce((t, r) => t + openRing(r).length, 0),
    0
  );
  const unchanged: SimplifiedPiece = {
    boxes,
    ringsSimplified: 0,
    cornersBefore,
    cornersAfter: cornersBefore,
    chainsKept: 0
  };
  if (o.steps <= 0 || cornersBefore === 0) return unchanged;

  // the piece's own frame: small whole numbers, so cross products are exact
  let [x0, y0] = [Infinity, Infinity];
  for (const b of boxes)
    for (const ring of b.rings)
      for (const [x, y] of ring) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
      }
  const where: { box: number; ring: number }[] = [];
  const rings: Pt[][] = [];
  boxes.forEach((b, bi) =>
    b.rings.forEach((ring, ri) => {
      where.push({ box: bi, ring: ri });
      rings.push(openRing(ring.map(([x, y]): Pt => [x - x0, y - y0])));
    })
  );
  const noded = nodeRings(rings);
  const fixed = fixedCorners(noded);

  const chains: Chain[] = [];
  const chainIds = new Map<string, number>();
  const ringUses: { chain: number; reversed: boolean }[][] = noded.map(() => []);
  noded.forEach((ring, r) => {
    if (ring.length < 3) return;
    let cuts = ring.flatMap((_, i) => (fixed[r][i] ? [i] : []));
    if (cuts.length === 0) cuts = anchorsOf(ring);
    for (let k = 0; k < cuts.length; k++) {
      const start = cuts[k];
      const end = k + 1 < cuts.length ? cuts[k + 1] : cuts[0] + ring.length;
      const points: Pt[] = [];
      for (let i = start; i <= end; i++) points.push(ring[i % ring.length]);
      const forward = points.map(keyOf).join(';');
      const backward = [...points].reverse().map(keyOf).join(';');
      const reversed = backward < forward;
      const key = reversed ? backward : forward;
      let id = chainIds.get(key);
      if (id === undefined) {
        id = chains.length;
        chainIds.set(key, id);
        const canonical = reversed ? [...points].reverse() : points;
        chains.push({ points: canonical, bbox: bboxOf(canonical), uses: [] });
      }
      chains[id].uses.push({ ring: r, reversed });
      ringUses[r].push({ chain: id, reversed });
    }
  });

  const index = new Map<string, number[]>();
  chains.forEach((c, id) =>
    forCells(c.bbox, (cell) => {
      const list = index.get(cell);
      if (list) list.push(id);
      else index.set(cell, [id]);
    })
  );
  const near = (c: Chain): number[] => {
    const out = new Set<number>();
    forCells(c.bbox, (cell) => {
      for (const id of index.get(cell) ?? []) out.add(id);
    });
    return [...out].sort((a, b) => a - b);
  };

  const ringArea2 = ringUses.map((uses) =>
    uses.reduce((s, u) => s + (u.reversed ? -1 : 1) * chainCross(chains[u.chain].points), 0)
  );
  const ringCorners = ringUses.map((uses) =>
    uses.reduce((s, u) => s + chains[u.chain].points.length - 1, 0)
  );

  const lot = o.lot?.map((polygon) =>
    polygon.map((ring) => ring.map(([x, y]): Pt => [x - x0, y - y0]))
  );
  const lotEdges: [Pt, Pt][] = (lot ?? []).flatMap((polygon) =>
    polygon.flatMap((ring) => ring.map((a, i): [Pt, Pt] => [a, ring[(i + 1) % ring.length]]))
  );
  /** Whether every point of a-b is inside the lot or within `insideSteps` of it. */
  const nearLot = (a: Pt, b: Pt): boolean => {
    if (!lot) return true;
    const crossesEdge = lotEdges.some(([c, d]) => {
      const side = (p: Pt, q: Pt, s: Pt): number =>
        (q[0] - p[0]) * (s[1] - p[1]) - (q[1] - p[1]) * (s[0] - p[0]);
      return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
    });
    if (!crossesEdge && insideLot(a, lot) && insideLot(b, lot)) return true;
    const limit = o.insideSteps - LOT_SPACING / 2;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / LOT_SPACING));
    for (let i = 0; i <= n; i++) {
      const p: Pt = [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n];
      if (!insideLot(p, lot) && distanceToEdges(p, lot) > limit) return false;
    }
    return true;
  };

  /**
   * Whether segment s of a chain may meet segment q as it does. Within one box (`strict`) only at
   * one point that is an end of both and of the chain; between boxes in any way but crossing: a
   * box running along or touching another changes nothing their union does not already have.
   */
  const allowed = (hit: Meeting, s: [Pt, Pt], q: [Pt, Pt], ends: Pt[], strict: boolean): boolean =>
    hit === null ||
    (!strict && hit !== 'cross') ||
    (hit !== 'cross' &&
      hit !== 'overlap' &&
      ends.some((e) => samePoint(e, hit)) &&
      s.some((e) => samePoint(e, hit)) &&
      q.some((e) => samePoint(e, hit)));

  /** Whether some segment of `points` meets q as it may not. */
  const hitsBadly = (points: readonly Pt[], q: [Pt, Pt], ends: Pt[], strict: boolean): boolean => {
    const qBox = segmentBox(q[0], q[1]);
    for (let i = 0; i + 1 < points.length; i++) {
      const s: [Pt, Pt] = [points[i], points[i + 1]];
      if (!overlaps(segmentBox(s[0], s[1]), qBox)) continue;
      if (!allowed(meet(s[0], s[1], q[0], q[1]), s, q, ends, strict)) return true;
    }
    return false;
  };

  const boxesOf = (chain: Chain): Set<number> => new Set(chain.uses.map((u) => where[u.ring].box));

  /** Whether the candidate meets itself or another chain as the old chain did not. */
  const conflicts = (id: number, candidate: Pt[]): boolean => {
    const chain = chains[id];
    const ends = [candidate[0], candidate[candidate.length - 1]];
    for (let i = 0; i + 1 < candidate.length; i++)
      for (let j = i + 1; j + 1 < candidate.length; j++) {
        const s: [Pt, Pt] = [candidate[i], candidate[i + 1]];
        const q: [Pt, Pt] = [candidate[j], candidate[j + 1]];
        const hit = meet(s[0], s[1], q[0], q[1]);
        if (j === i + 1 ? hit === 'cross' || hit === 'overlap' : !allowed(hit, s, q, ends, true))
          return true;
      }
    const own = boxesOf(chain);
    for (const other of near(chain)) {
      if (other === id) continue;
      const strict = [...boxesOf(chains[other])].some((b) => own.has(b));
      const points = chains[other].points;
      for (let k = 0; k + 1 < points.length; k++) {
        const q: [Pt, Pt] = [points[k], points[k + 1]];
        if (hitsBadly(candidate, q, ends, strict) && !hitsBadly(chain.points, q, ends, strict))
          return true;
      }
    }
    return false;
  };

  const changed = new Set<number>();
  let chainsKept = 0;
  chains.forEach((chain, id) => {
    if (chain.points.length <= 2) return;
    const keep = rdpKeep(chain.points, o.steps);
    if (keep.every(Boolean)) return;
    const candidate = chain.points.filter((_, i) => keep[i]);
    const crossChange = chainCross(candidate) - chainCross(chain.points);
    const cornerChange = candidate.length - chain.points.length;
    const after = new Map<number, { area2: number; corners: number }>();
    for (const u of chain.uses) {
      const now = after.get(u.ring) ?? { area2: ringArea2[u.ring], corners: ringCorners[u.ring] };
      now.area2 += u.reversed ? -crossChange : crossChange;
      now.corners += cornerChange;
      after.set(u.ring, now);
    }
    const ringsHold = [...after].every(
      ([r, now]) =>
        now.corners >= 3 && now.area2 !== 0 && Math.sign(now.area2) === Math.sign(ringArea2[r])
    );
    let lotHolds = true;
    if (ringsHold && lot) {
      // an edge is new where it spans a dropped corner: by the kept corners' places in the chain,
      // not by point, since a chain cut at one fixed corner starts and ends on the same point
      const kept = keep.flatMap((k, i) => (k ? [i] : []));
      for (let i = 0; lotHolds && i + 1 < kept.length; i++)
        if (kept[i + 1] - kept[i] > 1) lotHolds = nearLot(candidate[i], candidate[i + 1]);
    }
    if (!ringsHold || !lotHolds || conflicts(id, candidate)) {
      chainsKept++;
      return;
    }
    chain.points = candidate;
    for (const [r, now] of after) {
      ringArea2[r] = now.area2;
      ringCorners[r] = now.corners;
      changed.add(r);
    }
  });
  if (changed.size === 0) return { ...unchanged, chainsKept };

  const out = boxes.map((b) => ({ box: b, rings: [...b.rings] }));
  let ringsSimplified = 0;
  let cornersAfter = cornersBefore;
  for (const r of changed) {
    const noded: Pt[] = [];
    for (const u of ringUses[r]) {
      const points = u.reversed ? [...chains[u.chain].points].reverse() : chains[u.chain].points;
      for (let i = 0; i + 1 < points.length; i++) noded.push(points[i]);
    }
    const own = new Set(rings[r].map(keyOf));
    const ring = withoutPassedThrough(noded, own).map(([x, y]): Pt => [x + x0, y + y0]);
    const { box, ring: ri } = where[r];
    const before = openRing(boxes[box].rings[ri]);
    const kept = new Set(ring.map(keyOf));
    if (before.some((p) => !kept.has(keyOf(p)))) ringsSimplified++;
    cornersAfter += ring.length - before.length;
    out[box].rings[ri] = ring;
  }
  return {
    boxes: out.map(({ box, rings: rs }, bi) =>
      rs.every((ring, ri) => ring === box.rings[ri]) ? box : { ...boxes[bi], rings: rs }
    ),
    ringsSimplified,
    cornersBefore,
    cornersAfter,
    chainsKept
  };
}
