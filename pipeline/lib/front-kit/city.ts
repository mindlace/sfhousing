// The fronts of every house of a run: the locked records and street sides, the buildings around
// each house, and the rows of `building-solids/fronts.parquet` with their counts.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { ringArea, type Pt, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_TYPES } from '../../fronts-config.js';
import type { Duck } from '../duck.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import { boundsOf, NearIndex, polygonsOf } from '../near-index.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
import { frontToBlobs } from './blob.js';
import { contestOf, KEPT_REASONS, type HouseRoof, type KeptReason } from './contest.js';
import {
  FRONT_RETRIES,
  houseFront,
  isTrap,
  type House,
  type HouseFront,
  type NoHouseFront
} from './house.js';
import { addedTriangles, FRONT_FALLBACKS, pieceKey, type FrontBuilder } from './join.js';
import { RAISED_DOOR_TYPES } from './layouts.js';
import { recordAtStair } from './measured-stair.js';
import type { RoofSurvey } from './roof-survey.js';

export const FRONT_COLUMNS = `{parcel_id: 'VARCHAR', bid: 'VARCHAR', ordinal: 'INTEGER',
  type: 'VARCHAR', source: 'VARCHAR', fallback: 'VARCHAR', why: 'VARCHAR',
  added_triangles: 'INTEGER', level_m: 'DOUBLE', body: 'VARCHAR',
  body_vertices: 'VARCHAR', body_indices: 'VARCHAR',
  front_vertices: 'VARCHAR', front_indices: 'VARCHAR', front_faces: 'VARCHAR',
  door_lng: 'DOUBLE', door_lat: 'DOUBLE', door_zero_m: 'DOUBLE',
  garage_lng: 'DOUBLE', garage_lat: 'DOUBLE', garage_zero_m: 'DOUBLE'}`;
export const FRONT_BLOBS = [
  'body_vertices',
  'body_indices',
  'front_vertices',
  'front_indices',
  'front_faces'
] as const;

/** A kit front reaches less than this from its line, and looks this far beside it. */
const NEAR_M = 10;
const CELL_M = 25;

/** Outlines, EPSG:7131, by where they stand: each its outer ring, then its holes. */
export class Outlines {
  private readonly shapes = new Map<string, Ring[][]>();
  /** The shapes read that are no polygon: no front is held clear of them. */
  notPolygons = 0;
  private readonly index = new NearIndex<Ring[]>(CELL_M);

  add(id: string, rings: Ring[]): void {
    this.index.add(id, boundsOf(rings[0]), rings);
    const own = this.shapes.get(id);
    if (own) own.push(rings);
    else this.shapes.set(id, [rings]);
  }

  /** One id's own polygons. */
  of(id: string): Ring[][] {
    return this.shapes.get(id) ?? [];
  }

  /** The outlines within `NEAR_M` of any of a building's sides, less those named. */
  near(own: readonly string[], sides: readonly StreetSide[]): Ring[][] {
    return this.index.near(
      sides.map((side) => boundsOf([side.a, side.b], NEAR_M)),
      own
    );
  }
}

async function readOutlines(db: Duck, table: string, id: string): Promise<Outlines> {
  const all = new Outlines();
  const rows = await db.all<{ id: string; g: string }>(
    `SELECT ${id} AS id, ST_AsGeoJSON(geom) AS g FROM ${table} ORDER BY ${id}`
  );
  for (const { id: own, g } of rows) {
    const polygons = polygonsOf(g);
    if (!polygons) all.notPolygons++;
    for (const polygon of polygons ?? []) {
      const rings = polygon.map((ring) => ring.map(([x, y]): Pt => [x, y]));
      if (rings.length && ringArea(rings[0]) !== 0) all.add(own, rings);
    }
  }
  return all;
}

/** Every building's outline from the `buildings` table of `loadSolidsDb`. */
export const readNeighbours = (db: Duck): Promise<Outlines> => readOutlines(db, 'buildings', 'bid');
/** Every lot's from its `parcels` table. */
export const readLots = (db: Duck): Promise<Outlines> => readOutlines(db, 'parcels', 'id');

export interface CityFronts {
  records: ReadonlyMap<string, FrontRecord>;
  sides: ReadonlyMap<string, readonly StreetSide[]>;
  neighbours: Outlines;
  lots: Outlines;
  build: FrontBuilder;
  /** The LiDAR's roofs. Without them every house stands on today's shape. */
  roofs?: RoofSurvey | null;
}

/** The counts `solids` prints, each from 0; `added_mean_x10` is filled in at the end. */
export function emptyFrontCounts(): Record<string, number> {
  return Object.fromEntries(
    [
      '',
      '.read',
      '.guessed',
      ...FRONT_TYPES.map((t) => `.type.${t}`),
      ...FRONT_FALLBACKS.map((f) => `.fallback.${f}`),
      ...FRONT_RETRIES.map((r) => `.retry.${r}`),
      '.body.clean',
      '.body.today',
      '.body.no_lidar',
      ...KEPT_REASONS.map((k) => `.body.today_${k}`),
      '.body.today_given_up',
      '.body.false_front',
      '.stair_cleared',
      '.stair_moved_door',
      '.stair_given',
      '.stair_not_drawn',
      '.stair_missed',
      '.untidied',
      '.added_triangles',
      '.added_mean_x10',
      '.max_added'
    ].map((key) => [`solids.fronts${key}`, 0])
  );
}

