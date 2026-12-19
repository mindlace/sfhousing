import {
  booleanOpD,
  booleanOpDWithPolyTree,
  ClipType,
  differenceD,
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  PolyTreeD,
  type PathD,
  type PathsD,
  type PolyPathD
} from 'clipper2-ts';
import { signedArea } from '../generator/poly';

/**
 * Clipper wrappers on rings. A region is a list of rings as clipper returns them: outers CCW,
 * holes CW, nothing crossing. `region` makes one from any rings (even-odd, so winding and repeated
 * points do not matter); the operations between regions use non-zero. Relative imports only: the
 * pipeline runs this under tsx.
 */

export type Pt = [number, number];
export type Ring = Pt[];

/** Millimetres: fine enough that repeated operations do not drift past the 0.05 m tolerances. */
export const PRECISION = 3;

export const toPath = (ring: Ring): PathD => ring.map(([x, y]) => ({ x, y }));
/**
 * Rings under a square centimetre are clipper's leavings, and some (a hole of collinear points)
 * make its next union run without end: they are dropped, going in and coming out.
 */
const DUST_M2 = 1e-4;
export const toPaths = (rings: Ring[]): PathsD =>
  rings.map(toPath).filter((p) => Math.abs(signedArea(p)) >= DUST_M2);
export const fromPath = (path: PathD): Ring => path.map((p): Pt => [p.x, p.y]);
export const fromPaths = (paths: PathsD): Ring[] =>
  paths.filter((p) => p.length >= 3 && Math.abs(signedArea(p)) >= DUST_M2).map(fromPath);

/** Shoelace area; CCW positive. */
export const ringArea = (ring: Ring): number => signedArea(toPath(ring));

/** The operations the slab mesher uses, at one clipper precision (decimal places). */
export interface RingOps {
  /** Signed sum: outers add, holes take away. */
  area(rings: Ring[]): number;
  region(rings: Ring[]): Ring[];
  union(...regions: Ring[][]): Ring[];
  difference(subject: Ring[], clip: Ring[]): Ring[];
  /** Outward by `delta` (inward when negative), square corners kept (miter, limit 2). */
  inflate(rings: Ring[], delta: number): Ring[];
  /** A region as polygons, each [outer, ...holes], as `polygonsOfTree` places them. */
  polygons(rings: Ring[]): Ring[][];
}

/**
 * The operations at `precision`. `DUST_M2` and `SLIVER_M2` stay as they are: areas in the caller's
 * units squared. Unions go through `booleanOpD`, not `unionD`: `unionD` takes a precision of 0 for
 * none and runs at 2 (`precision || 2`), which put a grid's union corners off the grid.
 */
export function ringOps(precision: number): RingOps {
  return {
    area: (rings) => rings.reduce((s, r) => s + ringArea(r), 0),
    region: (rings) =>
      fromPaths(booleanOpD(ClipType.Union, toPaths(rings), [], FillRule.EvenOdd, precision)),
    union: (...regions) =>
      fromPaths(
        booleanOpD(ClipType.Union, toPaths(regions.flat()), [], FillRule.NonZero, precision)
      ),
    difference: (subject, clip) =>
      fromPaths(differenceD(toPaths(subject), toPaths(clip), FillRule.NonZero, precision)),
    inflate: (rings, delta) =>
      fromPaths(
        inflatePathsD(toPaths(rings), delta, JoinType.Miter, EndType.Polygon, 2, precision)
      ),
    polygons: (rings) => {
      const tree = new PolyTreeD();
      booleanOpDWithPolyTree(
        ClipType.Union,
        toPaths(rings),
        null,
        tree,
        FillRule.NonZero,
        precision
      );
      const nodeOf = (node: PolyPathD): RingTree => {
        const children: RingTree[] = [];
        for (let i = 0; i < node.count; i++) children.push(nodeOf(node.child(i)));
        return { ring: node.poly ? fromPath(node.poly) : [], children };
      };
      const top: RingTree[] = [];
      for (let i = 0; i < tree.count; i++) top.push(nodeOf(tree.child(i)));
      return polygonsOfTree(top);
    }
  };
}

