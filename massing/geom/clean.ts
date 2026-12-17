import type { Ring } from './frame';
import { simplifyToDetail, solidsToMassing, STORY_M, type Massing, type Solid } from './massing';
import {
  area,
  boundsNear,
  boundsOf,
  difference,
  inflate,
  intersect,
  polygons,
  region,
  ringArea,
  simplify,
  union
} from './rings';

export interface SolidProblems {
  outsideLot: number;
  overlapping: number;
  unsupported: number;
}

/** Heights closer than this are the same height. */
const HEIGHT_TOLERANCE_M = 0.05;
const SIMPLIFY_M = 0.25;
/** Opened by this (in, then out): anything narrower than twice it goes. */
const OPEN_M = 0.75;
const MIN_PIECE_M2 = 4;
const CRUMB_M2 = 0.01;
/** Within 15° of square. */
const RIGHT_ANGLE_COS = Math.cos((75 * Math.PI) / 180);

const rangeOverlapM = (a: Solid, b: Solid): number =>
  Math.min(a.topM, b.topM) - Math.max(a.bottomM, b.bottomM);

/**
 * Counts the solids that leave the lot, the pairs that overlap (height ranges sharing more than
 * 0.05 m and rings sharing more than the tolerance) and the raised solids not standing wholly on
 * solids whose tops are within 0.05 m of their bottoms. Areas in m², tolerance 0.5 by default.
 */
export function checkSolids(solids: Solid[], lot: Ring[], toleranceM2 = 0.5): SolidProblems {
  const lotRegion = region(lot);
  const shapes = solids.map((s) => region([s.ring]));
  const bounds = shapes.map((shape) => boundsOf(shape));
  const problems: SolidProblems = { outsideLot: 0, overlapping: 0, unsupported: 0 };
  solids.forEach((s, i) => {
    if (area(difference(shapes[i], lotRegion)) > toleranceM2) problems.outsideLot++;
    for (let j = i + 1; j < solids.length; j++) {
      if (rangeOverlapM(s, solids[j]) <= HEIGHT_TOLERANCE_M) continue;
      if (!boundsNear(bounds[i], bounds[j], 0)) continue;
      if (area(intersect(shapes[i], shapes[j])) > toleranceM2) problems.overlapping++;
    }
    if (s.bottomM > 0) {
      const below = shapes.filter(
        (_, k) => k !== i && Math.abs(solids[k].topM - s.bottomM) <= HEIGHT_TOLERANCE_M
      );
      if (area(difference(shapes[i], union(...below))) > toleranceM2) problems.unsupported++;
    }
  });
  return problems;
}

/** Repeated and collinear points removed: the ring's real corners. */
function cornersOf(ring: Ring): Ring {
  const distinct = ring.filter((p, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length];
    return Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-9;
  });
  // one pass: dropping a point on a straight line turns no neighbour into one
  return distinct.filter((p, i) => {
    const prev = distinct[(i + distinct.length - 1) % distinct.length];
    const next = distinct[(i + 1) % distinct.length];
    const ax = p[0] - prev[0];
    const ay = p[1] - prev[1];
    const bx = next[0] - p[0];
    const by = next[1] - p[1];
    const straight =
      Math.abs(ax * by - ay * bx) <= 1e-9 * Math.hypot(ax, ay) * Math.hypot(bx, by) &&
      ax * bx + ay * by > 0;
    return !straight;
  });
}

/**
 * Stair runs a working grid leaves at any slope: four or more consecutive edges, each turning from
 * the last at a right angle (within 15°), the turns alternating left and right, where every edge
 * of one of the two directions is under `shortM` and the other direction may be any length. One
 * run per unbroken staircase, wherever the ring starts.
 */
