// A house's fronts from its record: the kit's parts laid out on each street side and joined to
// its body, tried again with less on them before the house keeps today's shape.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { area, polygons, type Pt, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { bodyAt, type BodyAtSide } from './body.js';
import { siteOf, type FrontSite } from './frame.js';
import {
  baseOf,
  isTrap,
  sideFallback,
  type BuiltFront,
  type FrontBuilder,
  type FrontFallback
} from './join.js';
import type { Front } from './parts.js';
import { inNeighbours, pavementPlace, planOf, sideFrame } from './pavement.js';
import { frontOf } from './types.js';

export { isTrap };

export interface House {
  record: FrontRecord;
  /** The building's street sides, the main one among them. */
  sides: readonly StreetSide[];
  /** The body its fronts are to stand on: today's shape, or the clean one. */
  pieces: ArtifactPiece[];
  /**
   * Today's shape where that is not the body: the triangles added are counted from it, and the
   * front's ground outside it.
   */
  today?: ArtifactPiece[];
  /** Ground before the front line that the body gives up, EPSG:7131. */
  low?: Ring[];
  /** Each lot's rings on the grid, read even-odd. */
  lots: ReadonlyMap<string, Ring[]>;
  /** The outlines of the buildings around it, EPSG:7131. */
  neighbours: Ring[];
  /** The lots around it that are not its own, each its rings, EPSG:7131. */
  otherLots: Ring[][];
}

/** A place on the pavement and its ground, absolute metres. */
export interface PavementPoint {
  lngLat: Pt;
  zeroM: number;
}

/** What was given up to keep a front. */
export const FRONT_RETRIES = [
  'tall_floors',
  'tall_floors_parts',
  'corner_windows',
  'door_lowered',
  'shortened',
  'simpler',
  'corner_left_out'
] as const;
export type FrontRetry = (typeof FRONT_RETRIES)[number];

export interface HouseFront extends BuiltFront {
  /**
   * What body and front stand on, absolute metres: the house's ground, or the pavement without one.
   */
  levelM: number;
  /** Before the main side's door and its first garage; null without one. */
  door: PavementPoint | null;
  garage: PavementPoint | null;
  retries: FrontRetry[];
}
export interface NoHouseFront {
  fallback: FrontFallback;
  why: string;
}

/** So shallow a house has no room for a stair inside: the kit puts its door at the pavement. */
const NO_STAIR_DEPTH_M = 1;

const isRaised = (front: Front): boolean =>
  front.add.some((s) => s.faces.some((f) => f.kind === FRONT_KIND.steps));

/**
 * The record with less on it: one garage, no cornice or roof over the door, else a bay fewer, else
 * nothing on its roof edge; null when nothing is left.
 */
function simpler(r: FrontRecord): FrontRecord | null {
  const less: FrontRecord = {
    ...r,
    garage: r.garage === 'none' ? 'none' : 'single',
    roof: r.roof === 'cornice' ? 'plain' : r.roof,
    entry: r.entry === 'porch' ? 'recessed' : r.entry
  };
  if (less.garage !== r.garage || less.roof !== r.roof || less.entry !== r.entry) return less;
  if (r.bays > 0) return { ...r, bays: r.bays - 1 };
  return r.roof === 'plain' ? null : { ...r, roof: 'plain' };
}

/** The side from `left` to `right` along it, or past its ends, its pavement measured anew. */
function partOf(side: StreetSide, left: number, right: number): StreetSide {
  const { toCity } = sideFrame(side);
  const { pavementM, lengthM } = side;
  const levelAt = (u: number): number => {
    // past an end the pavement goes on as over the last metre
    if (u < 0 || u > lengthM) {
      const [end, inward] = u < 0 ? [0, Math.min(1, lengthM)] : [lengthM, Math.max(0, lengthM - 1)];
      return levelAt(end) + ((levelAt(inward) - levelAt(end)) * (u - end)) / (inward - end);
    }
    const k = Math.min(Math.floor(u), pavementM.length - 2);
    const share = (u - k) / (Math.min(k + 1, lengthM) - k);
    return pavementM[k] + share * (pavementM[k + 1] - pavementM[k]);
  };
  const length = right - left;
  return {
    ...side,
    a: toCity(left, 0),
    b: toCity(right, 0),
    lengthM: length,
    pavementM: Array.from({ length: Math.ceil(length) + 1 }, (_, k) =>
      levelAt(left + Math.min(k, length))
    )
  };
}