const metreOps = ringOps(PRECISION);

/** Signed sum: outers add, holes take away. */
export const area = metreOps.area;

export const region = metreOps.region;

export const union = metreOps.union;

export const difference = metreOps.difference;

/** Outward by `deltaM` (inward when negative), square corners kept (miter, limit 2). */
export const inflate = metreOps.inflate;

/**
 * A region as polygons, each [outer, ...holes]; an island in a hole is a polygon of its own. A
 * hole that touches its outer at a point can come back from clipper at the top level; it goes to
 * the smallest polygon whose outer holds a point inside it, so no hole is lost.
 */
export const polygons = metreOps.polygons;

/** Under this a top-level hole no polygon holds is rounding, not ground. */
const SLIVER_M2 = 0.01;

/**
 * Clipper's tree of rings: an outer's children are its holes, a hole's its islands. A ring of
 * under three points is dropped: an outer with all it holds, a hole alone.
 */
export interface RingTree {
  ring: Ring;
  children: RingTree[];
}

/**
 * Polygons from the tree, as `polygons` describes. A hole at the top level (negative area) is
 * placed by a point inside it and outside its islands; its islands are kept. Throws when no
 * polygon holds it, unless it is a sliver under 0.01 m² with no island (clipper's millimetres
 * leave three of these, each under 0.002 m², in the whole population build).
 */
export function polygonsOfTree(top: RingTree[]): Ring[][] {
  const out: Ring[][] = [];
  const stray: RingTree[] = [];
  const visitOuter = (node: RingTree): void => {
    if (node.ring.length < 3) return;
    if (ringArea(node.ring) < 0) {
      stray.push(node);
      return;
    }
    const polygon: Ring[] = [node.ring];
    for (const hole of node.children) {
      if (hole.ring.length >= 3) polygon.push(hole.ring);
      for (const island of hole.children) visitOuter(island);
    }
    out.push(polygon);
  };
  for (const node of top) visitOuter(node);
  for (let k = 0; k < stray.length; k++) {
    const hole = stray[k];
    const inside = pointInside(
      hole.ring,
      hole.children.map((island) => island.ring)
    );
    let home: Ring[] | null = null;
    for (const polygon of out)
      if (pointInRing(inside, polygon[0]) && (!home || ringArea(polygon[0]) < ringArea(home[0])))
        home = polygon;
    if (!home) {
      if (-ringArea(hole.ring) < SLIVER_M2 && !hole.children.length) continue;
      throw new Error(`no polygon holds the hole at ${inside[0]}, ${inside[1]}`);
    }
    home.push(hole.ring);
    for (const island of hole.children) visitOuter(island);
  }
  return out;
}

/**
 * A point inside `ring` and outside every one of `islands`: the middle of the widest span on the
 * level halfway between the two middle heights of the ring's corners, even-odd over all of them.
 */
export function pointInside(ring: Ring, islands: Ring[]): Pt {
  const heights = [...new Set(ring.map(([, y]) => y))].sort((a, b) => a - b);
  const middle = heights.length >> 1;
  const level = heights.length > 1 ? (heights[middle - 1] + heights[middle]) / 2 : heights[0];
  const crossings: number[] = [];
  for (const r of [ring, ...islands])
    for (let i = 0; i < r.length; i++) {
      const [ax, ay] = r[i];
      const [bx, by] = r[(i + 1) % r.length];
      if (ay <= level !== by <= level) crossings.push(ax + ((level - ay) * (bx - ax)) / (by - ay));
    }
  crossings.sort((a, b) => a - b);
  let best: Pt = ring[0];
  let widest = -1;
  for (let i = 0; i + 1 < crossings.length; i += 2)
    if (crossings[i + 1] - crossings[i] > widest) {
      widest = crossings[i + 1] - crossings[i];
      best = [(crossings[i] + crossings[i + 1]) / 2, level];
    }
  return best;
}

/** Even-odd ray cast; a point on an edge may fall either way. */
export function pointInRing(p: Pt, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi)
      inside = !inside;
  }
  return inside;
}
