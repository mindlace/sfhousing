import type { Pt, Ring } from '../geom/frame';
import {
  area,
  difference,
  inflateOpen,
  intersect,
  pointInRing,
  polygons,
  sweepBoundary,
  union
} from '../geom/rings';
import { sidePoints } from '../sides/coords';
import type { LabelledLot, Side, SideLabel } from '../sides/types';

/**
 * The geometric steps a layout is made of, on a lot's labelled sides. Every one returns a region
 * (a list of rings, `geom/rings`) or a ring, in the lot's frame, and none looks at the lot's
 * street data again: the sides carry it.
 */

/** Distances along the side of each vertex of its path, from the first point. */
function vertexAlongs(side: Side): number[] {
  const alongs = [0];
  for (let k = 0; k + 1 < side.path.length; k++) {
    const length = Math.hypot(
      side.path[k + 1][0] - side.path[k][0],
      side.path[k + 1][1] - side.path[k][1]
    );
    if (length > 0) alongs.push(alongs[alongs.length - 1] + length);
  }
  return alongs;
}

/**
 * The lot ground between `inM` and `inM + depthM` in from the side, between `fromM` and `toM`
 * along it; the inner edge parallel to the side (it follows a curve), the ends square to it,
 * clipped to the lot. The side's path trimmed to the range, offset in by `inM + depthM / 2` as an
 * open path, grown by `depthM / 2`. A range past an end of the side continues the end segment.
 */
export function band(
  lot: LabelledLot,
  side: Side,
  opts: { fromM: number; toM: number; inM: number; depthM: number }
): Ring[] {
  const { fromM, toM, inM, depthM } = opts;
  if (!(toM > fromM) || !(depthM > 0)) return [];
  const alongs = [fromM, ...vertexAlongs(side).filter((a) => a > fromM && a < toM), toM];
  const centreIn = inM + depthM / 2;
  const centreline = sidePoints(
    side,
    alongs.map((alongM) => ({ alongM, inM: centreIn }))
  );
  return intersect(inflateOpen(centreline, depthM / 2), lot.lot.rings);
}

/** The lot's rings as a region of its own, so a caller may change what it gets back. */
const copyOf = (rings: readonly Ring[]): Ring[] =>
  rings.map((ring) => ring.map((p): Pt => [p[0], p[1]]));

/**
 * The lot less a strip of the given depth along each named side (keyed by side index). A strip
 * runs past an end of its side only where the side at that end is set back too, and then by the
 * smaller of the two depths, so the two strips meet at the corner; where the neighbour is not
 * set back the strip stops at the end and takes nothing from it.
 */
export function setBack(lot: LabelledLot, depths: ReadonlyMap<number, number>): Ring[] {
  const strips: Ring[][] = [];
  const count = lot.sides.length;
  const depthOf = (index: number): number => Math.max(0, depths.get(index) ?? 0);
  for (const side of lot.sides) {
    const depthM = depthOf(side.index);
    if (depthM <= 0) continue;
    const before = depthOf(lot.sides[(side.index + count - 1) % count].index);
    const after = depthOf(lot.sides[(side.index + 1) % count].index);
    const startM = before > 0 ? Math.min(before, depthM) : 0;
    const endM = after > 0 ? Math.min(after, depthM) : 0;
    strips.push(band(lot, side, { fromM: -startM, toM: side.lengthM + endM, inM: 0, depthM }));
  }
  return strips.length === 0 ? copyOf(lot.lot.rings) : difference(lot.lot.rings, union(...strips));
}

/** The lot less a strip as deep as `backFrom` names along each side of that label (`setBack`). */
export function setBackFrom(
  lot: LabelledLot,
  backFrom: Partial<Record<SideLabel, number>>
): Ring[] {
  const depths = new Map<number, number>();
  for (const side of lot.sides) depths.set(side.index, backFrom[side.label] ?? 0);
  return setBack(lot, depths);
}