/** The side without the ends that stand in a neighbour's building; null when that is not all. */
function shortened(
  side: StreetSide,
  front: Front,
  ownGround: () => Ring[],
  neighbours: readonly Ring[]
): StreetSide | null {
  const { inNeighbourM2, shortenM } = FRONT_KIT.join;
  const { fromCity } = sideFrame(side);
  const parts = polygons(
    inNeighbours(
      planOf(front.add),
      ownGround,
      neighbours.map((ring) => ring.map(fromCity))
    )
  ).filter((part) => area(part) > inNeighbourM2 / 4);
  let [left, right] = [0, side.lengthM];
  for (const [outer] of parts) {
    const us = outer.map(([u]) => u);
    const [from, to] = [Math.min(...us), Math.max(...us)];
    if (to < shortenM) left = Math.max(left, to);
    else if (from > side.lengthM - shortenM) right = Math.min(right, from);
    else return null;
  }
  return right - left < side.lengthM ? partOf(side, left, right) : null;
}

/**
 * The side run on to the house's own walls where they lie a little past its ends, but not into a
 * neighbour's building; null when there is nothing to run on to.
 */
function runOn(
  side: StreetSide,
  body: BodyAtSide,
  ownGround: () => Ring[],
  others: readonly StreetSide[],
  neighbours: readonly Ring[]
): StreetSide | null {
  const { bentOverM, inNeighbourM2, runOn: limits } = FRONT_KIT.join;
  const isCorner = (end: Pt): boolean =>
    others
      .flatMap((s) => [s.a, s.b])
      .some((p) => Math.hypot(p[0] - end[0], p[1] - end[1]) < limits.cornerM);
  const { fromCity } = sideFrame(side);
  const { lengthM } = side;
  const theirs = neighbours.map((ring) => ring.map(fromCity));
  const isFree = (from: number, to: number): boolean => {
    const ground: Ring = [
      [from, -bentOverM],
      [to, -bentOverM],
      [to, 0],
      [from, 0]
    ];
    return area(inNeighbours([ground], ownGround, theirs)) <= inNeighbourM2 / 4;
  };
  const [left, right] = body.runOn([isCorner(side.a), isCorner(side.b)]);
  const from = left > 0 && isFree(-left, 0) ? -left : 0;
  const to = right > 0 && isFree(lengthM, lengthM + right) ? lengthM + right : lengthM;
  return from < 0 || to > lengthM ? partOf(side, from, to) : null;
}

/**
 * A corner side without the ends where the house's own wall stands well back from it, as beside a
 * main front that stands forward: filled, they would be fins. Null when no wall is near it at all.
 * Not for the main side, where such an end is as often a notch that the front closes.
 */
function trimmed(side: StreetSide, body: BodyAtSide): StreetSide | null {
  const { cornerBackM, pastEndM } = FRONT_KIT.join;
  const [left, right] = body.setBack(cornerBackM).map((m) => (m > pastEndM ? m : 0));
  if (left + right >= side.lengthM) return null;
  return left || right ? partOf(side, left, side.lengthM - right) : side;
}

/** A house on its way to a `HouseFront`: that, with what one more row of windows is held to. */
interface Attempt extends HouseFront {
  front: Front;
}

/** Whether `more`, with more rows than `own`, is short of a bay, the stair or the door for them. */
const lacksPart = (more: Attempt, own: Attempt): boolean =>
  more.front.bays < own.front.bays ||
  (isRaised(own.front) && !isRaised(more.front)) ||
  (hasDoor(own) && !hasDoor(more));

const hasDoor = ({ pieces }: BuiltFront): boolean =>
  [...pieces.values()].some(({ front }) =>
    front.indices.some((i) => front.faces[front.faceOf[i]].kind === FRONT_KIND.door)
  );

/**
 * The house with its fronts, or why it keeps today's shape. Where one more row of windows would
 * cost the front a bay, its stair or its door, it keeps its record's rows (`tall_floors_parts`).
 */
export function houseFront(build: FrontBuilder, h: House): HouseFront | NoHouseFront {
  const got = attempt(build, h, true);
  if ('fallback' in got) return got;
  let best = got;
  if (got.front.isParted) {
    const own = attempt(build, h, false);
    if (!('fallback' in own) && lacksPart(got, own))
      best = { ...own, retries: ['tall_floors_parts', ...own.retries] };
  }
  const { front: _, ...house } = best;
  return house;
}

/**
 * The house as `houseFront` gives it, its tall floors parted or not. A front that enters a
 * neighbour's building is tried once more with its door at the pavement, since `siteOf` looks for
 * neighbours only a metre out and a stair may go three, then with the end shortened that stands in
 * it. One with too many triangles is tried once more with its record's floors where they were tall
 * and it has more rows of windows for them, then without the low windows of its corner sides, then
 * with less on the whole of it. A corner side that cannot be built is left out rather than the main
 * front, which then starts again from its full record; one known to be at fault goes at once.
 * Throws what is not the house's shape at fault: `frontRows` holds that.
 */
