// `npm run pipeline -- roofs [--sample] [--force] [--lock <path>]`: fit a roof to every candidate
// building with roofer and lock the fits as the `building-roof-fits` artifact
// (docs/dev/roof-fits.md).
// Per 500 m LiDAR tile: the point stream (sfh_lidar.roofpoints) writes the points and the eave
// measures, roofer reconstructs the footprints moved onto the LiDAR, sfh_lidar.roofjson decodes its
// solids back into the footprint's frame, and each fit goes down the ladder (fit-solid.ts). Each
// tile's points, roofer output and rows are kept in a folder of its own under the shared cache's
// roofs-work, keyed by what that tile is made from, so a run makes only the tiles that changed and
// tuning the acceptance values does not rerun roofer.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { findPackageJSON } from 'node:module';
import { cpus, tmpdir, totalmem } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { BOXES } from '../boxes-config.js';
import { sharedCache, type SharedCache } from '../lib/cache-root.js';
import { openDuck, type Duck } from '../lib/duck.js';
import { withKeyLock } from '../lib/key-lock.js';
import { BOXES_ID, boxesLockProblem } from '../lib/lidar/artifact.js';
import { openLidarMosaic, type LidarMosaic } from '../lib/lidar/mosaic.js';
import { uvRun } from '../lib/lidar/python.js';
import {
  canonicalJson,
  entryHash,
  isCommittedLock,
  readLock,
  verifyRaw,
  writeLock,
  type Lock,
  type LockEntry
} from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { storeDerivedFile } from '../lib/raw.js';
import {
  ROOF_FITS_FILES,
  ROOF_FITS_HOMEPAGE,
  ROOF_FITS_ID,
  ROOF_FITS_LABEL,
  ROOF_FITS_LICENSE,
  roofFitsInputsOf,
  roofFitsUpstreamVersion,
  rooferPinSha256
} from '../lib/roofs/artifact.js';
import {
  candidatesNdjson,
  roofCandidates,
  writeCandidatesNdjson,
  type RoofCandidate
} from '../lib/roofs/candidates.js';
import {
  ROOF_FIT_REASONS,
  acceptFit,
  parseRoofjsonLine,
  type DecodedFit,
  type FitCandidates,
  type FitContext,
  type FitMesh,
  type FitVerdict,
  type RoofFitReason,
  type RoofFitRung
} from '../lib/roofs/fit-solid.js';
import { decodeImageryTile, writeImageryPlanes } from '../lib/roofs/imagery-tile.js';
import {
  roofErrorOfBoxes,
  roofErrorOfMesh,
  type RoofErrorResult
} from '../lib/roofs/roof-error.js';
import { ensureRoofer, rooferArgs } from '../lib/roofs/roofer.js';
import { roofFitsCodeHash, roofPointsCodeHash } from '../lib/version.js';
import { ROOF_FITS } from '../roof-fits-config.js';
import { imageryTilesOf, IMAGERY_ID } from '../sources/imagery.js';
import { LIDAR_ID, LIDAR_LOCK, lidarTilesOf, readRasterLock } from '../sources/lidar.js';
import { loadSolidsDb } from './solids.js';

/** Tiles streamed, fitted and reported together (an engineering batch, not a data parameter). */
const BATCH_TILES = 16;
/** A dense downtown tile peaks near 5.5 GB in the point stream: one stream per 8 GB of memory. */
const POINTS_JOBS = Math.max(1, Math.min(4, Math.floor(totalmem() / 8e9)));
/** Roofer reconstructs with about jobs - 1 threads. */
const ROOFER_JOBS = Math.max(2, cpus().length - 1);
const RUNG_ORDER: RoofFitRung[] = ['detailed', 'filled', 'fewer_planes', 'simpler'];
/** The mini fixture's fixed retrieval date (make-fixture.ts); `roofs --fixture` stamps it. */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';

export interface RoofsDeps {
  ensureRoofer: typeof ensureRoofer;
  /** sfh_lidar.roofpoints with these arguments. */
  runPoints(args: string[]): Promise<void>;
  /** roofer, its stdout and stderr into `log`, in log's folder. */
  runRoofer(
    bin: string,
    args: string[],
    env: Record<string, string>,
    log: string
  ): Promise<{ code: number }>;
  /** sfh_lidar.roofjson with these arguments. */
  runRoofjson(args: string[]): Promise<void>;
  /** The buildings to fit and their render boxes. */
  candidates: typeof candidatesAndBoxes;
  /** The version of a package that is installed for this code. */
  versionOf(name: string): string;
}

