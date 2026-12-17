import type { Ring } from './frame';
import {
  area,
  boundsNear,
  boundsOf,
  difference,
  inflate,
  intersect,
  polygons,
  region,
  union,
  type Bounds
} from './rings';

/** One flat top over a polygon: the building's height over every point of it. */
export interface Column {
  rings: Ring[] /* outer first, holes after */;
  topM: number;
}
/** Disjoint columns in the lot's frame: a vector height field. */
export interface Massing {
  columns: Column[];
}
export interface Box {
  ring: Ring | null /* null = the whole footprint */;
  baseM: number;
  topM: number;
}
export interface Solid {
  ring: Ring;
  bottomM: number;
  topM: number;
  stories: number;
}
export interface DetailLevel {
  id: string;
  stepMergeM: number;
  minRoofPartM2: number;
}

/**
 * Steps under one story merged into the larger neighbour's top; roof parts under 20 m² folded in;
 * then the outline tidy every strategy's solids get (`plainForm` in clean.ts).
 */
export const DETAIL: DetailLevel = {
  id: 'flat-3.1m-20m2-tidy',
  stepMergeM: 3.1,
  minRoofPartM2: 20
};

/** The spec's story: floor area is column area times top over this. */
export const STORY_M = 3.1;
/** Pieces under this are clipper's crumbs, not building. */
const CRUMB_M2 = 0.01;
/** Columns touch when their outlines share at least this much edge. */
const MIN_SHARED_EDGE_M = 0.5;
/** 12.4 − 9.3 is 3.0999999999999996 in floating point: a step of a full story is not under one. */
const HEIGHT_EPSILON_M = 1e-9;
/** Shared edges are found, and merged columns joined, through this inflate. */
const TOUCH_M = 0.05;

interface Claim {
  shape: Ring[];
  topM: number;
}

/** Tallest first, each claim keeping only the ground no taller one holds. */
function heightField(claims: Claim[]): Massing {
  const order = claims
    .map((c, index) => ({ ...c, index }))
    .filter((c) => c.topM > 0 && c.shape.length > 0)
    .sort((a, b) => b.topM - a.topM || a.index - b.index);
  let held: Ring[] = [];
  const columns: Column[] = [];
  for (const claim of order) {
    const own = held.length ? difference(claim.shape, held) : claim.shape;
    for (const rings of polygons(own))
      if (area(rings) >= CRUMB_M2) columns.push({ rings, topM: claim.topM });
    held = union(held, claim.shape);
  }
  return { columns };
}

/**
 * The height over each point of the lot from a building's boxes: each box (the whole footprint
 * when its ring is null) clipped to the lot, the tallest taking its ground first.
 */
export function boxesToMassing(footprint: Ring[], boxes: Box[], lot: Ring[]): Massing {
  const lotRegion = region(lot);
  const whole = intersect(region(footprint), lotRegion);
  return heightField(
    boxes.map((box) => ({
      shape: box.ring === null ? whole : intersect(region([box.ring]), lotRegion),
      topM: box.topM
    }))
  );
}

/** A strategy's solids as a height field, the same way. */
export function solidsToMassing(solids: Solid[]): Massing {
  return heightField(solids.map((s) => ({ shape: region([s.ring]), topM: s.topM })));
}

interface Part {
  rings: Ring[];
  topM: number;
  areaM2: number;
  bounds: Bounds;
  grown: Ring[];
}

const partOf = (rings: Ring[], topM: number): Part => ({
  rings,
  topM,
  areaM2: area(rings),
  bounds: boundsOf(rings),
  grown: inflate(rings, TOUCH_M)
});

/** Length of edge two parts share: the overlap of their 0.05 m inflates over its 0.1 m width. */
function sharedEdgeM(a: Part, b: Part): number {
  if (!boundsNear(a.bounds, b.bounds, 2 * TOUCH_M)) return 0;
  const shared = area(intersect(a.grown, b.grown)) / (2 * TOUCH_M);
  return shared >= MIN_SHARED_EDGE_M ? shared : 0;
}

