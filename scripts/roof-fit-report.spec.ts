import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDuck } from '../pipeline/lib/duck';
import type { Lock } from '../pipeline/lib/lock';
import { ROOF_FITS_ID, roofFitsConfigHash } from '../pipeline/lib/roofs/artifact';
import { ROOF_FITS } from '../pipeline/roof-fits-config';
import {
  fitsCanopyFilter,
  formatRoofFitReport,
  roofFitReport,
  treesAsCause,
  worstFitted
} from './roof-fit-report';

const dir = mkdtempSync(join(tmpdir(), 'roof-fit-report-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Fit {
  bid: string;
  status: 'fitted' | 'fallback';
  reason?: string;
  rung?: string;
  accepted_by?: string;
  roof_error_m?: number;
  boxes_error_m?: number;
  green_share?: number;
}

const sql = (v: string | number | undefined): string =>
  v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${v}'`;

let written = 0;
/** fits.parquet with the columns the report reads; the others are not needed. */
async function fitsParquet(rows: Fit[]): Promise<string> {
  const path = join(dir, `fits-${written++}.parquet`);
  const db = await openDuck();
  try {
    await db.run(`CREATE TABLE t (bid VARCHAR, status VARCHAR, reason VARCHAR, rung VARCHAR,
      accepted_by VARCHAR, triangles INTEGER, roof_error_m DOUBLE, boxes_error_m DOUBLE,
      within_1m_share DOUBLE,
      boxes_within_1m_share DOUBLE, green_share DOUBLE, eave_reach_p50_m DOUBLE,
      eave_reach_p90_m DOUBLE, exposed_faces INTEGER, facade_points_median DOUBLE,
      lng DOUBLE, lat DOUBLE)`);
    for (const r of rows)
      await db.run(
        `INSERT INTO t VALUES (${sql(r.bid)}, ${sql(r.status)}, ${sql(r.reason)}, ${sql(r.rung)},
          ${sql(r.accepted_by)}, 12, ${sql(r.roof_error_m)}, ${sql(r.boxes_error_m)}, 0.95, 0.5,
          ${sql(r.green_share)}, 0.2, 1.9, 4, 30, -122.4, 37.77)`
      );
    await db.run(`COPY t TO '${path}' (FORMAT parquet)`);
  } finally {
    db.close();
  }
  return path;
}

const THREE: Fit[] = [
  {
    bid: 'a',
    status: 'fitted',
    rung: 'detailed',
    accepted_by: 'rmse',
    roof_error_m: 0.4,
    boxes_error_m: 1.1,
    green_share: 0
  },
  { bid: 'b', status: 'fallback', reason: 'roof_error', green_share: 0.3 },
  { bid: 'c', status: 'fallback', reason: 'not_closed', green_share: 0.3 }
];

describe('roofFitReport', () => {
  it('reports roof error against the boxes and trees as cause', async () => {
    const out = formatRoofFitReport(await roofFitReport({ fits: await fitsParquet(THREE) }));
    expect(out).toContain('roofs.candidates 3');
    expect(out).toContain('roofs.fitted 1');
    expect(out).toContain('roofs.triangles 12');
    expect(out).toContain('roofs.fallback.roof_error 1');
    expect(out).toContain('roofs.fallback.not_closed 1');
    expect(out).toContain('roofs.fitted.rung.detailed 1');
    expect(out).toContain('roof error median 0.40 m (boxes 1.10 m)');
    expect(out).toContain('trees as cause: yes');
  });

  it('says trees are not the cause when the fitted buildings are as green', async () => {
    const rows = THREE.map((r) => ({ ...r, green_share: 0.3 }));
    const report = await roofFitReport({ fits: await fitsParquet(rows) });
    expect(report.trees.fallbackShare).toBe(1);
    expect(report.trees.fittedShare).toBe(1);
    expect(formatRoofFitReport(report)).toContain('trees as cause: no');
  });

  it('measures no trees without green shares', async () => {
    const rows = THREE.map((r) => ({ ...r, green_share: undefined }));
    const out = formatRoofFitReport(await roofFitReport({ fits: await fitsParquet(rows) }));
    expect(out).toContain('trees: green_share is not measured\n');
    expect(out).toContain('trees as cause: not measured');
  });

  it('names the canopy filter the fits were made with when it is known', async () => {
    const rows = THREE.map((r) => ({ ...r, green_share: undefined }));
    const fits = await fitsParquet(rows);
    for (const filter of ['raster', 'nir'] as const)
      expect(formatRoofFitReport(await roofFitReport({ fits, canopyFilter: filter }))).toContain(
        `trees: green_share is not measured (canopy filter ${filter})\n`
      );
  });

  it('lists the fitted buildings with the highest roof error first', async () => {
    const fits = await fitsParquet([
      ...THREE,
      { bid: 'd', status: 'fitted', rung: 'filled', accepted_by: 'within_1m', roof_error_m: 1.6 }
    ]);
    const worst = await worstFitted(fits, 10);
    expect(worst.map((w) => w.bid)).toEqual(['d', 'a']);
    expect(worst[0]).toMatchObject({ lng: -122.4, lat: 37.77, roofErrorM: 1.6 });
  });
});

describe('trees as cause with one group measured', () => {
  it('is not measured when only the fallbacks have green shares', async () => {
    const rows = THREE.map((r) => ({
      ...r,
      green_share: r.status === 'fallback' ? 0.3 : undefined
    }));
    const report = await roofFitReport({ fits: await fitsParquet(rows) });
    expect(report.trees.asCause).toBeNull();
    expect(formatRoofFitReport(report)).toContain('trees as cause: not measured');
  });
});

describe('pieces', () => {
  it('counts the fitted pieces against stage 1 and the fit fallbacks, none of a replaced building', async () => {
    const pieces = join(dir, 'pieces.parquet');
    const db = await openDuck();
    try {
      await db.run(`CREATE TABLE p (method VARCHAR, fit_fallback VARCHAR, triangles INTEGER,
        stage1_triangles INTEGER, replaced BOOLEAN)`);
      await db.run(`INSERT INTO p VALUES ('fitted', NULL, 40, 120, false),
        ('fitted', 'cut', 90, 90, false), ('prisms', NULL, 30, 30, false),
        ('fitted', NULL, 0, 60, true), ('fitted', 'open', 0, 70, true)`);
      await db.run(`COPY p TO '${pieces}' (FORMAT parquet)`);
    } finally {
      db.close();
    }
    const report = await roofFitReport({ fits: await fitsParquet(THREE), pieces });
    expect(report.pieces).toMatchObject({
      fitted: 1,
      fittedTriangles: 40,
      stage1TrianglesOfFitted: 120,
      cityTriangles: 160,
      cityStage1Triangles: 370
    });
    expect(report.pieces?.fitFallbackByReason).toMatchObject({ cut: 1, open: 0 });
    expect(formatRoofFitReport(report)).toContain(
      'triangles of fitted pieces 40 (stage 1, same pieces 120)'
    );
  });
});

describe('treesAsCause', () => {
  it('needs twice the fitted share and half the fallbacks', () => {
    expect(treesAsCause(0.6, 0.3)).toBe(true);
    expect(treesAsCause(0.6, 0.31)).toBe(false);
    expect(treesAsCause(0.4, 0)).toBe(false);
  });
});

describe('fitsCanopyFilter', () => {
  const lockWithConfig = (config: string): Lock => ({
    sources: [
      {
        id: ROOF_FITS_ID,
        files: [],
        retrievedAt: 't',
        upstreamVersion:
          `roof-fits/2 code=- config=${config} roofer=- sample=0 building-outlines=- ` +
          'building-boxes=- overture-buildings=- usgs-lidar-sf=- sf-irg-2023=-',
        rowCount: 0,
        license: 'l',
        homepage: 'h'
      }
    ]
  });

  it("is this tree's filter when the fits were made under this tree's ROOF_FITS, else null", () => {
    expect(fitsCanopyFilter(lockWithConfig(roofFitsConfigHash().slice(0, 12)))).toBe(
      ROOF_FITS.canopyFilter
    );
    expect(fitsCanopyFilter(lockWithConfig('000000000000'))).toBeNull();
    expect(fitsCanopyFilter({ sources: [] })).toBeNull();
  });
});
