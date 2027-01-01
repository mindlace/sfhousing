// The table of moves, and what a move does to the outlines that are derived. The derive tests run
// on the mini, whose LiDAR sits at each footprint moved by (1.0, -0.3), with outlines published
// elsewhere: b01's building stands at x 3 to 9 and b02's at x 13 to 19, of the mini's own metres.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { area, type MultiPoly } from '../geom';
import type { Duck } from '../lib/duck';
import { openLidarMosaic, type LidarMosaic } from '../lib/lidar/mosaic';
import { ANSWERS_TSV, answersHash, seenHash, type OutlineAnswer } from '../lib/outlines/answers';
import { deriveOutlines, type Derived } from '../lib/outlines/derive';
import { formatMoves, MOVES_TSV, parseMoves, type OutlineMove } from '../lib/outlines/moves';
import { extentOf, publishedOutlines } from '../lib/outlines/sources';
import { runSql } from '../lib/sql';
import { OUTLINES } from '../outlines-config';
import { lidarTilesOf, readLidarLock } from '../sources/lidar';
import { MINI, openMiniDuck } from './helpers';
import { withSurvey } from './outlines-survey';

const a: OutlineMove = {
  source: 'overture',
  outline: 'o1',
  dx: 3.5,
  dy: -0.28,
  sure: 'high',
  reason: 'The roof is 3.5 m east of the outline',
  date: '2026-12-30',
  reader: 'r1',
  seen: 'a'.repeat(64)
};
const b: OutlineMove = { ...a, source: 'city', outline: '201006.0000001' };
const tsvOf = (change: object): string => formatMoves([{ ...a, ...change } as OutlineMove]);

describe('the table of moves', () => {
  it('reads back what it writes, sorted by source and outline', () => {
    const second = { ...a, outline: 'o2', dx: -10, dy: 10 };
    expect(parseMoves(formatMoves([second, a, b]))).toEqual([b, a, second]);
    expect(formatMoves([a])).toContain('\to1\t3.500\t-0.280\thigh\t');
  });

  it('keeps tabs and line ends of a reason out of the table', () => {
    expect(parseMoves(tsvOf({ reason: ' Two\troofs,\r\none\nyard ' }))).toEqual([
      { ...a, reason: 'Two roofs, one yard' }
    ]);
  });

  it.each([
    ['a source it does not know', { source: 'osm' }, 'unknown source "osm"'],
    ['no outline', { outline: '' }, 'names one outline'],
    ['two outlines', { outline: 'o1,o2' }, 'names one outline'],
    ['over 10 m east', { dx: 10.001 }, 'dx 10.001 is over 10 m'],
    ['over 10 m south', { dy: -10.5 }, 'dy -10.5 is over 10 m'],
    ['a sure it does not know', { sure: 'very' }, 'unknown sure "very"'],
    ['a day that does not exist', { date: '2026-02-30' }, 'is no day'],
    ['no reader', { reader: '' }, 'no reader'],
    ['a seen that is no hash', { seen: 'abc' }, 'is no sha256']
  ])('refuses %s, naming the line', (_, change, what) => {
    expect(() => parseMoves(tsvOf(change))).toThrow(/^moves.tsv line 2: /);
    expect(() => parseMoves(tsvOf(change))).toThrow(what);
  });

  it.each(['', 'east', '1e1', '3.5000', 'NaN', '+3', ' 3'])('refuses "%s" metres', (cell) => {
    expect(() => parseMoves(formatMoves([a]).replace('3.500', cell))).toThrow(
      `moves.tsv line 2: dx "${cell}" is no number of metres`
    );
  });

  it('refuses two rows for one outline, but not one id of each source', () => {
    expect(() => parseMoves(formatMoves([a, a]))).toThrow(/line 3: .* moved on line 2/);
    expect(parseMoves(formatMoves([a, { ...a, source: 'city' }]))).toHaveLength(2);
  });

  it('refuses a line with a cell too few and another header', () => {
    const tsv = formatMoves([a]);
    expect(() => parseMoves(tsv.replace(/\t[^\t]*\n$/, '\n'))).toThrow(/^moves.tsv line 2: /);
    expect(() => parseMoves(tsv.replace('outline', 'id'))).toThrow(/^moves.tsv line 1: /);
  });
});

