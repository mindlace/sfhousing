// The city's tables as `scripts/assay` keeps them, made by the load `solids` runs, and what it finds in
// them; a building's site and today's shape are read by lib/towers/site.ts.
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync
} from 'node:fs';
import { basename, join, posix } from 'node:path';
import { GRID_SIZE } from '../../src/lib/data/mesh-grid.js';
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import { tempSibling } from '../lib/atomic.js';
import { openDuck, type Duck } from '../lib/duck.js';
import { withKeyLock } from '../lib/key-lock.js';
import { boxesLockProblem } from '../lib/lidar/artifact.js';
import { canonicalJson, rawPath, readLock, verifyRaw } from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { SOLIDS_ID } from '../lib/solids/artifact.js';
import { toFrame, type Point2, type ShapeFile } from '../lib/towers/shape.js';
import { roofFitsFileOf } from '../lib/roofs/artifact.js';
import { loadSolidsDb, roofFitsProblem, type SolidsCommandOpts } from './solids.js';

/** A building drawn this tall is a tower: the rise the boxes slice into slabs (BOXES). */
export const TOWER_M = 40;
/** Half the width of the EPSG:3857 square, in its metres. */
const HALF_WORLD_M = 20037508.342789244;
/** Days a city file nobody opens is kept: other worktrees' code may have made it, and use it. */
export const KEEP_CITY_DAYS = 7;

/** The tables a building is read from, and the columns kept of each. */
const CITY_TABLES = {
  buildings: 'bid, geom',
  parcels: 'id, geom',
  render_pieces: '*',
  bx_roofs: 'bid, ground_m, shift_dx, shift_dy, sliced',
  src_outlines: 'bid, source, shift_source'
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
  'pipeline/config/map.ts',
  'pipeline/config/shared.ts',
  'pipeline/boxes-config.ts',
  'pipeline/sb79-config.ts',
  'pipeline/lib/atomic.ts',
  'pipeline/lib/build-error.ts',
  'pipeline/lib/checked.ts',
  'pipeline/lib/duck.ts',
  'pipeline/lib/file-reads.ts',
  'pipeline/lib/key-lock.ts',
  'pipeline/lib/lidar/artifact.ts',
  'pipeline/lib/lock.ts',
  'pipeline/lib/outlines/artifact.ts',
  'pipeline/lib/outlines/heights.ts',
  'pipeline/lib/outlines/mapped.ts',
  'pipeline/lib/pmtiles-file.ts',
  'pipeline/lib/quality-tables.ts',
  'pipeline/lib/raw.ts',
  'pipeline/lib/repository-paths.ts',
  'pipeline/lib/road-lots.ts',
  'pipeline/lib/sql.ts',
  'src/lib/generator/constants.ts'
];

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** What stops the city's tables being read, or null. */
async function cityProblem(o: SolidsCommandOpts): Promise<string | null> {
  if (!existsSync(o.lockPath)) return `no ${o.lockPath}: run npm run pipeline -- fetch first`;
  const lock = readLock(o.lockPath);
  const problem =
    outlinesRefusal(lock, o.byName) ?? boxesLockProblem(lock) ?? roofFitsProblem(lock, o);
  if (problem) return problem;
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  if (!bad.length) return null;
  return `raw files do not match the lock (npm run pipeline -- fetch --restore):\n  ${bad.join('\n  ')}`;
}

/**
 * Every file under the paths, repo-relative; a path that is not there has none. A name that starts
 * with a dot is passed over: the system's and the editors' own files.
 */
function filesUnder(repoRoot: string, paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const found = statSync(join(repoRoot, path), { throwIfNoEntry: false });
    if (!found?.isDirectory()) return found ? [path] : [];
    const names = readdirSync(join(repoRoot, path)).filter((name) => !name.startsWith('.'));
    return filesUnder(
      repoRoot,
      names.map((name) => posix.join(path, name))
    );
  });
}

/**
 * What the city's tables are made of, as 16 hex digits: the lock's files and the code. The code is
 * read as it is, committed or not, so a plain copy of a tree has the tree's key.
 */
export async function cityKey(o: SolidsCommandOpts): Promise<string> {
  const sources = readLock(o.lockPath).sources.filter((s) => s.id !== SOLIDS_ID);
  const code = filesUnder(o.repoRoot, CITY_CODE_PATHS)
    .sort()
    .map((path) => {
      const bytes = readFileSync(join(o.repoRoot, path));
      return [path, createHash('sha256').update(bytes).digest('hex')];
    });
  const key = createHash('sha256').update(canonicalJson({ sources, code })).digest('hex');
  return key.slice(0, 16);
}

/** What is kept in the folder: the city's tables and the roof fits (`smallFits`). */
const KEPT_FILE = /^(city-[0-9a-f]{16}\.duckdb|fits-[0-9a-f]{16}\.parquet)$/;
/**
 * A file still being made, its write-ahead log or its lock's text before it is the lock: the city
 * file's name, then the process's id.
 */
const PART_FILE =
  /^(?:city-[0-9a-f]{16}\.duckdb\.(?:(\d+)(-[0-9a-f]+)?(\.wal)?|lock\.tmp-(\d+)-[0-9a-f]+)|fits-[0-9a-f]{16}\.parquet\.tmp-(\d+)-[0-9a-f]+)$/;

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
    const part = PART_FILE.exec(name);
    const pid = part?.[1] ?? part?.[4] ?? part?.[5];
    if (pid && !isRunning(Number(pid))) rmSync(join(dir, name), { force: true });
  }
}

