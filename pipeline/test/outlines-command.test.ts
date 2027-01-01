// The `outlines` command on a copy of the mini fixture, whose LiDAR sits at each footprint moved
// by (1.0, -0.3). The mini has no sure building, so its City outlines stand at startOffsetM, 0.15 m
// from there: b13's then has 10 m2 more wrong ground than Overture's own, just enough for the rule
// to take Overture's. The mini's committed answer takes the City's. b01's and b02's are mapped so
// that they come to stand on the LiDAR, and the rules take them.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { area, fromGeoJson, translate, type MultiPoly } from '../geom';
import type { Duck } from '../lib/duck';
import { readLock, verifyRaw, writeLock } from '../lib/lock';
import { ANSWERS_TSV, answersHash, formatAnswers, seenHash } from '../lib/outlines/answers';
import type { OutlineAnswer } from '../lib/outlines/answers';
import { formatMoves, MOVES_TSV, type OutlineMove } from '../lib/outlines/moves';
import {
  OUTLINES_FILES,
  OUTLINES_ID,
  loadOutlines,
  outlinesHash,
  outlinesLockProblem
} from '../lib/outlines/artifact';
import { roofSources } from '../lib/outlines/derive';
import type { Chosen } from '../lib/outlines/choose';
import { OUTLINES_WORK_CODE } from '../lib/outlines/kept';
import { placeOutlines } from '../lib/outlines/placing';
import { publishedOutlines, readOutlines, type Outlines } from '../lib/outlines/sources';
import { outlinesParquet, outlinesProblem } from '../lib/outlines/table';
import { runSql } from '../lib/sql';
import { OUTLINES } from '../outlines-config';
import { openLidarMosaic } from '../lib/lidar/mosaic';
import { lidarTilesOf, readLidarLock } from '../sources/lidar';
import { outlinesCommand, type OutlinesCommandOpts } from '../steps/outlines';
import { outlinesReusing } from '../steps/outlines-reuse';
import { MINI, openMiniDuck } from './helpers';
import { withSurvey } from './outlines-survey';

/** Run on what the command wrote before it looks for a problem; a test sets it. */
const harm = vi.hoisted(() => ({ sql: '' }));
vi.mock('../lib/outlines/table', async (importActual) => {
  const actual = await importActual<typeof import('../lib/outlines/table')>();
  const writeOutlines: typeof actual.writeOutlines = async (db, derived) => {
    await actual.writeOutlines(db, derived);
    if (harm.sql) await db.run(harm.sql);
  };
  return { ...actual, writeOutlines };
});

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** b13's City outline. */
const B13 = '201006.0000013';
let dir: string;
let db: Duck;
let mapped: { overture: Outlines; city: Outlines };
let lines: { out: string[]; err: string[] };

/** The City's outlines as a test wants them, in place of the mini's own; null for those. */
let published: string | null = null;
const FOOTPRINTS = 'datasf-footprints';

/**
 * The command on a mini of its own, with no outlines yet; `at` names one that a test runs again.
 */
