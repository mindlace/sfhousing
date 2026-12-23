// What the towers command reads of a building: its lots, ground, footprint and neighbours, and
// the shape the map draws of it today, from the same tables and assembly `solids` runs.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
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

/** The tables a building is read from, and the columns kept of each. */
const CITY_TABLES = {
  buildings: 'bid, geom',
  parcels: 'id, geom',
  render_pieces: '*',
  bx_roofs: 'bid, ground_m, shift_dx, shift_dy, reg_flagged'
};
/**
 * Every module that decides what the tables hold, this file with its list of them among the rest;
 * towers-city.test walks the imports. A change to any of them makes the tables again.
 */
export const CITY_CODE_PATHS = [
  'pipeline/steps/solids.ts',
  'pipeline/steps/towers-building.ts',
  'pipeline/steps/render-boxes.ts',
  'pipeline/sources',
  'pipeline/sql',
  'pipeline/enrichment/sb79-exemptions.csv',
  'pipeline/config.ts',
  'pipeline/boxes-config.ts',
  'pipeline/census-config.ts',
  'pipeline/sb79-config.ts',
  'pipeline/lib/atomic.ts',
  'pipeline/lib/duck.ts',
  'pipeline/lib/lidar/artifact.ts',
  'pipeline/lib/lock.ts',
  'pipeline/lib/pmtiles-file.ts',
  'pipeline/lib/quality.ts',
  'pipeline/lib/quality-rules',
  'pipeline/lib/raw.ts',
  'pipeline/lib/road-lots.ts',
  'pipeline/lib/sql.ts',
  'src/lib/generator/constants.ts',
  'src/lib/timelapse'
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

/** What the city's tables are made of, as 16 hex digits: the lock's files and the code. */
export async function cityKey(o: SolidsCommandOpts): Promise<string> {
  const sources = readLock(o.lockPath).sources.filter((s) => s.id !== SOLIDS_ID);
  const code = await treeHash(o.repoRoot, CITY_CODE_PATHS, []);
  const key = createHash('sha256').update(canonicalJson({ sources, code })).digest('hex');
  return key.slice(0, 16);
}

const CITY_FILE = /^city-[0-9a-f]{16}\.duckdb$/;
/** A file still being made, or its write-ahead log: the city file's name, then the process's id. */
const PART_FILE = /^city-[0-9a-f]{16}\.duckdb\.(\d+)(-[0-9a-f]+)?(\.wal)?$/;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as another user
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Takes away the parts that processes no longer running left in `dir`. */
function clearDeadParts(dir: string): void {
  for (const name of readdirSync(dir)) {
    const pid = PART_FILE.exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) rmSync(join(dir, name), { force: true });
  }
}

/** Makes the city's tables and puts them at `file`; the other city files go once it is there. */
async function makeCity(o: SolidsCommandOpts, dir: string, file: string): Promise<void> {
  const problem = await cityProblem(o);
  if (problem) throw new Error(problem);
  o.err?.('reading the city, once for these sources (about a minute)');
  mkdirSync(dir, { recursive: true });
  clearDeadParts(dir);
  // a name no earlier process used, even one with this one's id
  const part = `${file}.${process.pid}-${randomBytes(6).toString('hex')}`;
  try {
    const full = await loadSolidsDb(o);
    try {
      await full.run(`ATTACH ${q(part)} AS kept`);
      for (const [table, columns] of Object.entries(CITY_TABLES))
        await full.run(`CREATE TABLE kept.${table} AS SELECT ${columns} FROM ${table}`);
      await full.run('DETACH kept');
    } finally {
      full.close();
    }
    renameSync(part, file);
  } finally {
    for (const left of [part, `${part}.wal`]) rmSync(left, { force: true });
  }
  for (const name of readdirSync(dir))
    if (CITY_FILE.test(name) && name !== basename(file)) rmSync(join(dir, name), { force: true });
}

