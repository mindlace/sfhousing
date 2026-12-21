// `npm run pipeline -- solids [--fixture]`: mesh every building's render boxes on each lot into one
// closed solid and lock them as the `building-solids` artifact. The render boxes are build's own
// (the locked building-boxes artifact through 76_render_boxes.sql); `build` only reads the solids.
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lngLatToGrid } from '../../src/lib/data/mesh-grid';
import { solidTriangles } from '../../src/lib/solids/piece';
import { openDuck, type Duck } from '../lib/duck.js';
import { BOXES_ID, boxesFilesOf, boxesLockProblem } from '../lib/lidar/artifact.js';
import {
  canonicalJson,
  isCommittedLock,
  readLock,
  verifyRaw,
  writeLock,
  type Lock,
  type LockEntry
} from '../lib/lock.js';
import { storeDerivedFile } from '../lib/raw.js';
import type { RoofFitReason } from '../lib/roofs/fit-solid.js';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsFileOf,
  roofFitsLockProblem
} from '../lib/roofs/artifact.js';
import { solidToBlobs } from '../lib/solids/blob.js';
import {
  assembleBuildings,
  assemblePiecesCounting,
  type ArtifactBuilding,
  FIT_PIECE_FALLBACKS,
  PIECE_FALLBACKS,
  type ArtifactPiece,
  type HoledRepair,
  type RenderPieceRow
} from '../lib/solids/assemble.js';
import {
  SOLIDS_FILES,
  SOLIDS_HOMEPAGE,
  SOLIDS_ID,
  SOLIDS_LABEL,
  SOLIDS_LICENSE,
  solidsInputsOf,
  solidsUpstreamVersion
} from '../lib/solids/artifact.js';
import { createCutter, createFrontsUnion } from '../lib/solids/cut.js';
import { fitRowFromBlobs, type FitRow } from '../lib/solids/fitted.js';
import { runSql } from '../lib/sql.js';
import { solidsCodeHash } from '../lib/version.js';
import { loadNormalised, normaliseAll } from '../sources/normalise.js';
import { SB79_EXEMPTIONS_CSV } from '../sources/sfbos.js';
import { loadRenderBoxes } from './render-boxes.js';

/** The mini fixture's fixed retrieval date, as `boxes --fixture` stamps it (make-fixture.ts). */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';
/** Buildings read and meshed at a time (an engineering batch size, not a data parameter). */
const BATCH_BUILDINGS = 2000;
/** Repaired polygons that gained a hole named in the output, to look at on the map. */
const HOLED_SHOWN = 20;
/** The transform render_export uses: EPSG:7131 to lng/lat. */
const LNG_LAT = (g: string) =>
  `ST_AsGeoJSON(ST_Transform(${g}, 'EPSG:7131', 'EPSG:4326', always_xy := true))`;

type Pt = [number, number];
type Assemble = typeof assemblePiecesCounting;

