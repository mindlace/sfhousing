// The fronts of every house of a run: the locked records and street sides, the buildings around each
// house, and the rows of `building-solids/fronts.parquet` with their counts.
import { ringArea, type Pt, type Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_TYPES } from '../../fronts-config.js';
import type { Duck } from '../duck.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
import { frontToBlobs } from './blob.js';
import { FRONT_RETRIES, houseFront, isTrap, type HouseFront } from './house.js';
import { addedTriangles, FRONT_FALLBACKS, pieceKey, type FrontBuilder } from './join.js';

/** What the kit had no type for, beside `FRONT_FALLBACKS`. */
export const FRONT_OUTCOMES = [...FRONT_FALLBACKS, 'no_kit'] as const;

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

type Bounds = [west: number, south: number, east: number, north: number];
const boundsOf = (ring: readonly Pt[], pastM: number): Bounds => {
  const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
  return [
    Math.min(...xs) - pastM,
    Math.min(...ys) - pastM,
    Math.max(...xs) + pastM,
    Math.max(...ys) + pastM
  ];
};

/** Outlines, EPSG:7131, by where they stand: each its outer ring, then its holes. */
export class Outlines {
  private readonly cells = new Map<string, { id: string; rings: Ring[]; bounds: Bounds }[]>();

  add(id: string, rings: Ring[]): void {
    const outline = { id, rings, bounds: boundsOf(rings[0], 0) };
    for (const cell of this.cellsOf(outline.bounds)) {
      const held = this.cells.get(cell);
      if (held) held.push(outline);
      else this.cells.set(cell, [outline]);
    }
  }

  /** The outlines within `NEAR_M` of any of a building's sides, less those named. */
  near(own: readonly string[], sides: readonly StreetSide[]): Ring[][] {
    const found = new Set<Ring[]>();
    for (const side of sides) {
      const [w, s, e, n] = boundsOf([side.a, side.b], NEAR_M);
      for (const cell of this.cellsOf([w, s, e, n]))
        for (const { id, rings, bounds } of this.cells.get(cell) ?? [])
          if (
            !own.includes(id) &&
            bounds[0] <= e &&
            bounds[2] >= w &&
            bounds[1] <= n &&
            bounds[3] >= s
          )
            found.add(rings);
    }
    return [...found];
  }

  private cellsOf([w, s, e, n]: Bounds): string[] {
    const cells: string[] = [];
    for (let i = Math.floor(w / CELL_M); i <= Math.floor(e / CELL_M); i++)
      for (let k = Math.floor(s / CELL_M); k <= Math.floor(n / CELL_M); k++)
        cells.push(`${i},${k}`);
    return cells;
  }
}

async function readOutlines(db: Duck, table: string, id: string): Promise<Outlines> {
  const all = new Outlines();
  const rows = await db.all<{ id: string; g: string }>(
    `SELECT ${id} AS id, ST_AsGeoJSON(geom) AS g FROM ${table} ORDER BY ${id}`
  );
  for (const { id: own, g } of rows) {
    const shape = JSON.parse(g) as { type: string; coordinates: unknown };
    if (shape.type !== 'Polygon' && shape.type !== 'MultiPolygon') continue;
    const polygons = (
      shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates
    ) as number[][][][];
    for (const polygon of polygons) {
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
}

/** The counts `solids` prints, each from 0; `added_mean_x10` is filled in at the end. */
export function emptyFrontCounts(): Record<string, number> {
  return Object.fromEntries(
    [
      '',
      '.read',
      '.guessed',
      ...FRONT_TYPES.map((t) => `.type.${t}`),
      ...FRONT_OUTCOMES.map((f) => `.fallback.${f}`),
      ...FRONT_RETRIES.map((r) => `.retry.${r}`),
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
 * anywhere in a house's work gives it `failed`, before anything of it is counted; only one after which
 * the library cannot be trusted (`isTrap`) is thrown on. `solids.fronts` and its `read`, `guessed` and
 * `type` count the houses that got a front; `fallback` those that keep today's shape.
 */
export function frontRows(
  city: CityFronts,
  pieces: readonly ArtifactPiece[],
  lots: ReadonlyMap<string, Ring[][]>,
  counts: Record<string, number>
): Record<string, unknown>[] {
  const outcomeOf = (bid: string, own: ArtifactPiece[], record: FrontRecord) => {
    try {
      const sides = city.sides.get(bid) ?? [];
      const ownLots = own.flatMap(({ parcelId }) => (parcelId === null ? [] : [parcelId]));
      const got = houseFront(city.build, {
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
      return 'fallback' in got ? got : { retries: got.retries, columns: drawnColumns(got, own) };
    } catch (error) {
      if (isTrap(error)) throw error;
      const why = error instanceof Error ? error.message : String(error);
      return { fallback: 'failed' as const, why };
    }
  };
  return [...byBid(pieces)].flatMap(([bid, own]): Record<string, unknown>[] => {
    const record = city.records.get(bid);
    if (!record || own.some((p) => p.method === 'modelled' || p.replaced)) return [];
    const got = outcomeOf(bid, own, record);
    const rowOf = (p: ArtifactPiece) => ({
      parcel_id: p.parcelId,
      bid,
      ordinal: p.ordinal,
      type: record.type,
      source: record.source,
      body: 'today'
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
    for (const retry of got.retries) counts[`solids.fronts.retry.${retry}`]++;
    counts['solids.fronts.added_triangles'] += sum;
    counts['solids.fronts.max_added'] = Math.max(counts['solids.fronts.max_added'], sum);
    counts['solids.fronts.added_mean_x10'] = Math.round(
      (10 * counts['solids.fronts.added_triangles']) / counts['solids.fronts']
    );
    return own.map((p, k) => ({ ...rowOf(p), ...got.columns[k] }));
  });
}