export function staircaseRuns(ring: Ring, shortM = 1.2): number {
  const pts = cornersOf(ring);
  const count = pts.length;
  if (count < 4) return 0;
  const at = (i: number): number => ((i % count) + count) % count;
  const vector = (i: number): [number, number] => {
    const a = pts[at(i)];
    const b = pts[at(i + 1)];
    return [b[0] - a[0], b[1] - a[1]];
  };
  const lengths = pts.map((_, i) => Math.hypot(...vector(i)));
  // joint i lies between edge i − 1 and edge i: +1 left, −1 right, 0 when not a right angle
  const turn = pts.map((_, i) => {
    const [ax, ay] = vector(i - 1);
    const [bx, by] = vector(i);
    const square = Math.abs(ax * bx + ay * by) <= RIGHT_ANGLE_COS * lengths[at(i - 1)] * lengths[i];
    return square ? Math.sign(ax * by - ay * bx) : 0;
  });
  const alternates = (i: number): boolean =>
    turn[at(i)] !== 0 && turn[at(i - 1)] !== 0 && turn[at(i)] === -turn[at(i - 1)];

  // chains: maximal runs of edges joined by alternating right-angle turns (neighbours share an edge)
  const chains: number[][] = [];
  const unlinked = turn.findIndex((t) => t === 0);
  const broken = pts.findIndex((_, i) => !alternates(i));
  if (broken < 0) chains.push(pts.map((_, i) => i));
  else {
    // start where no chain reaches back: after an unlinked joint, or at the edge before a broken one
    const first = unlinked >= 0 ? unlinked : broken - 1;
    const steps = unlinked >= 0 ? count : count + 1;
    let chain = [at(first)];
    for (let step = 1; step < steps; step++) {
      const edge = at(first + step);
      if (turn[edge] === 0) {
        chains.push(chain);
        chain = [edge];
      } else if (chain.length === 1 || alternates(edge)) chain.push(edge);
      else {
        chains.push(chain);
        chain = [chain[chain.length - 1], edge];
      }
    }
    chains.push(chain);
  }

  let runs = 0;
  for (const chain of chains) {
    // windows of four or more edges in which every edge of one parity is short
    const covered = new Array<boolean>(chain.length).fill(false);
    for (const parity of [0, 1]) {
      let low = 0;
      for (let k = 0; k <= chain.length; k++) {
        const breaks = k === chain.length || (k % 2 === parity && lengths[chain[k]] >= shortM);
        if (!breaks) continue;
        if (k - low >= 4) for (let m = low; m < k; m++) covered[m] = true;
        low = k + 1;
      }
    }
    for (let k = 0; k < chain.length; k++) if (covered[k] && (k === 0 || !covered[k - 1])) runs++;
  }
  return runs;
}

const halfPlanes = (rings: Ring[], axis: 0 | 1, at: number): Ring[][] => {
  const b = boundsOf(rings);
  const pad = 1;
  const [x0, y0, x1, y1] = [b.minX - pad, b.minY - pad, b.maxX + pad, b.maxY + pad];
  const box = (ax: number, ay: number, bx: number, by: number): Ring => [
    [ax, ay],
    [bx, ay],
    [bx, by],
    [ax, by]
  ];
  return axis === 0
    ? [[box(x0, y0, at, y1)], [box(at, y0, x1, y1)]]
    : [[box(x0, y0, x1, at)], [box(x0, at, x1, y1)]];
};

/** Cut through the first hole along x or y, at its middle, whichever leaves the larger smallest piece. */
function splitPolygon(whole: Ring[], depth: number): Ring[] {
  // a hole under a crumb cannot be cut around at clipper's millimetre: it is filled
  const polygon = [
    whole[0],
    ...whole.slice(1).filter((hole) => Math.abs(ringArea(hole)) >= CRUMB_M2)
  ];
  if (polygon.length === 1) return area(polygon) >= CRUMB_M2 ? [polygon[0]] : [];
  if (depth > 256) throw new Error('splitHoles: a polygon did not come apart');
  const hole = boundsOf([polygon[1]]);
  const cuts = ([0, 1] as const).map((axis) => {
    const at = axis === 0 ? (hole.minX + hole.maxX) / 2 : (hole.minY + hole.maxY) / 2;
    const pieces = halfPlanes(polygon, axis, at).flatMap((half) =>
      polygons(intersect(polygon, half))
    );
    return { pieces, smallest: Math.min(...pieces.map((p) => area(p))) };
  });
  const best = cuts[1].smallest > cuts[0].smallest ? cuts[1] : cuts[0];
  return best.pieces.flatMap((piece) => splitPolygon(piece, depth + 1));
}