export interface RoofsCommandOpts {
  lockPath: string;
  rawDir: string;
  byName: boolean;
  repoRoot: string;
  /**
   * The raster lock (LiDAR and photos): default the mini's with byName, else
   * pipeline/lidar.lock.json.
   */
  lidarLockPath?: string;
  now?: Date;
  /** The mini fixture's SB 79 exemption transcription (loadSolidsDb). */
  fixture?: boolean;
  /** Fit only ROOF_SAMPLE_AREAS: needs a lock other than pipeline/sources.lock.json. */
  sample?: boolean;
  force?: boolean;
  deps?: Partial<RoofsDeps>;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

async function python(module: string, args: string[]): Promise<void> {
  const r = await uvRun(['python', '-m', module, ...args]);
  if (r.code !== 0) throw new Error(`${module} failed (exit ${r.code}): ${r.stderr.trim()}`);
}

const defaultDeps: RoofsDeps = {
  ensureRoofer,
  candidates: (o) => candidatesAndBoxes(o),
  versionOf: (name) =>
    (
      JSON.parse(readFileSync(findPackageJSON(name, import.meta.url)!, 'utf8')) as {
        version: string;
      }
    ).version,
  runPoints: (args) => python('sfh_lidar.roofpoints', args),
  runRoofjson: (args) => python('sfh_lidar.roofjson', args),
  runRoofer: (bin, args, env, log) =>
    new Promise((done) => {
      const fd = openSync(log, 'w');
      const child = spawn(bin, args, {
        cwd: dirname(log),
        env: { ...process.env, ...env },
        stdio: ['ignore', fd, fd]
      });
      const finish = (code: number) => {
        closeSync(fd);
        done({ code });
      };
      child.on('error', () => finish(127));
      child.on('close', (code) => finish(code ?? 1));
    })
};

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;
const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/**
 * The decoded photo planes the point stream reads (`<dir>/<tx_ty>/`), in a folder keyed on the
 * photo entry, so a refreshed entry never reuses planes decoded from its old files.
 */
export function imageryPlanes(
  roofsWork: string,
  entry: LockEntry | undefined
): { dir: string; ensure(tile: string, file: string): void } {
  const dir = join(roofsWork, 'imagery', entryHash(entry).slice(0, 16));
  return {
    dir,
    ensure(tile, file) {
      // tile.json is written last: its presence means the tile's planes are whole.
      if (!existsSync(join(dir, tile, 'tile.json')))
        writeImageryPlanes(decodeImageryTile(new Uint8Array(readFileSync(file))), join(dir, tile));
    }
  };
}

/** The refusal of --sample on the committed lock (by real path, a symlink to it too), or null. */
export function sampleLockProblem(o: Pick<RoofsCommandOpts, 'sample' | 'lockPath' | 'repoRoot'>) {
  if (!o.sample || !isCommittedLock(o.lockPath, o.repoRoot)) return null;
  const committed = resolve(o.repoRoot, 'pipeline/sources.lock.json');
  return (
    `roofs --sample writes a sample artifact: give --lock <path> other than ${committed} ` +
    `(got ${o.lockPath})`
  );
}

/** One stats.ndjson row of the point stream. */
interface StreamStats {
  bid: string;
  points: number;
  top_dropped: number;
  canopy_dropped: number;
  green_share: number | null;
  window_ok: boolean;
  eave_reach_p50_m: number;
  eave_reach_p90_m: number;
  exposed_faces: number;
  facade_points_min: number;
  facade_points_median: number;
}

interface Box {
  rings7131: [number, number][][];
  topM: number;
}

/** A building's render boxes (EPSG:7131 rings, top over its ground), by bid. */
async function boxesOf(db: Duck, bids: string[]): Promise<Map<string, Box[]>> {
  const out = new Map<string, Box[]>();
  if (bids.length === 0) return out;
  await db.run('CREATE OR REPLACE TEMP TABLE rf_bids (bid VARCHAR)');
  for (let at = 0; at < bids.length; at += 1000)
    await db.run(
      `INSERT INTO rf_bids VALUES ${bids
        .slice(at, at + 1000)
        .map((b) => `(${q(b)})`)
        .join(',')}`
    );
  const rows = await db.all<{ bid: string; height_m: number; g: string }>(`
    SELECT bid, height_m, ST_AsGeoJSON(geom)::VARCHAR AS g FROM render_boxes
    WHERE bid IN (SELECT bid FROM rf_bids) ORDER BY bid, k`);
  for (const r of rows) {
    const g = JSON.parse(r.g) as { type: string; coordinates: unknown };
    const polys =
      g.type === 'Polygon'
        ? [g.coordinates as [number, number][][]]
        : g.type === 'MultiPolygon'
          ? (g.coordinates as [number, number][][][])
          : [];
    const list = out.get(r.bid) ?? [];
    for (const p of polys) list.push({ rings7131: p, topM: r.height_m });
    out.set(r.bid, list);
  }
  return out;
}

/**
 * The footprints roofer reads, moved by +shift, with bid and ground_m (as the stream writes).
 * ground_m is written as a real literal (13.0, never 13): roofer reads the file through GDAL,
 * which types a field Integer when every value in it is written whole, and roofer then finds no
 * h_ground and fails the run (a lone footprint on a whole-metre ground did).
 */
export function footprintsGeojson(cands: RoofCandidate[]): string {
  const real = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  const features = cands.map((c) => {
    const geometry = JSON.stringify({
      type: 'MultiPolygon',
      coordinates: c.polygons7131.map((poly) =>
        poly.map((ring) => ring.map(([x, y]) => [x + c.shiftDx, y + c.shiftDy]))
      )
    });
    return (
      `{"type":"Feature","properties":{"bid":${JSON.stringify(c.bid)},` +
      `"ground_m":${real(c.groundM)}},"geometry":${geometry}}`
    );
  });
  return `{"type":"FeatureCollection","features":[${features.join(',')}]}`;
}

const readLines = (file: string): string[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '')
    : [];

function decodedFits(file: string): Map<string, DecodedFit> {
  return new Map(
    readLines(file).map((l) => {
      const { bid, fit } = parseRoofjsonLine(l);
      return [bid, fit];
    })
  );
}

/** One fits.parquet row, blobs as base64. */
type Row = Record<string, string | number | boolean | null>;

const finite = (v: number | null | undefined): number | null =>
  v === null || v === undefined || !Number.isFinite(v) ? null : v;

const b64 = (a: ArrayBufferView): string =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');

function rowOf(
  c: RoofCandidate,
  stats: StreamStats | undefined,
  verdict: FitVerdict,
  fits: {
    detailed: DecodedFit | null;
    fewerPlanes?: DecodedFit | null;
    simpler: DecodedFit | null;
  },
  boxes: RoofErrorResult
): Row {
  const fitted = verdict.status === 'fitted' ? verdict : null;
  const used =
    fitted?.rung === 'simpler'
      ? fits.simpler
      : fitted?.rung === 'fewer_planes'
        ? fits.fewerPlanes
        : fits.detailed;
  const error = fitted ? fitted.error : verdict.status === 'fallback' ? verdict.error : undefined;
  const mesh: FitMesh | null = fitted ? fitted.mesh : null;
  return {
    bid: c.bid,
    status: verdict.status,
    reason: verdict.status === 'fallback' ? verdict.reason : null,
    rung: fitted ? fitted.rung : null,
    accepted_by: fitted ? fitted.accepted : null,
    roofer_mode: fits.detailed?.mode ?? null,
    roofer_rmse_m: finite(used?.rmseM),
    roof_planes: used ? used.planes : null,
    triangles: mesh ? mesh.indices.length / 3 : null,
    roof_error_m: finite(error?.rmseM),
    within_1m_share: error ? error.within1mShare : null,
    boxes_error_m: finite(boxes.rmseM),
    boxes_within_1m_share: boxes.cells > 0 ? boxes.within1mShare : null,
    error_cells: boxes.cells,
    points: stats?.points ?? null,
    canopy_dropped: stats?.canopy_dropped ?? null,
    green_share: stats?.green_share ?? null,
    eave_reach_p50_m: stats?.eave_reach_p50_m ?? null,
    eave_reach_p90_m: stats?.eave_reach_p90_m ?? null,
    exposed_faces: stats?.exposed_faces ?? null,
    facade_points_min: stats?.facade_points_min ?? null,
    facade_points_median: stats?.facade_points_median ?? null,
    lng: c.lng,
    lat: c.lat,
    lng_lat: mesh ? b64(mesh.lngLat) : null,
    z_m: mesh ? b64(mesh.zM) : null,
    indices: mesh ? b64(mesh.indices) : null,
    surfaces: mesh ? b64(mesh.surfaces) : null
  };
}

const FIT_COLUMNS = `{bid: 'VARCHAR', status: 'VARCHAR', reason: 'VARCHAR', rung: 'VARCHAR', accepted_by: 'VARCHAR',
  roofer_mode: 'VARCHAR', roofer_rmse_m: 'DOUBLE', roof_planes: 'INTEGER', triangles: 'INTEGER',
  roof_error_m: 'DOUBLE', within_1m_share: 'DOUBLE', boxes_error_m: 'DOUBLE',
  boxes_within_1m_share: 'DOUBLE', error_cells: 'INTEGER', points: 'INTEGER',
  canopy_dropped: 'INTEGER', green_share: 'DOUBLE', eave_reach_p50_m: 'DOUBLE',
  eave_reach_p90_m: 'DOUBLE', exposed_faces: 'INTEGER', facade_points_min: 'INTEGER',
  facade_points_median: 'DOUBLE', lng: 'DOUBLE', lat: 'DOUBLE', lng_lat: 'VARCHAR',
  z_m: 'VARCHAR', indices: 'VARCHAR', surfaces: 'VARCHAR'}`;

function emptyCounts(): Record<string, number> {
  const c: Record<string, number> = {
    'roofs.candidates': 0,
    'roofs.fitted': 0,
    'roofs.triangles': 0,
    'roofs.roof_error_median_mm': 0,
    'roofs.boxes_error_median_mm': 0,
    'roofs.canopy_dropped': 0
  };
  for (const r of RUNG_ORDER) c[`roofs.fitted.rung.${r}`] = 0;
  for (const a of ['rmse', 'within_1m']) c[`roofs.fitted.accepted.${a}`] = 0;
  for (const r of ROOF_FIT_REASONS) c[`roofs.fallback.${r}`] = 0;
  return c;
}

function medianMm(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 1000);
}

