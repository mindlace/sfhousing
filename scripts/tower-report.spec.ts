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
import { outsideHash } from '../pipeline/lib/towers/review';
import {
  shapeHash,
  type Comparison,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape';
import { formatTowerReport, main, towerReport } from './tower-report';

const dir = mkdtempSync(join(tmpdir(), 'tower-report-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

interface Building {
  bid: string;
  /** How it is drawn: its own shape's `modelled`, or a way today's is made. */
  method?: string;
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
    await db.run(`CREATE TABLE t (bid VARCHAR, method VARCHAR, model_reason VARCHAR,
      model_past_m DOUBLE, model_overlaps STRUCT(bid VARCHAR, area_m2 DOUBLE)[])`);
    for (const r of rows) {
      const overlaps = r.overlaps?.map((o) => `{'bid': '${o.bid}', 'area_m2': ${o.areaM2}}`);
      await db.run(`INSERT INTO t VALUES (${text(r.bid)}, ${text(r.method ?? 'prisms')}, ${text(r.reason)},
        ${r.pastM ?? 'NULL'}, ${overlaps ? `[${overlaps.join()}]` : 'NULL'})`);
    }
    await db.run(`COPY t TO '${path}' (FORMAT parquet)`);
  } finally {
    db.close();
  }
  return path;
}

const review = (over: Partial<ShapeReview> = {}): ShapeReview => ({
  verdict: 'draw',
  by: 'owner',
  date: '2026-12-26',
  why: 'it is the building',
  evidence: 'lidar',
  hashes: { shape: '', outside: '', points: '' },
  ...over
});
const comparison: Comparison = {
  hashes: { shape: '', today: '', points: '', trees: '' },
  points: 900,
  trees: { places: 1, points: 30 },
  today: { wallM: null, roofM: 1.25, triangles: 40 },
  model: { wallM: null, roofM: 0.5, triangles: 12 }
};
const fileOf = (bid: string, lots: string[], over: Partial<ShapeFile> = {}): ShapeFile => ({
  format: 'sfh-shape/2',
  bid,
  lots,
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  shape: { solids: [] },
  ...over
});
/** The file with its review held to what is there, the points being those of its comparison. */
const inDate = (file: ShapeFile): ShapeFile => ({
  ...file,
  review: {
    ...file.review!,
    hashes: {
      shape: shapeHash(file),
      outside: outsideHash(file),
      points: file.comparison?.hashes.points ?? 'p'
    }
  }
});
const reportOf = async (files: ShapeFile[], rows: Building[]) =>
  towerReport({
    files: new Map(files.map((f) => [f.bid, f])),
    buildings: await buildingsParquet(rows)
  });

describe('towerReport', () => {
  it('gives a tower its lots, name, review and what is drawn', async () => {
    const name = { text: 'One Tower', source: 'https://example.org' };
    const file = inDate(
      fileOf('a', ['001', '002'], { name, review: review({ verdict: 'fix' }), comparison })
    );
    const { hashes: _, ...compared } = comparison;
    const rows = [{ bid: 'a', method: 'modelled', pastM: 5.87, overlaps: [] }];
    const [row] = await reportOf([file], rows);
    expect(row).toEqual({
      file: '001_a.json',
      lots: ['001', '002'],
      name: 'One Tower',
      review: { verdict: 'fix', by: 'owner', date: '2026-12-26', outOfDate: false },
      comparison: compared,
      drawn: 'model',
      why: null,
      pastFootprintM: 5.87,
      overlaps: []
    });
    const text = formatTowerReport([row]);
    expect(text).toContain('001_a.json One Tower, lots 001, 002');
    expect(text).toContain(
      '; fix by owner, 2026-12-26; wall / roof error in metres on 900 points, 30 more left out as ' +
        'trees at 1 place that the review excuses, today none / 1.250, model none / 0.500; ' +
        'draws the model; '
    );
    expect(text).toContain('5.87 m past the footprint');
    // a line a tower
    expect(text.split('\n').filter((l) => l.includes('001_a.json'))).toHaveLength(1);
  });

  it('says that a review is of a shape, of parts outside or of points from before a change', async () => {
    const file = inDate(fileOf('a', ['001'], { review: review(), comparison }));
    const hashes = { ...comparison.hashes, points: 'moved' };
    const edited: [ShapeFile, boolean][] = [
      [file, false],
      [{ ...file, frame: { ...file.frame, origin: [1, 0] } }, true],
      [{ ...file, outside: [{ part: 'bay', why: 'the map is wrong' }] }, true],
      [{ ...file, comparison: { ...comparison, hashes } }, true],
      // with no comparison nothing tells whether the points moved
      [{ ...file, comparison: undefined }, false]
    ];
    for (const [made, outOfDate] of edited) {
      const report = await reportOf([made], [{ bid: 'a', reason: 'score' }]);
      expect(report[0].review?.outOfDate).toBe(outOfDate);
      const said = `; draw by owner, 2026-12-26${outOfDate ? ', out of date' : ''}; `;
      expect(formatTowerReport(report)).toContain(said);
    }
  });

  it('marks an overlap over 5 m² to look at', async () => {
    const overlaps = [
      { bid: 'x', areaM2: 5 },
      { bid: 'y', areaM2: 5.01 }
    ];
    const rows = [{ bid: 'a', method: 'modelled', pastM: 0, overlaps }];
    const report = await reportOf([fileOf('a', ['001'])], rows);
    expect(report[0].overlaps).toEqual([
      { bid: 'x', areaM2: 5, look: false },
      { bid: 'y', areaM2: 5.01, look: true }
    ]);
    const text = formatTowerReport(report);
    expect(text).toContain('x 5.00 m²,');
    expect(text).toContain('y 5.01 m² look');
  });

  it('says why a tower is not drawn', async () => {
    const why = 'the hall is a plain box';
    const worse = inDate(
      fileOf('b', ['002'], { review: review({ verdict: 'worse', by: 'agent', why }) })
    );
    const report = await reportOf(
      [fileOf('a', ['001']), worse, fileOf('c', ['003'])],
      [
        { bid: 'a', reason: 'open' },
        { bid: 'b', reason: 'worse' },
        { bid: 'c', reason: 'score' }
      ]
    );
    const [a, b, c] = report;
    expect(c).toMatchObject({ drawn: 'today', why: 'no closer to the points' });
    expect(a).toMatchObject({ drawn: 'today', why: 'the model fell back: open' });
    expect(a.pastFootprintM).toBeNull();
    expect(b).toMatchObject({ drawn: 'today', why: `worse: ${why}` });
    const text = formatTowerReport(report);
    expect(text).toContain(
      "; not reviewed; not scored; draws today's shape: the model fell back: open"
    );
    expect(text).toContain(
      `; worse by agent, 2026-12-26; not scored; draws today's shape: worse: ${why}`
    );
  });

  it('names a file the artifact was made without', async () => {
    const report = await reportOf([fileOf('a', ['001']), fileOf('b', ['002'])], [{ bid: 'a' }]);
    expect(report.map((r) => [r.drawn, r.why])).toEqual([
      [null, 'the solids were made without this file'],
      [null, 'the solids were made without this file']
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
    const inputs = solidsInputsOf({ sources: [] }, null, 'e'.repeat(64), 'f'.repeat(64));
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
    expect(err).toHaveBeenCalledWith(
      'building-solids was made with other hand-made shapes: run npm run pipeline -- solids'
    );
    expect(JSON.parse(out.mock.calls[0][0] as string)).not.toEqual([]);
  });
});
