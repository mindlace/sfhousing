import type { Pt, Ring } from '../geom/frame';
import {
  faceProfiles,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections,
  type FaceDirection
} from '../geom/faces';
import { storiesOf } from '../geom/grid';
import { floorAreaM2 } from '../geom/massing';
import {
  area,
  boundsOf,
  difference,
  intersect,
  isSimpleRing,
  pointInRing,
  polygons,
  region,
  ringArea,
  simplifyRing,
  union
} from '../geom/rings';
import { PART_RULES } from '../parts/cut';
import type { RealBuilding } from '../population/types';
import {
  nearestSide,
  ROUND_TRIP_TOLERANCE_M,
  sideCoords,
  sidePoint,
  type SidePoint
} from '../sides/coords';
import { labelSides } from '../sides/label';
import type { LabelledLot, Side, SideLabel, SideRole } from '../sides/types';
import { arrangementOf, type SourcePart } from '../strategies/part-shapes';
import { band, setBackFrom } from './operators';
import { distanceToPath, refOfSide, sideKey, sideOfRef } from './sides-ref';
import type {
  BandKind,
  BandPart,
  BasePart,
  FaceFlair,
  Layout,
  LayoutPart,
  OpenGround,
  OutlinePolygon,
  PartStep,
  PlatePart,
  RepeatCopy,
  SideRef
} from './types';

/**
 * A real building read as a layout: its parts placed in the coordinates of its own lot's labelled
 * sides, so the `layout` strategy can rebuild it on another lot. The cut is `arrangementOf`'s; this
 * reads each part against a side, and its face flair against the side each frame direction is.
 */

const lots = new WeakMap<RealBuilding, LabelledLot>();
const layouts = new WeakMap<RealBuilding, Layout>();

const SIDE_LABELS: readonly SideLabel[] = ['street', 'side', 'rear'];
/** Face direction to the role of the side it reads. */
const ROLE_OF_DIRECTION: Record<FaceDirection, SideRole> = {
  front: 'front',
  rear: 'back',
  left: 'left',
  right: 'right'
};

/** The building's own lot's sides, as layoutOf read them. */
export function sidesOfSource(b: RealBuilding): LabelledLot {
  let known = lots.get(b);
  if (!known) {
    known = labelSides(b.lot);
    lots.set(b, known);
  }
  return known;
}

const refOf = (lot: LabelledLot, side: Side): SideRef => refOfSide(lot.sides, side);
const longest = (sides: readonly Side[]): Side =>
  sides.reduce((best, s) => (s.lengthM > best.lengthM ? s : best));

/** The area centroid of a part's shape; the middle of its box for open ground. */
function centroidOf(part: SourcePart): Pt {
  let weight = 0;
  let x = 0;
  let y = 0;
  for (const ring of part.shape) {
    const a = ringArea(ring);
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const cross = p[0] * q[1] - q[0] * p[1];
      cx += (p[0] + q[0]) * cross;
      cy += (p[1] + q[1]) * cross;
    }
    if (Math.abs(a) < 1e-9) continue;
    weight += a;
    x += cx / 6;
    y += cy / 6;
  }
  if (Math.abs(weight) < 1e-9) {
    return [(part.box.x0 + part.box.x1) / 2, (part.box.y0 + part.box.y1) / 2];
  }
  return [x / weight, y / weight];
}

/** A vertex lies on a side when its along is within the side's length plus this at each end. */
export const SIDE_END_TOLERANCE_M = 1;
/** A piece of a part under this area (m2) is dropped and its vertices counted unplaced. */
const MIN_PIECE_M2 = 1;
/** An outline is simplified to this (m), as far as its area allows. */
export const OUTLINE_SIMPLIFY_M = 0.25;
/** The tolerances a ring is simplified at, the first that keeps its area (m). */
const SIMPLIFY_STEPS_M = [OUTLINE_SIMPLIFY_M, OUTLINE_SIMPLIFY_M / 2, OUTLINE_SIMPLIFY_M / 4];
/** An outline and each of its rings keep their ground within this share. */
export const OUTLINE_AREA_SHARE = 0.02;
/** Polygons of a piece's ground under this (m2) are clipper's crumbs, not blocks. */
const OUTLINE_CRUMB_M2 = 0.1;
/** A bar further than this share of the lot's depth from its role's side is read on the side of
 * its label it stands nearer to. */
const FAR_SHARE = 0.5;
/** A clipped vertex this far past the tolerance still counts (a chord is not the arc) (m). */
const END_SLOP_M = 0.5;
/** A bar this share of its side long is read on it however deep. */
const FILLS_SIDE_SHARE = 0.6;
/** A bar moves to another side only when that side reads it this many times longer than deep. */
const LONGER_BY = 1.25;
/** A band whose box is within this share of its outline's area has no outline. */
const OUTLINE_BOX_SHARE = 0.02;
/** A court is enclosed when building covers at least this share of the strip beside each side. */
const ENCLOSED_SHARE = 0.5;
/** The strip beside a court's box that is looked at (m). */
const ENCLOSED_STRIP_M = 1;

/** One side's hold on a part's vertices. */
interface Fit {
  side: Side;
  /** The coordinates of the vertices the side holds. */
  held: SidePoint[];
  /** The vertices it does not hold. */
  missed: Pt[];
  /** The mean distance in from the side of the held vertices, either way. */
  meanIn: number;
}