/** The rings' region as hole-free outers, cut at right angles to the frame through each hole. */
export function splitHoles(rings: Ring[]): Ring[] {
  return polygons(region(rings)).flatMap((polygon) => splitPolygon(polygon, 0));
}

const open = (shape: Ring[]): Ring[] => inflate(inflate(shape, -OPEN_M), OPEN_M);
const keepLarge = (shape: Ring[]): Ring[] =>
  polygons(shape)
    .filter((p) => area(p) >= MIN_PIECE_M2)
    .flat();

interface Kept {
  bottomM: number;
  topM: number;
  stories: number;
  shape: Ring[];
}

/** What solids topping out at `bottomM` cover; null on the ground. */
const supportOf = (kept: readonly Kept[], bottomM: number): Ring[] | null =>
  bottomM > 0
    ? union(
        ...kept.filter((k) => Math.abs(k.topM - bottomM) <= HEIGHT_TOLERANCE_M).map((k) => k.shape)
      )
    : null;

const sharesHeight = (a: Kept, b: Kept): boolean =>
  Math.min(a.topM, b.topM) - Math.max(a.bottomM, b.bottomM) > HEIGHT_TOLERANCE_M;

/** Edges two regions share are found through an inflate of this. */
const SHARED_EDGE_M = 0.05;

/**
 * Level by level, the building's outline opened whole: ground in it that no solid of the level
 * kept goes to the solid of the level sharing the most edge with it, less what solids sharing
 * its height range hold and within what holds it up. A piece touching no solid is lost.
 */
function giveBackInside(
  kept: Kept[],
  outlines: { bottomM: number; outline: Ring[] }[],
  lotRegion: Ring[]
): void {
  for (const bottomM of [...new Set(outlines.map((o) => o.bottomM))]) {
    const here = kept.filter((k) => k.bottomM === bottomM);
    if (!here.length) continue;
    const support = supportOf(kept, bottomM);
    // the whole level simplified once, as each group's outline is
    const joined = union(...outlines.filter((o) => o.bottomM === bottomM).map((o) => o.outline));
    const outline = intersect(simplify(intersect(joined, lotRegion), SIMPLIFY_M), lotRegion);
    // miters rebuild a point the erosion cut off past the outline, and simplifying can fill a
    // notch: only ground the level held may come back
    let whole = intersect(intersect(keepLarge(open(outline)), outline), joined);
    if (support) whole = intersect(whole, support);
    const freed = difference(whole, union(...here.map((k) => k.shape)));
    for (const piece of polygons(freed)) {
      // a seam narrower than twice the simplify tolerance is no gap a cell can see; given to a
      // column it could make two others touch, and the detail level merge them
      if (area(piece) < CRUMB_M2 || !inflate(piece, -SIMPLIFY_M).length) continue;
      const grown = inflate(piece, SHARED_EDGE_M);
      let best: Kept | null = null;
      let bestShared = 0;
      for (const k of here) {
        const shared = area(intersect(grown, k.shape));
        if (shared > bestShared) {
          best = k;
          bestShared = shared;
        }
      }
      if (!best) continue;
      const target = best;
      const others = kept.filter((k) => k !== target && sharesHeight(k, target));
      let add = others.length ? difference(piece, union(...others.map((k) => k.shape))) : piece;
      const holding = supportOf(kept, target.bottomM);
      if (holding) add = intersect(add, holding);
      if (area(add) >= CRUMB_M2) target.shape = union(target.shape, add);
    }
  }
}