/** A candidate's fit context and its boxes' roof error, both read from the LiDAR mosaic. */
function fitContextOf(
  c: RoofCandidate,
  boxes: Box[],
  mosaic: LidarMosaic
): { ctx: FitContext; boxes: RoofErrorResult } {
  const shift = { dx: c.shiftDx, dy: c.shiftDy };
  const boxesError = roofErrorOfBoxes(boxes, c.polygons7131, shift, mosaic);
  return {
    boxes: boxesError,
    ctx: {
      footprint: c.polygons7131,
      budget: ROOF_FITS.triangleBudget,
      heightRangeM: ROOF_FITS.heightRangeM,
      boxesTopM: boxes.length > 0 ? Math.max(...boxes.map((b) => b.topM)) : null,
      aboveBoxesMaxM: ROOF_FITS.aboveBoxesMaxM,
      holeFill: ROOF_FITS.holeFill,
      coplanar: {
        angleDeg: ROOF_FITS.coplanarAngleDeg,
        distanceM: ROOF_FITS.coplanarDistanceM
      },
      insideToleranceM: ROOF_FITS.insideFootprintM,
      roofError: (m) => roofErrorOfMesh(m, c.polygons7131, shift, mosaic),
      boxesError,
      roofErrorMaxM: ROOF_FITS.roofErrorMaxM,
      within1mShareMin: ROOF_FITS.within1mShareMin,
      worseThanBoxesM: ROOF_FITS.worseThanBoxesM
    }
  };
}

/** The run's counts and the roof errors their medians are taken from. */
interface Tally {
  counts: Record<string, number>;
  fittedErrors: number[];
  fittedBoxesErrors: number[];
}

const emptyTally = (): Tally => ({
  counts: emptyCounts(),
  fittedErrors: [],
  fittedBoxesErrors: []
});

/** One candidate's row into the tally. */
function tallyRow(t: Tally, r: Row): void {
  const { counts } = t;
  counts['roofs.candidates']++;
  counts['roofs.canopy_dropped'] += Number(r.canopy_dropped ?? 0);
  if (r.status === 'fitted') {
    counts['roofs.fitted']++;
    counts[`roofs.fitted.rung.${r.rung}`]++;
    counts[`roofs.fitted.accepted.${r.accepted_by}`]++;
    counts['roofs.triangles'] += Number(r.triangles);
    t.fittedErrors.push(Number(r.roof_error_m));
    if (r.boxes_error_m !== null) t.fittedBoxesErrors.push(Number(r.boxes_error_m));
  } else counts[`roofs.fallback.${r.reason}`]++;
}

