// Every outline of both sides at the survey, and which of them belong together there.
import { translate, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { Duck } from '../duck.js';
import { keepEach } from '../kept.js';
import { clusterBuildings } from '../lidar/clusters.js';
import type { Footprint, Shift } from '../lidar/register.js';
import { groupOutlines, type OutlineGroup } from './groups.js';
import { fitInput, fitWork, matchWork, type Survey } from './kept.js';
import type { OutlineMove } from './moves.js';
import { isSure, localOffsets, type SurePlace, type Vec } from './offset.js';
import { byText, inTileOrder, loadShapes, sharedPairs } from './shared-ground.js';
import type { Mapped, Outlines } from './sources.js';

/** Where the move of an Overture outline comes from; `answer`: a reader's (moves.ts). */
export const MOVE_SOURCES = ['fit', 'city-match', 'guess', 'answer'] as const;
/** The move of an Overture outline, to 1 mm. */
export interface Move {
  dx: number;
  dy: number;
  source: (typeof MOVE_SOURCES)[number];
}

export interface Placed {
  overture: ReadonlyMap<string, MultiPoly>;
  city: ReadonlyMap<string, MultiPoly>;
  /** By Overture id. */
  moves: ReadonlyMap<string, Move>;
  /** By City outline. */
  offsets: ReadonlyMap<string, Vec>;
  groups: OutlineGroup[];
  /**
   * The ground each pair of the two sides shares, of one group or of two. It and the groups are of
   * the program's own places, before any reader's move.
   */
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
  { lidar, keeper, code }: Survey,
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
  function* items() {
    for (const members of inTileOrder([...clusters.values()], (c) => c[0].shape))
      yield { id: members[0].bid, input: fitInput(lidar, members) };
  }
  const made = await keepEach(keeper, {
    ...{ step: 'outline-fit', code, items: items(), work: fitWork(lidar) }
  });
  const shifts = new Map<string, Shift | null>();
  for (const members of clusters.values()) {
    const { shift } = made.read(members[0].bid);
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
async function matches(
  db: Duck,
  { keeper, code }: Survey,
  overture: Outlines,
  city: Outlines
): Promise<Map<string, Match>> {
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
  function* items() {
    for (const [id, { city: like }] of best)
      yield { id, input: { overture: overture.get(id)!.shape, city: like.shape } };
  }
  const made = await keepEach(keeper, {
    ...{ step: 'outline-match', code, items: items(), work: matchWork }
  });
  const found = new Map<string, Match>();
  for (const [id, { city: like }] of best) {
    const { match } = made.read(id);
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
  survey: Survey,
  overture: Outlines,
  city: Outlines
): Promise<Placed> {
  const shifts = await fits(db, survey, overture);
  const matchOf = await matches(db, survey, overture, city);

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

/** What `moveAsRead` did; every list in the order of the moves. */
export interface MovesReport {
  /** Each move that was made, and what it adds to the program's own, east and north. */
  moved: (Pick<OutlineMove, 'source' | 'outline' | 'dx' | 'dy'> & { step: Vec })[];
  /** Not made: the outline changed since somebody looked, or is not in the data. */
  stale: OutlineMove[];
}

/**
 * The outlines with each that a reader moved at the reader's place, reckoned from where it is
 * published. The groups and the other outlines stay as they were. `seen`: `seenHash` of one
 * outline as published, asked only about one that is there.
 */
export function moveAsRead(
  placed: Placed,
  published: { overture: Outlines; city: Outlines },
  readers: readonly OutlineMove[],
  seen: (source: OutlineMove['source'], outline: string) => string
): { placed: Placed; report: MovesReport } {
  const [overture, city] = [new Map(placed.overture), new Map(placed.city)];
  const [moves, offsets] = [new Map(placed.moves), new Map(placed.offsets)];
  const report: MovesReport = { moved: [], stale: [] };
  for (const move of readers) {
    const { source, outline, dx, dy } = move;
    const from = published[source].get(outline);
    if (!from || move.seen !== seen(source, outline)) {
      report.stale.push(move);
      continue;
    }
    const shape = translate(from.shape, dx, dy);
    let own: Vec;
    if (source === 'overture') {
      const before = placed.moves.get(outline)!;
      own = [before.dx, before.dy];
      overture.set(outline, shape);
      moves.set(outline, { dx, dy, source: 'answer' });
    } else {
      own = placed.offsets.get(outline)!;
      city.set(outline, shape);
      offsets.set(outline, [dx, dy]);
    }
    report.moved.push({ source, outline, dx, dy, step: [toMm(dx - own[0]), toMm(dy - own[1])] });
  }
  return { placed: { ...placed, overture, city, moves, offsets }, report };
}