function attempt(build: FrontBuilder, h: House, partsTallFirst: boolean): Attempt | NoHouseFront {
  const main = h.sides.find((s) => s.role === 'main');
  if (!main) return { fallback: 'failed', why: 'a record without a main side' };
  const groundM = baseOf(h.pieces, main);
  const meshes = h.pieces.map((p) => p.mesh);
  const place = (side: StreetSide) => {
    // its walls are those left once the ground of a stair is cleared
    const body = bodyAt(sideFrame(side), meshes, h.low);
    return { side, body, unfit: sideFallback(side, body, groundM) };
  };
  // a neighbour is held to today's shape of the house, whatever body it stands on
  const groundOf = ({ side, body }: { side: StreetSide; body: BodyAtSide }) => {
    const shape = (h.today ?? h.pieces).map((p) => p.mesh);
    return h.today || h.low ? () => bodyAt(sideFrame(side), shape).plan() : body.plan;
  };
  const placeWhole = (side: StreetSide) => {
    const placed = place(side);
    const others = h.sides.filter((s) => s !== side);
    const longer = runOn(side, placed.body, groundOf(placed), others, h.neighbours);
    return longer ? place(longer) : placed;
  };
  const whole = placeWhole(main);
  if (whole.unfit) return whole.unfit;
  const besides = h.sides.filter((s) => s.role === 'corner');
  // trimmed after it runs on, which it may do over a wall that is set back
  let corners = besides
    .map(placeWhole)
    .flatMap((p) => {
      const side = trimmed(p.side, p.body);
      return side ? [side === p.side ? p : place(side)] : [];
    })
    .filter((p) => !p.unfit);

  let own = whole;
  let record = h.record;
  let depthM: number | null = null;
  let hasCornerWindows = true;
  let partsTall = partsTallFirst;
  let retries: FrontRetry[] = corners.length < besides.length ? ['corner_left_out'] : [];
  const leaveOut = (isKept: (corner: typeof whole) => boolean): void => {
    corners = corners.filter(isKept);
    [own, record, depthM, retries] = [whole, h.record, null, ['corner_left_out']];
    [hasCornerWindows, partsTall] = [true, partsTallFirst];
  };
  const isNearMain = (roofM: number): boolean =>
    Math.abs(roofM - own.body.roofM!) <= FRONT_KIT.corner.sameRoofM;
  const siteAt = ({ side, body }: typeof whole): FrontSite =>
    siteOf(side, {
      groundM,
      // one roof edge round the corner, where the two are as good as one
      roofM: isNearMain(body.roofM!) ? own.body.roofM! : body.roofM!,
      roof: body.roof,
      depthM: depthM ?? body.depthM,
      neighbours: h.neighbours
    });
  for (;;) {
    const mainFront = frontOf(record, siteAt(own), { partsTall });
    const fronts = [
      { side: own.side, front: mainFront },
      ...corners.map((p) => {
        // under one roof edge the rows go on round the corner
        const mainFloors = isNearMain(p.body.roofM!) ? mainFront.floors : null;
        const front = frontOf(record, siteAt(p), { hasCornerWindows, partsTall, mainFloors });
        return { side: p.side, front };
      })
    ];
    const { pieces, today, low, lots, neighbours, otherLots } = h;
    const built = build({ pieces, today, low, fronts, lots, neighbours, otherLots });
    const [{ front }] = fronts;
    if (!('fallback' in built)) {
      const frame = sideFrame(own.side);
      const point = (u: number | null, zeroM: number | null): PavementPoint | null =>
        u === null || zeroM === null
          ? null
          : { lngLat: pavementPlace(own.side, frame, u), zeroM: groundM + zeroM };
      return {
        ...built,
        front,
        levelM: groundM,
        door: point(front.doorU, front.doorZeroM),
        garage: point(front.garageU, front.garageZeroM),
        retries
      };
    }
    const { fallback, why, side: atFault } = built;
    if (corners.some((p) => p.side === atFault)) {
      leaveOut((p) => p.side !== atFault);
      continue;
    }
    if (fallback === 'triangles' && fronts.some((f) => f.front.isParted)) {
      partsTall = false;
      retries.push('tall_floors');
      continue;
    }
    if (fallback === 'triangles' && fronts.some((f) => f.front.hasCornerWindows)) {
      hasCornerWindows = false;
      retries.push('corner_windows');
      continue;
    }
    const less = simpler(record);
    const short =
      fallback === 'neighbour' && !retries.includes('shortened')
        ? shortened(own.side, front, groundOf(own), neighbours)
        : null;
    if (fallback === 'neighbour' && depthM === null && isRaised(front)) {
      depthM = NO_STAIR_DEPTH_M;
      retries.push('door_lowered');
    } else if (short && !place(short).unfit) {
      own = place(short);
      retries.push('shortened');
    } else if (fallback === 'triangles' && !retries.includes('simpler') && less) {
      record = less;
      retries.push('simpler');
    } else if (corners.length) {
      leaveOut(() => false);
    } else return { fallback, why };
  }
}