/**
 * A side holds a vertex when the vertex is in the side's domain and its along lies within the
 * side's length plus SIDE_END_TOLERANCE_M and it lies no more than that outside the lot: the
 * points past an end that the domain admits (the end segment continued) are never held.
 */
function fitOf(side: Side, points: readonly Pt[]): Fit {
  const held: SidePoint[] = [];
  const missed: Pt[] = [];
  for (const p of points) {
    const c = sideCoords(side, p);
    if (
      c.inDomain &&
      c.alongM >= -SIDE_END_TOLERANCE_M &&
      c.alongM <= side.lengthM + SIDE_END_TOLERANCE_M &&
      c.inM >= -SIDE_END_TOLERANCE_M
    ) {
      held.push({ alongM: c.alongM, inM: c.inM });
    } else missed.push(p);
  }
  const meanIn = held.length
    ? held.reduce((sum, c) => sum + Math.abs(c.inM), 0) / held.length
    : Infinity;
  return { side, held, missed, meanIn };
}

/** The side holding the most of the points, then the least mean |in|; the first on a tie. */
function bestFit(sides: readonly Side[], points: readonly Pt[]): Fit | null {
  let best: Fit | null = null;
  for (const side of sides) {
    const fit = fitOf(side, points);
    if (!fit.held.length) continue;
    if (
      !best ||
      fit.held.length > best.held.length ||
      (fit.held.length === best.held.length && fit.meanIn < best.meanIn - 1e-9)
    ) {
      best = fit;
    }
  }
  return best;
}

/** The fit among the sides of `role` when one holds a vertex, else among all the sides. */
function fitFor(lot: LabelledLot, role: SideRole | null, points: readonly Pt[]): Fit | null {
  if (role) {
    const same = lot.sides.filter((s) => s.role === role);
    const fit = same.length ? bestFit(same, points) : null;
    if (fit) return fit;
  }
  return bestFit(lot.sides, points);
}

/** The role a part is wanted on: its facing's; the back for a rear bar; none otherwise. */
const wantedRole = (part: SourcePart): SideRole | null =>
  part.facing ?? (part.kind === 'rear-bar' ? 'back' : null);

export interface Placed {
  /** The side that holds most of the part's vertices, and what it holds. */
  fit: Fit;
  /** Vertices that side does not hold, and vertices off the lot. */
  unplaced: number;
  /** The part's vertices that lie on the lot. */
  points: Pt[];
  /** Of the unplaced, the vertices off the lot. */
  stray: number;
  /** True when no side held a vertex and the part is read by raw coordinates on the nearest. */
  fallback: boolean;
}

/**
 * Where a part's vertices lie: on the best-fitting side (of the wanted role when one holds a
 * vertex). With no side holding any vertex the part is read on the side nearest its centroid by
 * its raw coordinates, every vertex counted unplaced.
 */
export function placeOf(lot: LabelledLot, part: SourcePart): Placed {
  const all = pointsOf(part);
  // a vertex off the lot (more than the tolerance from its outline) is on no side
  const points = all.filter(
    (p) =>
      pointInRing(p, lot.lot.outer) ||
      distanceToPath(p, [...lot.lot.outer, lot.lot.outer[0]]) <= SIDE_END_TOLERANCE_M
  );
  const fit = fitFor(lot, wantedRole(part), points);
  if (!fit) {
    const side = nearestSide(lot.sides, centroidOf(part));
    const held = all.map((p) => {
      const { alongM, inM } = sideCoords(side, p);
      return { alongM, inM };
    });
    const raw: Fit = { side, held, missed: [], meanIn: Infinity };
    return { fit: raw, unplaced: all.length, points, stray: 0, fallback: true };
  }
  const stray = all.length - points.length;
  return { fit, unplaced: fit.missed.length + stray, points, stray, fallback: false };
}

/**
 * The side a part runs along: the best fit of its first piece (placeOf), among the sides of its
 * facing's role (a rear bar the back) when one holds a vertex, else among all the sides: the one
 * holding the most vertices, then the least mean |in|.
 */
export function sideOfPart(lot: LabelledLot, part: SourcePart): Side {
  return placeOf(lot, part).fit.side;
}

interface Extent {
  fromM: number;
  toM: number;
  leastIn: number;
  greatestIn: number;
}
const extentOf = (at: readonly SidePoint[]): Extent => ({
  fromM: Math.min(...at.map((c) => c.alongM)),
  toM: Math.max(...at.map((c) => c.alongM)),
  leastIn: Math.min(...at.map((c) => c.inM)),
  greatestIn: Math.max(...at.map((c) => c.inM))
});