it.each(['live', 'fixture'] as const)('reads the committed %s moves, as it writes them', (of) => {
  expect(existsSync(MOVES_TSV[of])).toBe(true);
  const tsv = readFileSync(MOVES_TSV[of], 'utf8');
  expect(formatMoves(parseMoves(tsv)) === tsv).toBe(true);
});

it('is part of the hash of the answers', () => {
  const answers = readFileSync(ANSWERS_TSV.fixture, 'utf8');
  const none = answersHash(answers, formatMoves([]));
  expect(none).toMatch(/^[0-9a-f]{64}$/);
  expect(answersHash(answers, formatMoves([a]))).not.toBe(none);
  expect(answersHash('', formatMoves([]))).not.toBe(none);
});

type Box = [x0: number, y0: number, x1: number, y1: number];
/** Where b01's building stands. */
const HOUSE: Box = [3, 4.7, 9, 24.7];
const C01 = '201006.0000001';
const Q = "'EPSG:7131', 'EPSG:4326', always_xy := true";

let db: Duck;
let lidar: LidarMosaic;
/** The mini's own (0, 0) in EPSG:7131. */
let origin: [number, number];

beforeAll(async () => {
  db = await openMiniDuck();
  lidar = openLidarMosaic(
    lidarTilesOf(readLidarLock(join(MINI, 'lidar.lock.json')), join(MINI, 'raw'), true)
  )!;
  await runSql(db, '50_clip.sql', 'mapped');
  const [b01] = await db.all<{ x: number; y: number }>(
    "SELECT ST_XMin(geom) AS x, ST_YMin(geom) AS y FROM buildings_mapped WHERE bid = 'b01'"
  );
  origin = [b01.x - 2, b01.y - 5];
  await db.run(`CREATE TEMP TABLE overture_before AS FROM src_overture;
    CREATE TEMP TABLE footprints_before AS FROM src_footprints`);
});
beforeEach(() =>
  db.run(`CREATE OR REPLACE TABLE src_overture AS FROM overture_before;
    CREATE OR REPLACE TABLE src_footprints AS FROM footprints_before;
    DELETE FROM src_footprints WHERE sf16_bldgid IN ('201006.0000002', '201006.0000003')`)
);
afterAll(() => db.close());

const SIDES = {
  overture: ['src_overture', 'id'],
  city: ['src_footprints', 'sf16_bldgid']
} as const;
const publish = (source: 'overture' | 'city', id: string, [x0, y0, x1, y1]: Box): Promise<void> => {
  const [table, column] = SIDES[source];
  const [x, y] = origin;
  return db.run(`UPDATE ${table} SET geom = ST_Transform(
      ST_MakeEnvelope(${x + x0}, ${y + y0}, ${x + x1}, ${y + y1}), ${Q})
    WHERE ${column} = '${id}'`);
};
const remove = (source: 'overture' | 'city', id: string): Promise<void> =>
  db.run(`DELETE FROM ${SIDES[source][0]} WHERE ${SIDES[source][1]} = '${id}'`);

const seenOf = async (source: 'overture' | 'city', id: string): Promise<string> => {
  const published = (await publishedOutlines(db, source, new Set([id])))(id);
  return source === 'overture' ? seenHash([published], []) : seenHash([], [published]);
};
const moveOf = async (
  source: 'overture' | 'city',
  outline: string,
  dx: number,
  dy: number
): Promise<OutlineMove> => ({ ...a, source, outline, dx, dy, seen: await seenOf(source, outline) });

