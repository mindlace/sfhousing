// `npx tsx scripts/roof-fit-report.ts <lockPath> [--json]`: what the locked roof fits did, read
// from the building-roof-fits artifact (fits.parquet) and, when the lock has it, the
// building-solids artifact (pieces.parquet, less the buildings a hand-made tower replaces). Prints
// the candidates, the fitted buildings and the fallbacks by reason and by rung, the roof error of
// the fitted buildings against their boxes, the fitted pieces and the fit fallbacks, the triangles
// of the fitted pieces against stage 1's, the eave and facade measures by decile, whether trees
// explain the fallbacks (yes, no, or not measured) and the ten fitted buildings with the highest
// roof error. A report, never a gate. Exit 2 when it cannot run. (docs/dev/roof-fits.md)
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck, type Duck } from '../pipeline/lib/duck';
import { readLock, type Lock } from '../pipeline/lib/lock';
import {
  ROOF_FITS_ID,
  parseRoofFitsUpstreamVersion,
  roofFitsConfigHash,
  roofFitsFileOf
} from '../pipeline/lib/roofs/artifact';
import { ROOF_FIT_REASONS } from '../pipeline/lib/roofs/fit-solid';
import { FIT_PIECE_FALLBACKS } from '../pipeline/lib/solids/assemble';
import { solidsFilesOf } from '../pipeline/lib/solids/artifact';
import { ROOF_FITS } from '../pipeline/roof-fits-config';

type CanopyFilter = (typeof ROOF_FITS)['canopyFilter'];

/** A fit with this share of its footprint's photo pixels green is counted as under trees. */
export const GREEN_SHARE_TREES = 0.1;

const RUNGS = ['detailed', 'filled', 'fewer_planes', 'simpler'] as const;
const CLAUSES = ['rmse', 'within_1m'] as const;
const DECILES = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

export interface WorstFit {
  bid: string;
  lng: number;
  lat: number;
  roofErrorM: number;
}

export interface RoofFitReport {
  candidates: number;
  fitted: number;
  /** Triangles of the fitted buildings' meshes. */
  fitTriangles: number;
  fallbackByReason: Record<string, number>;
  fittedByRung: Record<string, number>;
  fittedByClause: Record<string, number>;
  /** Over fitted buildings: the roof error and the same buildings' boxes' error, metres. */
  roofError: { median: number; p90: number; boxesMedian: number; boxesP90: number } | null;
  /** The same two, as the share of cells within 1 m. */
  within1m: { median: number; boxesMedian: number } | null;
  /** Null when the lock has no building-solids artifact. */
  pieces: {
    fitted: number;
    fitFallbackByReason: Record<string, number>;
    fittedTriangles: number;
    stage1TrianglesOfFitted: number;
    cityTriangles: number;
    cityStage1Triangles: number;
  } | null;
  /** Nine values each (the 10th to the 90th percentile) over fitted buildings. */
  eaveReachP50Deciles: number[];
  eaveReachP90Deciles: number[];
  facadePointsPerFaceDeciles: number[];
  /** The canopy filter the fits were made with; null when unknown. */
  canopyFilter: CanopyFilter | null;
  trees: {
    /** Buildings with a green_share (measured only under the near-infrared filter). */
    measuredFallbacks: number;
    measuredFitted: number;
    fallbacksUnderTrees: number;
    fittedUnderTrees: number;
    fallbackShare: number;
    fittedShare: number;
    /** Null unless both the fitted buildings and the fallbacks have green shares. */
    asCause: boolean | null;
  };
  worst: WorstFit[];
}

const q = (path: string): string => path.replaceAll("'", "''");

async function counts(db: Duck, sql: string): Promise<Record<string, number>> {
  const rows = await db.all<{ k: string; n: number }>(sql);
  return Object.fromEntries(rows.map((r) => [r.k, r.n]));
}

async function deciles(db: Duck, fits: string, expr: string): Promise<number[]> {
  const [row] = await db.all<{ d: number[] | null }>(
    `SELECT quantile_cont(${expr}, [${DECILES.join(', ')}]) AS d
     FROM read_parquet('${fits}') WHERE status = 'fitted'`
  );
  return row?.d ?? [];
}

