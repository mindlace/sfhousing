// What the towers command reads of a building: its lots, ground, footprint and neighbours, and
// the shape the map draws of it today, from the same tables and assembly `solids` runs.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { GRID_SIZE } from '../../src/lib/data/mesh-grid.js';
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import { openDuck, type Duck } from '../lib/duck.js';
import { boxesLockProblem } from '../lib/lidar/artifact.js';
import { canonicalJson, readLock, verifyRaw } from '../lib/lock.js';
import { roofFitsFileOf } from '../lib/roofs/artifact.js';
import { assemblePiecesCounting, type ArtifactPiece } from '../lib/solids/assemble.js';
import { SOLIDS_ID } from '../lib/solids/artifact.js';
import { createCutter, createFrontsUnion } from '../lib/solids/cut.js';
import type { FitRow } from '../lib/solids/fitted.js';
import type { Point2, ShapeFile } from '../lib/towers/shape.js';
import { treeHash } from '../lib/version.js';
import {
  fitsOf,
  loadSolidsDb,
  lotsOf,
  renderRows,
  roofFitsProblem,
  type SolidsCommandOpts
} from './solids.js';

/** A building drawn this tall is a tower: the rise the boxes slice into slabs (BOXES). */
export const TOWER_M = 40;
/** Buildings this near the footprint are neighbours: as far out as the points are read. */
const NEIGHBOUR_M = 12;
/** Half the width of the EPSG:3857 square, in its metres. */
const HALF_WORLD_M = 20037508.342789244;

/** The tables a building is read from, and what they are made of beside the lock's files. */
const CITY_TABLES = {
  buildings: 'bid, geom',
  parcels: 'id, geom',
  render_pieces: '*',
  bx_roofs: 'bid, ground_m, shift_dx, shift_dy, reg_flagged'
};
const CITY_CODE_PATHS = [
  'pipeline/sources',
  'pipeline/sql',
  'pipeline/config.ts',
  'pipeline/steps/render-boxes.ts'
];

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** What stops the city's tables being read, or null. */
async function cityProblem(o: SolidsCommandOpts): Promise<string | null> {
  if (!existsSync(o.lockPath)) return `no ${o.lockPath}: run npm run pipeline -- fetch first`;
  const lock = readLock(o.lockPath);
  const problem = boxesLockProblem(lock) ?? roofFitsProblem(lock, o);
  if (problem) return problem;
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  if (!bad.length) return null;
  return `raw files do not match the lock (npm run pipeline -- fetch --restore):\n  ${bad.join('\n  ')}`;
}

/**
 * A database with the city's buildings, lots and render pieces. Making them from the sources takes
 * about a minute, so they are kept in `dir`, one file for the lock and code they came from; an
 * earlier one is taken away. Several commands may read it at once.
 */
export async function openCity(o: SolidsCommandOpts, dir: string): Promise<Duck> {
  if (!existsSync(o.lockPath)) throw new Error((await cityProblem(o))!);
  const sources = readLock(o.lockPath).sources.filter((s) => s.id !== SOLIDS_ID);
  const code = await treeHash(o.repoRoot, CITY_CODE_PATHS, []);
  const key = createHash('sha256').update(canonicalJson({ sources, code })).digest('hex');
  const file = join(dir, `city-${key.slice(0, 16)}.duckdb`);
  if (!existsSync(file)) {
    const problem = await cityProblem(o);
    if (problem) throw new Error(problem);
    o.err?.('reading the city, once for these sources (about a minute)');
    mkdirSync(dir, { recursive: true });
    const part = `${file}.${process.pid}`;
    const full = await loadSolidsDb(o);
    try {
      await full.run(`ATTACH ${q(part)} AS kept`);
      for (const [table, columns] of Object.entries(CITY_TABLES))
        await full.run(`CREATE TABLE kept.${table} AS SELECT ${columns} FROM ${table}`);
      await full.run('DETACH kept');
    } finally {
      full.close();
    }
    for (const name of readdirSync(dir))
      if (/^city-[0-9a-f]{16}\.duckdb$/.test(name)) rmSync(join(dir, name));
    renameSync(part, file);
  }
  const db = await openDuck();
  await db.run(`ATTACH ${q(file)} AS city (READ_ONLY)`);
  await db.run('USE city');
  return db;
}

/** A building as `list` and a lot's search give it. */
export interface CityBuilding {
  bid: string;
  /** Every lot it stands on, sorted. */
  lots: string[];
  /** The height the map draws it to today. */
  topM: number;
}

/** The building with that id, or every building on that lot, the tallest first. */
export async function buildingsAt(db: Duck, lotOrBid: string): Promise<CityBuilding[]> {
  const rows = await db.all<{ bid: string; lots: string[] | null; top_m: number }>(`
    WITH own AS (SELECT DISTINCT bid FROM render_pieces WHERE bid = ${q(lotOrBid)}),
    named AS (
      SELECT bid FROM own
      UNION
      SELECT bid FROM render_pieces WHERE parcel_id = ${q(lotOrBid)} AND NOT EXISTS (FROM own)
    )
    SELECT bid, list_sort(list_distinct(list(parcel_id) FILTER (parcel_id IS NOT NULL))) AS lots,
           max(height_m)::DOUBLE AS top_m
    FROM render_pieces WHERE bid IN (SELECT bid FROM named)
    GROUP BY bid ORDER BY top_m DESC, bid`);
  return rows.map((r) => ({ bid: r.bid, lots: r.lots ?? [], topM: r.top_m }));
}

export type Ring = Point2[];