/** The tally's counts with their medians, by key. */
function tallyCounts(t: Tally): Record<string, number> {
  t.counts['roofs.roof_error_median_mm'] = medianMm(t.fittedErrors);
  t.counts['roofs.boxes_error_median_mm'] = medianMm(t.fittedBoxesErrors);
  return t.counts;
}

/**
 * fits.parquet from the rows in `work`, by bid; one thread, so the same rows give the same bytes.
 */
async function writeFitsParquet(rows: Row[], work: string): Promise<string> {
  const rowsFile = join(work, 'fits.ndjson');
  const fd = openSync(rowsFile, 'w');
  try {
    for (const r of rows) writeSync(fd, JSON.stringify(r) + '\n');
  } finally {
    closeSync(fd);
  }
  const art = join(work, 'artifact');
  mkdirSync(art, { recursive: true });
  const fits = join(art, 'fits.parquet');
  const duck = await openDuck();
  try {
    await duck.run('SET threads = 1');
    await duck.run(
      `COPY (SELECT * REPLACE (from_base64(lng_lat) AS lng_lat, from_base64(z_m) AS z_m,
                               from_base64(indices) AS indices, from_base64(surfaces) AS surfaces)
             FROM read_json(${q(rowsFile)}, format = 'newline_delimited', columns = ${FIT_COLUMNS},
                            maximum_object_size = ${1 << 30})
             ORDER BY bid)
       TO ${q(fits)} (FORMAT parquet, COMPRESSION zstd)`
    );
  } finally {
    duck.close();
  }
  return fits;
}

/**
 * Stores fits.parquet and inputs.json (written beside it) and replaces the lock's
 * building-roof-fits entry, keeping any entry the lock gained meanwhile; returns the files stored.
 */
async function lockFits(
  o: Pick<RoofsCommandOpts, 'lockPath' | 'rawDir' | 'byName'>,
  fitsFile: string,
  rowCount: number,
  inputs: ReturnType<typeof roofFitsInputsOf>,
  retrievedAt: Date
): Promise<LockEntry['files']> {
  const local = { fits: fitsFile, inputs: join(dirname(fitsFile), 'inputs.json') };
  writeFileSync(local.inputs, canonicalJson(inputs) + '\n');
  const files = [];
  for (const k of ['fits', 'inputs'] as const)
    files.push(await storeDerivedFile(o.rawDir, o.byName, ROOF_FITS_FILES[k], local[k]));
  const entry: LockEntry = {
    id: ROOF_FITS_ID,
    files,
    retrievedAt: retrievedAt.toISOString(),
    upstreamVersion: roofFitsUpstreamVersion(inputs),
    rowCount,
    license: ROOF_FITS_LICENSE,
    label: ROOF_FITS_LABEL,
    homepage: ROOF_FITS_HOMEPAGE
  };
  const now = readLock(o.lockPath);
  writeLock(o.lockPath, {
    sources: [...now.sources.filter((s) => s.id !== ROOF_FITS_ID), entry]
  });
  return files;
}

/**
 * The refusal of a lock roofs cannot fit on (no current building-boxes, raw files off), or null.
 */
async function fitsLockProblem(
  o: Pick<RoofsCommandOpts, 'lockPath' | 'rawDir' | 'byName'>
): Promise<{ lock: Lock } | { problem: string }> {
  if (!existsSync(o.lockPath))
    return { problem: `no ${o.lockPath}: run npm run pipeline -- fetch first` };
  const lock = readLock(o.lockPath);
  const refused = outlinesRefusal(lock, o.byName);
  if (refused) return { problem: refused };
  if (!lock.sources.some((s) => s.id === BOXES_ID))
    return { problem: `no ${BOXES_ID} artifact: run npm run pipeline -- boxes` };
  const boxesProblem = boxesLockProblem(lock);
  if (boxesProblem) return { problem: boxesProblem };
  const main = { sources: lock.sources.filter((s) => s.id !== ROOF_FITS_ID) };
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  if (bad.length > 0) return { problem: `raw files do not match the lock:\n  ${bad.join('\n  ')}` };
  return { lock };
}

/** The candidates (loadSolidsDb's buildings) and their render boxes. */
export async function candidatesAndBoxes(
  o: Pick<RoofsCommandOpts, 'lockPath' | 'rawDir' | 'byName' | 'repoRoot' | 'fixture' | 'sample'>
): Promise<{ candidates: RoofCandidate[]; boxes: Map<string, Box[]> }> {
  const db = await loadSolidsDb({
    lockPath: o.lockPath,
    rawDir: o.rawDir,
    byName: o.byName,
    repoRoot: o.repoRoot,
    fixture: o.fixture
  });
  try {
    const candidates = await roofCandidates(db, { sample: o.sample ?? false });
    const boxes = await boxesOf(
      db,
      candidates.map((c) => c.bid)
    );
    return { candidates, boxes };
  } finally {
    db.close();
  }
}

/** The LiDAR tiles the candidates stand on that the raw cache lacks, by name. */
function missingLidarTiles(candidates: RoofCandidate[], lidarTiles: Map<string, string>): string[] {
  const tiles = [...new Set(candidates.map((c) => `${c.tx}_${c.ty}`))].sort();
  return tiles.filter((t) => !lidarTiles.has(t) || !existsSync(lidarTiles.get(t)!));
}

/**
 * The folder of a tile's points and roofer output, `roofs-work/tiles/<tx_ty>-<key>`: the key is
 * what they are made from. The point stream reads the tile's candidates, the points of its window
 * and, under canopy filter nir, the photo of its window; roofer reads what the stream wrote. So
 * another tile's buildings change nothing here.
 */
