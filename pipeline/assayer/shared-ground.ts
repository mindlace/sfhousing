// The ground that the shapes of two buildings both stand on: one follows the points, and the other
// keeps the wall where the map has it. It is no fault of either, and `try` tells it.
import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import { fromPaths, ringArea, ringOps, toPaths } from '../../src/lib/solids/rings.js';
import type { Duck } from '../lib/duck.js';
import { everySolid } from '../lib/towers/items/place.js';
import { toFrame, type Point2, type Shape, type ShapeFile } from '../lib/towers/shape.js';
import type { TowerSite } from '../lib/towers/site.js';
import { PLAN_Z_M, readShape, type FolderShapes } from './buildings.js';
import { boundsOfRings, overlap, planAt, toCity, type Bounds } from './plans.js';

/** Less than this is no place to settle. */
const LEAST_M2 = 4;
const LEAST_WIDE_M = 0.3;
/** A place smaller than this is not counted as one: it is where two walls cross. */
const LEAST_PLACE_M2 = 0.5;
/** Clipper works to this many decimals of a metre. */
const DECIMALS = 6;
const { inflate } = ringOps(DECIMALS);
/** Half of the widest slit between two solids of a shape that are meant to adjoin. */
const SLIT_M = 0.01;

/** Another shape file whose solids stand on ground of this one's, at `PLAN_Z_M` over each one's own. */
export interface SharedGround {
  bid: string;
  /** Its shape file's name. */
  name: string;
  m2: number;
  /** On average: of a strip with the same area and the same length of edge. */
  widthM: number;
  /** How many pieces the ground is in. */
  places: number;
  /** Round all of them, in the frame of this building's file. */
  bounds: Bounds;
  /** From where to where both stand there, over this building's ground; null when at no height. */
  heights: [number, number] | null;
}

const areaOf = (rings: readonly Point2[][]): number =>
  rings.reduce((sum, ring) => sum + ringArea(ring), 0);

/** Without the slits, which have no ground to speak of, and part a place or double its edge. */
const closed = (rings: Point2[][]): Point2[][] => inflate(inflate(rings, SLIT_M), -SLIT_M);

function common(a: readonly Point2[][], b: readonly Point2[][]): Point2[][] {
  const [of, by] = [toPaths([...a]), toPaths([...b])];
  return fromPaths(booleanOpD(ClipType.Intersection, of, by, FillRule.NonZero, DECIMALS));
}

function widthOf(rings: readonly Point2[][], m2: number): number {
  const edge = rings.reduce(
    (sum, ring) =>
      sum +
      ring.reduce((round, [x, y], i) => {
        const [toX, toY] = ring[(i + 1) % ring.length];
        return round + Math.hypot(toX - x, toY - y);
      }, 0),
    0
  );
  // the short side of the rectangle with that area and that edge
  const half = edge / 2;
  return (half - Math.sqrt(Math.max(half * half - 4 * m2, 0))) / 2;
}

/** The heights at which a solid begins, ends or has a level. */
export function heightsOf(solid: Shape['solids'][number]): number[] {
  if ('box' in solid) return [solid.box[2], solid.box[5]];
  if ('bar' in solid) return [solid.bar.from[2], solid.bar.to[2]];
  if ('faces' in solid) return solid.faces.flatMap(({ ring }) => ring.map((corner) => corner[2]));
  return solid.levels.map((level) => level.z);
}

/**
 * From where to where the shape stands on most of the ground, up and down from `PLAN_Z_M` without a
 * gap, over its own ground. `place` puts the shape's points into the ground's frame.
 */
