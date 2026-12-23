import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import {
  SOLIDS_FILES,
  solidsInputsOf,
  solidsUpstreamVersion
} from '../pipeline/lib/solids/artifact';
import type { ShapeFile, VersionScore } from '../pipeline/lib/towers/shape';
import { formatTowerReport, main, towerReport } from './tower-report';

const dir = mkdtempSync(join(tmpdir(), 'tower-report-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

interface Building {
  bid: string;
  near?: 'today' | 'plain' | 'detailed';
  reason?: string;
  pastM?: number;
  overlaps?: { bid: string; areaM2: number }[];
}

let written = 0;
/** buildings.parquet with the columns the report reads. */
async function buildingsParquet(rows: Building[]): Promise<string> {
  const path = join(dir, `buildings-${written++}.parquet`);
  const text = (v: string | undefined) => (v === undefined ? 'NULL' : `'${v}'`);
  const db = await openDuck();
  try {
    await db.run(`CREATE TABLE t (bid VARCHAR, model_near VARCHAR, model_reason VARCHAR,
      model_past_m DOUBLE, model_overlaps STRUCT(bid VARCHAR, area_m2 DOUBLE)[])`);
    for (const r of rows) {
      const overlaps = r.overlaps?.map((o) => `{'bid': '${o.bid}', 'area_m2': ${o.areaM2}}`);
      await db.run(`INSERT INTO t VALUES (${text(r.bid)}, ${text(r.near)}, ${text(r.reason)},
        ${r.pastM ?? 'NULL'}, ${overlaps ? `[${overlaps.join()}]` : 'NULL'})`);
    }
    await db.run(`COPY t TO '${path}' (FORMAT parquet)`);
  } finally {
    db.close();
  }
  return path;
}

const score = (wallM: number, roofM: number, triangles: number): VersionScore => ({
  wallM,
  roofM,
  triangles
});
const fileOf = (bid: string, lots: string[], over: Partial<ShapeFile> = {}): ShapeFile => ({
  format: 'sfh-shape/1',
  bid,
  lots,
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  pastFootprintM: 0,
  plain: { solids: [] },
  detailed: { solids: [] },
  scores: {
    hashes: { shape: '', today: '', points: '' },
    points: 10,
    today: score(1, 2, 300),
    plain: score(0.5, 0.6, 40),
    detailed: score(0.2, 0.3, 900),
    pastFootprintM: 0,
    pastSupportM: null,
    pastSilentShare: null
  },
  ...over
});
const reportOf = async (files: ShapeFile[], rows: Building[]) =>
  towerReport({
    files: new Map(files.map((f) => [f.bid, f])),
    buildings: await buildingsParquet(rows)
  });

describe('towerReport', () => {
  it('gives a tower its lots, name, errors, triangles and what is drawn', async () => {
    const name = { text: 'One Tower', source: 'https://example.org' };
    const file = fileOf('a', ['001', '002'], { name });
    const rows = [{ bid: 'a', near: 'detailed' as const, pastM: 5.87, overlaps: [] }];
    const [row] = await reportOf([file], rows);
    expect(row).toEqual({
      file: '001_a.json',
      lots: ['001', '002'],
      name: 'One Tower',
      today: score(1, 2, 300),
      plain: score(0.5, 0.6, 40),
      detailed: score(0.2, 0.3, 900),
      far: 'plain',
      near: 'detailed',
      why: "both are closer than today's shape",
      pastFootprintM: 5.87,
      overlaps: []
    });
    const text = formatTowerReport([row]);
    expect(text).toContain('001_a.json One Tower, lots 001, 002');
    expect(text).toContain('today 1.000 / 2.000 (300)');
    expect(text).toContain('detailed 0.200 / 0.300 (900)');
    expect(text).toContain('draws plain far, detailed near');
    expect(text).toContain('5.87 m past the footprint');
    // a line a tower
    expect(text.split('\n').filter((l) => l.includes('001_a.json'))).toHaveLength(1);
  });

  it('marks an overlap over 5 m² to look at', async () => {
    const overlaps = [
      { bid: 'x', areaM2: 5 },
      { bid: 'y', areaM2: 5.01 }
    ];
    const rows = [{ bid: 'a', near: 'plain' as const, pastM: 0, overlaps }];
    const report = await reportOf([fileOf('a', ['001'])], rows);
    expect(report[0].overlaps).toEqual([
      { bid: 'x', areaM2: 5, look: false },
      { bid: 'y', areaM2: 5.01, look: true }
    ]);
    const text = formatTowerReport(report);
    expect(text).toContain('x 5.00 m²,');
    expect(text).toContain('y 5.01 m² look');
  });

  it('says why a tower, or its detailed shape alone, is not drawn', async () => {
    const worse = fileOf('b', ['002']);
    worse.scores!.plain = score(1, 0.6, 40);
    const [a, b, c] = await reportOf(
      [fileOf('a', ['001']), worse, fileOf('c', ['003'])],
      [
        { bid: 'a', near: 'today', reason: 'open' },
        { bid: 'b', near: 'today', reason: 'score' },
        { bid: 'c', near: 'plain', reason: 'triangles', pastM: 0, overlaps: [] }
      ]
    );
    expect(a).toMatchObject({ far: 'today', near: 'today', why: 'the model fell back: open' });
    expect(a.pastFootprintM).toBeNull();
    expect(b).toMatchObject({
      near: 'today',
      why: "the plain shape is no closer than today's on its wall error"
    });
    expect(c).toMatchObject({ far: 'plain', why: 'the detailed shape fell back: triangles' });
  });

  it('gives a landmark with one shape no detailed errors', async () => {
    const file = fileOf('a', ['001'], { detailed: null, accepted: 'the owner, 2026-12-21' });
    file.scores!.detailed = null;
    const rows = [{ bid: 'a', near: 'plain' as const, pastM: 0, overlaps: [] }];
    const report = await reportOf([file], rows);
    expect(report[0]).toMatchObject({
      detailed: null,
      why: 'a landmark accepted by the owner, 2026-12-21'
    });
    expect(formatTowerReport(report)).toContain('detailed none');
  });

  it('names a file the artifact was made without', async () => {
    const report = await reportOf([fileOf('a', ['001']), fileOf('b', ['002'])], [{ bid: 'a' }]);
    expect(report.map((r) => [r.far, r.near, r.why])).toEqual([
      [null, null, 'the solids were made without this file'],
      [null, null, 'the solids were made without this file']
    ]);
  });
});

describe('main', () => {
  it('exits 2 with no lock, and with a lock that has no solids', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main([])).toBe(2);
    expect(await main([join(dir, 'none.json')])).toBe(2);
    mkdirSync(join(dir, 'empty'));
    const lock = join(dir, 'empty', 'sources.lock.json');
    writeFileSync(lock, JSON.stringify({ sources: [] }));
    expect(await main([lock])).toBe(2);
    expect(err).toHaveBeenLastCalledWith(expect.stringContaining('npm run pipeline -- solids'));
  });

  it("says when the artifact is older than this tree's shapes", async () => {
    vi.stubEnv('SFH_CACHE_DIR', join(dir, 'cache'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { raw } = sharedCache();
    mkdirSync(raw, { recursive: true });
    const sha256 = 'a'.repeat(64);
    copyFileSync(await buildingsParquet([]), join(raw, sha256));
    const file = (name: string) => ({ name, sha256, bytes: 1, url: 'u', archiveKey: 'k' });
    const lock = join(dir, 'stale.lock.json');
    const inputs = solidsInputsOf({ sources: [] }, null, 'e'.repeat(64));
    const entry = {
      id: 'building-solids',
      files: Object.values(SOLIDS_FILES).map(file),
      retrievedAt: '2026-12-22T00:00:00.000Z',
      upstreamVersion: solidsUpstreamVersion(inputs),
      rowCount: 0,
      license: 'x'
    };
    writeFileSync(lock, JSON.stringify({ sources: [entry] }));
    expect(await main([lock, '--json'])).toBe(0);
    expect(err).toHaveBeenCalledWith(
      expect.stringMatching(/derived from solids code eeeeeeeeeeee, this tree has \w{12}/)
    );
    expect(JSON.parse(out.mock.calls[0][0] as string)).not.toEqual([]);
  });
});