/** An answer about b01 as it is published now. */
async function answerOf(choice: 'overture' | 'city', city: string[]): Promise<OutlineAnswer> {
  const o = await publishedOutlines(db, 'overture', new Set(['b01']));
  const c = await publishedOutlines(db, 'city', new Set(city));
  return {
    ...{ overture: ['b01'], city, choice, better: '', sure: 'high', reason: 'seen' },
    ...{ date: '2026-12-30', reader: 'test', piece: '', to: '' },
    seen: seenHash([o('b01')], city.map(c))
  };
}

/** Derives from the tables as they are; the survey tells nothing of `blind` while it is placed. */
async function derive(
  blind: string,
  answers: OutlineAnswer[],
  moves: OutlineMove[]
): Promise<Derived> {
  await runSql(db, '50_clip.sql', 'mapped');
  const [at] = await db.all<{ x: number; y: number }>(`
    SELECT ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y
    FROM buildings_mapped WHERE bid = '${blind}'`);
  let isPlacing = true;
  const isBlind = (b: Parameters<LidarMosaic['window']>[0]): boolean =>
    Math.hypot((b.x0 + b.x1) / 2 - at.x, (b.y0 + b.y1) / 2 - at.y) < 0.5;
  const derived = await withSurvey(
    (box) => (isPlacing && isBlind(box) ? null : lidar.window(box)),
    (survey) =>
      deriveOutlines(db, survey, answers, moves, () => {
        isPlacing = false;
        return true;
      })
  );
  return derived!;
}

const rowOf = (d: Derived, bid: string) => d.outlines.find((o) => o.bid === bid)!;
const boxOf = (shape: MultiPoly): Box => {
  const { x0, y0, x1, y1 } = extentOf([shape]);
  return [x0 - origin[0], y0 - origin[1], x1 - origin[0], y1 - origin[1]];
};
const near = (box: Box, by = 0.02) =>
  box.map((v) => expect.toSatisfy((n: number) => Math.abs(n - v) <= by));

describe('a move of an Overture outline', () => {
  // the survey does not tell where b01 is, so it is left where it is published, on b02's building
  const beside = async (): Promise<OutlineAnswer> => {
    await publish('overture', 'b01', [7.25, 4.9, 13.25, 25.1]);
    await publish('overture', 'b02', [14.9, 5, 20.9, 25]);
    await remove('city', C01);
    return answerOf('overture', []);
  };

  it('puts it on its building, and its old place cuts no neighbour', async () => {
    const keep = await beside();
    const before = await derive('b01', [keep], []);
    expect(boxOf(rowOf(before, 'b01').geom!)).toEqual(near([7.25, 4.9, 13.25, 25.1]));
    expect(rowOf(before, 'b02').cutM2).toBeGreaterThan(OUTLINES.overlapMaxM2);

    const after = await derive('b01', [keep], [await moveOf('overture', 'b01', -4.25, -0.3)]);
    const b01 = rowOf(after, 'b01');
    expect(b01).toMatchObject({ source: 'overture', why: 'answer:overture', cutM2: 0 });
    expect(boxOf(b01.geom!)).toEqual(near([3, 4.6, 9, 24.8]));
    expect(rowOf(after, 'b02').cutM2).toBe(0);
    expect(area(rowOf(after, 'b02').geom!)).toBeCloseTo(120, 0);
    expect(after.choice.staleAnswers).toEqual([]);
    expect(after.placed.moves.get('b01')).toEqual({ dx: -4.25, dy: -0.3, source: 'answer' });
    expect(after.placed.moves.get('b02')).toEqual(before.placed.moves.get('b02'));
    expect(after.placed.groups).toEqual(before.placed.groups);
    expect(after.moves).toEqual({
      moved: [{ source: 'overture', outline: 'b01', dx: -4.25, dy: -0.3, step: [-4.25, -0.3] }],
      stale: [],
      unused: []
    });
  });

  it('leaves no roof at the old place', async () => {
    // b02's roof stands there, and no outline holds it
    await publish('overture', 'b01', [10, 5, 16, 25]);
    await remove('overture', 'b02');
    await remove('city', C01);
    const keep = await answerOf('overture', []);
    const moved = await derive('b01', [keep], [await moveOf('overture', 'b01', -7, -0.3)]);
    expect(boxOf(rowOf(moved, 'b01').geom!)).toEqual(near(HOUSE));
    expect(moved.roofs.left).toEqual([]);
  });

  it('is the whole move from the outline as published, not a step on the fit', async () => {
    const d = await derive('b02', [], [await moveOf('overture', 'b04', 1.4, 0.2)]);
    const [{ step }] = d.moves.moved;
    expect(boxOf(d.placed.overture.get('b04')!)).toEqual(near([33.4, 5.2, 39.4, 25.2]));
    // the program's own move is the fit, about (0.9, -0.36)
    expect(step[0]).toBeCloseTo(0.5, 0);
    expect(step[1]).toBeCloseTo(0.56, 0);
    expect(step[0]).toBeLessThan(1);
  });

  it('moves nothing when the outline changed or is not there, and is listed', async () => {
    const keep = await beside();
    const good = await moveOf('overture', 'b01', -4.25, -0.3);
    const other = { ...good, seen: 'f'.repeat(64) };
    const gone = { ...good, outline: 'nobody' };
    const lost = { ...good, source: 'city' as const, outline: '201006.9999999' };
    const d = await derive('b01', [keep], [other, gone, lost]);
    expect(boxOf(d.placed.overture.get('b01')!)).toEqual(near([7.25, 4.9, 13.25, 25.1]));
    expect(d.placed.moves.get('b01')!.source).toBe('guess');
    expect(d.moves).toEqual({ moved: [], stale: [other, gone, lost], unused: [] });
  });
});