/** The ten fitted buildings with the highest roof error, highest first. */
export async function worstFitted(fitsPath: string, n = 10): Promise<WorstFit[]> {
  const db = await openDuck();
  try {
    const rows = await db.all<{ bid: string; lng: number; lat: number; e: number }>(
      `SELECT bid, lng, lat, roof_error_m AS e FROM read_parquet('${q(fitsPath)}')
       WHERE status = 'fitted' AND roof_error_m IS NOT NULL ORDER BY e DESC, bid LIMIT ${n}`
    );
    return rows.map((r) => ({ bid: r.bid, lng: r.lng, lat: r.lat, roofErrorM: r.e }));
  } finally {
    db.close();
  }
}

/** Yes when the fallbacks' share under trees is at least twice the fitted buildings' and half. */
export function treesAsCause(fallbackShare: number, fittedShare: number): boolean {
  return fallbackShare >= 2 * fittedShare && fallbackShare >= 0.5;
}

export async function roofFitReport(files: {
  fits: string;
  pieces?: string;
  /** The canopy filter the fits were made with (fitsCanopyFilter); unknown when left out. */
  canopyFilter?: CanopyFilter | null;
}): Promise<RoofFitReport> {
  const fits = q(files.fits);
  const db = await openDuck();
  try {
    const [total] = await db.all<{ n: number; fitted: number; t: number }>(
      `SELECT count(*)::INTEGER AS n, count(*) FILTER (status = 'fitted')::INTEGER AS fitted,
              coalesce(sum(triangles) FILTER (status = 'fitted'), 0)::DOUBLE AS t
       FROM read_parquet('${fits}')`
    );
    const fallbackByReason = {
      ...Object.fromEntries(ROOF_FIT_REASONS.map((r) => [r, 0])),
      ...(await counts(
        db,
        `SELECT reason AS k, count(*)::INTEGER AS n FROM read_parquet('${fits}')
         WHERE status = 'fallback' GROUP BY reason`
      ))
    };
    const fittedBy = (column: string): Promise<Record<string, number>> =>
      counts(
        db,
        `SELECT ${column} AS k, count(*)::INTEGER AS n FROM read_parquet('${fits}')
         WHERE status = 'fitted' GROUP BY ${column}`
      );
    const [byRung, byClause] = [await fittedBy('rung'), await fittedBy('accepted_by')];
    const [error] = await db.all<{
      m: number | null;
      p: number | null;
      bm: number | null;
      bp: number | null;
      wm: number | null;
      wb: number | null;
    }>(
      `SELECT quantile_cont(roof_error_m, 0.5) AS m, quantile_cont(roof_error_m, 0.9) AS p,
              quantile_cont(boxes_error_m, 0.5) AS bm, quantile_cont(boxes_error_m, 0.9) AS bp,
              quantile_cont(within_1m_share, 0.5) AS wm,
              quantile_cont(boxes_within_1m_share, 0.5) AS wb
       FROM read_parquet('${fits}') WHERE status = 'fitted' AND roof_error_m IS NOT NULL`
    );
    let pieces: RoofFitReport['pieces'] = null;
    if (files.pieces) {
      const [p] = await db.all<Record<string, number>>(
        `SELECT
           count(*) FILTER (method = 'fitted' AND fit_fallback IS NULL AND NOT replaced)::INTEGER AS fitted,
           coalesce(sum(triangles) FILTER (WHERE method = 'fitted' AND fit_fallback IS NULL
                                            AND NOT replaced),
                    0)::DOUBLE AS ft,
           coalesce(sum(stage1_triangles) FILTER (WHERE method = 'fitted' AND fit_fallback IS NULL
                                                   AND NOT replaced),
                    0)::DOUBLE AS fs,
           coalesce(sum(triangles), 0)::DOUBLE AS ct,
           coalesce(sum(stage1_triangles), 0)::DOUBLE AS cs
         FROM read_parquet('${q(files.pieces)}')`
      );
      pieces = {
        fitted: p.fitted,
        fitFallbackByReason: {
          ...Object.fromEntries(FIT_PIECE_FALLBACKS.map((r) => [r, 0])),
          ...(await counts(
            db,
            `SELECT fit_fallback AS k, count(*)::INTEGER AS n
             FROM read_parquet('${q(files.pieces)}') WHERE fit_fallback IS NOT NULL AND NOT replaced
             GROUP BY fit_fallback`
          ))
        },
        fittedTriangles: p.ft,
        stage1TrianglesOfFitted: p.fs,
        cityTriangles: p.ct,
        cityStage1Triangles: p.cs
      };
    }
    const [green] = await db.all<{
      mf: number;
      mt: number;
      uf: number;
      ut: number;
    }>(
      `SELECT count(*) FILTER (status = 'fallback' AND green_share IS NOT NULL)::INTEGER AS mf,
              count(*) FILTER (status = 'fitted' AND green_share IS NOT NULL)::INTEGER AS mt,
              count(*) FILTER (status = 'fallback'
                               AND green_share >= ${GREEN_SHARE_TREES})::INTEGER AS uf,
              count(*) FILTER (status = 'fitted'
                               AND green_share >= ${GREEN_SHARE_TREES})::INTEGER AS ut
       FROM read_parquet('${fits}')`
    );
    const fallbackShare = green.mf > 0 ? green.uf / green.mf : 0;
    const fittedShare = green.mt > 0 ? green.ut / green.mt : 0;
    return {
      candidates: total.n,
      fitted: total.fitted,
      fitTriangles: total.t,
      fallbackByReason,
      fittedByRung: { ...Object.fromEntries(RUNGS.map((r) => [r, 0])), ...byRung },
      fittedByClause: { ...Object.fromEntries(CLAUSES.map((r) => [r, 0])), ...byClause },
      roofError:
        error?.m === null || error === undefined
          ? null
          : { median: error.m, p90: error.p!, boxesMedian: error.bm!, boxesP90: error.bp! },
      within1m:
        error?.wm === null || error === undefined
          ? null
          : { median: error.wm, boxesMedian: error.wb! },
      pieces,
      eaveReachP50Deciles: await deciles(db, fits, 'eave_reach_p50_m'),
      eaveReachP90Deciles: await deciles(db, fits, 'eave_reach_p90_m'),
      facadePointsPerFaceDeciles: await deciles(
        db,
        fits,
        'CASE WHEN exposed_faces > 0 THEN facade_points_median END'
      ),
      canopyFilter: files.canopyFilter ?? null,
      trees: {
        measuredFallbacks: green.mf,
        measuredFitted: green.mt,
        fallbacksUnderTrees: green.uf,
        fittedUnderTrees: green.ut,
        fallbackShare,
        fittedShare,
        asCause: green.mf > 0 && green.mt > 0 ? treesAsCause(fallbackShare, fittedShare) : null
      },
      worst: await worstFitted(files.fits)
    };
  } finally {
    db.close();
  }
}