/** A rectangle's own slack, so one that fits exactly is not refused for touching the edge. */
const FIT_SLACK_M = 0.001;
/** A fit is accepted when no more than this of the rectangle lies outside the region. */
const FIT_TOLERANCE_M2 = 0.01;

const distanceToSegment = (p: Pt, a: Pt, b: Pt): { distance: number; foot: Pt } => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  const foot: Pt = [a[0] + t * dx, a[1] + t * dy];
  return { distance: Math.hypot(p[0] - foot[0], p[1] - foot[1]), foot };
};

/**
 * A `widthM` by `depthM` rectangle with one edge parallel to `side` (its overall direction, the
 * side's normal), centred as near `centre` as fits inside `region`; null when it does not fit.
 * The centres that fit are the region less the boundary swept by the rectangle (a Minkowski sum
 * of the boundary rings with the rectangle about its own centre); the answer is the one of them
 * nearest `centre`.
 */
export function innerRect(
  region: readonly Ring[],
  side: Side,
  size: { widthM: number; depthM: number },
  centre: Pt
): Ring | null {
  const { widthM, depthM } = size;
  if (!(widthM > 0) || !(depthM > 0) || region.length === 0) return null;
  // local frame: v inward from the side, t along it, right-handed so rings keep their winding
  const v: Pt = [-side.normal[0], -side.normal[1]];
  const t: Pt = [v[1], -v[0]];
  const toLocal = (p: Pt): Pt => [p[0] * t[0] + p[1] * t[1], p[0] * v[0] + p[1] * v[1]];
  const toFrame = (p: Pt): Pt => [p[0] * t[0] + p[1] * v[0], p[0] * t[1] + p[1] * v[1]];
  const local = region.map((ring) => ring.map(toLocal));
  const halfW = Math.max(0, widthM / 2 - FIT_SLACK_M);
  const halfD = Math.max(0, depthM / 2 - FIT_SLACK_M);
  const pattern: Ring = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD]
  ];
  const swept = sweepBoundary(local, pattern);
  const reachable = difference(local, union(swept));
  if (reachable.length === 0) return null;
  const aim = toLocal(centre);
  let best: Pt | null = null;
  let bestDistance = Infinity;
  const inside = polygons(reachable).some(
    ([outer, ...holes]) => pointInRing(aim, outer) && !holes.some((hole) => pointInRing(aim, hole))
  );
  if (inside) {
    best = aim;
  } else {
    for (const ring of reachable) {
      for (let k = 0; k < ring.length; k++) {
        const { distance, foot } = distanceToSegment(aim, ring[k], ring[(k + 1) % ring.length]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = foot;
        }
      }
    }
  }
  if (!best) return null;
  const [cx, cy] = best;
  const corners: Ring = [
    [cx - widthM / 2, cy - depthM / 2],
    [cx + widthM / 2, cy - depthM / 2],
    [cx + widthM / 2, cy + depthM / 2],
    [cx - widthM / 2, cy + depthM / 2]
  ];
  const ring = corners.map(toFrame);
  const outside = difference([ring], [...region]);
  const outsideM2 = area(outside);
  return outsideM2 <= FIT_TOLERANCE_M2 ? ring : null;
}

/** The lot less the parts' ground. */
export function remainder(lot: LabelledLot, parts: readonly (readonly Ring[])[]): Ring[] {
  if (parts.length === 0) return copyOf(lot.lot.rings);
  return difference(lot.lot.rings, union(...parts.map((part) => [...part])));
}

/**
 * `count` like copies of a band, each `lengthM` long, `gapM` apart along the side, as one group
 * centred on the side's middle.
 */
export function repeatAlong(
  side: Side,
  count: number,
  lengthM: number,
  gapM: number
): { fromM: number; toM: number }[] {
  if (count <= 0) return [];
  const totalM = count * lengthM + (count - 1) * gapM;
  const startM = side.lengthM / 2 - totalM / 2;
  return Array.from({ length: count }, (_, k) => {
    const fromM = startM + k * (lengthM + gapM);
    return { fromM, toM: fromM + lengthM };
  });
}