const byBid = (pieces: readonly ArtifactPiece[]): Map<string, ArtifactPiece[]> => {
  const out = new Map<string, ArtifactPiece[]>();
  for (const p of pieces) {
    const own = out.get(p.bid);
    if (own) own.push(p);
    else out.set(p.bid, [p]);
  }
  return out;
};

/** The ground of a stair before the front line, and the house's record with its door there. */
interface MeasuredStair {
  ground: Ring[];
  record: FrontRecord;
}

/** A house's fronts, or why there are none, on the body that it stands on. */
interface OnBody {
  got: ReturnType<typeof builtFront>;
  body: 'clean' | 'today' | 'no_lidar';
  /** Why the clean body does not do, and the words of what went wrong on it. */
  kept?: KeptReason | 'given_up' | null;
  why?: string;
  hasFalseFront?: boolean;
}

/**
 * With its low ground given up and its door at the stair there where a front can be built so; else
 * with its door as recorded; else on the whole of its body.
 */
function builtFront(
  build: FrontBuilder,
  h: House,
  stair?: MeasuredStair
): (HouseFront & { on: MeasuredStair | null }) | NoHouseFront {
  if (stair) {
    const { ground, record } = stair;
    for (const own of record === h.record ? [record] : [record, h.record]) {
      const got = houseFront(build, { ...h, low: ground, record: own });
      if (!('fallback' in got)) return { ...got, on: { ground, record: own } };
    }
  }
  const got = houseFront(build, h);
  return 'fallback' in got ? got : { ...got, on: null };
}

/** What a house with its fronts gives to its rows, by piece. */
function drawnColumns(got: HouseFront, own: readonly ArtifactPiece[]) {
  const added = addedTriangles(got, own);
  const places = {
    level_m: got.levelM,
    door_lng: got.door?.lngLat[0],
    door_lat: got.door?.lngLat[1],
    door_zero_m: got.door?.zeroM,
    garage_lng: got.garage?.lngLat[0],
    garage_lat: got.garage?.lngLat[1],
    garage_zero_m: got.garage?.zeroM
  };
  return own.map((p) => {
    const key = pieceKey(p);
    const { body, front } = got.pieces.get(key)!;
    const [bodyBlobs, frontBlobs] = [solidToBlobs(body), frontToBlobs(front)];
    return {
      fallback: null,
      added_triangles: added.get(key)!,
      ...places,
      body_vertices: bodyBlobs.vertices.toString('base64'),
      body_indices: bodyBlobs.indices.toString('base64'),
      front_vertices: frontBlobs.vertices.toString('base64'),
      front_indices: frontBlobs.indices.toString('base64'),
      front_faces: frontBlobs.faces.toString('base64')
    };
  });
}

/**
 * One row a piece of each building with a record, blobs as base64, and the counts added to; the
 * buildings in the order of their ids. A tower and a building it stands in for have no row,
 * whatever record is left of them. An error thrown anywhere in a house's work gives it `failed`,
 * before anything of it is counted; only one after which the library cannot be trusted (`isTrap`)
 * is thrown on, with the building's id.
 * `solids.fronts` and its `read`, `guessed` and `type` count the houses that got a front;
 * `fallback` those that keep today's shape; `body` what those with a front stand on: `no_lidar` is
 * today's shape without a contest, `today` the same after one, in as many parts as there are
 * reasons (`KEPT_REASONS`, and `given_up` where no front can be built on the clean body, which the
 * row's `why` then tells). `false_front` are those of `clean` with today's street wall.
 * `stair_cleared` are the houses whose body gave up a low part before the front line; of the
 * guessed ones among them, `stair_moved_door` had their door elsewhere and `stair_given` no stair.
 * `stair_not_drawn` are those of them whose front has no stair all the same, and `stair_missed` the
 * guessed ones among these of a type that can have one.
 */
