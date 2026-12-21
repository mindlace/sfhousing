// `npm run pipeline -- roofs grade [--json]`: grade the near-infrared tree filter on the sample
// against today's raster mask (docs/dev/roof-fits.md, "The tree filter"). It fits the sample under
// each filter as `roofs --sample` does, on a scratch copy of the committed lock (so it writes
// nothing to any lock, and reuses the per-tile points and roofer output under roofs-work), then
// runs sfh_lidar.roofgrade per tile (cached under roofs-work/grade/<key>/) and prints the counts
// beside the three bars. It sets nothing: ROOF_FITS.canopyFilter is set by hand from its result.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { BOXES } from '../boxes-config.js';
import { sharedCache } from '../lib/cache-root.js';
import { openDuck } from '../lib/duck.js';
import { entryHash } from '../lib/lidar/artifact.js';
import { uvRun } from '../lib/lidar/python.js';
import { canonicalJson, readLock } from '../lib/lock.js';
import { roofFitsFileOf } from '../lib/roofs/artifact.js';
import { roofCandidates } from '../lib/roofs/candidates.js';
import { roofPointsCodeHash } from '../lib/version.js';
import { ROOF_FITS } from '../roof-fits-config.js';
import { IMAGERY_ID } from '../sources/imagery.js';
import { LIDAR_ID, LIDAR_LOCK, readRasterLock } from '../sources/lidar.js';
import { imageryPlanes, roofsCommand, type RoofsCommandOpts } from './roofs.js';
import { loadSolidsDb } from './solids.js';

/** The bars, by the plan's decision (the canopy bar's baseline is today's raster mask). */
export const GRADE_BARS = {
  photoOffsetP90MaxM: 0.5,
  wronglyRemovedMax: 0.02,
  canopyDecreaseMin: 0.8
};
/**
 * A grade tile peaks near 6.2 GB (measured, three jobs on 24 GB), so one tile per 8 GB of memory,
 * as roofs.ts.
 */
const GRADE_JOBS = Math.max(1, Math.min(4, Math.floor(totalmem() / 8e9)));

type Filter = 'raster' | 'nir';
type GradeFilter = Filter | 'none';

/** What sfh_lidar.roofgrade prints: every tile's photo offset and the counts summed. */
export interface GradeCounts {
  /** score null: the tile has no photo or under 2,000 LiDAR vegetation cells; left out. */
  photoOffsets: {
    tile: string;
    eastM: number | null;
    northM: number | null;
    score: number | null;
  }[];
  wronglyRemoved: { onPlane: number; removed: number };
  canopyLeft: Record<GradeFilter, { count: number; kept: number }>;
}

/** The sample fitted under each filter, and sfh_lidar.roofgrade's arguments. */
export interface GradeFits {
  fitted: Record<Filter, number>;
  args: string[];
}

