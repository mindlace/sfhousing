// What `outlines` keeps of its work: the place of each group in the survey, each match and each
// group's ground. Runs on the mini's tables with a folder of kept results, each held to a run on an
// empty folder.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { translate, type MultiPoly } from '../geom';
import type { Duck } from '../lib/duck';
import { recordReads } from '../lib/file-reads';
import { importClosure, importedPackages, treeReader } from '../lib/import-closure';
import { keepEach, keeperFor } from '../lib/kept';
import { namedLidar, type NamedLidar, type NamedTile } from '../lib/lidar-named';
import { registrationBbox } from '../lib/lidar/register';
import { canonicalJson } from '../lib/lock';
import { ANSWERS_TSV, parseAnswers, type OutlineAnswer } from '../lib/outlines/answers';
import { deriveOutlines } from '../lib/outlines/derive';
import {
  fitWork,
  groundWork,
  matchWork,
  OUTLINES_WORK_CODE,
  type FitInput,
  type GroundInput,
  type MatchInput
} from '../lib/outlines/kept';
import { extentOf, readOutlines, type Outlines } from '../lib/outlines/sources';
import { outlinesParquet, writeOutlines } from '../lib/outlines/table';
import { runSql } from '../lib/sql';
import { LIDAR_LOCK, lidarFilesOf, readLidarLock } from '../sources/lidar';
import { MINI, openMiniDuck } from './helpers';

const ROOT = process.cwd();
const TILE = `${MINI}/raw/usgs-lidar-sf/101_50.sfhl`;
const miniTiles = (): NamedLidar =>
  namedLidar(lidarFilesOf(readLidarLock(LIDAR_LOCK.fixture), join(ROOT, MINI, 'raw'), true));