const m2 = (x: number): string => x.toFixed(2);
const list = (xs: number[], digits: number): string =>
  xs.length ? xs.map((x) => x.toFixed(digits)).join(' ') : 'none';
const int = (x: number): string => Math.round(x).toLocaleString('en-US');

/** The report as text, one line a figure. */
export function formatRoofFitReport(r: RoofFitReport): string {
  const lines: string[] = [];
  lines.push(
    `roofs.candidates ${r.candidates}`,
    `roofs.fitted ${r.fitted}`,
    `roofs.triangles ${r.fitTriangles}`
  );
  for (const [k, n] of Object.entries(r.fittedByRung)) lines.push(`roofs.fitted.rung.${k} ${n}`);
  for (const [k, n] of Object.entries(r.fittedByClause))
    lines.push(`roofs.fitted.accepted.${k} ${n}`);
  for (const [k, n] of Object.entries(r.fallbackByReason)) lines.push(`roofs.fallback.${k} ${n}`);
  if (r.roofError) {
    const e = r.roofError;
    lines.push(
      `roof error median ${m2(e.median)} m (boxes ${m2(e.boxesMedian)} m), ` +
        `p90 ${m2(e.p90)} m (boxes ${m2(e.boxesP90)} m)`
    );
  } else lines.push('roof error: no fitted building');
  if (r.within1m)
    lines.push(
      `cells within 1 m, median share ${m2(r.within1m.median)} ` +
        `(boxes ${m2(r.within1m.boxesMedian)})`
    );
  if (r.pieces) {
    const p = r.pieces;
    lines.push(`pieces.fitted ${p.fitted}`);
    for (const [k, n] of Object.entries(p.fitFallbackByReason))
      lines.push(`pieces.fit_fallback.${k} ${n}`);
    lines.push(
      `triangles of fitted pieces ${int(p.fittedTriangles)} ` +
        `(stage 1, same pieces ${int(p.stage1TrianglesOfFitted)})`,
      `triangles, city ${int(p.cityTriangles)} ` +
        `(stage 1 for every piece ${int(p.cityStage1Triangles)})`
    );
  } else lines.push('pieces: the lock has no building-solids artifact');
  lines.push(
    `eave reach p50 deciles (m, 10th to 90th) ${list(r.eaveReachP50Deciles, 2)}`,
    `eave reach p90 deciles (m, 10th to 90th) ${list(r.eaveReachP90Deciles, 2)}`,
    `facade points per exposed face deciles (10th to 90th) ${list(r.facadePointsPerFaceDeciles, 1)}`
  );
  const t = r.trees;
  lines.push(
    t.measuredFallbacks + t.measuredFitted === 0
      ? 'trees: green_share is not measured' +
          (r.canopyFilter ? ` (canopy filter ${r.canopyFilter})` : '')
      : `trees: green_share >= ${GREEN_SHARE_TREES} on ${t.fallbacksUnderTrees} of ` +
          `${t.measuredFallbacks} fallbacks (${m2(t.fallbackShare)}) and ` +
          `${t.fittedUnderTrees} of ` +
          `${t.measuredFitted} fitted (${m2(t.fittedShare)})`,
    `trees as cause: ${t.asCause === null ? 'not measured' : t.asCause ? 'yes' : 'no'}`,
    'highest roof error, fitted (bid, lng, lat, error m):'
  );
  for (const w of r.worst)
    lines.push(`  ${w.bid} ${w.lng.toFixed(5)} ${w.lat.toFixed(5)} ${m2(w.roofErrorM)}`);
  return lines.join('\n');
}