export interface SolidsCommandOpts {
  /** The lock read and written: the committed one, the mini's, or a scratch lock (`--lock`). */
  lockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>` (the mini fixture), and the artifact is stored by name. */
  byName: boolean;
  repoRoot: string;
  /** The lock entry's retrievedAt (default now; with `fixture`, the mini fixture's date). */
  now?: Date;
  /** The mini fixture: its SB 79 exemption transcription and fixed retrievedAt. */
  fixture?: boolean;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** The piece assembly (default assemblePiecesCounting); tests swap it to fault the lot read. */
  assemble?: Assemble;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/**
 * GeoJSON Polygon or MultiPolygon as polygons of rings (outer, then holes). A local reader, not
 * pipeline/geom.ts: SOLIDS_CODE_PATHS records this file, not geom.ts.
 */
function polygonsOf(geojson: string): Pt[][][] {
  const g = JSON.parse(geojson) as { type: string; coordinates: unknown };
  const ring = (r: number[][]): Pt[] => r.map((p): Pt => [p[0], p[1]]);
  if (g.type === 'Polygon') return [(g.coordinates as number[][][]).map(ring)];
  if (g.type === 'MultiPolygon')
    return (g.coordinates as number[][][][]).map((polygon) => polygon.map(ring));
  if (g.type === 'GeometryCollection') return [];
  throw new Error(`${SOLIDS_ID}: unsupported geometry ${g.type}`);
}

class Ndjson {
  private fd: number;
  constructor(readonly path: string) {
    this.fd = openSync(path, 'w');
  }
  push(row: Record<string, unknown>): void {
    writeSync(this.fd, JSON.stringify(row) + '\n');
  }
  close(): void {
    closeSync(this.fd);
  }
}

interface RenderRow {
  bid: string;
  k: number;
  src: string;
  parcel_id: string | null;
  base_m: number | null;
  height_m: number | null;
  hs: number | null;
  ground_m: number | null;
  ground_min_m: number | null;
  g: string;
}

/** The render pieces of the buildings in [first, last], as the assembly reads them. */
export async function renderRows(db: Duck, first: string, last: string): Promise<RenderPieceRow[]> {
  const rows = await db.all<RenderRow>(`
    SELECT bid, k, src, parcel_id, base_m, height_m, hs, ground_m, ground_min_m,
           ${LNG_LAT('geom')} AS g
    FROM render_pieces WHERE bid BETWEEN ${q(first)} AND ${q(last)}
    ORDER BY bid, k, parcel_id NULLS LAST`);
  return rows.map((r) => ({
    bid: r.bid,
    k: r.k,
    src: r.src,
    parcelId: r.parcel_id,
    baseM: r.base_m,
    heightM: r.height_m,
    hs: r.hs,
    groundM: r.ground_m,
    groundMinM: r.ground_min_m,
    polygons: polygonsOf(r.g)
  }));
}

/**
 * The lots those pieces name, by parcel id, on the grid (unrounded) as the assembly checks them.
 */
export async function lotsOf(
  db: Duck,
  first: string,
  last: string
): Promise<Map<string, Pt[][][]>> {
  const rows = await db.all<{ id: string; g: string }>(`
    SELECT id, ${LNG_LAT('geom')} AS g FROM parcels
    WHERE id IN (SELECT parcel_id FROM render_pieces WHERE bid BETWEEN ${q(first)} AND ${q(last)})
    ORDER BY id`);
  const toGrid = (polygons: Pt[][][]): Pt[][][] =>
    polygons.map((polygon) =>
      polygon.map((ring) => ring.map(([lng, lat]) => lngLatToGrid(lng, lat)))
    );
  return new Map(rows.map((r) => [r.id, toGrid(polygonsOf(r.g))]));
}

interface FitParquetRow {
  bid: string;
  status: string;
  reason: string | null;
  lng_lat: Uint8Array | null;
  z_m: Uint8Array | null;
  indices: Uint8Array | null;
  surfaces: Uint8Array | null;
}

/**
 * The roof-fit rows of the buildings in [first, last] from fits.parquet: the accepted fits by bid
 * and the reasons the others were refused.
 */
export async function fitsOf(
  db: Duck,
  fitsParquet: string,
  first: string,
  last: string
): Promise<{ fits: Map<string, FitRow>; reasons: Map<string, RoofFitReason> }> {
  const rows = await db.all<FitParquetRow>(`
    SELECT bid, status, reason, lng_lat, z_m, indices, surfaces
    FROM read_parquet(${q(fitsParquet)}) WHERE bid BETWEEN ${q(first)} AND ${q(last)}
    ORDER BY bid`);
  const fits = new Map<string, FitRow>();
  const reasons = new Map<string, RoofFitReason>();
  for (const r of rows) {
    if (r.status === 'fitted') {
      const { lng_lat: lngLat, z_m: zM, indices, surfaces } = r;
      if (!lngLat || !zM || !indices || !surfaces)
        throw new Error(`fits.parquet row ${r.bid} is fitted with a missing blob`);
      fits.set(r.bid, fitRowFromBlobs(r.bid, { lngLat, zM, indices, surfaces }));
    } else if (r.reason !== null) reasons.set(r.bid, r.reason as RoofFitReason);
  }
  return { fits, reasons };
}

const PIECE_COLUMNS = `{parcel_id: 'VARCHAR', bid: 'VARCHAR', ordinal: 'INTEGER',
  method: 'VARCHAR', fallback: 'VARCHAR', fit_fallback: 'VARCHAR', hs: 'INTEGER',
  ground_m: 'DOUBLE', ground_min_m: 'DOUBLE',
  boxes: 'STRUCT(k INTEGER, height_m DOUBLE, base_m DOUBLE, cx INTEGER, cy INTEGER)[]',
  centre_x: 'INTEGER', centre_y: 'INTEGER', tile_x: 'INTEGER', tile_y: 'INTEGER',
  open_edges: 'INTEGER', outside_vertices: 'INTEGER', triangles: 'INTEGER',
  prism_triangles: 'INTEGER', prism_triangles_no_ground: 'INTEGER',
  stage1_triangles: 'INTEGER', vertices: 'VARCHAR', indices: 'VARCHAR'}`;
const BUILDING_COLUMNS = `{bid: 'VARCHAR', method: 'VARCHAR', fit_reason: 'VARCHAR',
  pieces: 'INTEGER', pieces_fallback: 'INTEGER', triangles: 'INTEGER', piece_triangles: 'INTEGER',
  prism_triangles: 'INTEGER', vertices: 'VARCHAR', indices: 'VARCHAR'}`;

function pieceRow(p: ArtifactPiece): Record<string, unknown> {
  const { vertices, indices } = solidToBlobs(p.mesh);
  return {
    parcel_id: p.parcelId,
    bid: p.bid,
    ordinal: p.ordinal,
    method: p.method,
    fallback: p.fallback,
    fit_fallback: p.fitFallback,
    hs: p.hs,
    ground_m: p.groundM,
    ground_min_m: p.groundMinM,
    boxes: p.boxes.map((b) => ({
      k: b.k,
      height_m: b.heightM,
      base_m: b.baseM,
      cx: b.cx,
      cy: b.cy
    })),
    centre_x: p.centreX,
    centre_y: p.centreY,
    tile_x: p.tileX,
    tile_y: p.tileY,
    open_edges: p.openEdges,
    outside_vertices: p.outsideVertices,
    triangles: solidTriangles(p.mesh),
    prism_triangles: p.prismTriangles,
    prism_triangles_no_ground: p.prismTrianglesNoGround,
    stage1_triangles: p.stage1Triangles,
    vertices: vertices.toString('base64'),
    indices: indices.toString('base64')
  };
}

function buildingRow(b: ArtifactBuilding): Record<string, unknown> {
  const { vertices, indices } = solidToBlobs(b.mesh);
  return {
    bid: b.bid,
    method: b.method,
    fit_reason: b.fitReason,
    pieces: b.pieces,
    pieces_fallback: b.piecesFallback,
    triangles: b.triangles,
    piece_triangles: b.pieceTriangles,
    prism_triangles: b.prismTriangles,
    vertices: vertices.toString('base64'),
    indices: indices.toString('base64')
  };
}

/** The run's counts, one line each in key order. */
interface SolidsCounts {
  [key: string]: number;
}

function emptyCounts(): SolidsCounts {
  const c: SolidsCounts = {
    'solids.buildings': 0,
    'solids.buildings.prisms': 0,
    'solids.buildings.parts': 0,
    'solids.buildings.fitted': 0,
    'solids.buildings.fit_fell_back': 0,
    'solids.pieces': 0,
    'solids.pieces.dropped': 0,
    'solids.pieces.lot_missing': 0,
    'solids.pieces.fitted': 0,
    'solids.rings.cleaned': 0,
    'solids.rings.repaired': 0,
    'solids.rings.crossed_kept': 0,
    'solids.rings.repaired_holed': 0,
    'solids.rings.simplified': 0,
    'solids.rings.simplify_kept': 0,
    'solids.corners.before': 0,
    'solids.corners.after': 0,
    'solids.pieces.simplify_rung.full': 0,
    'solids.pieces.simplify_rung.one': 0,
    'solids.pieces.simplify_rung.none': 0,
    'solids.pieces.fallback_simplified': 0,
    'solids.pieces.hole_filled': 0,
    'solids.triangles.pieces': 0,
    'solids.triangles.prisms': 0,
    'solids.triangles.max_piece': 0
  };
  for (const f of PIECE_FALLBACKS) c[`solids.pieces.fallback.${f}`] = 0;
  for (const f of FIT_PIECE_FALLBACKS) c[`solids.pieces.fit_fallback.${f}`] = 0;
  return c;
}

const byHole = (a: HoledRepair, b: HoledRepair): number =>
  b.holeArea - a.holeArea ||
  (a.bid < b.bid ? -1 : a.bid > b.bid ? 1 : 0) ||
  (a.parcelId ?? '').localeCompare(b.parcelId ?? '');

/** The repaired polygons that gained a hole, largest hole first, one line each, at most 20. */
export function holedRepairLines(repairs: readonly HoledRepair[]): string[] {
  return [...repairs]
    .sort(byHole)
    .slice(0, HOLED_SHOWN)
    .map(
      (r) => `repaired with a hole: ${r.bid} lot ${r.parcelId ?? 'none'} hole ${r.holeArea} step²`
    );
}

/**
 * Mesh render_pieces a batch of buildings at a time into the two NDJSON files (blobs as base64),
 * so only one batch's meshes are in memory, the batch's roof fits read beside its render rows
 * (none without `fitsParquet`), and the cutter for buildings with several pieces and the false
 * fronts' union made once when there are fits; returns the counts and the repaired polygons that
 * gained a hole (the largest 20).
 */
async function writeSolidRows(
  db: Duck,
  files: { pieces: string; buildings: string },
  assemble: Assemble,
  fitsParquet: string | null
): Promise<{ counts: SolidsCounts; holed: HoledRepair[] }> {
  const counts = emptyCounts();
  let holed: HoledRepair[] = [];
  const bids = (
    await db.all<{ bid: string }>('SELECT DISTINCT bid FROM render_pieces ORDER BY bid')
  ).map((r) => r.bid);
  const cutter = fitsParquet ? await createCutter() : undefined;
  const unionFronts = fitsParquet ? await createFrontsUnion() : undefined;
  const pieceOut = new Ndjson(files.pieces);
  const buildingOut = new Ndjson(files.buildings);
  try {
    for (let at = 0; at < bids.length; at += BATCH_BUILDINGS) {
      const batch = bids.slice(at, at + BATCH_BUILDINGS);
      const [first, last] = [batch[0], batch[batch.length - 1]];
      const rows = await renderRows(db, first, last);
      const { fits, reasons } = fitsParquet
        ? await fitsOf(db, fitsParquet, first, last)
        : { fits: new Map<string, FitRow>(), reasons: new Map<string, RoofFitReason>() };
      const lots = await lotsOf(db, first, last);
      const assembled = assemble(rows, lots, undefined, undefined, fits, cutter, unionFronts);
      const { pieces, dropped, lotMissing, ringsCleaned, ringsRepaired } = assembled;
      counts['solids.pieces.dropped'] += dropped;
      counts['solids.rings.cleaned'] += ringsCleaned;
      counts['solids.rings.repaired'] += ringsRepaired;
      counts['solids.rings.crossed_kept'] += assembled.crossedKept;
      counts['solids.rings.repaired_holed'] += assembled.repairedHoled.length;
      counts['solids.rings.simplified'] += assembled.ringsSimplified;
      counts['solids.rings.simplify_kept'] += assembled.simplifyKept;
      counts['solids.corners.before'] += assembled.cornersBefore;
      counts['solids.corners.after'] += assembled.cornersAfter;
      for (const [rung, n] of Object.entries(assembled.rungs))
        counts[`solids.pieces.simplify_rung.${rung}`] += n;
      counts['solids.pieces.fallback_simplified'] += assembled.fallbackSimplified;
      counts['solids.pieces.hole_filled'] += assembled.holeFilled;
      counts['solids.pieces.fitted'] += assembled.counts.fittedPieces;
      counts['solids.buildings.fitted'] += assembled.counts.fittedBuildings;
      counts['solids.buildings.fit_fell_back'] += assembled.counts.fitFellBack;
      for (const f of FIT_PIECE_FALLBACKS)
        counts[`solids.pieces.fit_fallback.${f}`] += assembled.counts.fitFallbacks[f];
      holed = [...holed, ...assembled.repairedHoled].sort(byHole).slice(0, HOLED_SHOWN);
      counts['solids.pieces.lot_missing'] += lotMissing;
      for (const p of pieces) {
        const triangles = solidTriangles(p.mesh);
        counts['solids.pieces']++;
        if (p.fallback) counts[`solids.pieces.fallback.${p.fallback}`]++;
        counts['solids.triangles.pieces'] += triangles;
        counts['solids.triangles.prisms'] += p.prismTriangles;
        counts['solids.triangles.max_piece'] = Math.max(
          counts['solids.triangles.max_piece'],
          triangles
        );
        pieceOut.push(pieceRow(p));
      }
      for (const b of assembleBuildings(rows, pieces, fits, reasons)) {
        counts['solids.buildings']++;
        // a fitted building is counted fitted or fit_fell_back from its pieces
        if (b.method !== 'fitted') counts[`solids.buildings.${b.method}`]++;
        buildingOut.push(buildingRow(b));
      }
    }
  } finally {
    pieceOut.close();
    buildingOut.close();
  }
  return { counts, holed };
}

/** Big enough for any one row's base64 mesh. */
const MAX_OBJECT_BYTES = 1 << 30;

const readRows = (path: string, columns: string): string =>
  `read_json(${q(path)}, format = 'newline_delimited', columns = ${columns},
             maximum_object_size = ${MAX_OBJECT_BYTES})`;

/**
 * A database holding `render_pieces` and `parcels` as `solids` meshes them: the lock's sources
 * less building-solids normalised and loaded, the SQL through 50_clip.sql and the render boxes
 * (76). Checks nothing: the caller verifies the lock and the raw cache first. The normalised files
 * go in a temporary folder removed once loaded.
 */
export async function loadSolidsDb(o: SolidsCommandOpts): Promise<Duck> {
  const lock = readLock(o.lockPath);
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const norm = mkdtempSync(join(tmpdir(), 'sfh-solids-norm-'));
  const db = await openDuck();
  try {
    await normaliseAll(db, main, o.rawDir, norm, {
      byName: o.byName,
      exemptionsCsv: SB79_EXEMPTIONS_CSV[o.fixture ? 'fixture' : 'live']
    });
    await loadNormalised(db, norm);
    await runSql(db, '50_clip.sql');
    await loadRenderBoxes(db, boxesFilesOf(main, o.rawDir, o.byName)!);
    return db;
  } catch (error) {
    db.close();
    throw error;
  } finally {
    rmSync(norm, { recursive: true, force: true });
  }
}

/**
 * Why the lock's building-roof-fits entry cannot be drawn, or null (no entry, or a usable one): a
 * gated input it was fitted on has moved (`roofFitsLockProblem`), or it is a sample run and the
 * lock is the committed one by real path (a sample is for scratch locks only).
 */
export function roofFitsProblem(lock: Lock, o: SolidsCommandOpts): string | null {
  const entry = lock.sources.find((s) => s.id === ROOF_FITS_ID);
  if (!entry) return null;
  const problem = roofFitsLockProblem(lock);
  if (problem) return problem;
  if (
    parseRoofFitsUpstreamVersion(entry.upstreamVersion).sample &&
    isCommittedLock(o.lockPath, o.repoRoot)
  )
    return `${ROOF_FITS_ID} is a sample run: run npm run pipeline -- roofs`;
  return null;
}

/**
 * Refuse without a current building-boxes entry, or with a building-roof-fits entry it cannot
 * draw (`roofFitsProblem`); verify the raw cache (the lock minus building-solids); normalise, run
 * the SQL through 50_clip and the render boxes (76); mesh the render pieces into buildings.parquet
 * and pieces.parquet beside inputs.json; store them and replace the lock's building-solids entry.
 * A building with an accepted roof fit is drawn from it where the assembly can
 * (`assemblePiecesCounting`); without a building-roof-fits entry every building is meshed from
 * its boxes, as the step says. Prints one line a count, the bytes and the seconds. A piece naming
 * a lot the parcel read lacks stops it: nothing is written. Returns the exit code.
 */
export async function solidsCommand(o: SolidsCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  if (!existsSync(o.lockPath)) {
    err(`no ${o.lockPath}: run npm run pipeline -- fetch first`);
    return 1;
  }
  const lock = readLock(o.lockPath);
  if (!lock.sources.some((s) => s.id === BOXES_ID)) {
    err(`no ${BOXES_ID} artifact: run npm run pipeline -- boxes`);
    return 1;
  }
  const boxesProblem = boxesLockProblem(lock);
  if (boxesProblem) {
    err(boxesProblem);
    return 1;
  }
  const fitsProblem = roofFitsProblem(lock, o);
  if (fitsProblem) {
    err(fitsProblem);
    return 1;
  }
  const main = { sources: lock.sources.filter((s) => s.id !== SOLIDS_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  if (bad.length > 0) {
    err(`raw files do not match the lock:\n  ${bad.join('\n  ')}`);
    if (bad.some((m) => m.includes(': missing raw file ')))
      err('run npm run pipeline -- fetch --restore');
    return 1;
  }

  const fitsParquet = roofFitsFileOf(lock, o.rawDir, o.byName);
  if (!fitsParquet) out(`no ${ROOF_FITS_ID}: every building is meshed from its boxes`);
  const db = await loadSolidsDb(o);
  // made once the load has returned, so a failed load leaves no work folder behind
  const work = mkdtempSync(join(tmpdir(), 'sfh-solids-'));
  try {
    const rows = { pieces: join(work, 'pieces.ndjson'), buildings: join(work, 'buildings.ndjson') };
    const { counts, holed } = await writeSolidRows(
      db,
      rows,
      o.assemble ?? assemblePiecesCounting,
      fitsParquet
    );
    for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
    for (const line of holedRepairLines(holed)) out(line);
    const lotMissing = counts['solids.pieces.lot_missing'];
    if (lotMissing > 0) {
      err(`${lotMissing} pieces name a lot the parcel read lacks: ${SOLIDS_ID} not written`);
      return 1;
    }

    const inputs = solidsInputsOf(lock, await solidsCodeHash(o.repoRoot));
    const art = join(work, 'artifact');
    mkdirSync(art, { recursive: true });
    const local = {
      buildings: join(art, 'buildings.parquet'),
      pieces: join(art, 'pieces.parquet'),
      inputs: join(art, 'inputs.json')
    };
    // One thread and an ORDER BY: the same inputs give the same bytes. The sort spills to disk.
    await db.run('SET threads = 1');
    await db.run(`SET temp_directory = ${q(join(work, 'spill'))}`);
    await db.run(
      `COPY (SELECT * REPLACE (from_base64(vertices) AS vertices, from_base64(indices) AS indices)
             FROM ${readRows(rows.buildings, BUILDING_COLUMNS)} ORDER BY bid)
       TO ${q(local.buildings)} (FORMAT parquet, COMPRESSION zstd)`
    );
    await db.run(
      `COPY (SELECT * REPLACE (from_base64(vertices) AS vertices, from_base64(indices) AS indices)
             FROM ${readRows(rows.pieces, PIECE_COLUMNS)}
             ORDER BY parcel_id NULLS LAST, bid, ordinal)
       TO ${q(local.pieces)} (FORMAT parquet, COMPRESSION zstd)`
    );
    writeFileSync(local.inputs, canonicalJson(inputs) + '\n');

    const files = [];
    for (const key of ['buildings', 'pieces', 'inputs'] as const)
      files.push(await storeDerivedFile(o.rawDir, o.byName, SOLIDS_FILES[key], local[key]));
    const retrievedAt = o.now ?? new Date(o.fixture ? FIXTURE_RETRIEVED_AT : Date.now());
    const entry: LockEntry = {
      id: SOLIDS_ID,
      files,
      retrievedAt: retrievedAt.toISOString(),
      upstreamVersion: solidsUpstreamVersion(inputs),
      rowCount: counts['solids.pieces'],
      license: SOLIDS_LICENSE,
      label: SOLIDS_LABEL,
      homepage: SOLIDS_HOMEPAGE
    };
    writeLock(o.lockPath, { sources: [...main.sources, entry] });
    const bytes = files.reduce((s, f) => s + f.bytes, 0);
    out(
      `${SOLIDS_ID} ${bytes} B (${files.map((f) => `${f.name} ${f.bytes}`).join(', ')}), ` +
        `${((Date.now() - t0) / 1000).toFixed(1)} s`
    );
    out(`wrote the ${SOLIDS_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}