function standsFromTo(
  shape: Shape,
  place: (point: Point2) => Point2,
  ground: readonly Point2[][]
): [number, number] {
  const heights = [...new Set(everySolid(shape).flatMap(heightsOf))].sort((a, b) => a - b);
  const m2 = areaOf(ground);
  const stands = (z: number) => {
    const plan = planAt(shape, z).map((ring) => ring.map(place));
    return areaOf(common(plan, ground)) >= m2 / 2;
  };
  const above = heights.findIndex((z) => z > PLAN_Z_M);
  let [low, high] = [above - 1, above];
  while (high + 1 < heights.length && stands((heights[high] + heights[high + 1]) / 2)) high++;
  while (low > 0 && stands((heights[low - 1] + heights[low]) / 2)) low--;
  return [heights[low], heights[high]];
}

/** How high each building's ground is, of those that the data has one of. */
export async function groundsOf(db: Duck, bids: readonly string[]): Promise<Map<string, number>> {
  if (!bids.length) return new Map();
  const listed = bids.map((bid) => `'${bid.replaceAll("'", "''")}'`).join();
  const rows = await db.all<{ bid: string; ground_m: number }>(
    `SELECT bid, ground_m::DOUBLE AS ground_m FROM bx_roofs
     WHERE bid IN (${listed}) AND ground_m IS NOT NULL`
  );
  return new Map(rows.map((row) => [row.bid, row.ground_m]));
}

/**
 * The other files of the folder whose shapes stand on ground of this one's, the widest first, and
 * the names of the neighbours' files that cannot be read as they are now: others write them.
 */
export async function sharedGround(
  db: Duck,
  towersDir: string,
  { files, unread }: Omit<FolderShapes, 'all'>,
  file: ShapeFile,
  site: TowerSite
): Promise<{ shared: SharedGround[]; unread: string[] }> {
  const beside = new Set(site.neighbours.map((neighbour) => neighbour.bid));
  const passedOver = [...unread].filter(([bid]) => beside.has(bid)).map(([, name]) => name);
  const own = planAt(file.shape, PLAN_Z_M);
  const ownInCity = boundsOfRings(own.map((ring) => ring.map((p) => toCity(file.frame, p))));
  if (!ownInCity) return { shared: [], unread: passedOver };

  const found: { shared: SharedGround; theirs: [number, number]; ours: [number, number] }[] = [];
  for (const [bid, { name, ground }] of files) {
    if (bid === file.bid || !ground || !overlap(ground, ownInCity)) continue;
    let other: ShapeFile;
    try {
      other = readShape(towersDir, name);
    } catch {
      passedOver.push(name);
      continue;
    }
    const place = (point: Point2) => toFrame(file.frame, toCity(other.frame, point));
    const plan = planAt(other.shape, PLAN_Z_M).map((ring) => ring.map(place));
    const rings = common(own, plan);
    const m2 = areaOf(rings);
    const whole = closed(rings);
    const widthM = widthOf(whole, m2);
    const bounds = boundsOfRings(rings);
    if (m2 < LEAST_M2 || widthM < LEAST_WIDE_M || !bounds) continue;
    const places = whole.filter((ring) => ringArea(ring) >= LEAST_PLACE_M2).length;
    found.push({
      shared: { bid, name, m2, widthM, places, bounds, heights: null },
      theirs: standsFromTo(other.shape, place, rings),
      ours: standsFromTo(file.shape, (point) => point, rings)
    });
  }

  const grounds = await groundsOf(
    db,
    found.map(({ shared }) => shared.bid)
  );
  const shared = found.map(({ shared, theirs, ours }): SharedGround => {
    const higherM = (grounds.get(shared.bid) ?? site.groundM) - site.groundM;
    const from = Math.max(ours[0], theirs[0] + higherM);
    const to = Math.min(ours[1], theirs[1] + higherM);
    return { ...shared, heights: from < to ? [from, to] : null };
  });
  // near enough as wide are as wide, for the order alone
  const rank = ({ widthM }: SharedGround) => Math.round(widthM * 100);
  shared.sort((a, b) => rank(b) - rank(a) || b.m2 - a.m2 || (a.bid < b.bid ? -1 : 1));
  return { shared, unread: passedOver.sort() };
}