/**
 * The canopy filter the lock's building-roof-fits entry was made with: this tree's
 * `ROOF_FITS.canopyFilter` when the entry's config prefix is this tree's, else null (the artifact
 * records the config by its hash only).
 */
export function fitsCanopyFilter(lock: Lock): CanopyFilter | null {
  const entry = lock.sources.find((s) => s.id === ROOF_FITS_ID);
  if (!entry) return null;
  let config: string;
  try {
    config = parseRoofFitsUpstreamVersion(entry.upstreamVersion).config;
  } catch {
    return null;
  }
  return config === roofFitsConfigHash().slice(0, 12) ? ROOF_FITS.canopyFilter : null;
}

export async function main(argv: string[]): Promise<number> {
  const args = argv.filter((a) => !a.startsWith('--'));
  const json = argv.includes('--json');
  const lockPath = args[0];
  if (!lockPath || !existsSync(lockPath)) {
    console.error('usage: roof-fit-report.ts <lockPath> [--json]');
    return 2;
  }
  const lock = readLock(lockPath);
  const rawDir = sharedCache().raw;
  const fits = roofFitsFileOf(lock, rawDir, false);
  if (!fits || !existsSync(fits)) {
    console.error(`no building-roof-fits for ${lockPath}: run npm run pipeline -- roofs`);
    return 2;
  }
  const solids = solidsFilesOf(lock, rawDir, false);
  const report = await roofFitReport({
    fits,
    pieces: solids && existsSync(solids.pieces) ? solids.pieces : undefined,
    canopyFilter: fitsCanopyFilter(lock)
  });
  console.log(json ? JSON.stringify(report) : formatRoofFitReport(report));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