export async function tileFolders(
  o: Pick<RoofsCommandOpts, 'repoRoot'>,
  roofsWork: string,
  rasterLock: Lock | null
): Promise<(tile: string, candidates: readonly RoofCandidate[]) => string> {
  const entry = (id: string) => rasterLock?.sources.find((s) => s.id === id);
  const nir = ROOF_FITS.canopyFilter === 'nir';
  const shared = {
    schema: 2,
    stream: {
      sizeM: BOXES.tileSizeM,
      padM: ROOF_FITS.pointsPadM,
      topCellM: ROOF_FITS.topCellM,
      topBandM: ROOF_FITS.topBandM,
      canopy: ROOF_FITS.canopyFilter,
      nir: nir ? ROOF_FITS.nir : null,
      vegFrac: BOXES.vegFracMin,
      vegKeepAboveM: BOXES.vegKeepAboveM,
      eaveSearchM: ROOF_FITS.eaveSearchM,
      facadeBandM: ROOF_FITS.facadeBandM
    },
    lidar: entryHash(entry(LIDAR_ID)),
    imagery: nir ? entryHash(entry(IMAGERY_ID)) : '',
    python: await roofPointsCodeHash(o.repoRoot),
    roofer: rooferPinSha256(),
    complexity: [ROOF_FITS.complexityFactor, ROOF_FITS.simplerComplexityFactor],
    // roofer's options (paths, factor and jobs stand in): a new option reruns roofer.
    rooferOptions: rooferArgs({
      pointsDir: '',
      footprints: '',
      outDir: '',
      complexityFactor: 0,
      jobs: 0
    })
  };
  return (tile, candidates) => {
    const key = sha256(
      canonicalJson({ ...shared, tile, candidates: sha256(candidatesNdjson(candidates)) })
    );
    return join(roofsWork, 'tiles', `${tile}-${key.slice(0, 16)}`);
  };
}

/** A tile's rows as an earlier run left them, or null when they were made from anything else. */
function keptRows(folder: string, key: string): Row[] | null {
  const file = join(folder, 'rows.json');
  if (!existsSync(file)) return null;
  const kept = JSON.parse(readFileSync(file, 'utf8')) as { key: string; rows: Row[] };
  return kept.key === key ? kept.rows : null;
}