/**
 * The detail level, applied to every massing before it is rasterized, cut or drawn. One merge at
 * a time until none is left: first the smallest column with a neighbour less than a step away
 * whose area is larger goes into the largest such neighbour, taking its top; then the smallest
 * column under the roof-part area goes into the neighbour sharing the longest edge. A merged
 * column is the union of the two and the seam between them closed by a 0.05 m inflate taken back
 * in, less any ground of another column: columns stay disjoint and no built ground is lost.
 */
export function simplifyToDetail(m: Massing, detail: DetailLevel = DETAIL): Massing {
  const parts = m.columns.map((c) => partOf(c.rings, c.topM));
  const shared: number[][] = parts.map((a) => parts.map((b) => (a === b ? 0 : sharedEdgeM(a, b))));

  const merge = (from: number, into: number): void => {
    const source = parts[from];
    const target = parts[into];
    // Only the seam between the two is closed, and it gives back any ground another column holds.
    // Closing the whole joined outline at every merge moved it, each round trip rounded to the
    // millimetre: over many merges into one column it crept into its neighbours and lost ground.
    let seam = intersect(
      inflate(union(source.grown, target.grown), -TOUCH_M),
      intersect(source.grown, target.grown)
    );
    if (seam.length) {
      const seamBounds = boundsOf(seam);
      const others = parts.filter(
        (part, k) => k !== from && k !== into && boundsNear(part.bounds, seamBounds, 0)
      );
      if (others.length) seam = difference(seam, union(...others.map((part) => part.rings)));
    }
    parts[into] = partOf(union(source.rings, target.rings, seam), target.topM);
    parts.splice(from, 1);
    shared.splice(from, 1);
    for (const row of shared) row.splice(from, 1);
    const at = into > from ? into - 1 : into;
    for (let k = 0; k < parts.length; k++) {
      const length = k === at ? 0 : sharedEdgeM(parts[at], parts[k]);
      shared[at][k] = length;
      shared[k][at] = length;
    }
  };

  // smaller area first; at equal area the lower top, then the later column
  const before = (a: number, b: number): boolean =>
    parts[a].areaM2 < parts[b].areaM2 ||
    (parts[a].areaM2 === parts[b].areaM2 &&
      (parts[a].topM < parts[b].topM || (parts[a].topM === parts[b].topM && a > b)));

  for (;;) {
    let from = -1;
    let into = -1;
    for (let a = 0; a < parts.length; a++) {
      let best = -1;
      for (let b = 0; b < parts.length; b++) {
        if (!shared[a][b] || !before(a, b)) continue;
        if (Math.abs(parts[a].topM - parts[b].topM) >= detail.stepMergeM - HEIGHT_EPSILON_M)
          continue;
        if (best < 0 || before(best, b)) best = b;
      }
      if (best >= 0 && (from < 0 || before(a, from))) {
        from = a;
        into = best;
      }
    }
    if (from < 0) {
      for (let a = 0; a < parts.length; a++) {
        if (parts[a].areaM2 >= detail.minRoofPartM2) continue;
        let best = -1;
        for (let b = 0; b < parts.length; b++) {
          if (!shared[a][b]) continue;
          if (
            best < 0 ||
            shared[a][b] > shared[a][best] ||
            (shared[a][b] === shared[a][best] && before(best, b))
          )
            best = b;
        }
        if (best >= 0 && (from < 0 || before(a, from))) {
          from = a;
          into = best;
        }
      }
    }
    if (from < 0) break;
    merge(from, into);
  }

  const columns: Column[] = [];
  for (const part of parts)
    for (const rings of polygons(part.rings))
      if (area(rings) >= CRUMB_M2) columns.push({ rings, topM: part.topM });
  columns.sort((a, b) => b.topM - a.topM || area(b.rings) - area(a.rings));
  return { columns };
}

/** The spec's floor area: each column's area times its top over 3.1 m. */
export function floorAreaM2(m: Massing): number {
  return m.columns.reduce((s, c) => s + (area(c.rings) * c.topM) / STORY_M, 0);
}