/**
 * A database with the city's buildings, lots and render pieces. Making them from the sources takes
 * about a minute, so they are kept in `dir`, one file for the lock and code they came from; an
 * earlier one is taken away. Several commands may make it or read it at once: a file taken away
 * under a reader stays whole for that reader.
 */
export async function openCity(o: SolidsCommandOpts, dir: string): Promise<Duck> {
  if (!existsSync(o.lockPath)) throw new Error((await cityProblem(o))!);
  const file = join(dir, `city-${await cityKey(o)}.duckdb`);
  for (let tries = 1; ; tries++) {
    if (!existsSync(file)) await makeCity(o, dir, file);
    const db = await openDuck();
    try {
      await db.run(`ATTACH ${q(file)} AS city (READ_ONLY)`);
      await db.run('USE city');
      return db;
    } catch (error) {
      db.close();
      // a process on other code took it away after it was found: make it again, once
      if (tries > 1 || existsSync(file)) throw error;
    }
  }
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
  /** Every ring of the footprint, replaced buildings' too, in EPSG:7131, read even-odd. */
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

/**
 * The building's ground, footprint and neighbours; throws when the boxes gave it no ground. The
 * ground of the buildings in `replaced`, which the model stands in for, is part of the footprint,
 * and none of them is a neighbour.
 */
export async function siteOf(
  db: Duck,
  bid: string,
  replaced: readonly string[] = []
): Promise<TowerSite> {
  const own = `bid IN (${[bid, ...replaced].map(q).join()})`;
  const known = new Set(
    (await db.all<{ bid: string }>(`SELECT bid FROM buildings WHERE ${own}`)).map((r) => r.bid)
  );
  const missing = replaced.filter((r) => !known.has(r));
  if (missing.length)
    throw new Error(
      `${bid} replaces ${missing.join(', ')}, and the data has no building of that id`
    );
  const ground = replaced.length
    ? `(SELECT ST_Union_Agg(geom ORDER BY bid) FROM buildings WHERE ${own})`
    : `(SELECT geom FROM buildings WHERE ${own})`;
  const [building] = await db.all<{
    g: string;
    x: number;
    y: number;
    ground_m: number | null;
    shift_dx: number | null;
    shift_dy: number | null;
    reg_flagged: boolean | null;
  }>(`
    SELECT ST_AsGeoJSON(${ground}) AS g,
           ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y,
           ground_m, shift_dx, shift_dy, reg_flagged
    FROM buildings LEFT JOIN bx_roofs USING (bid) WHERE bid = ${q(bid)}`);
  if (building.ground_m === null || building.shift_dx === null || building.shift_dy === null)
    throw new Error(`${bid}: the building boxes have no ground height or LiDAR shift for it`);
  const near = await db.all<{ bid: string; g: string; top_m: number }>(`
    SELECT b.bid, ST_AsGeoJSON(b.geom) AS g, t.top_m
    FROM buildings b
    JOIN (SELECT bid, max(height_m)::DOUBLE AS top_m FROM render_pieces GROUP BY bid) t USING (bid)
    WHERE NOT b.${own} AND ST_DWithin(b.geom, ${ground}, ${NEIGHBOUR_M})
    ORDER BY b.bid`);
  return {
    bid,
    groundM: building.ground_m,
    shift: [building.shift_dx, building.shift_dy],
    shiftDoubted: building.reg_flagged === true,
    origin: [toMillimetre(building.x), toMillimetre(building.y)],
    footprint: ringsOf(building.g),
    neighbours: near.map((n) => ({ bid: n.bid, rings: ringsOf(n.g), topM: n.top_m }))
  };
}

/** The pieces `solids` makes of the buildings today, no shape file read, in the order given. */
export async function todayPieces(
  db: Duck,
  o: SolidsCommandOpts,
  bids: readonly string[]
): Promise<ArtifactPiece[]> {
  const pieces: ArtifactPiece[] = [];
  for (const bid of bids) pieces.push(...(await piecesOfOne(db, o, bid)));
  return pieces;
}

async function piecesOfOne(db: Duck, o: SolidsCommandOpts, bid: string): Promise<ArtifactPiece[]> {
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