describe("a move of a City outline, 2.6 m east of b01's building", () => {
  /** b02 stands beside it as it is published, where the City's old place reaches. */
  const beside = async (): Promise<OutlineAnswer> => {
    await publish('city', C01, [4.45, 4.98, 10.45, 24.98]);
    await publish('overture', 'b02', [10.5, 5, 16.5, 25]);
    return answerOf('city', [C01]);
  };

  it('puts it on its building, cuts no neighbour and leaves the other offsets', async () => {
    const take = await beside();
    const before = await derive('b02', [take], []);
    expect(boxOf(rowOf(before, 'b01').geom!)).toEqual(near([5.6, 4.7, 11.6, 24.7]));
    expect(rowOf(before, 'b02').cutM2).toBeGreaterThan(10);

    const after = await derive('b02', [take], [await moveOf('city', C01, -1.45, -0.28)]);
    expect(rowOf(after, 'b01')).toMatchObject({ source: 'city', why: 'answer:city' });
    expect(boxOf(rowOf(after, 'b01').geom!)).toEqual(near(HOUSE));
    expect(rowOf(after, 'b02').cutM2).toBe(0);
    expect(after.roofs.left).toEqual([]);
    expect(after.choice.staleAnswers).toEqual([]);
    const offsets = new Map(before.placed.offsets).set(C01, [-1.45, -0.28]);
    expect(after.placed.offsets).toEqual(offsets);
    expect(after.placed.moves).toEqual(before.placed.moves);
    const [east, north] = OUTLINES.startOffsetM;
    const [{ step }] = after.moves.moved;
    expect(step).toEqual([expect.closeTo(-1.45 - east, 6), expect.closeTo(-0.28 - north, 6)]);
    expect(after.moves.unused).toEqual([]);
  });

  it('is made and listed as unused when the outline is not drawn', async () => {
    const take = await beside();
    const unused = await moveOf('overture', 'b01', 1.2, -0.3);
    const d = await derive('b02', [take], [unused]);
    expect(d.placed.moves.get('b01')).toEqual({ dx: 1.2, dy: -0.3, source: 'answer' });
    expect(boxOf(rowOf(d, 'b01').geom!)).toEqual(near([5.6, 4.7, 11.6, 24.7]));
    expect(d.moves.moved).toHaveLength(1);
    expect(d.moves.unused).toEqual([unused]);
  });
});
