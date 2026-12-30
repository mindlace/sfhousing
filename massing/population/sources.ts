import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createTableFromRows, runSqlFile, type Duck } from '../../pipeline/lib/duck';
import { rawPath, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import { loadOutlines } from '../../pipeline/lib/outlines/artifact';
import { readRows } from '../../pipeline/lib/raw-rows';
import { SQL_BLOCK_OF } from '../../pipeline/lib/road-lots';
import { normalise, type SourceId } from '../../pipeline/sources/normalise';
import type { Ring } from '../geom/frame';
import { CannotRun } from '../lib/cannot-run';

/** The six sources the population is built from, by lock id. */
export const POPULATION_SOURCES = [
  'building-boxes',
  'building-outlines',
  'datasf-assessor-roll',
  'datasf-housing-production',
  'datasf-neighborhoods',
  'datasf-parcels'
] as const;
export type PopulationSource = (typeof POPULATION_SOURCES)[number];

const NORMALISED: SourceId[] = ['datasf-parcels', 'datasf-neighborhoods', 'datasf-assessor-roll'];
const TABLE: Record<string, string> = {
  'datasf-parcels': 'src_parcels',
  'datasf-neighborhoods': 'src_neighborhoods',
  'datasf-assessor-roll': 'src_roll'
};

const repoRoot = resolve(import.meta.dirname, '../..');
const sqlFile = (name: string) => join(repoRoot, 'pipeline/sql', name);
const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

export function entryOf(lock: Lock, id: PopulationSource): LockEntry {
  const entry = lock.sources.find((s) => s.id === id);
  if (!entry) throw new CannotRun(`the lock has no entry for ${id}`);
  return entry;
}

/**
 * Links each raw file of a source under its lock name in `stageDir`, so a reader that needs an
 * extension sees one; the raw cache itself is only read.
 */
export function stageRaw(lock: Lock, rawDir: string, stageDir: string, id: PopulationSource) {
  mkdirSync(stageDir, { recursive: true });
  return entryOf(lock, id).files.map((f) => {
    const staged = join(stageDir, f.name.replace(/[^\w.-]/g, '_'));
    if (!existsSync(staged)) symlinkSync(resolve(rawPath(rawDir, f)), staged);
    return staged;
  });
}

export interface CompletionRow {
  blocklot: string;
  units: number;
  year: number;
}

/**
 * The completion record's rows as (blocklot, net homes, year of first completion). A row whose
 * blocklot, net homes or date cannot be read is refused and counted under `faults`.
 */
export function readCompletions(
  rows: Record<string, unknown>[],
  faults: Record<string, number>
): CompletionRow[] {
  const out: CompletionRow[] = [];
  const refuse = (kind: string) => (faults[kind] = (faults[kind] ?? 0) + 1);
  for (const row of rows) {
    const blocklot = String(row.blocklot ?? '')
      .trim()
      .toUpperCase();
    const unitsText = String(row.net_units_completed ?? '').trim();
    const units = Number(unitsText);
    const date = /^(\d{4})-\d{2}-\d{2}/.exec(String(row.first_completion_date ?? ''));
    if (!blocklot) refuse('completions.no-blocklot');
    else if (!unitsText || !Number.isInteger(units)) refuse('completions.units-unreadable');
    else if (!date) refuse('completions.date-unreadable');
    else out.push({ blocklot, units, year: Number(date[1]) });
  }
  return out;
}

/**
 * Normalises the three map sources into `workDir`, loads them as the pipeline's `src_` tables, runs
 * `05_macros.sql` and `10_parcels.sql` (the map's lots, `parcels`) and adds:
 * `blklots (blklot, mapblklot)` for every active parcel, condo sublots included;
 * `lot_areas (id, area_m2)`; `footprints` (`loadFootprints`); `boxes` (the artifact's rows
 * without false fronts); `completions (blocklot, units, year)`.
 */
export async function loadSources(
  db: Duck,
  lock: Lock,
  rawDir: string,
  workDir: string,
  faults: Record<string, number>,
  out: (line: string) => void = () => {},
  force = false
): Promise<void> {
  const stageDir = join(workDir, 'raw');
  for (const id of NORMALISED) {
    const parquetFile = join(workDir, `${id}.parquet`);
    if (force || !existsSync(parquetFile)) {
      const files = stageRaw(lock, rawDir, stageDir, id as PopulationSource);
      const temp = `${parquetFile}.${process.pid}.tmp`;
      rmSync(temp, { force: true });
      const started = Date.now();
      const rows = await normalise(db, id, files, temp);
      renameSync(temp, parquetFile);
      out(`normalised ${id}: ${rows} rows in ${((Date.now() - started) / 1000).toFixed(0)} s`);
    }
    await db.run(
      `CREATE OR REPLACE TABLE ${TABLE[id]} AS SELECT * FROM read_parquet(${quote(parquetFile)})`
    );
  }
  await db.run('CREATE OR REPLACE TABLE report_counts (key VARCHAR, value BIGINT)');
  await runSqlFile(db, sqlFile('05_macros.sql'));
  await runSqlFile(db, sqlFile('10_parcels.sql'));
  await db.run(`CREATE OR REPLACE TABLE blklots AS
    SELECT DISTINCT upper(trim(blklot)) AS blklot, mapblklot FROM src_parcels
    WHERE active AND mapblklot IS NOT NULL AND blklot IS NOT NULL`);
  await writeLotAreas(db);
  await loadFootprints(db, lock, rawDir);
  const [empty] = await db.all<{ n: number }>(
    'SELECT count(*) AS n FROM footprints WHERE geom IS NULL OR ST_IsEmpty(geom)'
  );
  faults['footprints.empty-geometry'] = empty.n;
  await db.run('DELETE FROM footprints WHERE geom IS NULL OR ST_IsEmpty(geom)');

  const [boxesFile] = stageRaw(lock, rawDir, stageDir, 'building-boxes').filter((f) =>
    f.endsWith('boxes.parquet')
  );
  if (!boxesFile) throw new CannotRun('building-boxes has no boxes.parquet in the lock');
  await db.run(`CREATE OR REPLACE TABLE boxes AS
    SELECT bid, k, src, base_m, height_m, geom FROM read_parquet(${quote(boxesFile)})
    WHERE src <> 'front'`);
  const [bad] = await db.all<{ n: number }>(`SELECT count(*) AS n FROM boxes
    WHERE base_m IS NULL OR height_m IS NULL OR isnan(base_m) OR isnan(height_m)
      OR isinf(base_m) OR isinf(height_m) OR height_m <= base_m`);
  faults['boxes.height-unreadable'] = bad.n;
  await db.run(`DELETE FROM boxes WHERE base_m IS NULL OR height_m IS NULL OR isnan(base_m)
    OR isnan(height_m) OR isinf(base_m) OR isinf(height_m) OR height_m <= base_m`);

  const completions = readCompletions(
    readRows(lock, rawDir, false, 'datasf-housing-production') as Record<string, unknown>[],
    faults
  );
  await createTableFromRows(
    db,
    'completions',
    [
      ['blocklot', 'VARCHAR'],
      ['units', 'INTEGER'],
      ['year', 'INTEGER']
    ],
    completions.map((c) => [c.blocklot, c.units, c.year])
  );
}

/**
 * `footprints (bid, geom)`: the chosen outlines the boxes stand on, placed, in EPSG:7131; a
 * building taken off (source `none`) has no row.
 */
export async function loadFootprints(
  db: Duck,
  lock: Lock,
  rawDir: string,
  byName = false
): Promise<void> {
  await loadOutlines(db, lock, rawDir, byName);
  await db.run(`CREATE OR REPLACE TABLE footprints AS
    SELECT bid, ST_CollectionExtract(ST_MakeValid(ST_GeomFromWKB(geom)), 3) AS geom
    FROM src_outlines WHERE source <> 'none'`);
}

/** `lot_areas (id, area_m2, block)` from `parcels`: the block by `SQL_BLOCK_OF`, as the build reads it. */
export async function writeLotAreas(db: Duck): Promise<void> {
  await db.run(`CREATE OR REPLACE TABLE lot_areas AS
    SELECT id, ST_Area(geom) AS area_m2, ${SQL_BLOCK_OF('id')} AS block FROM parcels`);
}

/** The lock's `license` for a source. */
export const licenceOf = (lock: Lock, id: PopulationSource): string => entryOf(lock, id).license;

type Position = number[];
interface GeoJsonGeometry {
  type: string;
  coordinates?: unknown;
  geometries?: GeoJsonGeometry[];
}

/** A ring without its closing point and without repeated points. */
function openRing(positions: Position[]): Ring {
  const ring: Ring = [];
  for (const [x, y] of positions) {
    const last = ring[ring.length - 1];
    if (!last || last[0] !== x || last[1] !== y) ring.push([x, y]);
  }
  if (ring.length > 1) {
    const [fx, fy] = ring[0];
    const [lx, ly] = ring[ring.length - 1];
    if (fx === lx && fy === ly) ring.pop();
  }
  return ring;
}

/**
 * The polygons of a GeoJSON geometry as DuckDB's `ST_AsGeoJSON` writes it, each [outer, ...holes];
 * lines and points are left out, and a polygon whose outer ring has fewer than 3 distinct points is
 * dropped and counted in `faults` (`geometry.too-few-points`). Throws on a coordinate that is not a
 * finite number: a source row's fault is counted where it is read, never passed on.
 */
export function polygonsOfGeoJson(text: string, faults?: Record<string, number>): Ring[][] {
  const out: Ring[][] = [];
  const visit = (g: GeoJsonGeometry): void => {
    if (g.type === 'Polygon') out.push((g.coordinates as Position[][]).map(openRing));
    else if (g.type === 'MultiPolygon')
      for (const p of g.coordinates as Position[][][]) out.push(p.map(openRing));
    else if (g.type === 'GeometryCollection') (g.geometries ?? []).forEach(visit);
  };
  visit(JSON.parse(text) as GeoJsonGeometry);
  const polygons = out.filter((rings) => rings[0] && rings[0].length >= 3);
  if (faults && polygons.length < out.length)
    faults['geometry.too-few-points'] =
      (faults['geometry.too-few-points'] ?? 0) + out.length - polygons.length;
  for (const rings of polygons)
    for (const ring of rings)
      for (const p of ring)
        if (!p.every(Number.isFinite)) throw new Error(`a coordinate is not finite: ${p}`);
  return polygons;
}