let made = 0;
function mini(at = `mini-${made++}`): OutlinesCommandOpts & { fixture: true } {
  const home = join(dir, at);
  const lockPath = join(home, 'sources.lock.json');
  const rawDir = join(home, 'raw');
  cpSync(join(MINI, 'raw'), rawDir, { recursive: true });
  const lock = readLock(join(MINI, 'sources.lock.json'));
  const sources = lock.sources.filter((s) => s.id !== OUTLINES_ID);
  const [page] = sources.find((s) => s.id === FOOTPRINTS)!.files;
  if (published !== null) {
    writeFileSync(join(rawDir, page.name), published);
    page.sha256 = createHash('sha256').update(published).digest('hex');
    page.bytes = Buffer.byteLength(published);
  }
  writeLock(lockPath, { sources });
  return {
    lockPath,
    lidarLockPath: join(MINI, 'lidar.lock.json'),
    rawDir,
    byName: true,
    repoRoot: REPO_ROOT,
    reportPath: join(home, 'cache/report.json'),
    fixture: true,
    keptDir: null,
    out: (l) => void lines.out.push(l),
    err: (l) => void lines.err.push(l)
  };
}
interface Row {
  bid: string;
  source: string;
  why: string;
  city_ids: string;
  split_from: string | null;
  shift_source: string | null;
  dx: number | null;
  dy: number | null;
  city_height_m: number | null;
  shape: MultiPoly | null;
}
async function rowsOf(o: OutlinesCommandOpts): Promise<Map<string, Row>> {
  await loadOutlines(db, readLock(o.lockPath), o.rawDir, true);
  const rows = await db.all<Omit<Row, 'shape'> & { g: string | null }>(`
    SELECT * EXCLUDE (geom, city_ids), city_ids::VARCHAR AS city_ids,
           ST_AsGeoJSON(ST_GeomFromWKB(geom))::VARCHAR AS g
    FROM src_outlines ORDER BY bid`);
  return new Map(rows.map(({ g, ...r }) => [r.bid, { ...r, shape: g ? fromGeoJson(g) : null }]));
}
const reportOf = (o: OutlinesCommandOpts) => JSON.parse(readFileSync(o.reportPath, 'utf8'));
/** The middle of the corners: enough to compare one shape with itself moved. */
function centre(shape: MultiPoly): [number, number] {
  const ring = shape[0][0];
  const mean = (axis: 0 | 1) => ring.reduce((sum, p) => sum + p[axis], 0) / ring.length;
  return [mean(0), mean(1)];
}
/** `by` metres from there at most, less what adding up coordinates loses. */
const near = ([x, y]: [number, number], [dx, dy]: [number, number], by: number) => [
  expect.toSatisfy((v: number) => Math.abs(v - x - dx) <= by + 1e-6),
  expect.toSatisfy((v: number) => Math.abs(v - y - dy) <= by + 1e-6)
];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-outlines-test-'));
  db = await openMiniDuck();
  await runSql(db, '50_clip.sql', 'mapped');
  mapped = await readOutlines(db);
});
beforeEach(() => {
  lines = { out: [], err: [] };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('outlines --fixture', () => {
  let o: OutlinesCommandOpts;
  let printed: string[];
  beforeAll(async () => {
    lines = { out: [], err: [] };
    o = mini();
    expect(await outlinesCommand(o)).toBe(0);
    printed = lines.out;
  });

  it('places every outline of the mini at the survey', async () => {
    const rows = await rowsOf(o);
    const b13 = rows.get('b13')!;
    expect(b13).toMatchObject({ source: 'city', shift_source: 'fit', city_height_m: 21.3 });
    const from = centre(mapped.overture.get('b13')!.shape);
    expect(centre(b13.shape!)).toEqual(near(from, [1.0, -0.3], 0.15));
    // every building of the city, each once, the others by their own fit
    expect([...rows.keys()].filter((bid) => mapped.overture.has(bid))).toHaveLength(12);
    for (const bid of ['b01', 'b02', 'b04', 'b06', 'b10', 'b14', 'broad']) {
      const { dx, dy, shift_source: source } = rows.get(bid)!;
      // the survey has b10 0.95 m further west than the others
      const at: [number, number] = [bid === 'b10' ? 0.05 : 1.0, -0.3];
      expect([source, dx, dy], bid).toEqual(['fit', ...near([0, 0], at, 0.15)]);
    }
  });

  it('keeps a building that the survey does not see where it is mapped', async () => {
    const bbay = (await rowsOf(o)).get('bbay')!;
    expect(bbay).toMatchObject({ source: 'overture', shift_source: 'guess', dx: 0, dy: 0 });
    expect(centre(bbay.shape!)).toEqual(
      near(centre(mapped.overture.get('bbay')!.shape), [0, 0], 1e-6)
    );
  });

  it('locks its two files and keeps the other entries', async () => {
    const [before, after] = [join(MINI, 'sources.lock.json'), o.lockPath].map(readLock);
    const entry = after.sources.find((s) => s.id === OUTLINES_ID)!;
    expect(entry.files.map((f) => f.name)).toEqual(Object.values(OUTLINES_FILES));
    expect(entry).toMatchObject({
      retrievedAt: '2026-10-10T00:00:00.000Z',
      license: 'ODbL-1.0',
      label: 'Building outlines (DataSF and Overture, placed by the 2023 LiDAR)',
      homepage: 'https://data.sfgov.org/d/ynuv-fyni'
    });
    expect(await verifyRaw({ sources: [entry] }, o.rawDir, { byName: true })).toEqual([]);
    const others = (l: typeof after) => l.sources.filter((s) => s.id !== OUTLINES_ID);
    expect(others(after)).toEqual(others(before));
    const [answers, moves] = [ANSWERS_TSV, MOVES_TSV].map((t) => readFileSync(t.fixture, 'utf8'));
    expect(outlinesLockProblem(after, answersHash(answers, moves))).toBeNull();
    const more = formatMoves([await b13Moved()]);
    expect(outlinesLockProblem(after, answersHash(answers, more))).toMatch(
      /chosen by other answers or moves .*: run npm run pipeline -- outlines$/
    );
  });

  it('gives outlines that the shared SQL draws', async () => {
    const own = await openMiniDuck();
    await loadOutlines(own, readLock(o.lockPath), o.rawDir, true);
    await runSql(own, '50_clip.sql');
    const [{ n }] = await own.all<{ n: number }>(
      "SELECT value AS n FROM report_counts WHERE key = 'outlines.overlaps'"
    );
    expect(n).toBe(0);
    own.close();
  });

  it('writes the same bytes twice', async () => {
    const sha = async () => {
      const again = mini();
      expect(await outlinesCommand(again)).toBe(0);
      return readLock(again.lockPath).sources.find((s) => s.id === OUTLINES_ID)!.files;
    };
    const first = await sha();
    expect(await sha()).toEqual(first);
    expect(first).toEqual(readLock(o.lockPath).sources.find((s) => s.id === OUTLINES_ID)!.files);
  });

  it('keeps its work where it is told to, makes only an edited answer, and all with --force', async () => {
    const o = mini();
    const keptDir = join(dir, 'kept');
    const answersPath = join(dirname(o.lockPath), 'answers.tsv');
    writeFileSync(answersPath, formatAnswers([await answerOf({ overture: ['b13'], city: [B13] })]));
    const said = async (more: Partial<OutlinesCommandOpts>) => {
      lines = { out: [], err: [] };
      expect(await outlinesCommand({ ...o, keptDir, ...more })).toBe(0);
      const counts = lines.out.flatMap((l) => l.match(/^outline-\w+: .*(?=, \d+ checked)/) ?? []);
      return {
        counts,
        files: readLock(o.lockPath).sources.find((s) => s.id === OUTLINES_ID)!.files
      };
    };
    const first = await said({});
    expect(first.counts).toEqual([
      expect.stringMatching(/^outline-fit: 0 kept, [1-9]\d* made$/),
      expect.stringMatching(/^outline-match: 0 kept, [1-9]\d* made$/),
      expect.stringMatching(/^outline-ground: 0 kept, [1-9]\d* made$/)
    ]);
    const turned = first.counts.map((l) => l.replace(/0 kept, (\d+) made/, '$1 kept, 0 made'));
    const edited = await said({ answersPath });
    expect(edited.counts).toEqual(turned);
    expect(edited.files).not.toEqual(first.files);
    expect(edited.files).toEqual((await said({ answersPath, keptDir: null })).files);
    expect(await said({ force: true })).toEqual(first);
  });

  it('writes its rows by id, in whatever order they come', async () => {
    const own = await openMiniDuck();
    await loadOutlines(own, readLock(o.lockPath), o.rawDir, true);
    await own.run('CREATE OR REPLACE TABLE src_outlines AS FROM src_outlines ORDER BY bid DESC');
    const file = join(dir, 'ordered.parquet');
    await outlinesParquet(own, file);
    const bids = async (from: string) =>
      (await own.all<{ bid: string }>(`SELECT bid FROM ${from}`)).map(({ bid }) => bid);
    const [had, written] = [await bids('src_outlines'), await bids(`read_parquet('${file}')`)];
    own.close();
    expect(written).toEqual([...had].sort());
    expect(written).not.toEqual(had);
  });

  it('writes its report and one line a count', () => {
    const report = reportOf(o);
    const names = printed.filter((l) => l.startsWith('outlines.')).map((l) => l.split(' ')[0]);
    expect(names).toContain('outlines.cut');
    expect(new Set(names).size).toBe(names.length);
    expect(report.counts).toMatchObject({ sure: 0, 'answers.used': 2, 'answers.stale': 0 });
    expect(report.offsets.east).toHaveLength(3);
  });
});

describe('a live run', () => {
  it('refuses a live run with fewer sure buildings than it takes the median of', async () => {
    const o = mini();
    const before = readFileSync(o.lockPath, 'utf8');
    const answersPath = ANSWERS_TSV.fixture;
    expect(await outlinesCommand({ ...o, fixture: false, answersPath })).toBe(1);
    expect(lines.err.join('\n')).toContain('sure buildings, 150 are needed');
    expect(readFileSync(o.lockPath, 'utf8')).toBe(before);
  });
});

/** An answer about outlines of the mini, as somebody who saw them today would give it. */
async function answerOf(a: Partial<OutlineAnswer>): Promise<OutlineAnswer> {
  const [overture, city] = [a.overture ?? [], a.city ?? []];
  const o = await publishedOutlines(db, 'overture', new Set(overture));
  const c = await publishedOutlines(db, 'city', new Set(city));
  return {
    overture,
    city,
    choice: 'overture',
    better: '',
    sure: 'high',
    reason: 'seen',
    date: '2027-01-01',
    reader: 'test',
    seen: seenHash(overture.map(o), city.map(c)),
    piece: '',
    to: '',
    ...a
  };
}
/** b13's Overture outline 2 m further east than the survey has it. */
async function b13Moved(change: Partial<OutlineMove> = {}): Promise<OutlineMove> {
  const { seen } = await answerOf({ overture: ['b13'] });
  return {
    ...{ source: 'overture', outline: 'b13', dx: 3, dy: -0.3, sure: 'high', reason: 'seen' },
    ...{ date: '2027-01-01', reader: 'test', seen },
    ...change
  };
}
async function runWith(...answers: OutlineAnswer[]): Promise<OutlinesCommandOpts> {
  const o = mini();
  const answersPath = join(dirname(o.lockPath), 'answers.tsv');
  writeFileSync(answersPath, formatAnswers(answers));
  expect(await outlinesCommand({ ...o, answersPath })).toBe(0);
  return o;
}

describe('answers', () => {
  it('uses one that is fresh, and lists one about another outline', async () => {
    const keep = await answerOf({ overture: ['b13'], city: ['201006.0000013'] });
    const o = await runWith(keep);
    expect((await rowsOf(o)).get('b13')).toMatchObject({
      source: 'overture',
      why: 'answer:overture'
    });
    const stale = await runWith({ ...keep, seen: 'f'.repeat(64) });
    expect((await rowsOf(stale)).get('b13')).toMatchObject({ why: 'overture-clearly' });
    expect(reportOf(stale).staleAnswers).toEqual([
      { key: 'b13|201006.0000013|', at: [expect.any(Number), expect.any(Number)] }
    ]);
  });
});

describe('moves', () => {
  it('move the outline in the artifact, and are counted and listed in the report', async () => {
    const o = mini();
    const home = dirname(o.lockPath);
    const [answersPath, movesPath] = [join(home, 'answers.tsv'), join(home, 'moves.tsv')];
    const city = ['201006.0000013'];
    writeFileSync(answersPath, formatAnswers([await answerOf({ overture: ['b13'], city })]));
    const stale = await b13Moved({ outline: 'b14' });
    const seen = (await answerOf({ overture: ['b01'] })).seen;
    const unused = await b13Moved({ outline: 'b01', dx: 1, seen });
    writeFileSync(movesPath, formatMoves([await b13Moved(), stale, unused]));
    expect(await outlinesCommand({ ...o, answersPath, movesPath })).toBe(0);

    const b13 = (await rowsOf(o)).get('b13')!;
    expect(b13).toMatchObject({ source: 'overture', shift_source: 'answer', dx: 3, dy: -0.3 });
    const from = centre(mapped.overture.get('b13')!.shape);
    expect(centre(b13.shape!)).toEqual(near(from, [3, -0.3], 0.002));
    expect(lines.out).toContain('outlines.moves 2 applied, 1 stale, 1 unused');
    const report = reportOf(o);
    const at = [expect.any(Number), expect.any(Number)];
    expect(report.counts).toMatchObject({ 'moved.answer': 2 });
    expect(report.moves).toEqual({ applied: 2, stale: 1, unused: 1 });
    expect(report.moved).toEqual([
      expect.objectContaining({ source: 'overture', outline: 'b01', dx: 1, dy: -0.3 }),
      { source: 'overture', outline: 'b13', dx: 3, dy: -0.3, step: expect.any(Array), at }
    ]);
    const [east, north] = report.moved[1].step;
    expect(Math.abs(east - 2)).toBeLessThan(0.2);
    expect(Math.abs(north)).toBeLessThan(0.2);
    expect(report.staleMoves).toEqual([{ source: 'overture', outline: 'b14', at }]);
    expect(report.unusedMoves).toEqual([{ source: 'overture', outline: 'b01', at }]);
  });
});

describe('a roof left over', () => {
  // the City's outline is the south third of b01, whose other 80 m2 stand in the survey
  beforeAll(async () => {
    const page = join(MINI, 'raw/datasf-footprints.page-000.geojson');
    const all = JSON.parse(readFileSync(page, 'utf8')) as {
      features: { properties: { sf16_bldgid: string }; geometry: { coordinates: number[][][] } }[];
    };
    const b01 = all.features.find((f) => f.properties.sf16_bldgid === '201006.0000001')!;
    const [sw, se, ne, nw] = b01.geometry.coordinates[0];
    const third = (from: number[], to: number[]) => from.map((v, i) => v + (to[i] - v) / 3);
    b01.geometry.coordinates = [[sw, se, third(se, ne), third(sw, nw), sw]];
    published = JSON.stringify(all);
    await db.run(`
      CREATE TEMP TABLE footprints_before AS FROM src_footprints;
      UPDATE src_footprints SET geom = ST_GeomFromGeoJSON('${JSON.stringify(b01.geometry)}')
      WHERE sf16_bldgid = '201006.0000001'`);
  });
  afterAll(async () => {
    published = null;
    await db.run('CREATE OR REPLACE TABLE src_footprints AS FROM footprints_before');
  });
  const third = () => answerOf({ overture: ['b01'], city: ['201006.0000001'], choice: 'city' });
  const sizeOf = async (o: OutlinesCommandOpts, bid: string): Promise<number> =>
    area((await rowsOf(o)).get(bid)!.shape!);

  it('is named in the report, with its corners, and kept as an unanswered row', async () => {
    const o = await runWith(await third());
    const [roof, ...more] = reportOf(o).roofsLeft;
    expect(more).toEqual([]);
    expect(roof).toMatchObject({ from: { overture: 'b01' }, under: 'b01', touches: ['b01'] });
    expect(roof.corners[0][0].length).toBeGreaterThanOrEqual(4);
    expect((await rowsOf(o)).get(roof.bid)).toMatchObject({
      source: 'unanswered',
      why: 'no-answer'
    });
    expect(await sizeOf(o, 'b01')).toBeCloseTo(40, 0);
  });

  it('is joined or stands alone as answered, on ground that no other outline has', async () => {
    const first = await third();
    const { bid, piece, areaM2 } = reportOf(await runWith(first)).roofsLeft[0];
    const about = (a: Partial<OutlineAnswer>) => answerOf({ overture: ['b01'], piece, ...a });
    const own = await runWith(first, await about({ choice: 'own' }));
    // the id it had while nobody had answered
    expect((await rowsOf(own)).get(bid)).toMatchObject({ source: 'piece', split_from: 'b01' });
    expect(reportOf(own).roofsUnanswered).toEqual([]);
    const part = await runWith(first, await about({ choice: 'part', to: 'b01' }));
    expect(await sizeOf(part, 'b01')).toBeCloseTo(40 + areaM2, 0);
    const apart = await runWith(first, await about({ choice: 'part', to: 'b02' }));
    expect(reportOf(apart).roofsApart).toMatchObject([{ to: 'b02', touches: ['b01'] }]);
  });
});

describe('the place of an outline', () => {
  it('is at the start offset for one with no sure building of another group', async () => {
    const lidar = openLidarMosaic(
      lidarTilesOf(readLidarLock(join(MINI, 'lidar.lock.json')), join(MINI, 'raw'), true)
    )!;
    // with a looser rule b13 is the one sure building here, so its own City outline has no other
    const id = '201006.0000001';
    const small = { ...mapped.city.get(id)!, shape: mapped.city.get('201006.0000002')!.shape };
    const few = new Map([
      ['201006.0000013', mapped.city.get('201006.0000013')!],
      [id, small]
    ]);
    const { sureRatioMax } = OUTLINES;
    Object.assign(OUTLINES, { sureRatioMax: 0.8 });
    const { offsets, city, moves, sure } = await withSurvey(
      (box) => lidar.window(box),
      (survey) => placeOutlines(db, survey, mapped.overture, few)
    ).finally(() => Object.assign(OUTLINES, { sureRatioMax }));
    expect(sure).toBe(1);
    expect(offsets.get('201006.0000013')).toEqual(OUTLINES.startOffsetM);
    // as mapped the two are the same, so the City's offset is the building's fit
    const { dx, dy } = moves.get('b13')!;
    expect(offsets.get('201006.0000001')).toEqual([dx, dy]);
    expect(city.get('201006.0000013')).toEqual(
      translate(mapped.city.get('201006.0000013')!.shape, ...OUTLINES.startOffsetM)
    );
  });
});

describe('the place of an outline with no fit of its own', () => {
  it("is on the City's one it matches, where that stands by the sure buildings near", async () => {
    const lidar = openLidarMosaic(
      lidarTilesOf(readLidarLock(join(MINI, 'lidar.lock.json')), join(MINI, 'raw'), true)
    )!;
    // the survey says nothing of b01, whose City outline is its own, mapped 0.4 m east, 0.2 north
    const { at: b01 } = mapped.overture.get('b01')!;
    const own = mapped.overture.get('b01')!;
    const id = '201006.0000001';
    const city = new Map(mapped.city).set(id, {
      id,
      areaM2: own.areaM2,
      at: [own.at[0] + 0.4, own.at[1] + 0.2],
      shape: translate(own.shape, 0.4, 0.2)
    });
    const { sureRatioMax } = OUTLINES;
    Object.assign(OUTLINES, { sureRatioMax: 0.8 });
    const placed = await withSurvey(
      (box) =>
        box.x0 < b01[0] && b01[0] < box.x1 && box.y0 < b01[1] && b01[1] < box.y1
          ? null
          : lidar.window(box),
      (survey) => placeOutlines(db, survey, mapped.overture, city)
    ).finally(() => Object.assign(OUTLINES, { sureRatioMax }));
    // b13 is the one sure building, mapped alike on both sides: its fit is the City's offset here
    const fit = placed.moves.get('b13')!;
    expect(fit.source).toBe('fit');
    const move = placed.moves.get('b01')!;
    expect(move.source).toBe('city-match');
    expect(move.dx).toBeCloseTo(fit.dx + 0.4, 2);
    expect(move.dy).toBeCloseTo(fit.dy + 0.2, 2);
    expect(centre(placed.overture.get('b01')!)).toEqual(
      near(centre(placed.city.get(id)!), [0, 0], 0.005)
    );
  });
});

describe('the outlines whose roofs are looked for', () => {
  const square = (x: number): MultiPoly => [
    [
      [
        [x, 0],
        [x + 10, 0],
        [x + 10, 10],
        [x, 10]
      ]
    ]
  ];
  const sides = {
    overture: new Map(['a', 'b', 'c'].map((id, i) => [id, square(20 * i)])),
    city: new Map(['1', '2', '3'].map((id, i) => [id, square(20 * i + 1)])),
    groups: ['a', 'b', 'c'].map((id, i) => ({
      id: i,
      kind: 'one' as const,
      overture: [id],
      city: [String(i + 1)]
    }))
  };
  const row = (bid: string, change: Partial<Chosen>): Chosen => ({
    bid,
    source: 'city',
    why: 'city-alike',
    cityIds: [],
    splitFrom: null,
    ...change
  });

  it("are all of Overture's and the City's beside one that is kept, and none that is gone", () => {
    const chosen = [
      row('a', {}),
      row('b', { source: 'overture', why: 'overture-clearly' }),
      row('c', { source: 'none', why: 'answer:gone' })
    ];
    const sources = roofSources(sides, chosen, (g) => g.overture[0]);
    expect(sources.map(({ from, under }) => [from, under])).toEqual([
      [{ overture: 'a' }, 'a'],
      [{ city: '2' }, 'b'],
      [{ overture: 'b' }, 'b']
    ]);
  });
});

describe('what stops a run', () => {
  let good: OutlinesCommandOpts;
  beforeAll(async () => {
    lines = { out: [], err: [] };
    good = mini();
    expect(await outlinesCommand(good)).toBe(0);
  });
  const after = async (sql: string): Promise<string | null> => {
    await runSql(db, '50_clip.sql', 'mapped');
    await loadOutlines(db, readLock(good.lockPath), good.rawDir, true);
    await db.run(sql);
    return outlinesProblem(db);
  };
  const copyOf = (bid: string, as: string, source: string) =>
    `INSERT INTO src_outlines SELECT * REPLACE ('${as}' AS bid, '${source}' AS source)
     FROM src_outlines WHERE bid = '${bid}'`;

  it('is nothing in what the command wrote', async () => {
    expect(await after('SELECT 1')).toBeNull();
  });

  it.each([
    [
      'an empty outline',
      "UPDATE src_outlines SET geom = NULL WHERE bid = 'b01'",
      'no outline for b01'
    ],
    ['a building twice', copyOf('b01', 'b01', 'overture'), 'two outlines for b01'],
    ['a building without', "DELETE FROM src_outlines WHERE bid = 'b02'", 'no outline for b02'],
    ['an unknown id', copyOf('b01', 'who', 'overture'), 'an outline for who, which is no building'],
    ['one on another', copyOf('b13', 'piece-1', 'piece'), 'pairs of outlines on the same ground']
  ])('is %s', async (_, sql, problem) => {
    expect(await after(sql)).toContain(problem);
  });

  it('stops the command, which locks nothing and still writes its report', async () => {
    const o = mini();
    const before = readFileSync(o.lockPath, 'utf8');
    harm.sql = "DELETE FROM src_outlines WHERE bid = 'b02'";
    const code = await outlinesCommand(o).finally(() => (harm.sql = ''));
    expect(code).toBe(1);
    expect(lines.err).toEqual([
      expect.stringContaining('no outline for b02: building-outlines not written')
    ]);
    expect(readFileSync(o.lockPath, 'utf8')).toBe(before);
    expect(reportOf(o).counts).toMatchObject({ sure: 0 });
  });
});

describe('the report', () => {
  it('names the buildings added outside the city, and not a piece of one inside', async () => {
    const o = mini();
    const far = (bid: string, from: string) => `INSERT INTO src_outlines SELECT * REPLACE (
      '${bid}' AS bid, 'city-only' AS source, ${from} AS split_from,
      ST_AsWKB(ST_Affine(ST_GeomFromWKB(geom), 1, 0, 0, 1, 50000, 0))::BLOB AS geom)
      FROM src_outlines WHERE bid = 'b02'`;
    harm.sql = `${far('city-0000001', 'NULL')}; ${far('city-0000002', "'b02'")}`;
    const code = await outlinesCommand(o).finally(() => (harm.sql = ''));
    expect(code).toBe(0);
    expect(reportOf(o).outsideTheCity).toMatchObject([{ bid: 'city-0000001' }]);
    expect(lines.out).toContain('outlines.not_drawn 1');
  });
});

describe('a run with other code', () => {
  /** A repository of its own with one covered file, the step. */
  function repoOf(name: string): { repo: string; step: string } {
    const repo = join(dir, name);
    const git = (...a: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], {
        cwd: repo,
        stdio: 'ignore'
      });
    const step = join(repo, 'pipeline/steps/outlines.ts');
    mkdirSync(dirname(step), { recursive: true });
    writeFileSync(step, 'export const a = 0;\n');
    git('init', '-q');
    git('add', '.');
    git('commit', '-q', '-m', 'code');
    return { repo, step };
  }

  it('names the code it started with, also when somebody edits it meanwhile', async () => {
    const { repo, step } = repoOf('edited');
    const versionOf = async (o: OutlinesCommandOpts) => {
      expect(await outlinesCommand({ ...o, repoRoot: repo, code: 'c' })).toBe(0);
      return readLock(o.lockPath).sources.find((s) => s.id === OUTLINES_ID)!.upstreamVersion;
    };
    const plain = await versionOf(mini());
    // its first line comes when everything is derived and nothing is locked
    const edit = () => writeFileSync(step, 'export const a = 1;\n');
    expect(await versionOf({ ...mini(), out: edit })).toBe(plain);
    expect(await versionOf(mini())).not.toBe(plain);
  });

  it('keeps outlinesHash and the day when only the code changed', async () => {
    const o = mini('code');
    const { repo, step } = repoOf('repo');
    const runWithCode = async (text: string, now: Date) => {
      writeFileSync(step, `export const a = '${text}';\n`);
      expect(await outlinesCommand({ ...o, repoRoot: repo, now, code: 'c' })).toBe(0);
      return readLock(o.lockPath);
    };
    const a = await runWithCode('a', new Date('2027-01-01T00:00:00Z'));
    const b = await runWithCode('b', new Date('2027-02-01T00:00:00Z'));
    const entries = [a, b].map((l) => l.sources.find((s) => s.id === OUTLINES_ID)!);
    expect(outlinesHash(b)).toBe(outlinesHash(a));
    expect(entries[1].retrievedAt).toBe('2027-01-01T00:00:00.000Z');
    expect(entries[1].upstreamVersion).not.toBe(entries[0].upstreamVersion);
  });
});

describe('outlinesReusing', () => {
  it('stops when the code of the work changed after the process started', async () => {
    const repoRoot = join(dir, 'changed');
    for (const file of OUTLINES_WORK_CODE) {
      mkdirSync(dirname(join(repoRoot, file)), { recursive: true });
      writeFileSync(join(repoRoot, file), 'export const a = 1;\n');
    }
    const o = { ...mini(), repoRoot, indexDir: join(dir, 'index-changed') };
    const run = vi.fn(async () => 0);
    await expect(outlinesReusing(o, run)).rejects.toThrow(/changed since this command started/);
    expect(run).not.toHaveBeenCalled();
  });

  it('runs once for the same inputs, and again for other answers, moves or --force', async () => {
    const o = { ...mini('reuse'), indexDir: join(dir, 'index') };
    const answersPath = join(dir, 'reuse/answers.tsv');
    const movesPath = join(dir, 'reuse/moves.tsv');
    copyFileSync(ANSWERS_TSV.fixture, answersPath);
    copyFileSync(MOVES_TSV.fixture, movesPath);
    let runs = 0;
    const run = (c: OutlinesCommandOpts) => (runs++, outlinesCommand(c));
    const again = (more = {}) => outlinesReusing({ ...o, answersPath, movesPath, ...more }, run);
    expect(await again()).toBe(0);
    const locked = readLock(o.lockPath);
    writeLock(o.lockPath, { sources: locked.sources.filter((s) => s.id !== OUTLINES_ID) });
    expect(await again()).toBe(0);
    expect(runs).toBe(1);
    expect(readLock(o.lockPath)).toEqual(locked);
    // an older entry with the same products keeps its day
    const older = { retrievedAt: '2026-01-01T00:00:00.000Z', upstreamVersion: 'older' };
    const isOurs = (s: { id: string }) => s.id === OUTLINES_ID;
    writeLock(o.lockPath, {
      sources: locked.sources.map((s) => (isOurs(s) ? { ...s, ...older } : s))
    });
    expect(await again()).toBe(0);
    expect(runs).toBe(1);
    expect(readLock(o.lockPath).sources.find(isOurs)).toEqual({
      ...locked.sources.find(isOurs)!,
      retrievedAt: older.retrievedAt
    });
    expect(await again({ force: true })).toBe(0);
    expect(runs).toBe(2);
    const keep = await answerOf({ overture: ['b13'], city: ['201006.0000013'] });
    writeFileSync(answersPath, formatAnswers([keep]));
    expect(await again()).toBe(0);
    expect(runs).toBe(3);
    writeFileSync(movesPath, formatMoves([await b13Moved()]));
    expect(await again()).toBe(0);
    expect(runs).toBe(4);
  });
});