export interface RoofsGradeOpts extends RoofsCommandOpts {
  json?: boolean;
  runGrade?: (args: string[]) => Promise<GradeCounts>;
  /** Default: fit the sample under raster and nir (gradeFits). */
  runFits?: () => Promise<GradeFits>;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/** The numpy percentile (linear) of sorted values. */
function percentile(sorted: number[], p: number): number {
  const at = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/** The printed values in order, the bars met and the bars missed. */
export function gradeLines(
  c: GradeCounts,
  fitted: Record<Filter, number>
): { values: [string, number | null][]; missed: string[] } {
  const magnitudes = c.photoOffsets
    .filter((o) => o.score !== null && o.eastM !== null && o.northM !== null)
    .map((o) => Math.hypot(o.eastM!, o.northM!))
    .sort((a, b) => a - b);
  const p90 = magnitudes.length ? percentile(magnitudes, 90) : null;
  const wrongly = ratio(c.wronglyRemoved.removed, c.wronglyRemoved.onPlane);
  const left = c.canopyLeft;
  const decrease = (base: number) => (base > 0 ? 1 - left.nir.count / base : null);
  const vsRaster = decrease(left.raster.count);
  const missed: string[] = [];
  if (p90 === null || p90 > GRADE_BARS.photoOffsetP90MaxM) missed.push('photo offset');
  if (wrongly === null || wrongly > GRADE_BARS.wronglyRemovedMax) missed.push('wrongly removed');
  if (vsRaster === null || vsRaster < GRADE_BARS.canopyDecreaseMin) missed.push('canopy left');
  const values: [string, number | null][] = [
    ['grade.photo_offset.median_m', magnitudes.length ? percentile(magnitudes, 50) : null],
    ['grade.photo_offset.p90_m', p90],
    ['grade.photo_offset.max_m', magnitudes.length ? magnitudes[magnitudes.length - 1] : null],
    ['grade.photo_offset.tiles', magnitudes.length],
    ['grade.wrongly_removed_share', wrongly],
    ['grade.canopy_left.raster', left.raster.count],
    ['grade.canopy_left.nir', left.nir.count],
    ['grade.canopy_left.none', left.none.count],
    ['grade.canopy_decrease_vs_raster', vsRaster],
    ['grade.canopy_decrease_vs_none', decrease(left.none.count)],
    ['grade.fitted.raster', fitted.raster],
    ['grade.fitted.nir', fitted.nir],
    ['grade.bars_met', missed.length === 0 ? 1 : 0]
  ];
  return { values, missed };
}

/** Metres to the millimetre, shares to four places, counts whole. */
function shown(key: string, v: number | null): string {
  if (v === null) return 'n/a';
  if (key.endsWith('_m')) return v.toFixed(3);
  if (key.endsWith('share') || key.includes('decrease')) return v.toFixed(4);
  return String(v);
}

/**
 * Run the grade and print it: one line a value (`grade.<name> <value>`, n/a where it cannot be
 * measured), a `grade.missed <bar>` line for each bar missed, then `roofs grade: complete`. With
 * json, one JSON document on out ({ grade, missed, photoOffsets, counts }) and the complete line
 * on err. 0 whether or not the bars are met; 2 when it cannot run (a rerun resumes).
 */
export async function roofsGrade(o: RoofsGradeOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  let fits: GradeFits;
  let counts: GradeCounts;
  try {
    fits = await (o.runFits ?? (() => gradeFits(o, err)))();
    counts = await (o.runGrade ?? runRoofgrade)(fits.args);
  } catch (e) {
    err(`roofs grade: ${(e as Error).message}`);
    return 2;
  }
  const { values, missed } = gradeLines(counts, fits.fitted);
  const seconds = `roofs grade: ${((Date.now() - t0) / 1000).toFixed(1)} s`;
  if (o.json) {
    out(
      JSON.stringify(
        {
          grade: Object.fromEntries(values),
          missed,
          photoOffsets: counts.photoOffsets,
          counts
        },
        null,
        2
      )
    );
    err(seconds);
    err('roofs grade: complete');
    return 0;
  }
  for (const [k, v] of values) out(`${k} ${shown(k, v)}`);
  for (const m of missed) out(`grade.missed ${m}`);
  out(seconds);
  out('roofs grade: complete');
  return 0;
}

/** sfh_lidar.roofgrade with these arguments: its last stdout line. */
async function runRoofgrade(args: string[]): Promise<GradeCounts> {
  const r = await uvRun(['python', '-m', 'sfh_lidar.roofgrade', ...args]);
  if (r.code !== 0)
    throw new Error(`sfh_lidar.roofgrade failed (exit ${r.code}): ${r.stderr.trim()}`);
  return JSON.parse(r.stdout.trim().split('\n').at(-1)!) as GradeCounts;
}

/** Run f with ROOF_FITS.canopyFilter set to filter, then put it back. */
async function underFilter<T>(filter: Filter, f: () => Promise<T>): Promise<T> {
  const config = ROOF_FITS as unknown as { canopyFilter: Filter };
  const was = config.canopyFilter;
  config.canopyFilter = filter;
  try {
    return await f();
  } finally {
    config.canopyFilter = was;
  }
}

const fromB64 = (s: string): ArrayBuffer => {
  const b = Buffer.from(s, 'base64');
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

/**
 * The fitted rows of a fits.parquet as roofgrade's meshes NDJSON (roof triangles only), and their
 * count.
 */
export async function meshesOf(parquet: string): Promise<{ fitted: number; text: string }> {
  const duck = await openDuck();
  try {
    const rows = await duck.all<{ bid: string; ll: string; z: string; i: string; s: string }>(
      `SELECT bid, to_base64(lng_lat) AS ll, to_base64(z_m) AS z, to_base64(indices) AS i,
              to_base64(surfaces) AS s
       FROM read_parquet('${parquet.replaceAll("'", "''")}') WHERE status = 'fitted' ORDER BY bid`
    );
    const lines = rows.map((r) => {
      const indices = new Uint32Array(fromB64(r.i));
      const surfaces = new Uint8Array(fromB64(r.s));
      const roof: number[] = [];
      surfaces.forEach((surface, t) => {
        if (surface === 1) roof.push(indices[3 * t], indices[3 * t + 1], indices[3 * t + 2]);
      });
      return JSON.stringify({
        bid: r.bid,
        lng_lat: Array.from(new Float64Array(fromB64(r.ll))),
        z_m: Array.from(new Float32Array(fromB64(r.z))),
        roof
      });
    });
    return { fitted: rows.length, text: lines.map((l) => l + '\n').join('') };
  } finally {
    duck.close();
  }
}

/** Write text to file unless it already holds exactly that. */
function writeIfChanged(file: string, text: string): void {
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) writeFileSync(file, text);
}

/**
 * The sample fitted under raster and under nir (roofsCommand --sample on a scratch copy of the
 * lock, its progress on log), the fits as roof meshes, the candidates and the grade's folder.
 */
export async function gradeFits(
  o: RoofsGradeOpts,
  log: (line: string) => void
): Promise<GradeFits> {
  const rasterLock = readRasterLock(o.lidarLockPath ?? LIDAR_LOCK.live);
  const photoEntry = rasterLock?.sources.find((s) => s.id === IMAGERY_ID);
  if (!photoEntry)
    throw new Error(`no ${IMAGERY_ID} photos: run npm run pipeline -- fetch --only ${IMAGERY_ID}`);
  if (!existsSync(o.lockPath)) throw new Error(`no ${o.lockPath}: run npm run pipeline -- fetch`);
  const scratch = mkdtempSync(join(tmpdir(), 'sfh-roofs-grade-'));
  const fitted = { raster: 0, nir: 0 };
  const meshes = { raster: '', nir: '' };
  try {
    for (const filter of ['raster', 'nir'] as const) {
      const lockPath = join(scratch, `${filter}.lock.json`);
      copyFileSync(o.lockPath, lockPath);
      log(`roofs grade: the sample under ${filter}`);
      const code = await underFilter(filter, () =>
        roofsCommand({ ...o, lockPath, sample: true, out: log, err: log })
      );
      if (code !== 0)
        throw new Error(`roofs --sample under ${filter} exited ${code}: rerun roofs grade`);
      const parquet = roofFitsFileOf(readLock(lockPath), o.rawDir, o.byName);
      if (!parquet) throw new Error(`roofs --sample under ${filter} locked no fits`);
      ({ fitted: fitted[filter], text: meshes[filter] } = await meshesOf(parquet));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const db = await loadSolidsDb({
    lockPath: o.lockPath,
    rawDir: o.rawDir,
    byName: o.byName,
    repoRoot: o.repoRoot,
    fixture: o.fixture
  });
  let candidatesText: string;
  let tiles: string[];
  try {
    const candidates = await roofCandidates(db, { sample: true });
    candidatesText = candidates.map((c) => JSON.stringify(c) + '\n').join('');
    tiles = [...new Set(candidates.map((c) => `${c.tx}_${c.ty}`))].sort();
  } finally {
    db.close();
  }
  const cache = sharedCache();
  const key = sha256(
    canonicalJson({
      schema: 1,
      stream: {
        sizeM: BOXES.tileSizeM,
        padM: ROOF_FITS.pointsPadM,
        topCellM: ROOF_FITS.topCellM,
        topBandM: ROOF_FITS.topBandM,
        vegFrac: BOXES.vegFracMin,
        vegKeepAboveM: BOXES.vegKeepAboveM,
        nir: ROOF_FITS.nir
      },
      lidar: entryHash(rasterLock?.sources.find((s) => s.id === LIDAR_ID)),
      imagery: entryHash(photoEntry),
      candidates: sha256(candidatesText),
      meshes: { raster: sha256(meshes.raster), nir: sha256(meshes.nir) },
      python: await roofPointsCodeHash(o.repoRoot)
    })
  ).slice(0, 16);
  const dir = join(cache.roofsWork, 'grade', key);
  mkdirSync(dir, { recursive: true });
  const files = {
    candidates: join(dir, 'candidates.ndjson'),
    raster: join(dir, 'meshes-raster.ndjson'),
    nir: join(dir, 'meshes-nir.ndjson'),
    config: join(dir, 'nir.json')
  };
  writeIfChanged(files.candidates, candidatesText);
  writeIfChanged(files.raster, meshes.raster);
  writeIfChanged(files.nir, meshes.nir);
  writeIfChanged(files.config, JSON.stringify(ROOF_FITS.nir));
  const args = [
    '--candidates',
    files.candidates,
    '--tiles',
    tiles.join(','),
    '--out',
    dir,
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
    '--imagery',
    imageryPlanes(cache.roofsWork, photoEntry).dir,
    '--nir-config',
    files.config,
    '--meshes-raster',
    files.raster,
    '--meshes-nir',
    files.nir,
    '--jobs',
    String(GRADE_JOBS)
  ];
  log(`roofs grade: grading ${tiles.length} tiles into ${dir}`);
  return { fitted, args };
}