function keepRows(folder: string, key: string, rows: Row[]): void {
  const tmp = join(folder, `rows.json.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ key, rows }));
  renameSync(tmp, join(folder, 'rows.json'));
}

/** Set a tile folder's time to now: a folder that no run has used for long can be told by its age. */
function markUsed(folder: string): void {
  const now = new Date();
  utimesSync(folder, now, now);
}

/** A tile and the eight around it: its padded window reaches into them. */
function around(tile: string): string[] {
  const [tx, ty] = tile.split('_').map(Number);
  return [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => `${tx + dx}_${ty + dy}`));
}

/**
 * Refuse without a current building-boxes entry, a roofer install, the candidates' LiDAR tiles
 * and (canopyFilter nir) their photo tiles; take the rows of each tile that did not change, fit the
 * others a batch of tiles at a time (with --force, judge every tile's fits again); write
 * fits.parquet (one row a candidate, by bid) beside inputs.json and replace the lock's
 * building-roof-fits entry. Prints one line a count, the bytes and seconds, then `roofs: complete`.
 * When a roofer run failed on any tile: the counts, the failed tiles and where fits.parquet was
 * kept for inspection, exit 1, and no lock entry (so no index record either); a rerun retries them.
 * One run at a time holds the tiles of the shared cache (`roofs-work/tiles.lock`, taken over from a
 * run that is dead): a second one stops at once, exit 1.
 */
export async function roofsCommand(o: RoofsCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const deps: RoofsDeps = { ...defaultDeps, ...o.deps };
  const t0 = Date.now();
  const refused = sampleLockProblem(o);
  if (refused) {
    err(refused);
    return 2;
  }
  const checked = await fitsLockProblem(o);
  if ('problem' in checked) {
    err(checked.problem);
    return 1;
  }
  const { lock } = checked;
  const cache = sharedCache();
  let roofer: { bin: string; env: Record<string, string> };
  try {
    roofer = await deps.ensureRoofer(cache, {
      fetchBytes: async () => {
        throw new Error('roofer is not installed: run npm run pipeline -- roofer-install');
      }
    });
  } catch (e) {
    err((e as Error).message);
    return 1;
  }

  const rasterLock = readRasterLock(
    o.lidarLockPath ?? (o.byName ? LIDAR_LOCK.fixture : LIDAR_LOCK.live)
  );
  if (ROOF_FITS.canopyFilter === 'nir' && !rasterLock?.sources.some((s) => s.id === IMAGERY_ID)) {
    err(
      `canopyFilter nir needs the ${IMAGERY_ID} photos: run npm run pipeline -- fetch --only ${IMAGERY_ID}`
    );
    return 1;
  }

  const lockFile = join(cache.roofsWork, 'tiles.lock');
  let held: string | null = null;
  try {
    return await withKeyLock(
      lockFile,
      () => fitTiles(o, { out, err, deps, t0, lock, cache, roofer, rasterLock }),
      {
        onWait: (h) => {
          held = `pid ${h.pid} on ${h.host}, since ${h.startedAt}`;
          throw new Error(held);
        }
      }
    );
  } catch (e) {
    if (held === null) throw e;
    err(
      `roofs: another run holds the tiles (${held}): wait for it and run again; ` +
        `if that process is no roofs run, delete ${lockFile}`
    );
    return 1;
  }
}

/** What roofsCommand has checked and found before it takes the tiles. */
interface RoofsRun {
  out: (line: string) => void;
  err: (line: string) => void;
  deps: RoofsDeps;
  t0: number;
  lock: Lock;
  cache: SharedCache;
  roofer: { bin: string; env: Record<string, string> };
  rasterLock: Lock | null;
}

/**
 * The run itself, while it holds the tiles. The point stream and roofer write to a folder of this
 * run's own (`roofs-work/runs/`), and only what is whole is moved from there to the tiles: a
 * process that outlives its run writes where no other run reads.
 */
async function fitTiles(
  o: RoofsCommandOpts,
  { out, err, deps, t0, lock, cache, roofer, rasterLock }: RoofsRun
): Promise<number> {
  const lidarTiles = lidarTilesOf(rasterLock, o.rawDir, o.byName);
  const photoTiles = imageryTilesOf(rasterLock, o.rawDir, o.byName);
  const nir = ROOF_FITS.canopyFilter === 'nir';
  const { candidates, boxes } = await deps.candidates(o);
  const tiles = [...new Set(candidates.map((c) => `${c.tx}_${c.ty}`))].sort();
  const missing = missingLidarTiles(candidates, lidarTiles);
  if (missing.length > 0) {
    err(
      `the LiDAR tiles ${missing.join(', ')} are not in the raw cache: run npm run pipeline -- ` +
        'fetch --restore --lidar'
    );
    return 1;
  }
  const photosRead = nir ? [...new Set(tiles.flatMap(around))].sort() : [];
  const missingPhotos = nir
    ? photosRead.filter((t) => photoTiles.has(t) && !existsSync(photoTiles.get(t)!))
    : [];
  if (missingPhotos.length > 0) {
    err(
      `the photo tiles ${missingPhotos.join(', ')} are not in the raw cache: run npm run ` +
        'pipeline -- fetch --restore --lidar'
    );
    return 1;
  }

  const photos = imageryPlanes(
    cache.roofsWork,
    rasterLock?.sources.find((e) => e.id === IMAGERY_ID)
  );
  /** Tiles a roofer run failed on: the run is not locked, and a rerun retries them. */
  const failedTiles = new Set<string>();
  const mosaic = openLidarMosaic(lidarTiles) as LidarMosaic;
  const work = mkdtempSync(join(tmpdir(), 'sfh-roofs-'));
  // The folders of dead runs: none is alive while this one holds the tiles.
  const runs = join(cache.roofsWork, 'runs');
  rmSync(runs, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(runs, { recursive: true });
  const runDir = mkdtempSync(join(runs, `${process.pid}-`));
  const tally = emptyTally();
  const rows: Row[] = [];
  /** The points of the batch after this one: the stream runs while roofer does. */
  let points: Promise<void> = Promise.resolve();
  try {
    const byTile = new Map<string, RoofCandidate[]>();
    for (const c of candidates) {
      const t = `${c.tx}_${c.ty}`;
      const list = byTile.get(t);
      if (list) list.push(c);
      else byTile.set(t, [c]);
    }
    const folderFor = await tileFolders(o, cache.roofsWork, rasterLock);
    const folders = new Map(tiles.map((t) => [t, folderFor(t, byTile.get(t)!)]));
    mkdirSync(join(cache.roofsWork, 'tiles'), { recursive: true });
    // What a tile's rows are made from beside its folder: the code that decodes and judges the
    // fits, with its settings, the survey they are judged by and the boxes they are held against.
    const judged = {
      schema: 1,
      code: await roofFitsCodeHash(o.repoRoot),
      earcut: deps.versionOf('earcut'),
      lidar: entryHash(rasterLock?.sources.find((s) => s.id === LIDAR_ID))
    };
    const rowsKeys = new Map(
      tiles.map((t) => [
        t,
        sha256(
          canonicalJson({
            ...judged,
            folder: basename(folders.get(t)!),
            boxes: sha256(JSON.stringify(byTile.get(t)!.map((c) => boxes.get(c.bid) ?? [])))
          })
        )
      ])
    );
    const todo: string[] = [];
    for (const t of tiles) {
      const kept = o.force ? null : keptRows(folders.get(t)!, rowsKeys.get(t)!);
      if (kept) {
        for (const r of kept) rows.push(r);
        markUsed(folders.get(t)!);
      } else todo.push(t);
    }
    // stats.ndjson is the last file of the stream, in a folder that is moved whole.
    const hasPoints = (t: string) => existsSync(join(folders.get(t)!, 'stats.ndjson'));
    /** The tiles that the stream finished, from this run's folder; one that is there is kept. */
    const takePoints = (batch: string[]): void => {
      for (const t of batch) {
        const made = join(runDir, basename(folders.get(t)!));
        if (hasPoints(t) || !existsSync(join(made, 'stats.ndjson'))) continue;
        rmSync(folders.get(t)!, { recursive: true, force: true });
        renameSync(made, folders.get(t)!);
      }
    };
    const isMade = (t: string) => hasPoints(t) && existsSync(join(folders.get(t)!, 'detailed'));
    const made = todo.filter(isMade);
    out(
      `roofs: ${tiles.length} tiles: ${tiles.length - todo.length} unchanged, ` +
        `${made.length} to judge again, ${todo.length - made.length} to fit`
    );
    const candidatesDir = join(work, 'candidates');
    mkdirSync(candidatesDir);
    const candidatesOf = (t: string) => join(candidatesDir, `${t}.ndjson`);
    for (const t of todo) writeCandidatesNdjson(candidatesOf(t), byTile.get(t)!);
    const nirConfig = join(work, 'nir.json');
    if (nir) writeFileSync(nirConfig, JSON.stringify(ROOF_FITS.nir));

    const streamPoints = async (batch: string[]): Promise<void> => {
      const needed = batch.filter((t) => !hasPoints(t));
      if (needed.length === 0) return;
      if (nir)
        for (const t of new Set(needed.flatMap(around))) {
          const file = photoTiles.get(t);
          if (file) photos.ensure(t, file);
        }
      const args = [
        '--candidates',
        candidatesDir,
        '--tiles',
        needed.join(','),
        '--folders',
        needed.map((t) => basename(folders.get(t)!)).join(','),
        '--out',
        runDir,
        '--cache',
        cache.ept,
        '--size',
        String(BOXES.tileSizeM),
        '--pad',
        String(ROOF_FITS.pointsPadM),
        '--top-cell',
        String(ROOF_FITS.topCellM),
        '--top-band',
        String(ROOF_FITS.topBandM),
        '--veg-frac',
        String(BOXES.vegFracMin),
        '--veg-keep-above',
        String(BOXES.vegKeepAboveM),
        '--canopy',
        ROOF_FITS.canopyFilter,
        ...(nir ? ['--imagery', photos.dir, '--nir-config', nirConfig] : []),
        '--eave-search',
        String(ROOF_FITS.eaveSearchM),
        '--facade-band',
        String(ROOF_FITS.facadeBandM),
        '--jobs',
        String(POINTS_JOBS)
      ];
      try {
        await deps.runPoints(args);
      } finally {
        takePoints(needed);
      }
    };

    // The tiles that have roofer's output first, so that every later batch fills the stream.
    const order = [...made, ...todo.filter((t) => !made.includes(t))];
    const batches: string[][] = [];
    for (let at = 0; at < order.length; at += BATCH_TILES)
      batches.push(order.slice(at, at + BATCH_TILES));
    if (batches.length > 0) points = streamPoints(batches[0]);
    let doneTiles = 0;
    for (const [i, batch] of batches.entries()) {
      await points;
      points = i + 1 < batches.length ? streamPoints(batches[i + 1]) : Promise.resolve();
      points.catch(() => {}); // told by the next batch's await
      for (const t of batch) {
        const tileCands = byTile.get(t)!;
        const tileDir = folders.get(t)!;
        const tileRows: Row[] = [];
        const stats = new Map(
          readLines(join(tileDir, 'stats.ndjson')).map((l) => {
            const s = JSON.parse(l) as StreamStats;
            return [s.bid, s];
          })
        );
        const rooferRun = async (
          name: 'detailed' | 'fewer-planes',
          footprints: string,
          complexityFactor: number
        ): Promise<string | null> => {
          const dir = join(tileDir, name);
          if (existsSync(dir)) return dir;
          const tmp = join(runDir, `${basename(tileDir)}-${name}`);
          mkdirSync(tmp, { recursive: true });
          const args = rooferArgs({
            pointsDir: join(tileDir, 'points.laz'),
            footprints,
            outDir: tmp,
            complexityFactor,
            jobs: ROOFER_JOBS
          });
          const r = await deps.runRoofer(
            roofer.bin,
            args,
            roofer.env,
            join(tileDir, `roofer-${name}.log`)
          );
          if (r.code !== 0) {
            rmSync(tmp, { recursive: true, force: true });
            failedTiles.add(t);
            return null;
          }
          renameSync(tmp, dir);
          return dir;
        };
        const decode = async (
          dir: string,
          lod: '2.2' | '1.3'
        ): Promise<Map<string, DecodedFit>> => {
          const file = join(
            work,
            `${t}-${dir.endsWith('detailed') ? 'detailed' : 'fewer'}-${lod}.ndjson`
          );
          await deps.runRoofjson([
            '--in',
            dir,
            '--candidates',
            candidatesOf(t),
            '--lod',
            lod,
            '--out',
            file
          ]);
          return decodedFits(file);
        };
        const detailedDir = await rooferRun(
          'detailed',
          join(tileDir, 'footprints.geojson'),
          ROOF_FITS.complexityFactor
        );
        const detailed = detailedDir ? await decode(detailedDir, '2.2') : new Map();
        const simpler = detailedDir ? await decode(detailedDir, '1.3') : new Map();

        const contexts = new Map(
          tileCands.map((c) => [c.bid, fitContextOf(c, boxes.get(c.bid) ?? [], mosaic)])
        );
        const verdictOf = (c: RoofCandidate, fewerPlanes?: DecodedFit | null): FitVerdict => {
          const pre = (reason: RoofFitReason): FitVerdict => ({
            status: 'fallback',
            reason,
            needsFewerPlanes: false
          });
          if (!detailedDir) return pre('roofer_failed');
          const s = stats.get(c.bid);
          if (!s) return pre('no_output');
          if (!s.window_ok) return pre('points_window');
          const fits = {
            detailed: detailed.get(c.bid) ?? null,
            simpler: simpler.get(c.bid) ?? null
          };
          return acceptFit(
            fewerPlanes === undefined ? fits : { ...fits, fewerPlanes },
            contexts.get(c.bid)!.ctx
          );
        };
        const verdicts = new Map(tileCands.map((c) => [c.bid, verdictOf(c)]));
        const needing = tileCands.filter((c) => {
          const v = verdicts.get(c.bid)!;
          return v.status === 'fallback' && v.needsFewerPlanes;
        });
        let fewer = new Map<string, DecodedFit>();
        if (needing.length > 0) {
          // An earlier run's output counts only when roofer read these very footprints.
          const text = footprintsGeojson(needing);
          const footprints = join(tileDir, 'fewer-planes.geojson');
          if (!existsSync(footprints) || readFileSync(footprints, 'utf8') !== text)
            rmSync(join(tileDir, 'fewer-planes'), { recursive: true, force: true });
          writeFileSync(footprints, text);
          const dir = await rooferRun(
            'fewer-planes',
            footprints,
            ROOF_FITS.simplerComplexityFactor
          );
          if (dir) fewer = await decode(dir, '2.2');
          for (const c of needing) verdicts.set(c.bid, verdictOf(c, fewer.get(c.bid) ?? null));
        }
        for (const c of tileCands) {
          tileRows.push(
            rowOf(
              c,
              stats.get(c.bid),
              verdicts.get(c.bid)!,
              {
                detailed: detailed.get(c.bid) ?? null,
                fewerPlanes: fewer.get(c.bid) ?? null,
                simpler: simpler.get(c.bid) ?? null
              },
              contexts.get(c.bid)!.boxes
            )
          );
        }
        if (!failedTiles.has(t)) keepRows(tileDir, rowsKeys.get(t)!, tileRows);
        markUsed(tileDir);
        for (const r of tileRows) rows.push(r);
      }
      doneTiles += batch.length;
      out(`roofs: tiles ${doneTiles} of ${todo.length}`);
    }
    for (const r of rows) tallyRow(tally, r);
    const counts = tallyCounts(tally);
    const fitsFile = await writeFitsParquet(rows, work);
    if (failedTiles.size > 0) {
      // Kept for inspection, never locked or indexed: a rerun retries the failed tiles.
      const kept = join(cache.roofsWork, 'fits.parquet');
      copyFileSync(fitsFile, kept);
      for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
      const failed = [...failedTiles].sort();
      err(
        `roofs: roofer failed on ${failed.length} tile${failed.length === 1 ? '' : 's'}: ` +
          `${failed.join(', ')} (logs: roofer-*.log in each tile's folder under ${join(cache.roofsWork, 'tiles')}); ` +
          `wrote ${kept} for inspection; nothing locked: rerun to retry them`
      );
      return 1;
    }
    const inputs = roofFitsInputsOf(lock, rasterLock, {
      code: await roofFitsCodeHash(o.repoRoot),
      roofer: rooferPinSha256(),
      sample: o.sample ?? false
    });
    // The lock may have gained entries while roofer ran: lockFits keeps them.
    const files = await lockFits(o, fitsFile, rows.length, inputs, o.now ?? new Date());
    for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
    const bytes = files.reduce((s, f) => s + f.bytes, 0);
    out(
      `${ROOF_FITS_ID} ${bytes} B (${files.map((f) => `${f.name} ${f.bytes}`).join(', ')}), ` +
        `${((Date.now() - t0) / 1000).toFixed(1)} s`
    );
    out(`wrote the ${ROOF_FITS_ID} entry of ${o.lockPath}`);
    out('roofs: complete');
    return 0;
  } finally {
    await points.catch(() => {});
    rmSync(work, { recursive: true, force: true });
    rmSync(runDir, { recursive: true, force: true });
  }
}