const pointsOf = (part: SourcePart): Pt[] => {
  if (part.shape.length) return part.shape.flat();
  const { x0, y0, x1, y1 } = part.box;
  return [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ];
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const BAND_KINDS: readonly string[] = ['street-bar', 'rear-bar', 'side-wing', 'deep-block'];

const boxRing = ({ x0, y0, x1, y1 }: SourcePart['box']): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

/** The ground between the planes square to a side's chord at -tolerance and length + tolerance. */
function chordBox(side: Side): Ring | null {
  const first = side.path[0];
  const last = side.path[side.path.length - 1];
  const length = Math.hypot(last[0] - first[0], last[1] - first[1]);
  if (length < 1e-6) return null;
  const d: Pt = [(last[0] - first[0]) / length, (last[1] - first[1]) / length];
  const n: Pt = [-d[1], d[0]];
  const reach = 1e4;
  const from: Pt = [first[0] - d[0] * SIDE_END_TOLERANCE_M, first[1] - d[1] * SIDE_END_TOLERANCE_M];
  const to: Pt = [last[0] + d[0] * SIDE_END_TOLERANCE_M, last[1] + d[1] * SIDE_END_TOLERANCE_M];
  return [
    [from[0] + n[0] * reach, from[1] + n[1] * reach],
    [to[0] + n[0] * reach, to[1] + n[1] * reach],
    [to[0] - n[0] * reach, to[1] - n[1] * reach],
    [from[0] - n[0] * reach, from[1] - n[1] * reach]
  ];
}

/**
 * The ground a side's coordinates cover between its ends (a tolerance past each), as deep as the
 * points reach, clipped to the lot and square to the side's chord at both ends: a strip on a bent
 * or chamfered side would lean at its end, more with depth, and reach over the next side's ground.
 */
function stripOf(lot: LabelledLot, side: Side, points: readonly Pt[]): Ring[] {
  // as deep as the points need: a deeper strip bends further on a bent side
  const ins = points.map((p) => sideCoords(side, p)).filter((c) => c.inDomain);
  const b = boundsOf(lot.lot.rings);
  const depthM = ins.length
    ? Math.max(...ins.map((c) => c.inM)) + 2 * SIDE_END_TOLERANCE_M
    : Math.hypot(b.maxX - b.minX, b.maxY - b.minY) + 2 * SIDE_END_TOLERANCE_M;
  const strip = band(lot, side, {
    fromM: -SIDE_END_TOLERANCE_M,
    toM: side.lengthM + SIDE_END_TOLERANCE_M,
    inM: -SIDE_END_TOLERANCE_M,
    depthM: Math.max(depthM, 2 * SIDE_END_TOLERANCE_M)
  });
  const box = chordBox(side);
  return box ? intersect(strip, [box]) : strip;
}

/**
 * A ring simplified at the largest of SIMPLIFY_STEPS_M that keeps it simple and its area within
 * OUTLINE_AREA_SHARE; the ring itself when none does.
 */
function simplified(ring: Ring): Ring {
  const whole = Math.abs(ringArea(ring));
  for (const epsilonM of SIMPLIFY_STEPS_M) {
    const out = simplifyRing(ring, epsilonM);
    if (
      out.length >= 3 &&
      isSimpleRing(out) &&
      Math.abs(Math.abs(ringArea(out)) - whole) <= OUTLINE_AREA_SHARE * whole
    ) {
      return out;
    }
  }
  return ring;
}

/** The ground of polygons: each outer less its holes. */
const netM2 = (blocks: readonly Ring[][]): number =>
  blocks.reduce(
    (sum, [outer, ...holes]) =>
      sum + Math.abs(ringArea(outer)) - holes.reduce((h, r) => h + Math.abs(ringArea(r)), 0),
    0
  );

/**
 * True when polygons in a side's coordinates, mapped back to the lot, are simple rings whose
 * ground misses `clip` (of `ground` m2) by no more than OUTLINE_AREA_SHARE of it, either way.
 */
function comesBack(side: Side, coords: SidePoint[][][], clip: Ring[], ground: number): boolean {
  const blocks: Ring[][] = [];
  for (const [outer, ...holes] of coords) {
    const ring = outer.map((c) => sidePoint(side, c));
    const cuts = holes.map((h) => h.map((c) => sidePoint(side, c)));
    if (!isSimpleRing(ring) || cuts.some((h) => !isSimpleRing(h))) return false;
    const solid = region([ring]);
    blocks.push(cuts.length ? difference(solid, union(...cuts.map((h) => region([h])))) : solid);
  }
  if (!blocks.length) return false;
  const back = union(...blocks);
  const missed = area(difference(back, clip)) + area(difference(clip, back));
  return missed <= OUTLINE_AREA_SHARE * ground;
}

/**
 * A piece's ground as an outline in its side's coordinates: every polygon of it (crumbs under
 * OUTLINE_CRUMB_M2 left out), each its outer ring and its holes, each ring simplified only as far
 * as it keeps its area within OUTLINE_AREA_SHARE (`simplified`); not simplified at all when the
 * whole would not keep its ground within that share. None when the whole cannot keep its ground
 * within it, or when a point is off the side's domain and its nearest guess does not come back to
 * it, unless `measured` and the whole, mapped back from the side's coordinates, is simple and
 * misses its ground by no more than that share; 'box' when the piece is its box (`boxM2`, the
 * extent's area) within OUTLINE_BOX_SHARE, unless `always` (a part with steps carries its outline).
 */
function outlineOf(
  side: Side,
  clip: Ring[],
  boxM2: number,
  always = false,
  measured = false
): OutlinePolygon[] | 'box' | null {
  const ground = area(clip);
  if (!(side.lengthM > 0) || !(ground > 0)) return null;
  const keeps = (ps: Ring[][]): boolean =>
    ps.length > 0 && Math.abs(netM2(ps) - ground) <= OUTLINE_AREA_SHARE * ground;
  // blocks under the least piece left out while the rest keeps the ground, else crumbs only
  const all = polygons(clip);
  const large = all.filter((p) => netM2([p]) >= MIN_PIECE_M2);
  const blocks = keeps(large) ? large : all.filter((p) => netM2([p]) >= OUTLINE_CRUMB_M2);
  let rings = blocks.map((p) => p.map(simplified));
  if (!keeps(rings)) rings = blocks;
  if (!keeps(rings)) return null;
  // a point off the side's domain is kept when its nearest guess comes back to it
  const coords = rings.map((p) => p.map((r) => r.map((pt) => sideCoords(side, pt))));
  const placed = coords.every((p, i) =>
    p.every((r, j) =>
      r.every((c, k) => {
        if (c.inDomain) return true;
        const back = sidePoint(side, c);
        const pt = rings[i][j][k];
        return Math.hypot(back[0] - pt[0], back[1] - pt[1]) <= ROUND_TRIP_TOLERANCE_M;
      })
    )
  );
  if (!placed && !(measured && comesBack(side, coords, clip, ground))) return null;
  const sideM2 = (r: { alongM: number; inM: number }[]): number => {
    let twice = 0;
    r.forEach((c, k) => {
      const next = r[(k + 1) % r.length];
      twice += c.alongM * next.inM - next.alongM * c.inM;
    });
    return Math.abs(twice) / 2;
  };
  const inSide = coords.reduce(
    (sum, [outer, ...holes]) => sum + sideM2(outer) - holes.reduce((h, r) => h + sideM2(r), 0),
    0
  );
  if (!always && Math.abs(inSide - boxM2) <= OUTLINE_BOX_SHARE * boxM2) return 'box';
  return coords.map((p) =>
    p.map((r) => r.map((c) => ({ alongShare: c.alongM / side.lengthM, inM: c.inM })))
  );
}

/**
 * The side a bar is read on first, among the sides of its own label only (a street bar's street
 * sides, a rear bar's rear sides): a street bar never moves onto a side wall, a rear bar never
 * onto a street or a side wall. A bar whose best side (placeOf) is of another label starts on the
 * side of its own label that holds most of its vertices (of the same role first), when one holds
 * any; the rest of it is cut onto the next side as for any band. One standing over half the lot's depth from its role's side (and
 * over a setback) is read on the side of its label it stands within half that distance of. One
 * that fills most of its side (`FILLS_SIDE_SHARE`: a row house) or that its side reads no deeper
 * than long stays on it; otherwise a side of its label holding as many of its vertices, within a
 * setback of it, that reads it `LONGER_BY` longer than deep takes it (a bar at a corner, within 8 m
 * of two streets, that runs along the flank street).
 */
function barSide(lot: LabelledLot, kind: BandKind, placed: Placed): Side {
  const shape = (f: Fit): { along: number; depth: number } => {
    const e = extentOf(f.held);
    return { along: e.toM - e.fromM, depth: e.greatestIn - Math.max(0, e.leastIn) };
  };
  if ((kind !== 'street-bar' && kind !== 'rear-bar') || placed.fallback) return placed.fit.side;
  const label: SideLabel = kind === 'street-bar' ? 'street' : 'rear';
  // a bar its best side holds on a side of another label is read on a side of its own label that
  // holds any of it (of its role first): what that side does not hold is cut onto the next side
  let first = placed.fit;
  if (first.side.label !== label) {
    const mine = lot.sides.filter((side) => side.label === label);
    first =
      bestFit(
        mine.filter((side) => side.role === first.side.role),
        placed.points
      ) ??
      bestFit(mine, placed.points) ??
      first;
  }
  const own = shape(first);
  const ownLeast = extentOf(first.held).leastIn;
  const fits = lot.sides
    .filter((side) => side.label === label && side !== first.side)
    .map((side) => fitOf(side, placed.points))
    .filter((fit) => fit.held.length && fit.held.length >= first.held.length);
  // one far from its role's side (a mislabelled rear bar at the front) is on the side it stands by
  const depthM = depthFrom(lot, first.side);
  if (fits.length && ownLeast > Math.max(PART_RULES.barMaxSetbackM, FAR_SHARE * depthM)) {
    const near = fits.reduce((a, b) =>
      extentOf(b.held).leastIn < extentOf(a.held).leastIn ? b : a
    );
    if (extentOf(near.held).leastIn < ownLeast / 2) return near.side;
  }
  // one that fills its side (a row house) is on it, however deep
  if (own.along >= own.depth || own.along >= FILLS_SIDE_SHARE * first.side.lengthM) {
    return first.side;
  }
  let best = first;
  let bestRatio = LONGER_BY;
  for (const fit of fits) {
    const { along, depth } = shape(fit);
    // a side the bar stands within a setback of: not one it lies far from
    if (extentOf(fit.held).leastIn > PART_RULES.barMaxSetbackM) continue;
    if (depth > 0 && along / depth >= bestRatio) {
      best = fit;
      bestRatio = along / depth;
    }
  }
  return best.side;
}

/** The lot's depth from a side: the greatest distance of a lot vertex from its path. */
function depthFrom(lot: LabelledLot, side: Side): number {
  return Math.max(...lot.lot.outer.map((p) => distanceToPath(p, side.path)));
}

/** The building's columns by whole stories: each story count and the ground of its columns. */
export type StoryGrounds = { stories: number; ground: Ring[] }[];
const storyGroundsCache = new WeakMap<RealBuilding, StoryGrounds>();

/**
 * The building's own columns grouped by story count (`storiesOf`), each the ground where that is
 * the tallest column's count, cached per building.
 */
export function storyGroundsOf(b: RealBuilding): StoryGrounds {
  let known = storyGroundsCache.get(b);
  if (!known) {
    const by = new Map<number, Ring[]>();
    for (const c of b.massing.columns) {
      const n = storiesOf(c.topM);
      if (n < 1) continue;
      by.set(n, [...(by.get(n) ?? []), ...c.rings]);
    }
    // columns may stand over one another: each point's height is its tallest column's
    const counts = [...by.keys()].sort((a, b2) => b2 - a);
    const out: StoryGrounds = [];
    let taller: Ring[] = [];
    for (const stories of counts) {
      const own = region(by.get(stories)!);
      const ground = taller.length ? difference(own, taller) : own;
      if (area(ground) > 0) out.push({ stories, ground });
      taller = taller.length ? union(taller, own) : own;
    }
    known = out.reverse();
    storyGroundsCache.set(b, known);
  }
  return known;
}

/**
 * A part's lower steps on `side`: the building's columns inside `clip` grouped by their story
 * count held between the part's first and last story; the group at its last story is the part
 * itself and is not listed. A step under MIN_PIECE_M2, or whose outline cannot be read, is left
 * out. Undefined with none.
 */
function stepsOf(
  side: Side,
  clip: Ring[],
  part: SourcePart,
  grounds: StoryGrounds | undefined
): PartStep[] | undefined {
  if (!grounds || !clip.length) return undefined;
  const by = new Map<number, Ring[][]>();
  for (const { stories, ground } of grounds) {
    const held = Math.min(part.toStory, Math.max(part.fromStory, stories));
    if (held >= part.toStory) continue;
    by.set(held, [...(by.get(held) ?? []), ground]);
  }
  const steps: PartStep[] = [];
  for (const [held, rings] of [...by.entries()].sort((a, b) => a[0] - b[0])) {
    const ground = intersect(clip, union(...rings));
    if (area(ground) < MIN_PIECE_M2) continue;
    const outline = outlineOf(side, ground, NaN, true);
    if (!Array.isArray(outline)) continue;
    steps.push({ stories: Math.max(1, part.stories - (part.toStory - held)), outline });
  }
  return steps.length ? steps : undefined;
}

/** A band piece, its along extent on its side and its ground (m2). */
export interface BandPiece {
  band: BandPart;
  fromM: number;
  toM: number;
  groundM2: number;
}

/**
 * A band part's pieces. The first side is the best fit (placeOf); the part's shape is cut with
 * that side's strip and the piece read on it; what is left is cut the same way on the side that
 * holds most of its vertices, and so on. A piece under MIN_PIECE_M2 is dropped by area; ground
 * left that no side holds is counted as its vertices in the first piece's `unplaced`. Nothing is
 * clamped.
 */
export function readBands(
  lot: LabelledLot,
  part: SourcePart,
  kind: BandKind,
  grounds?: StoryGrounds
): BandPiece[] {
  return readBandsCounted(lot, part, kind, grounds).pieces;
}

/**
 * `readBands` and the vertices it could not place that no piece carries (all of them when every
 * piece was under MIN_PIECE_M2 and the part is left out); a piece kept carries its part's count.
 */
export function readBandsCounted(
  lot: LabelledLot,
  part: SourcePart,
  kind: BandKind,
  grounds?: StoryGrounds
): { pieces: BandPiece[]; lost: number } {
  const placed = placeOf(lot, part);
  const make = (
    side: Side,
    at: SidePoint[],
    piece: number,
    unplaced: number,
    clip: Ring[] | null = null
  ) => {
    const e = extentOf(at);
    const inM = Math.max(0, e.leastIn);
    const steps = clip ? stepsOf(side, clip, part, grounds) : undefined;
    const read = clip ? outlineOf(side, clip, (e.toM - e.fromM) * (e.greatestIn - inM)) : null;
    const outline = Array.isArray(read) ? read : null;
    const band: BandPart = {
      kind,
      side: refOf(lot, side),
      fromShare: e.fromM / side.lengthM,
      toShare: e.toM / side.lengthM,
      fromEndM: e.fromM,
      toEndM: side.lengthM - e.toM,
      inM,
      depthM: e.greatestIn - inM,
      fromStory: part.fromStory,
      stories: part.stories,
      on: null,
      repeat: null,
      piece,
      unplaced,
      ...(outline ? { outline } : {}),
      ...(steps ? { steps } : {})
    };
    return { band, fromM: e.fromM, toM: e.toM, groundM2: area(clip ?? groundOf(lot, part)) };
  };
  // pieces under the least area are not listed; the first listed carries the part's count
  const whole = (items: ReturnType<typeof make>[], count: number) => {
    const kept = items.filter((x) => (x.toM - x.fromM) * x.band.depthM >= MIN_PIECE_M2);
    if (kept.length) kept[0].band.unplaced = count;
    return { pieces: kept, lost: kept.length ? 0 : count };
  };
  if (placed.fallback) {
    return whole([make(placed.fit.side, placed.fit.held, 0, placed.unplaced)], placed.unplaced);
  }
  // the ground inside the lot: the cut's cells reach a cell past its edge
  let remainder = intersect(
    region(part.shape.length ? part.shape : [boxRing(part.box)]),
    lot.lot.rings
  );
  const used = new Set<Side>();
  const pieces: BandPiece[] = [];
  const firstSide = barSide(lot, kind, placed);
  let side: Side | null = firstSide;
  while (side && area(remainder) >= MIN_PIECE_M2) {
    used.add(side);
    const clip = intersect(remainder, stripOf(lot, side, remainder.flat()));
    if (area(clip) >= MIN_PIECE_M2) {
      // the extent of the clipped ring itself; a vertex the strip's own deep edge made, where the
      // coordinates run off, is not the part's ground
      const all = clip.flat().map((p) => sideCoords(side!, p));
      const within = all.filter(
        (c) =>
          c.alongM >= -SIDE_END_TOLERANCE_M - END_SLOP_M &&
          c.alongM <= side!.lengthM + SIDE_END_TOLERANCE_M + END_SLOP_M
      );
      const at = (within.length ? within : all).map(({ alongM, inM }) => ({ alongM, inM }));
      pieces.push(make(side, at, pieces.length, 0, clip));
      remainder = difference(remainder, clip);
    }
    side =
      bestFit(
        lot.sides.filter((s) => !used.has(s)),
        remainder.flat()
      )?.side ?? null;
  }
  if (!pieces.length) {
    // read by its vertices on the side it was read on first, when that side holds any
    const own = firstSide === placed.fit.side ? placed.fit : fitOf(firstSide, placed.points);
    const fit = own.held.length ? own : placed.fit;
    const count = fit === placed.fit ? placed.unplaced : fit.missed.length + placed.stray;
    return whole([make(fit.side, fit.held, 0, count)], count);
  }
  const left = area(remainder) >= MIN_PIECE_M2 ? remainder.flat().length : 0;
  return whole(pieces, placed.stray + left);
}

/**
 * A court is enclosed when building covers at least ENCLOSED_SHARE of the strip, ENCLOSED_STRIP_M
 * wide, beside each of its box's four sides: ground outside the lot is not building.
 */
function isEnclosed(court: SourcePart, built: Ring[]): boolean {
  const { x0, y0, x1, y1 } = court.box;
  const w = ENCLOSED_STRIP_M;
  const strips: Ring[] = [
    [
      [x0, y0 - w],
      [x1, y0 - w],
      [x1, y0],
      [x0, y0]
    ],
    [
      [x0, y1],
      [x1, y1],
      [x1, y1 + w],
      [x0, y1 + w]
    ],
    [
      [x0 - w, y0],
      [x0, y0],
      [x0, y1],
      [x0 - w, y1]
    ],
    [
      [x1, y0],
      [x1 + w, y0],
      [x1 + w, y1],
      [x1, y1]
    ]
  ];
  return strips.every((strip) => {
    const stripArea = area([strip]);
    return stripArea > 0 && area(intersect([strip], built)) >= ENCLOSED_SHARE * stripArea;
  });
}

/** The part's ground inside the lot. */
const groundOf = (lot: LabelledLot, part: SourcePart): Ring[] =>
  intersect(region(part.shape.length ? part.shape : [boxRing(part.box)]), lot.lot.rings);

/**
 * A base is the lot less its set-backs when the ground the two do not share is within this share
 * of the base's own ground: it is then read with no outline, and built as the lot less them.
 */
export const SETBACK_GROUND_SHARE = 0.05;

/** True when `ground` is the lot less `backFrom` within SETBACK_GROUND_SHARE of its own area. */
export function isSetBackGround(
  lot: LabelledLot,
  backFrom: Partial<Record<SideLabel, number>>,
  ground: Ring[]
): boolean {
  const own = area(ground);
  if (!(own > 0)) return false;
  const lessSetBacks = setBackFrom(lot, backFrom);
  const apart = area(difference(ground, lessSetBacks)) + area(difference(lessSetBacks, ground));
  return apart <= SETBACK_GROUND_SHARE * own;
}

/**
 * A base: its set-backs, and its outline on the side that holds most of it. A base with no outline
 * is built as the lot less its set-backs, so one is left without only when that is its ground
 * (`isSetBackGround`); any other base carries its outline, also one that is its box on its side.
 */
export function readBase(lot: LabelledLot, part: SourcePart, grounds?: StoryGrounds): BasePart {
  const backFrom: Partial<Record<SideLabel, number>> = {};
  for (const label of SIDE_LABELS) {
    const sides = lot.sides.filter((s) => s.label === label);
    if (!sides.length) continue;
    backFrom[label] = Math.min(
      ...pointsOf(part).flatMap((p) => sides.map((s) => distanceToPath(p, s.path)))
    );
  }
  // the outline on the side that holds most of the base, else on the next side whose coordinates
  // reach all of it (a base of blocks spread over a large lot)
  const placed = placeOf(lot, part);
  const ground = groundOf(lot, part);
  const others = lot.sides
    .filter((s) => s !== placed.fit.side)
    .map((s) => fitOf(s, placed.points))
    .filter((f) => f.held.length)
    .sort((a, b) => b.held.length - a.held.length || a.meanIn - b.meanIn);
  let side = placed.fit.side;
  let outline: OutlinePolygon[] | null = null;
  let steps: PartStep[] | undefined;
  const fits = [placed.fit, ...others];
  for (const fit of fits) {
    const e = extentOf(fit.held);
    const found = stepsOf(fit.side, ground, part, grounds);
    const read = outlineOf(
      fit.side,
      ground,
      (e.toM - e.fromM) * (e.greatestIn - e.leastIn),
      !!found
    );
    if (read === 'box') break;
    if (read) {
      side = fit.side;
      outline = read;
      steps = found;
      break;
    }
  }
  // a base that is its box, or that no side read, is built as the lot less its set-backs: unless
  // that is its ground it carries its outline, read as a part with steps reads one, a point off a
  // side's domain kept when the outline mapped back keeps the ground (`comesBack`)
  if (!outline && !isSetBackGround(lot, backFrom, ground)) {
    for (const fit of fits) {
      const read = outlineOf(fit.side, ground, NaN, true, true);
      if (Array.isArray(read)) {
        side = fit.side;
        outline = read;
        steps = stepsOf(fit.side, ground, part, grounds);
        break;
      }
    }
  }
  return {
    kind: 'base',
    side: refOf(lot, side),
    backFrom,
    stories: part.stories,
    ...(outline ? { outline, groundM2: area(ground) } : {}),
    ...(steps ? { steps } : {})
  };
}

/** A tower or stepped top: its size and centre on its side, and its outline. */
export function readPlate(
  lot: LabelledLot,
  part: SourcePart,
  kind: PlatePart['kind'],
  grounds?: StoryGrounds
): PlatePart {
  const placed = placeOf(lot, part);
  const { side, held } = placed.fit;
  const e = extentOf(held);
  const ground = groundOf(lot, part);
  const found = stepsOf(side, ground, part, grounds);
  const read = outlineOf(side, ground, (e.toM - e.fromM) * (e.greatestIn - e.leastIn), !!found);
  const outline = Array.isArray(read) ? read : null;
  // steps are mapped through the outline's along extent: none without it
  const steps = outline ? found : undefined;
  return {
    kind,
    widthM: e.toM - e.fromM,
    depthM: e.greatestIn - e.leastIn,
    side: refOf(lot, side),
    centre: {
      alongShare: (e.fromM + e.toM) / 2 / side.lengthM,
      inM: (e.leastIn + e.greatestIn) / 2
    },
    on: null,
    fromStory: part.fromStory,
    stories: part.stories,
    unplaced: placed.unplaced,
    ...(outline ? { outline } : {}),
    ...(steps ? { steps } : {})
  };
}

/**
 * The depth of the rear yard: from the back side the yard lies against (the best fit of the yard's
 * box among the back sides) to the nearest built vertex that side holds. Null with no back side
 * holding the yard, or no built vertex.
 */
function rearYardOf(lot: LabelledLot, cut: readonly SourcePart[]): number | null {
  const yard = cut.find((p) => p.kind === 'rear-yard');
  if (!yard) return null;
  const backs = lot.sides.filter((s) => s.role === 'back');
  const fit = backs.length ? bestFit(backs, pointsOf(yard)) : null;
  if (!fit) return null;
  const built = fitOf(
    fit.side,
    cut.filter((p) => p.shape.length).flatMap((p) => p.shape.flat())
  );
  if (!built.held.length) return null;
  return Math.max(0, Math.min(...built.held.map((c) => c.inM)));
}

/** The direction's outward normal, as the finder's. */
const NORMAL_OF_DIRECTION: Record<FaceDirection, Pt> = {
  front: [0, -1],
  rear: [0, 1],
  left: [-1, 0],
  right: [1, 0]
};

/**
 * The side a face direction reads: the longest side of its role; a lot with no side of that role
 * (a triangle has three roles at most) takes the side whose outward normal faces the direction
 * most, the longest on a tie.
 */
export function sideOfDirection(lot: LabelledLot, direction: FaceDirection): Side {
  const same = lot.sides.filter((s) => s.role === ROLE_OF_DIRECTION[direction]);
  if (same.length) return longest(same);
  const n = NORMAL_OF_DIRECTION[direction];
  const facing = (s: Side): number => s.normal[0] * n[0] + s.normal[1] * n[1];
  return lot.sides.reduce((best, s) => {
    const d = facing(s) - facing(best);
    return d > 1e-9 || (Math.abs(d) <= 1e-9 && s.lengthM > best.lengthM) ? s : best;
  });
}

function flairOf(b: RealBuilding, lot: LabelledLot): FaceFlair[] {
  const out: FaceFlair[] = [];
  for (const profile of faceProfiles(footprintOf(b.massing), streetDirections(b.lot))) {
    const features = profile.features
      .filter((f) => isFlair(f) || isEdgeJog(f))
      .sort((p, q) => p.atM - q.atM);
    if (!features.length) continue;
    const gaps: number[] = [];
    for (const kind of ['projection', 'recess'] as const) {
      const middles = features.filter((f) => isFlair(f) && f.kind === kind).map((f) => f.atM);
      for (let i = 1; i < middles.length; i++) gaps.push(middles[i] - middles[i - 1]);
    }
    out.push({
      side: refOf(lot, sideOfDirection(lot, profile.direction)),
      features: features.map((f) => ({
        kind: f.kind,
        widthM: f.widthM,
        depthM: f.depthM,
        atShare: profile.spanM > 0 ? f.atM / profile.spanM : 0
      })),
      pitchM: gaps.length ? median(gaps) : null
    });
  }
  return out;
}

/**
 * Cached per building object (WeakMap). Each cut part is one layout part, except a band that turns
 * a corner, which is one per side it lies along (`piece` 0, 1 ...).
 */
export function layoutOf(b: RealBuilding): Layout {
  const known = layouts.get(b);
  if (known) return known;
  const lot = sidesOfSource(b);
  const cut = arrangementOf(b).parts;
  const grounds = storyGroundsOf(b);
  const courts: OpenGround['courts'] = [];
  let builtGroundOnce: Ring[] | null = null;
  const builtGround = (): Ring[] =>
    (builtGroundOnce ??= union(...cut.filter((p) => p.shape.length).map((p) => p.shape)));
  let unplaced = 0;
  // the pieces each cut part is read as, by the cut's index
  const read = new Map<number, LayoutPart[]>();
  const alongOf = new Map<number, { fromM: number; toM: number }>();
  const dropped = new Set<number>();
  for (const part of cut) {
    if (part.kind === 'court') {
      const placed = placeOf(lot, part);
      const { side, held } = placed.fit;
      const e = extentOf(held);
      unplaced += placed.unplaced;
      courts.push({
        side: refOf(lot, side),
        centre: {
          alongShare: (e.fromM + e.toM) / 2 / side.lengthM,
          inM: (e.leastIn + e.greatestIn) / 2
        },
        widthM: e.toM - e.fromM,
        depthM: e.greatestIn - e.leastIn,
        enclosed: isEnclosed(part, builtGround())
      });
    } else if (part.kind === 'rear-yard') {
      continue;
    } else if (part.kind === 'base') {
      read.set(part.index, [readBase(lot, part, grounds)]);
    } else if (part.kind === 'tower' || part.kind === 'stepped-top') {
      read.set(part.index, [readPlate(lot, part, part.kind, grounds)]);
    } else {
      const kind: BandKind = BAND_KINDS.includes(part.kind)
        ? (part.kind as BandKind)
        : 'deep-block';
      const { pieces, lost } = readBandsCounted(lot, part, kind, grounds);
      unplaced += lost;
      if (!pieces.length) continue;
      read.set(
        part.index,
        pieces.map((x) => x.band)
      );
      alongOf.set(part.index, pieces[0]);
    }
  }
  // a repeated band kind on one side is the first with a count and every copy as read, the rest
  // not listed; a copy read in several pieces stays a part of its own
  const groups = new Map<string, SourcePart[]>();
  for (const part of cut) {
    const pieces = read.get(part.index);
    const band = pieces?.[0];
    if (!band || !('repeat' in band) || part.change !== 'repeated' || pieces.length > 1) continue;
    // copies of one height only: a copy taller or lower than the first is a part of its own
    const key = `${band.kind}|${band.side.label}|${band.side.role}|${band.side.nth}|${band.fromStory}|${band.stories}`;
    groups.set(key, [...(groups.get(key) ?? []), part]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // the gap between one copy's end and the next's start, along the side
    // the listed copy is the first along the side, not the first in the cut's order
    group.sort((p, q) => alongOf.get(p.index)!.fromM - alongOf.get(q.index)!.fromM);
    const spans = group.map((p) => alongOf.get(p.index)!);
    const gaps = spans.slice(1).map((s, i) => Math.max(0, s.fromM - spans[i].toM));
    const first = read.get(group[0].index)![0] as BandPart;
    const copies = group.map((p): RepeatCopy => {
      const c = read.get(p.index)![0] as BandPart;
      return {
        fromShare: c.fromShare,
        toShare: c.toShare,
        fromEndM: c.fromEndM,
        toEndM: c.toEndM,
        inM: c.inM,
        depthM: c.depthM,
        ...(c.outline ? { outline: c.outline } : {}),
        ...(c.steps ? { steps: c.steps } : {})
      };
    });
    first.repeat = {
      count: group.length,
      gapM: median(gaps),
      sideM: sideOfRef(lot.sides, first.side)!.lengthM,
      copies
    };
    for (const p of group.slice(1)) dropped.add(p.index);
  }
  const parts: LayoutPart[] = [];
  const indexOf = new Map<number, number>();
  for (const part of cut) {
    const pieces = read.get(part.index);
    if (!pieces?.length || dropped.has(part.index)) continue;
    indexOf.set(part.index, parts.length);
    parts.push(...pieces);
  }
  // what a part stands on that is not listed (a sliver left out, a repeated copy not listed) is
  // the listed part that holds most of its ground
  const standingOn = (part: SourcePart): number | null => {
    if (part.on === null) return null;
    const listed = indexOf.get(part.on);
    if (listed !== undefined) return listed;
    const mine = region(part.shape.length ? part.shape : [boxRing(part.box)]);
    let best: number | null = null;
    let bestM2 = 0;
    for (const other of cut) {
      const at = indexOf.get(other.index);
      if (at === undefined || other.fromStory >= part.fromStory || !other.shape.length) continue;
      const shared = area(intersect(mine, region(other.shape)));
      if (shared > bestM2) {
        best = at;
        bestM2 = shared;
      }
    }
    return best;
  };
  for (const part of cut) {
    for (const item of read.get(part.index) ?? []) {
      if (!indexOf.has(part.index) || !('on' in item)) continue;
      item.on = standingOn(part);
    }
  }
  for (const item of parts) if ('unplaced' in item) unplaced += item.unplaced;
  // each referenced side's length: what choosing a side on another lot needs, nothing more
  const sideLengthsM: Record<string, number> = {};
  for (const ref of [...parts.map((p) => p.side), ...courts.map((c) => c.side)]) {
    sideLengthsM[sideKey(ref)] = sideOfRef(lot.sides, ref)!.lengthM;
  }
  const layout: Layout = {
    sourceId: b.id,
    parts,
    open: { rearYardM: rearYardOf(lot, cut), courts },
    flair: flairOf(b, lot),
    roofParts: roofParts(b.massing)
      .filter(isSmallRoofPart)
      .map((r) => ({ areaM2: r.areaM2, riseStories: r.riseStories })),
    floorM2: floorAreaM2(b.massing),
    peakStories: Math.max(0, ...cut.map((p) => p.toStory)),
    unplaced,
    source: { sideLengthsM }
  };
  layouts.set(b, layout);
  return layout;
}