export function frontRows(
  city: CityFronts,
  pieces: readonly ArtifactPiece[],
  lots: ReadonlyMap<string, Ring[][]>,
  counts: Record<string, number>
): Record<string, unknown>[] {
  const houses = [...byBid(pieces)].flatMap(([bid, own]) => {
    const record = city.records.get(bid);
    const isHouse = record && !own.some((p) => p.method === 'modelled' || p.replaced);
    return isHouse ? [{ bid, own, record }] : [];
  });
  // In the order of the ids, as the survey holds its blocks: the pieces come in that of their lots,
  // and a batch that lay in two blocks would have both read again and again.
  houses.sort((a, b) => (a.bid < b.bid ? -1 : 1));
  /** The house on its clean body, or why not: what the contest says, or what went wrong. */
  const onClean = (
    h: House,
    side: StreetSide,
    roof: HouseRoof,
    stair?: MeasuredStair
  ): Pick<OnBody, 'kept' | 'why' | 'hasFalseFront'> & {
    got: Exclude<OnBody['got'], NoHouseFront> | null;
  } => {
    const givenUp = (why: string) => ({ got: null, kept: 'given_up' as const, why });
    try {
      const { pieces, kept, withoutFalseFront } = contestOf({ ...h, roof, side });
      if (!pieces) return { got: null, kept: kept! };
      const on = (own: ArtifactPiece[]) =>
        builtFront(city.build, { ...h, pieces: own, today: h.pieces }, stair);
      const first = on(pieces);
      // a shorter front does not take off the whole street wall: what it leaves would stand alone
      const isLeftOver =
        withoutFalseFront && !('fallback' in first) && first.retries.includes('shortened');
      const got = isLeftOver ? on(withoutFalseFront) : first;
      if ('fallback' in got) return givenUp(got.why);
      return { got, hasFalseFront: withoutFalseFront !== null && !isLeftOver };
    } catch (error) {
      // today's shape may do where the clean one does not
      if (isTrap(error)) throw error;
      return givenUp(String(error));
    }
  };
  const onBody = (bid: string, h: House): OnBody => {
    const roof = city.roofs?.of(bid);
    const side = h.sides.find((s) => s.role === 'main');
    if (!roof || !side) return { got: builtFront(city.build, h), body: 'no_lidar' };
    const { low } = roof;
    const stair = low
      ? {
          ground: low.ground,
          record: recordAtStair(h.record, { lengthM: side.lengthM, middleU: low.middleU })
        }
      : undefined;
    const { got, ...rest } = onClean(h, side, roof, stair);
    if (got) return { got, body: 'clean', ...rest };
    return { got: builtFront(city.build, h, stair), body: 'today', ...rest };
  };
  const outcomeOf = (bid: string, own: ArtifactPiece[], record: FrontRecord) => {
    try {
      const sides = city.sides.get(bid) ?? [];
      const ownLots = own.flatMap(({ parcelId }) => (parcelId === null ? [] : [parcelId]));
      const { got, why, ...on } = onBody(bid, {
        record,
        sides,
        pieces: own,
        lots: new Map(
          ownLots.flatMap((lot): [string, Ring[]][] => {
            const polygons = lots.get(lot);
            return polygons ? [[lot, polygons.flat()]] : [];
          })
        ),
        neighbours: city.neighbours.near([bid], sides).map(([outer]) => outer),
        otherLots: city.lots.near(ownLots, sides)
      });
      if ('fallback' in got) return got;
      const columns = drawnColumns(got, own);
      return { ...got, ...on, why: why ? `clean body: ${why}` : null, columns };
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      if (isTrap(error)) throw new Error(`building ${bid}: ${why}`, { cause: error });
      return { fallback: 'failed' as const, why };
    }
  };
  return houses.flatMap(({ bid, own, record }): Record<string, unknown>[] => {
    const got = outcomeOf(bid, own, record);
    const rowOf = (p: ArtifactPiece) => ({
      parcel_id: p.parcelId,
      bid,
      ordinal: p.ordinal,
      type: record.type,
      source: record.source,
      body: 'body' in got && got.body === 'clean' ? 'clean' : 'today'
    });
    if ('fallback' in got) {
      const { fallback, why } = got;
      counts[`solids.fronts.fallback.${fallback}`]++;
      return own.map((p) => ({ ...rowOf(p), fallback, why, added_triangles: 0 }));
    }
    const sum = got.columns.reduce((s, c) => s + c.added_triangles, 0);
    counts['solids.fronts']++;
    counts[`solids.fronts.${record.source}`]++;
    counts[`solids.fronts.type.${record.type}`]++;
    counts[`solids.fronts.body.${got.body}`]++;
    if (got.kept) counts[`solids.fronts.body.today_${got.kept}`]++;
    if (got.hasFalseFront) counts['solids.fronts.body.false_front']++;
    if (got.on) {
      const { doorSide, stair } = got.on.record;
      counts['solids.fronts.stair_cleared']++;
      if (doorSide !== record.doorSide) counts['solids.fronts.stair_moved_door']++;
      if (stair !== record.stair) counts['solids.fronts.stair_given']++;
      const hasStair = [...got.pieces.values()].some(({ front }) =>
        front.faces.some((f) => f.kind === FRONT_KIND.steps)
      );
      if (!hasStair) {
        counts['solids.fronts.stair_not_drawn']++;
        if (record.source === 'guessed' && RAISED_DOOR_TYPES.has(record.type))
          counts['solids.fronts.stair_missed']++;
      }
    }
    for (const retry of got.retries) counts[`solids.fronts.retry.${retry}`]++;
    counts['solids.fronts.untidied'] += got.untidied;
    counts['solids.fronts.added_triangles'] += sum;
    counts['solids.fronts.max_added'] = Math.max(counts['solids.fronts.max_added'], sum);
    counts['solids.fronts.added_mean_x10'] = Math.round(
      (10 * counts['solids.fronts.added_triangles']) / counts['solids.fronts']
    );
    return own.map((p, k) => ({ ...rowOf(p), ...got.columns[k], why: got.why }));
  });
}