let dir: string;
let db: Duck;
let answers: OutlineAnswer[];
let mapped: { overture: Outlines; city: Outlines };
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-outlines-kept-'));
  db = await openMiniDuck({ roadLotInputs: false });
  answers = parseAnswers(readFileSync(ANSWERS_TSV.fixture, 'utf8'));
  await runSql(db, '50_clip.sql', 'mapped');
  mapped = await readOutlines(db);
  await db.run(`CREATE TEMP TABLE overture_before AS FROM src_overture;
    CREATE TEMP TABLE footprints_before AS FROM src_footprints`);
}, 120_000);
afterAll(() => {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() =>
  db.run(`CREATE OR REPLACE TABLE src_overture AS FROM overture_before;
    CREATE OR REPLACE TABLE src_footprints AS FROM footprints_before`)
);

/** The step's rows from the tables as they are, as a file's bytes, and how many of each were made. */
async function derive(
  keptDir: string | null,
  by: readonly OutlineAnswer[] = answers
): Promise<{ bytes: Buffer; made: Record<string, number>; kept: Record<string, number> }> {
  const lines: string[] = [];
  const keeper = keeperFor({ keptDir, out: (l) => void lines.push(l) });
  const file = join(dir, 'outlines.parquet');
  try {
    await runSql(db, '50_clip.sql', 'mapped');
    const survey = { lidar: miniTiles(), keeper, code: 'test' };
    const derived = await deriveOutlines(db, survey, by, [], () => true);
    await writeOutlines(db, derived!);
    await outlinesParquet(db, file);
  } finally {
    keeper.close();
  }
  const said = lines.map((l) => /^(\S+): (\d+) kept, (\d+) made/.exec(l)!);
  const counts = (at: number) => Object.fromEntries(said.map((m) => [m[1], Number(m[at])]));
  return { bytes: readFileSync(file), kept: counts(2), made: counts(3) };
}

const NONE = { 'outline-fit': 0, 'outline-match': 0, 'outline-ground': 0 };

describe('a run with results kept', () => {
  let keptDir: string;
  let first: Awaited<ReturnType<typeof derive>>;
  beforeEach(async () => {
    keptDir = mkdtempSync(join(dir, 'kept-'));
    first = await derive(keptDir);
  });

  it('makes nothing again when nothing changed, and gives the same bytes', async () => {
    expect(first.kept).toEqual(NONE);
    expect(first.made).toEqual({ 'outline-fit': 12, 'outline-match': 3, 'outline-ground': 3 });
    const again = await derive(keptDir);
    expect(again.made).toEqual(NONE);
    expect(again.kept).toEqual(first.made);
    expect(again.bytes.equals(first.bytes)).toBe(true);
  });

  it('makes no fit, no match and no ground for an edited answer', async () => {
    const edited = answers.map((a) =>
      a.overture.includes('b13') ? { ...a, choice: 'overture' as const } : a
    );
    expect(edited).not.toEqual(answers);
    const after = await derive(keptDir, edited);
    expect(after.made).toEqual(NONE);
    expect(after.bytes.equals(first.bytes)).toBe(false);
    expect(after.bytes.equals((await derive(null, edited)).bytes)).toBe(true);
  });

  it('fits only the group of an outline that moved by 1 m', async () => {
    await db.run(`UPDATE src_overture SET geom = ST_Transform(ST_Affine(
        ST_Transform(geom::GEOMETRY, 'EPSG:4326', 'EPSG:7131', always_xy := true),
        1, 0, 0, 1, 1, 0), 'EPSG:7131', 'EPSG:4326', always_xy := true) WHERE id = 'b13'`);
    const after = await derive(keptDir);
    expect(after.made).toMatchObject({ 'outline-fit': 1, 'outline-match': 1 });
    expect(after.kept['outline-fit']).toBe(first.made['outline-fit'] - 1);
    expect(after.kept['outline-ground']).toBeGreaterThan(0);
    expect(after.bytes.equals((await derive(null)).bytes)).toBe(true);
  });

  it('gives the bytes of a full run with a City outline cut and an Overture one removed', async () => {
    await db.run(`
      UPDATE src_footprints SET geom = ST_Intersection(geom::GEOMETRY, ST_MakeEnvelope(
        ST_XMin(geom), ST_YMin(geom), ST_XMin(geom) + 0.8 * (ST_XMax(geom) - ST_XMin(geom)),
        ST_YMax(geom))) WHERE sf16_bldgid = '201006.0000013';
      DELETE FROM src_overture WHERE id = 'b02'`);
    const after = await derive(keptDir);
    expect(after.bytes.equals(first.bytes)).toBe(false);
    expect(Math.min(...Object.values(after.kept))).toBeGreaterThan(0);
    expect(after.bytes.equals((await derive(null)).bytes)).toBe(true);
  });
});

/** One object of each work, as the step makes them, of b13 and its City outline. */
function inputs(lidar: NamedLidar): { fit: FitInput; match: MatchInput; ground: GroundInput } {
  const overture = mapped.overture.get('b13')!.shape;
  const city = mapped.city.get('201006.0000013')!.shape;
  const members = [{ bid: 'b13', shape: overture, heightM: 20, baseM: 0, hs: 1 }];
  const own = { city: [city], overture: [translate(overture, 1, -0.3)] };
  return {
    fit: { members, tiles: lidar.touched(registrationBbox(members)) },
    match: { overture, city },
    ground: {
      ...{ own, others: { city: [], overture: [] } },
      tiles: lidar.touched(extentOf([...own.city, ...own.overture]))
    }
  };
}

describe('the three works', () => {
  it('read no tile that the object does not name', () => {
    const lidar = miniTiles();
    const { fit, ground } = inputs(lidar);
    expect(fit.tiles.map(([tile]) => tile)).toEqual(['101_50']);
    expect(fitWork(lidar)(fit).shift!.source).toBe('fit');
    expect(() => fitWork(lidar)({ ...fit, tiles: [] })).toThrow(/tile .* is not named/);
    expect(() => groundWork(lidar)({ ...ground, tiles: [] })).toThrow(/tile .* is not named/);
    const other: NamedTile[] = [['101_50', 'f'.repeat(64)]];
    expect(() => fitWork(lidar)({ ...fit, tiles: other })).toThrow(/tile 101_50 .*sha256/);
    expect(() => groundWork(lidar)({ ...ground, tiles: other })).toThrow(/tile 101_50 .*sha256/);
  });

  it('read no file and no table, only their object and the tiles', async () => {
    const lidar = miniTiles();
    const read = <T>(input: T): T => JSON.parse(canonicalJson(input)) as T;
    const { fit, match, ground } = inputs(lidar);
    const run = await recordReads({ root: ROOT, ignore: [] }, async () => ({
      ...matchWork(read(match)),
      ...fitWork(lidar)(read(fit)),
      ground: groundWork(lidar)(read(ground))
    }));
    expect(run.value.match!.share).toBeGreaterThan(0.9);
    expect(run.value.ground.cityM2).toBeGreaterThan(100);
    expect(run.read).toEqual([TILE]);
    const code = importClosure(ROOT, OUTLINES_WORK_CODE);
    expect(code).toContain('pipeline/lib/lidar-named.ts');
    expect(importedPackages(code, treeReader(ROOT))).toEqual(['clipper2-ts']);
  });

  it('give no shift and the plain sizes without a survey, kept as such', async () => {
    const square: MultiPoly = [
      [
        [
          [0, 0],
          [10, 0],
          [10, 10],
          [0, 10]
        ]
      ]
    ];
    const members = [{ bid: 'a', shape: square, heightM: 3, baseM: 0, hs: 1 }];
    const keeper = keeperFor({ keptDir: null, out: () => {} });
    try {
      const items = [{ id: 'a', input: { members, tiles: [] } }];
      const work = { step: 'outline-fit', code: 'test', items, work: fitWork(null) };
      expect((await keepEach(keeper, work)).read('a')).toEqual({ shift: null });
    } finally {
      keeper.close();
    }
    const own = { city: [square], overture: [] };
    const none = { city: [], overture: [] };
    expect(groundWork(null)({ own, others: none, tiles: [] })).toMatchObject({
      ...{ cityM2: 100, cityWrongM2: 0, overtureWrongM2: 0 }
    });
  });
});