export interface TowerSite {
  bid: string;
  groundM: number;
  /** The survey's points less this stand on the footprint as it is drawn. */
  shift: Point2;
  /** Whether the boxes doubt the shift. */
  shiftDoubted: boolean;
  /** The footprint's middle, to 1 mm: where a new file's frame starts. */
  origin: Point2;
  /** Every ring of the footprint, holes too, in EPSG:7131, read even-odd. */
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[]; topM: number }[];
}

/** The rings of a GeoJSON polygon or multipolygon, each without its closing repeat. */
function ringsOf(geojson: string): Ring[] {
  const { type, coordinates } = JSON.parse(geojson) as { type: string; coordinates: unknown };
  const polygons =
    type === 'Polygon' ? [coordinates as Ring[]] : (coordinates as Ring[][] | undefined);
  if (!polygons || (type !== 'Polygon' && type !== 'MultiPolygon'))
    throw new Error(`a footprint is a ${type}`);
  return polygons.flat().map((ring) => ring.slice(0, -1).map(([x, y]): Point2 => [x, y]));
}

const toMillimetre = (m: number): number => Math.round(m * 1000) / 1000;

/** The building's ground, footprint and neighbours; throws when the boxes gave it no ground. */
export async function siteOf(db: Duck, bid: string): Promise<TowerSite> {
  const [own] = await db.all<{
    g: string;
    x: number;
    y: number;
    ground_m: number | null;
    shift_dx: number | null;
    shift_dy: number | null;
    reg_flagged: boolean | null;
  }>(`
    SELECT ST_AsGeoJSON(geom) AS g, ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y,
           ground_m, shift_dx, shift_dy, reg_flagged
    FROM buildings LEFT JOIN bx_roofs USING (bid) WHERE bid = ${q(bid)}`);
  if (own.ground_m === null || own.shift_dx === null || own.shift_dy === null)
    throw new Error(`${bid}: the building boxes have no ground height or LiDAR shift for it`);
  const near = await db.all<{ bid: string; g: string; top_m: number }>(`
    SELECT b.bid, ST_AsGeoJSON(b.geom) AS g, t.top_m
    FROM buildings b
    JOIN (SELECT bid, max(height_m)::DOUBLE AS top_m FROM render_pieces GROUP BY bid) t USING (bid)
    WHERE b.bid <> ${q(bid)}
      AND ST_DWithin(b.geom, (SELECT geom FROM buildings WHERE bid = ${q(bid)}), ${NEIGHBOUR_M})
    ORDER BY b.bid`);
  return {
    bid,
    groundM: own.ground_m,
    shift: [own.shift_dx, own.shift_dy],
    shiftDoubted: own.reg_flagged === true,
    origin: [toMillimetre(own.x), toMillimetre(own.y)],
    footprint: ringsOf(own.g),
    neighbours: near.map((n) => ({ bid: n.bid, rings: ringsOf(n.g), topM: n.top_m }))
  };
}

/** The pieces `solids` makes of the building today, no shape file read. */
export async function todayPieces(
  db: Duck,
  o: SolidsCommandOpts,
  bid: string
): Promise<ArtifactPiece[]> {
  const rows = await renderRows(db, bid, bid);
  const lots = await lotsOf(db, bid, bid);
  const fitsParquet = roofFitsFileOf(readLock(o.lockPath), o.rawDir, o.byName);
  const fits = fitsParquet
    ? (await fitsOf(db, fitsParquet, bid, bid)).fits
    : new Map<string, FitRow>();
  const [cutter, unionFronts] = fits.size
    ? [await createCutter(), await createFrontsUnion()]
    : [undefined, undefined];
  return assemblePiecesCounting(rows, lots, undefined, undefined, fits, cutter, unionFronts).pieces;
}

/** A point of EPSG:7131 in the file's frame. */
export function toFrame({ origin, angle }: ShapeFile['frame'], [x, y]: Point2): Point2 {
  const turn = (angle * Math.PI) / 180;
  const [east, north] = [x - origin[0], y - origin[1]];
  return [
    east * Math.cos(turn) + north * Math.sin(turn),
    north * Math.cos(turn) - east * Math.sin(turn)
  ];
}

/** Meshes on the z15 grid as triangle corners in the file's frame, nine numbers each, wound outward. */
export async function gridCorners(
  db: Duck,
  meshes: readonly SolidMesh[],
  frame: ShapeFile['frame']
): Promise<Float64Array> {
  const drawn = meshes.filter((m) => m.indices.length);
  if (!drawn.length) return new Float64Array();
  const metres = (steps: number) => (steps / GRID_SIZE) * 2 * HALF_WORLD_M;
  const xs = drawn.flatMap((m) => Array.from(m.x, (x) => metres(x) - HALF_WORLD_M));
  const ys = drawn.flatMap((m) => Array.from(m.y, (y) => HALF_WORLD_M - metres(y)));
  const places = await db.all<{ x: number; y: number }>(`
    SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (
      SELECT i, ST_Transform(ST_Point(x, y), 'EPSG:3857', 'EPSG:7131', always_xy := true) AS p
      FROM (SELECT unnest([${xs.join()}]::DOUBLE[]) AS x, unnest([${ys.join()}]::DOUBLE[]) AS y,
                   unnest(range(${xs.length})) AS i)
    ) ORDER BY i`);
  const corners: number[] = [];
  let first = 0;
  for (const mesh of drawn) {
    for (let t = 0; t < mesh.indices.length; t += 3)
      // the grid's y runs south: turned north, a triangle is wound outward the other way round
      for (const v of [mesh.indices[t], mesh.indices[t + 2], mesh.indices[t + 1]]) {
        const { x, y } = places[first + v];
        corners.push(...toFrame(frame, [x, y]), mesh.zDm[v] / 10);
      }
    first += mesh.x.length;
  }
  return Float64Array.from(corners);
}
