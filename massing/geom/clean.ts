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
  return staircaseRunsOf(ring, shortM).length;
}

/** The stair runs `staircaseRuns` counts, each as the corners along it. */
export function staircaseRunsOf(ring: Ring, shortM = 1.2): Ring[] {
  const pts = cornersOf(ring);
  const count = pts.length;
  if (count < 4) return [];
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

  const runs: Ring[] = [];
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
    for (let k = 0; k < chain.length; k++) {
      if (!covered[k]) continue;
      if (k === 0 || !covered[k - 1]) runs.push([pts[chain[k]]]);
      runs[runs.length - 1].push(pts[at(chain[k] + 1)]);
    }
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

/**
 * A region's connected pieces. Where clipper hands back a hole no outer holds (a crack touching
 * itself at a point), each outer ring is a piece, less the region's holes inside it.
 */
function piecesOf(rings: Ring[]): Ring[][] {
  try {
    return polygons(rings);
  } catch {
    return rings.filter((r) => ringArea(r) > 0).map((r) => intersect(region([r]), rings));
  }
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

/** Edges two regions share are found through an inflate of this. */
const SHARED_EDGE_M = 0.05;
/** A piece touches a region when the inflate finds this much of it (5 cm of edge). */
const TOUCH_M2 = SHARED_EDGE_M * SHARED_EDGE_M;
/** Joins leave edges of a few millimetres: points this near the line are dropped. */
const CRUMB_EDGE_M = 0.005;
/** Walls that meet at a point or across a crack this wide still close a court. */
const SEAL_M = 0.01;
/** Courts and light wells of this much or more stay enclosed. */
const COURT_M2 = 4;

const touches = (grown: Ring[], other: Ring[]): boolean =>
  other.length > 0 && area(intersect(grown, other)) > TOUCH_M2;

/**
 * A level's ground after the tidy: its outline simplified and opened, less only what lies on the
 * building's outside. A piece the opening takes stays when it touches no open ground outside the
 * building, or when it touches a court of 4 m² or more (a thin wall closing it): nothing inside
 * opens and no court opens or fills. Never more than the level held.
 */
function levelGround(held: Ring[], room: Ring[]): Ring[] {
  // sealed by a centimetre, so a court whose wall meets at a point is still a court
  const shapes = polygons(inflate(held, SEAL_M));
  const fill = union(...shapes.map((polygon) => region([polygon[0]])));
  const holes = shapes.flatMap((polygon) => polygon.slice(1).map((hole) => region([hole])));
  const courts = union(...holes.filter((hole) => area(hole) >= COURT_M2));
  // the simplified outline may straighten a ragged edge outward, never into a hole
  const outline = intersect(simplify(held, SIMPLIFY_M), room);
  const enclosed = holes.length ? inflate(union(...holes), SEAL_M) : [];
  const reach = union(held, enclosed.length ? difference(room, enclosed) : room);
  // a miter can rebuild a point the erosion cut off past the outline: clip back to it
  const opened = keepLarge(intersect(intersect(open(outline), outline), reach));
  const stays = piecesOf(difference(held, opened)).filter((piece) => {
    // a crack of clipper's rounding is no ground the opening took
    if (!inflate(piece, -SEAL_M).length) return true;
    const grown = inflate(piece, SHARED_EDGE_M);
    const outside = area(difference(grown, fill)) > TOUCH_M2;
    return !outside || touches(grown, courts);
  });
  return union(opened, ...stays);
}

/**
 * Each corner beside an edge under `CRUMB_EDGE_M` that lies within it of the line through its
 * neighbours dropped, until none is: the crumbs clipper's millimetre leaves where pieces were
 * joined go, and no edge moves farther than the crumb, so no seam opens along it.
 */
function dropCrumbs(rings: Ring[]): Ring[] {
  const near = (a: Ring[number], b: Ring[number]) =>
    Math.hypot(a[0] - b[0], a[1] - b[1]) < CRUMB_EDGE_M;
  const offLine = (p: Ring[number], a: Ring[number], b: Ring[number]) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy);
    if (length === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
    return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length;
  };
  const cleaned = rings.map((ring) => {
    const points = [...ring];
    for (let changed = true; changed && points.length > 3;) {
      changed = false;
      for (let i = 0; i < points.length && points.length > 3; i++) {
        const prev = points[(i + points.length - 1) % points.length];
        const next = points[(i + 1) % points.length];
        const p = points[i];
        if ((near(prev, p) || near(p, next)) && offLine(p, prev, next) < CRUMB_EDGE_M) {
          points.splice(i, 1);
          changed = true;
          i--;
        }
      }
    }
    return points;
  });
  return region(cleaned.filter((ring) => ring.length >= 3));
}

/**
 * The cracks under a centimetre wide between the shapes (closing their union by `SEAL_M`), each
 * given to the shape sharing the most edge with it, within `room`.
 */
function closeCracks(shapes: Kept[], room: Ring[]): void {
  const all = union(...shapes.map((k) => k.shape));
  const closed = intersect(inflate(inflate(all, SEAL_M), -SEAL_M), room);
  for (const crack of piecesOf(difference(closed, all))) {
    const grown = inflate(crack, SHARED_EDGE_M);
    let best: Kept | null = null;
    let bestShared = 0;
    for (const k of shapes) {
      const shared = k.shape.length ? area(intersect(grown, k.shape)) : 0;
      if (shared > bestShared) {
        best = k;
        bestShared = shared;
      }
    }
    if (best) best.shape = union(best.shape, crack);
  }
}

/**
 * The tidy, one level (solids sharing a bottom) at a time, lowest first: each group (equal
 * bottom, top and stories, the tallest first) holds its rings in the lot, less what kept solids
 * hold in its height range and what taller groups of the level hold, on what holds it up. The
 * level's ground is opened whole (`levelGround`). A group keeps each of its pieces in that ground
 * that the opening would keep (4 m² or more after it); a piece too thin or small goes to the
 * touching column of the level whose top is nearest its own, the longest shared edge breaking a
 * tie, or stays when it touches none. So no ground inside the building is lost or raised past
 * its neighbour, and the result stays inside the lot, overlaps nothing and stands on what is
 * below, up to clipper's millimetre.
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
  for (const bottomM of [...new Set(order.map((g) => g.bottomM))]) {
    const support = supportOf(kept, bottomM);
    const level: Kept[] = [];
    for (const group of order.filter((g) => g.bottomM === bottomM)) {
      let held = intersect(union(...group.rings.map((r) => region([r]))), lotRegion);
      const taken = [...kept, ...level].filter(
        (k) =>
          Math.min(k.topM, group.topM) - Math.max(k.bottomM, group.bottomM) > HEIGHT_TOLERANCE_M
      );
      if (taken.length) held = difference(held, union(...taken.map((k) => k.shape)));
      if (support) held = intersect(held, support);
      if (area(held) >= CRUMB_M2) level.push({ ...group, shape: held });
    }
    if (!level.length) continue;
    // where the level may reach: the lot, on its support, clear of lower solids rising through it
    const rising = kept.filter((k) => k.topM - bottomM > HEIGHT_TOLERANCE_M);
    let room = support ? intersect(support, lotRegion) : lotRegion;
    if (rising.length) room = difference(room, union(...rising.map((k) => k.shape)));
    const held = union(...level.map((k) => k.shape));
    const ground = levelGround(held, room);
    // each group's pieces in the level's ground: those with a body stay, the rest are placed
    const placed = level.map((k) => ({ ...k, shape: [] as Ring[] }));
    let loose: { owner: number; piece: Ring[] }[] = [];
    level.forEach((k, owner) => {
      for (const piece of piecesOf(intersect(k.shape, ground))) {
        if (keepLarge(open(piece)).length) placed[owner].shape.push(...piece);
        else if (area(piece) >= CRUMB_M2) loose.push({ owner, piece });
      }
    });
    for (const k of placed) k.shape = region(k.shape);
    // ground the straightened outline added belongs to no group: owner -1, longest edge decides
    for (const piece of piecesOf(difference(ground, held)))
      if (area(piece) >= CRUMB_M2) loose.push({ owner: -1, piece });
    // a loose piece goes to the touching column whose top is nearest its own; a piece touching
    // only loose ones waits for them, and one touching nothing stays with its own group
    while (loose.length) {
      const waiting: typeof loose = [];
      for (const { owner, piece } of loose) {
        const grown = inflate(piece, SHARED_EDGE_M);
        const ownTop = owner >= 0 ? level[owner].topM : null;
        let best = -1;
        let bestRank: [number, number] = [Infinity, 0];
        placed.forEach((k, i) => {
          const shared = k.shape.length ? area(intersect(grown, k.shape)) : 0;
          if (shared <= TOUCH_M2) return;
          const rank: [number, number] = [ownTop === null ? 0 : Math.abs(k.topM - ownTop), shared];
          if (
            rank[0] < bestRank[0] - 1e-9 ||
            (Math.abs(rank[0] - bestRank[0]) <= 1e-9 && rank[1] > bestRank[1])
          ) {
            best = i;
            bestRank = rank;
          }
        });
        if (best >= 0) placed[best].shape = union(placed[best].shape, piece);
        else waiting.push({ owner, piece });
      }
      if (waiting.length === loose.length) {
        for (const { owner, piece } of waiting)
          if (owner >= 0) placed[owner].shape = union(placed[owner].shape, piece);
        break;
      }
      loose = waiting;
    }
    // the crumbs of edge clipper's millimetre leaves where pieces were joined, then the cracks
    // that leaves between shapes given to the shape beside them
    closeCracks(placed, intersect(room, union(held, ground)));
    for (const k of placed) {
      k.shape = dropCrumbs(k.shape);
      if (k.shape.length) kept.push(k);
    }
  }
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