/** Takes away the kept files besides `kept` that nobody has opened for `KEEP_CITY_DAYS`. */
function clearOldCities(dir: string, kept: string): void {
  const oldest = Date.now() - KEEP_CITY_DAYS * 24 * 60 * 60 * 1000;
  for (const name of readdirSync(dir)) {
    if (!KEPT_FILE.test(name) || name === kept) continue;
    const opened = statSync(join(dir, name), { throwIfNoEntry: false })?.mtimeMs;
    if (opened !== undefined && opened < oldest) rmSync(join(dir, name), { force: true });
  }
}

/** Makes the city's tables and puts them at `file`; old city files go once it is there. */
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
  clearOldCities(dir, basename(file));
}

/** Rows a group: a reader has the whole group of its row in memory, and a roof's blobs are large. */
const FITS_PER_GROUP = 2048;

/**
 * The locked roof fits written again in small groups, in `dir`, made when it is missing; undefined
 * when the lock has none. Reading one building of the locked file takes 300 MB, of this one 12.
 */
export async function smallFits(
  o: Pick<SolidsCommandOpts, 'lockPath' | 'rawDir' | 'byName'>,
  dir: string
): Promise<string | undefined> {
  const lock = readLock(o.lockPath);
  const locked = roofFitsFileOf(lock, o.rawDir, o.byName);
  if (!locked) return undefined;
  const { sha256 } = lock.sources
    .flatMap((source) => source.files)
    .find((f) => rawPath(o.rawDir, f, o.byName) === locked)!;
  const file = join(dir, `fits-${sha256.slice(0, 16)}.parquet`);
  if (existsSync(file)) {
    const now = new Date();
    utimesSync(file, now, now); // still in use, as in `openCity`
    return file;
  }
  mkdirSync(dir, { recursive: true });
  const part = tempSibling(file);
  const db = await openDuck();
  try {
    await db.run(`
      COPY (SELECT * FROM read_parquet(${q(locked)}) ORDER BY bid)
      TO ${q(part)} (FORMAT parquet, COMPRESSION zstd, ROW_GROUP_SIZE ${FITS_PER_GROUP})`);
    renameSync(part, file);
  } finally {
    db.close();
    rmSync(part, { force: true });
  }
  return file;
}

/** Where `openCity` keeps the tables for these sources and this code. */
export const cityFile = async (o: SolidsCommandOpts, dir: string): Promise<string> =>
  join(dir, `city-${await cityKey(o)}.duckdb`);

/**
 * A database with the city's buildings, lots and render pieces. Making them from the sources takes
 * about a minute, so they are kept in `dir`, one file for the lock and code they came from; making
 * one takes away those not opened for `KEEP_CITY_DAYS`. Several commands may ask at once: one makes
 * it, and a file taken away under a reader stays whole for that reader.
 */
export async function openCity(o: SolidsCommandOpts, dir: string): Promise<Duck> {
  if (!existsSync(o.lockPath)) throw new Error((await cityProblem(o))!);
  // each time: the kept tables do not say which answers their outlines were chosen by
  const refused = outlinesRefusal(readLock(o.lockPath), o.byName);
  if (refused) throw new Error(refused);
  const file = await cityFile(o, dir);
  for (let tries = 1; ; tries++) {
    // one process makes it and the others wait for it: the live city takes about 5 GB to read
    if (!existsSync(file))
      await withKeyLock(
        `${file}.lock`,
        async () => {
          if (!existsSync(file)) await makeCity(o, dir, file);
        },
        {
          pollMs: 500,
          onWait: ({ pid, host }) =>
            o.err?.(
              `waiting for process ${pid} on ${host}, which makes the same city; ` +
                `if that process is not making the city, remove the file ${file}.lock`
            )
        }
      );
    const db = await openDuck();
    try {
      const now = new Date();
      utimesSync(file, now, now); // still in use: `clearOldCities` goes by it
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

/**
 * Points one query projects. Their numbers are in its text, and DuckDB's parser takes about 16 KB
 * for each: 57,000 at once left a process a gigabyte larger.
 */
const POINTS_A_QUERY = 1000;

/** Points of EPSG:3857 in EPSG:7131, in their order. */
async function toSurveyMetres(db: Duck, points: readonly Point2[]): Promise<Point2[]> {
  const projected: Point2[] = [];
  for (let first = 0; first < points.length; first += POINTS_A_QUERY) {
    const asked = points.slice(first, first + POINTS_A_QUERY);
    const list = (k: 0 | 1) => `[${asked.map((p) => p[k]).join()}]::DOUBLE[]`;
    const places = await db.all<{ x: number; y: number }>(`
      SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (
        SELECT i, ST_Transform(ST_Point(x, y), 'EPSG:3857', 'EPSG:7131', always_xy := true) AS p
        FROM (SELECT unnest(${list(0)}) AS x, unnest(${list(1)}) AS y,
                     unnest(range(${asked.length})) AS i)
      ) ORDER BY i`);
    for (const { x, y } of places) projected.push([x, y]);
  }
  return projected;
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
  const points = drawn.flatMap((m) =>
    Array.from(m.x, (x, v): Point2 => [metres(x) - HALF_WORLD_M, HALF_WORLD_M - metres(m.y[v])])
  );
  const places = await toSurveyMetres(db, points);
  const corners: number[] = [];
  let first = 0;
  for (const mesh of drawn) {
    for (let t = 0; t < mesh.indices.length; t += 3)
      // the grid's y runs south: turned north, a triangle is wound outward the other way round
      for (const v of [mesh.indices[t], mesh.indices[t + 2], mesh.indices[t + 1]]) {
        corners.push(...toFrame(frame, places[first + v]), mesh.zDm[v] / 10);
      }
    first += mesh.x.length;
  }
  return Float64Array.from(corners);
}
