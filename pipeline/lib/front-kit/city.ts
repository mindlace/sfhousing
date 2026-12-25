// The fronts of every house of a run: the locked records and street sides, the buildings around
// each house, and the rows of `building-solids/fronts.parquet` with their counts.
import { ringArea, type Pt, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_TYPES } from '../../fronts-config.js';
import type { Duck } from '../duck.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import { boundsOf, NearIndex, polygonsOf } from '../near-index.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
import { frontToBlobs } from './blob.js';
import { contestOf, type HouseRoof } from './contest.js';
import {
  FRONT_RETRIES,
  houseFront,
  isTrap,
  type House,
  type HouseFront,
  type NoHouseFront
} from './house.js';
import { addedTriangles, FRONT_FALLBACKS, pieceKey, type FrontBuilder } from './join.js';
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
      '.body.clean_given_up',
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
      why: null,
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
 * One row a piece of each building with a record, blobs as base64, and the counts added to. A tower
 * and a building it stands in for have no row, whatever record is left of them. An error thrown
 * anywhere in a house's work gives it `failed`, before anything of it is counted; only one after
 * which the library cannot be trusted (`isTrap`) is thrown on, with the building's id.
 * `solids.fronts` and its `read`, `guessed` and `type` count the houses that got a front;
 * `fallback` those that keep today's shape; `body` what those with a front stand on: `no_lidar` is
 * today's shape without a contest, `clean_given_up` those of `today` whose front cannot be built on
 * the clean body the LiDAR allows.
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
  /** The house on its clean body; null where the LiDAR does not allow one. */
  const onClean = (
    h: House,
    side: StreetSide,
    roof: HouseRoof
  ): HouseFront | NoHouseFront | null => {
    try {
      const { pieces } = contestOf({ ...h, roof, side });
      return pieces && houseFront(city.build, { ...h, pieces, today: h.pieces });
    } catch (error) {
      // today's shape may do where the clean one does not
      if (isTrap(error)) throw error;
      return { fallback: 'failed', why: String(error) };
    }
  };
  const onBody = (bid: string, h: House) => {
    const roof = city.roofs?.of(bid);
    const side = h.sides.find((s) => s.role === 'main');
    if (!roof || !side) return { got: houseFront(city.build, h), body: 'no_lidar' as const };
    const clean = onClean(h, side, roof);
    if (clean && !('fallback' in clean)) return { got: clean, body: 'clean' as const };
    return { got: houseFront(city.build, h), body: 'today' as const, isGivenUp: !!clean };
  };
  const outcomeOf = (bid: string, own: ArtifactPiece[], record: FrontRecord) => {
    try {
      const sides = city.sides.get(bid) ?? [];
      const ownLots = own.flatMap(({ parcelId }) => (parcelId === null ? [] : [parcelId]));
      const { got, body, isGivenUp } = onBody(bid, {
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
      return 'fallback' in got ? got : { ...got, body, isGivenUp, columns: drawnColumns(got, own) };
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
    if (got.isGivenUp) counts['solids.fronts.body.clean_given_up']++;
    for (const retry of got.retries) counts[`solids.fronts.retry.${retry}`]++;
    counts['solids.fronts.untidied'] += got.untidied;
    counts['solids.fronts.added_triangles'] += sum;
    counts['solids.fronts.max_added'] = Math.max(counts['solids.fronts.max_added'], sum);
    counts['solids.fronts.added_mean_x10'] = Math.round(
      (10 * counts['solids.fronts.added_triangles']) / counts['solids.fronts']
    );
    return own.map((p, k) => ({ ...rowOf(p), ...got.columns[k] }));
  });
}