export interface RoofsFixtureOpts {
  lockPath: string;
  rawDir: string;
  repoRoot: string;
  /** The hand-made fits, `{ "<bid>": { detailed, simpler, fewerPlanes? } }` (make-roof-fits.ts). */
  fitsJson: string;
  /** The raster lock: default the mini's. */
  lidarLockPath?: string;
  now?: Date;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/**
 * `roofs --fixture`: the mini fixture's building-roof-fits from its hand-made fits in place of
 * roofer (no Python, no roofer). Each candidate's entry goes down the fit ladder (`acceptFit`)
 * against the mini's LiDAR tile, the fewer-planes rung from the entry's `fewerPlanes` (none when
 * absent); a candidate with no entry is `no_output`, an entry that is not a candidate exits 2
 * naming it. Writes a row a candidate and the lock's entry, stamped with the fixture's date and no
 * roofer pin, so the same inputs give the same bytes on every platform.
 */
export async function roofsFixtureCommand(o: RoofsFixtureOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const at = { lockPath: o.lockPath, rawDir: o.rawDir, byName: true };
  const checked = await fitsLockProblem(at);
  if ('problem' in checked) {
    err(checked.problem);
    return 1;
  }
  const rasterLock = readRasterLock(o.lidarLockPath ?? LIDAR_LOCK.fixture);
  const lidarTiles = lidarTilesOf(rasterLock, o.rawDir, true);
  const { candidates, boxes } = await candidatesAndBoxes({
    ...at,
    repoRoot: o.repoRoot,
    fixture: true
  });
  const hand = JSON.parse(readFileSync(o.fitsJson, 'utf8')) as Record<string, FitCandidates>;
  const bids = new Set(candidates.map((c) => c.bid));
  const strays = Object.keys(hand).filter((bid) => !bids.has(bid));
  if (strays.length > 0) {
    for (const bid of strays) err(`${o.fitsJson}: ${bid} is not a roof-fit candidate`);
    return 2;
  }
  const missing = missingLidarTiles(candidates, lidarTiles);
  if (missing.length > 0) {
    err(`the LiDAR tiles ${missing.join(', ')} are not in ${o.rawDir}`);
    return 1;
  }
  const mosaic = openLidarMosaic(lidarTiles) as LidarMosaic;
  const tally = emptyTally();
  const rows: Row[] = [];
  for (const c of candidates) {
    const entry = hand[c.bid];
    const fits = { detailed: entry?.detailed ?? null, simpler: entry?.simpler ?? null };
    const { ctx, boxes: boxesError } = fitContextOf(c, boxes.get(c.bid) ?? [], mosaic);
    let v = acceptFit(fits, ctx);
    const fewerPlanes = entry?.fewerPlanes ?? null;
    if (v.status === 'fallback' && v.needsFewerPlanes) v = acceptFit({ ...fits, fewerPlanes }, ctx);
    const row = rowOf(c, undefined, v, { ...fits, fewerPlanes }, boxesError);
    rows.push(row);
    tallyRow(tally, row);
  }
  const counts = tallyCounts(tally);
  const work = mkdtempSync(join(tmpdir(), 'sfh-roofs-fixture-'));
  try {
    const fitsFile = await writeFitsParquet(rows, work);
    const inputs = roofFitsInputsOf(checked.lock, rasterLock, {
      code: await roofFitsCodeHash(o.repoRoot),
      roofer: '',
      sample: false
    });
    await lockFits(at, fitsFile, rows.length, inputs, o.now ?? new Date(FIXTURE_RETRIEVED_AT));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (const k of Object.keys(counts).sort()) out(`${k} ${counts[k]}`);
  out(`wrote the ${ROOF_FITS_ID} entry of ${o.lockPath}`);
  out('roofs: complete');
  return 0;
}