/**
 * The shared tidy: union by equal bottom, top and stories; clip to the lot; simplify at 0.25 m;
 * open by 0.75 m; drop pieces under 4 m². Then, lowest first, each group gives up what solids
 * already kept hold in its height range and keeps only what stands on solids topping out at its
 * bottom, is opened again and clipped again to those same limits (a miter can rebuild a blunted
 * point beyond them), and is split into hole-free rings. Opening each group alone would leave a
 * gap where a thin tongue of one met another, so the building is opened whole as well, level by
 * level (solids sharing a bottom): ground that opening keeps but no group kept goes to the solid
 * of that level sharing the most edge with it, within the same limits. Only ground on the
 * building's outside is lost. So the result stays inside the lot, overlaps nothing and stands on
 * what is below, up to clipper's millimetre.
 */
export function cleanSolids(solids: Solid[], lot: Ring[]): Solid[] {
  const lotRegion = region(lot);
  const groups = new Map<
    string,
    { bottomM: number; topM: number; stories: number; rings: Ring[] }
  >();
  for (const s of solids) {
    const key = `${s.bottomM}|${s.topM}|${s.stories}`;
    const group = groups.get(key) ?? {
      bottomM: s.bottomM,
      topM: s.topM,
      stories: s.stories,
      rings: []
    };
    group.rings.push(s.ring);
    groups.set(key, group);
  }
  const order = [...groups.values()].sort(
    (a, b) => a.bottomM - b.bottomM || b.topM - a.topM || a.stories - b.stories
  );
  const kept: Kept[] = [];
  const outlines: { bottomM: number; outline: Ring[] }[] = [];
  for (const group of order) {
    const joined = union(...group.rings.map((r) => region([r])));
    // the simplified outline bounds the solid: opening may only take away from it
    const outline = intersect(simplify(intersect(joined, lotRegion), SIMPLIFY_M), lotRegion);
    outlines.push({ bottomM: group.bottomM, outline: joined });
    let shape = keepLarge(open(outline));
    const level = { bottomM: group.bottomM, topM: group.topM };
    const taken = kept.filter(
      (k) => Math.min(k.topM, level.topM) - Math.max(k.bottomM, level.bottomM) > HEIGHT_TOLERANCE_M
    );
    const takenShape = union(...taken.map((k) => k.shape));
    const support = supportOf(kept, group.bottomM);
    // its own outline in the lot, minus what is taken, within the support
    const limit = (rings: Ring[]): Ring[] => {
      let limited = intersect(rings, outline);
      if (takenShape.length) limited = difference(limited, takenShape);
      return support ? intersect(limited, support) : limited;
    };
    // miters rebuild a point the erosion cut off past the old outline: clip once more after it
    shape = keepLarge(limit(open(limit(shape))));
    if (shape.length) kept.push({ ...group, shape });
  }
  giveBackInside(kept, outlines, lotRegion);
  const out: Solid[] = [];
  for (const k of kept)
    for (const ring of splitHoles(k.shape))
      out.push({ ring, bottomM: k.bottomM, topM: k.topM, stories: k.stories });
  return out;
}

/** Every solid's corners, the load the map draws. */
export function corners(solids: Solid[]): number {
  return solids.reduce((s, solid) => s + solid.ring.length, 0);
}

/** A height field as solids standing on the ground, one per hole-free piece of each column. */
export function columnsToSolids(m: Massing): Solid[] {
  return m.columns.flatMap((column) =>
    splitHoles(column.rings).map((ring) => ({
      ring,
      bottomM: 0,
      topM: column.topM,
      stories: Math.max(1, Math.round(column.topM / STORY_M))
    }))
  );
}

/**
 * The plain form real and simulated buildings share (`DETAIL`): steps and roof parts merged, then
 * the tidy every strategy's solids get, then merged again, as a run reads a strategy's solids.
 */
export function plainForm(m: Massing, lot: Ring[]): Massing {
  return simplifyToDetail(solidsToMassing(cleanSolids(columnsToSolids(simplifyToDetail(m)), lot)));
}
