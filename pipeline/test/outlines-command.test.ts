// The `outlines` command on a copy of the mini fixture, whose LiDAR sits at each footprint moved
// by (1.0, -0.3). The mini has no sure building, so its City outlines stand at startOffsetM, 0.15 m
// from there: b13's then has 10 m2 more wrong ground than Overture's own, just enough for the rule
// to take Overture's. The mini's committed answer takes the City's.
import { execFileSync } from 'node:child_process';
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
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { area, fromGeoJson, translate, type MultiPoly } from '../geom';
import type { Duck } from '../lib/duck';
import { readLock, verifyRaw, writeLock } from '../lib/lock';
import { ANSWERS_TSV, answersHash, formatAnswers, seenHash } from '../lib/outlines/answers';
import type { OutlineAnswer } from '../lib/outlines/answers';
import {
  OUTLINES_FILES,
  OUTLINES_ID,
  loadOutlines,
  outlinesHash,
  outlinesLockProblem
} from '../lib/outlines/artifact';
import { roofSources } from '../lib/outlines/derive';
import type { Chosen } from '../lib/outlines/choose';
import { placeOutlines } from '../lib/outlines/placing';
import { publishedOutlines, readOutlines, type Outlines } from '../lib/outlines/sources';
import { outlinesProblem } from '../lib/outlines/table';
import { runSql } from '../lib/sql';
import { OUTLINES } from '../outlines-config';
import { openLidarMosaic } from '../lib/lidar/mosaic';
import { lidarTilesOf, readLidarLock } from '../sources/lidar';
import { outlinesCommand, type OutlinesCommandOpts } from '../steps/outlines';
import { outlinesReusing } from '../steps/outlines-reuse';
import { MINI, openMiniDuck } from './helpers';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
let dir: string;
let db: Duck;
let mapped: { overture: Outlines; city: Outlines };
let lines: { out: string[]; err: string[] };

/** The command on a mini of its own; `at` names one that a test runs again. */
let made = 0;
function mini(at = `mini-${made++}`): OutlinesCommandOpts & { fixture: true } {
  const home = join(dir, at);
  const lockPath = join(home, 'sources.lock.json');
  const rawDir = join(home, 'raw');
  cpSync(join(MINI, 'raw'), rawDir, { recursive: true });
  copyFileSync(join(MINI, 'sources.lock.json'), lockPath);
  return {
    lockPath,
    lidarLockPath: join(MINI, 'lidar.lock.json'),
    rawDir,
    byName: true,
    repoRoot: REPO_ROOT,
    reportPath: join(home, 'cache/report.json'),
    fixture: true,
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
  beforeAll(async () => {
    lines = { out: [], err: [] };
    o = mini();
    expect(await outlinesCommand(o)).toBe(0);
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
      expect([source, dx, dy], bid).toEqual(['fit', ...near([0, 0], [1.0, -0.3], 0.15)]);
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
    const answers = answersHash(readFileSync(ANSWERS_TSV.fixture, 'utf8'));
    expect(outlinesLockProblem(after, answers)).toBeNull();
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

  it('writes its report and one line a count', () => {
    const report = reportOf(o);
    expect(report.counts).toMatchObject({ sure: 0, 'answers.used': 1, 'answers.stale': 0 });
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

describe('a roof left over', () => {
  // the City's outline is a third of b01, whose other 80 m2 stand in the survey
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
    );
    // with a looser rule b13 is the one sure building, so its own City outline has no other
    const { sureRatioMax } = OUTLINES;
    Object.assign(OUTLINES, { sureRatioMax: 0.8 });
    const { offsets, city, moves, sure } = await placeOutlines(
      db,
      lidar,
      mapped.overture,
      mapped.city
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
});

describe('a run with other code', () => {
  it('keeps outlinesHash and the day when only the code changed', async () => {
    const o = mini('code');
    const repo = join(dir, 'repo');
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
    const runWithCode = async (text: string, now: Date) => {
      writeFileSync(step, `export const a = '${text}';\n`);
      expect(await outlinesCommand({ ...o, repoRoot: repo, now })).toBe(0);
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
  it('runs once for the same inputs, and again for other answers or when told to', async () => {
    const o = { ...mini('reuse'), indexDir: join(dir, 'index') };
    const answersPath = join(dir, 'reuse/answers.tsv');
    copyFileSync(ANSWERS_TSV.fixture, answersPath);
    let runs = 0;
    const run = (c: OutlinesCommandOpts) => (runs++, outlinesCommand(c));
    const again = (more = {}) => outlinesReusing({ ...o, answersPath, ...more }, run);
    expect(await again()).toBe(0);
    const locked = readLock(o.lockPath);
    writeLock(o.lockPath, { sources: locked.sources.filter((s) => s.id !== OUTLINES_ID) });
    expect(await again()).toBe(0);
    expect(runs).toBe(1);
    expect(readLock(o.lockPath)).toEqual(locked);
    expect(await again({ force: true })).toBe(0);
    expect(runs).toBe(2);
    const keep = await answerOf({ overture: ['b13'], city: ['201006.0000013'] });
    writeFileSync(answersPath, formatAnswers([keep]));
    expect(await again()).toBe(0);
    expect(runs).toBe(3);
  });
});
