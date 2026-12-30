// Every outline of both sides at the survey, and which of them belong together there.
import { translate, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import { clusterBuildings } from '../lidar/clusters.js';
import {
  registerCluster,
  registrationBbox,
  type Footprint,
  type Shift
} from '../lidar/register.js';
import type { LidarMosaic } from '../lidar/mosaic.js';
import { groupOutlines, type OutlineGroup } from './groups.js';
import { isSure, localOffsets, matchOutlines, type SurePlace, type Vec } from './offset.js';
import { byText, inTileOrder, loadShapes, sharedPairs } from './shared-ground.js';
import type { Mapped, Outlines } from './sources.js';

/** The move of an Overture outline, to 1 mm. */
export interface Move {
  dx: number;
  dy: number;
  source: 'fit' | 'city-match' | 'guess';
}

export interface Placed {
  overture: ReadonlyMap<string, MultiPoly>;
  city: ReadonlyMap<string, MultiPoly>;
  /** By Overture id. */
  moves: ReadonlyMap<string, Move>;
  /** By City outline. */
  offsets: ReadonlyMap<string, Vec>;
  groups: OutlineGroup[];
  /** The ground each pair of the two sides shares, of one group or of two. */
  common: { overture: string; city: string; m2: number }[];
  /** The sure buildings that the offsets come from. */
  sure: number;
}

const toMm = (m: number): number => Math.round(m * 1000) / 1000 + 0;

/**
 * The fit of each building's cluster, as `boxes` makes it; null where nothing can be read. The
 * database must hold the mapped buildings and their pieces (50_clip.sql).
 */
async function fits(
  db: Duck,
  lidar: LidarMosaic | null,
  overture: Outlines
): Promise<Map<string, Shift | null>> {
  const rows = await db.all<{ bid: string; h: number; b: number; hs: number }>(
    'SELECT bid, height_m AS h, base_m AS b, hs FROM buildings ORDER BY bid'
  );
  const clusterOf = await clusterBuildings(db);
  const clusters = new Map<string, Footprint[]>();
  for (const { bid, h, b, hs } of rows) {
    const footprint = { bid, shape: overture.get(bid)!.shape, heightM: h, baseM: b, hs };
    const id = clusterOf.get(bid) ?? bid;
    clusters.set(id, [...(clusters.get(id) ?? []), footprint]);
  }
  const shifts = new Map<string, Shift | null>();
  for (const members of inTileOrder([...clusters.values()], (c) => c[0].shape)) {
    const w = lidar?.window(registrationBbox(members)) ?? null;
    const shift = registerCluster(w, members);
    for (const { bid } of members) shifts.set(bid, shift);
  }
  return shifts;
}

interface Match {
  city: string;
  move: Vec;
  share: number;
}

/** Each Overture outline's City one: of all it lies on, the one most alike, both as mapped. */
async function matches(db: Duck, overture: Outlines, city: Outlines): Promise<Map<string, Match>> {
  const best = new Map<string, { city: Mapped; share: number }>();
  for (const { overture: id, city: other, m2 } of await commonOf(
    db,
    shapesOf(overture),
    shapesOf(city)
  )) {
    const share = m2 / (overture.get(id)!.areaM2 + city.get(other)!.areaM2 - m2);
    const held = best.get(id);
    // the pairs come by City id, so of two alike the first stays
    if (!held || share > held.share) best.set(id, { city: city.get(other)!, share });
  }
  const found = new Map<string, Match>();
  for (const [id, { city: like }] of best) {
    const match = matchOutlines(overture.get(id)!.shape, like.shape);
    if (match) found.set(id, { city: like.id, move: match.move, share: match.share });
  }
  return found;
}

const shapesOf = (side: Outlines): ReadonlyMap<string, MultiPoly> =>
  new Map([...side].map(([id, { shape }]) => [id, shape]));

/** The pairs of both sides with ground in common, by the Overture id, then the City's. */
async function commonOf(
  db: Duck,
  overture: ReadonlyMap<string, MultiPoly>,
  city: ReadonlyMap<string, MultiPoly>
): Promise<Placed['common']> {
  const [o, c] = [overture, city].map((side) => [...side.keys()].sort(byText));
  await loadShapes(
    db,
    'pl_overture',
    o.map((id) => overture.get(id)!)
  );
  await loadShapes(
    db,
    'pl_city',
    c.map((id) => city.get(id)!)
  );
  const pairs = await sharedPairs(db, 'pl_overture', 'pl_city');
  await db.run('DROP TABLE pl_overture; DROP TABLE pl_city');
  return pairs.map(({ a, b, m2 }) => ({ overture: o[a], city: c[b], m2 }));
}

/**
 * An Overture outline moves by its cluster's fit, else by its match and the City's offset there,
 * else by the cluster's guess, or not at all without a survey.
 */
function moveOf(
  shift: Shift | null,
  match: Match | undefined,
  offsetOf: (id: string) => Vec
): Move {
  if (shift?.source !== 'fit' && match) {
    const [east, north] = offsetOf(match.city);
    return {
      dx: toMm(match.move[0] + east),
      dy: toMm(match.move[1] + north),
      source: 'city-match'
    };
  }
  return {
    dx: toMm(shift?.dx ?? 0),
    dy: toMm(shift?.dy ?? 0),
    source: shift?.source === 'fit' ? 'fit' : 'guess'
  };
}

const START: Vec = [...OUTLINES.startOffsetM];

/**
 * Both sides at the survey. The groups are made twice: with every City outline at startOffsetM,
 * only to find the sure buildings, then with each at the offset of its place.
 */
export async function placeOutlines(
  db: Duck,
  lidar: LidarMosaic | null,
  overture: Outlines,
  city: Outlines
): Promise<Placed> {
  const shifts = await fits(db, lidar, overture);
  const matchOf = await matches(db, overture, city);

  const at = async (offsetOf: (id: string) => Vec) => {
    const moves = new Map(
      [...overture.keys()].map((id) => [
        id,
        moveOf(shifts.get(id) ?? null, matchOf.get(id), offsetOf)
      ])
    );
    const placed = {
      overture: new Map(
        [...overture].map(([id, { shape }]) => {
          const { dx, dy } = moves.get(id)!;
          return [id, translate(shape, dx, dy)];
        })
      ),
      city: new Map([...city].map(([id, { shape }]) => [id, translate(shape, ...offsetOf(id))]))
    };
    const common = await commonOf(db, placed.overture, placed.city);
    const groups = groupOutlines([...overture.values()], [...city.values()], common);
    return { ...placed, moves, common, groups };
  };

  const first = await at(() => START);
  const groupOf = new Map(first.groups.flatMap((g) => g.city.map((id) => [id, g.id])));
  const sure: SurePlace[] = [];
  for (const { id, kind, overture: ids, city: pieces } of first.groups) {
    const [shift, match] = [shifts.get(ids[0]) ?? null, matchOf.get(ids[0])];
    if (!shift || !match || !pieces.includes(match.city)) continue;
    if (isSure(kind, shift, match.share))
      sure.push({
        at: city.get(match.city)!.at,
        group: id,
        offset: [shift.dx - match.move[0], shift.dy - match.move[1]]
      });
  }
  const local = localOffsets(
    [...city.values()].map(({ id, at }) => ({ id, at, group: groupOf.get(id)! })),
    sure,
    OUTLINES.nearest
  );
  const offsets = new Map(
    [...city.keys()].map((id) => [id, (local.get(id) ?? START).map(toMm) as Vec])
  );
  return { ...(await at((id) => offsets.get(id)!)), offsets, sure: sure.length };
}
