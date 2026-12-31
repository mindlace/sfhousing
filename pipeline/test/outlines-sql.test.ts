// The shared SQL on chosen outlines (35_outlines.sql), on the mini fixture: what is drawn, what
// stays as Overture has it, and what stops it.
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTableFromRows, runSqlFile, type Duck } from '../lib/duck';
import type { OutlineSource } from '../lib/outlines/choose';
import { cityHeightsSql } from '../lib/outlines/heights';
import { OUTLINES_COLUMNS, writeMappedOutlines } from '../lib/outlines/mapped';
import { runSql } from '../lib/sql';
import before from './fixtures/outlines-before.json';
import { openMiniDuck } from './helpers';

interface Row {
  bid: string;
  source: OutlineSource;
  split_from: string | null;
  cut_m2: number;
  city_height_m: number | null;
  /** WKB as hex. */
  geom: string | null;
}

let db: Duck;
/** Every outline of the mini as mapped. */
let mapped: Row[];

const rows = (sql: string) => db.all<Record<string, unknown>>(sql);
const one = async (sql: string): Promise<unknown> => Object.values((await rows(sql))[0])[0];
async function readMapped(): Promise<Row[]> {
  await writeMappedOutlines(db);
  return db.all<Row>(`SELECT bid, source, split_from, cut_m2, city_height_m, hex(geom) AS geom
    FROM src_outlines ORDER BY bid`);
}

/** Fills src_outlines with these rows alone. */
async function load(list: readonly Row[]): Promise<void> {
  await createTableFromRows(
    db,
    'loaded_text',
    [
      ['bid', 'VARCHAR'],
      ['source', 'VARCHAR'],
      ['split_from', 'VARCHAR'],
      ['cut_m2', 'DOUBLE'],
      ['city_height_m', 'DOUBLE'],
      ['geom', 'VARCHAR']
    ],
    list.map((r) => [r.bid, r.source, r.split_from, r.cut_m2, r.city_height_m, r.geom])
  );
  await db.run(`
    CREATE OR REPLACE TABLE src_outlines(${OUTLINES_COLUMNS});
    INSERT INTO src_outlines BY NAME
      SELECT * REPLACE (unhex(geom) AS geom) FROM loaded_text;
    DROP TABLE loaded_text`);
}
/** These rows, and every other building as mapped. */
const withRest = (list: readonly Row[]): Row[] => [
  ...list,
  ...mapped.filter((m) => !list.some((r) => r.bid === m.bid))
];
const mappedRow = (bid: string): Row => mapped.find((m) => m.bid === bid)!;

async function movedGeom(geom: string, dx: number, dy: number): Promise<string> {
  return (await one(`SELECT hex(ST_AsWKB(
    ST_Affine(ST_GeomFromWKB(unhex('${geom}')), 1, 0, 0, 1, ${dx}, ${dy})))`)) as string;
}
const chosen = async (bid: string, dx: number, dy: number): Promise<Row> => ({
  ...mappedRow(bid),
  source: 'city',
  geom: await movedGeom(mappedRow(bid).geom!, dx, dy)
});
const gone = (bid: string): Row => ({ ...mappedRow(bid), source: 'none', geom: null });
/** A building of the City alone, or a roof left over: the shape of b02, moved. */
const added = async (
  bid: string,
  o: { source?: OutlineSource; heightM?: number; dx?: number; dy?: number } = {}
): Promise<Row> => ({
  bid,
  source: o.source ?? 'city-only',
  split_from: null,
  cut_m2: 0,
  city_height_m: o.heightM ?? null,
  geom: await movedGeom(mappedRow('b02').geom!, o.dx ?? 0, o.dy ?? 0)
});
/** A City outline like the building, moved along its side until they share this much. */
async function cityOver(bid: string, { m2 }: { m2: number }): Promise<Row> {
  const geom = `ST_GeomFromWKB(unhex('${mappedRow(bid).geom}'))`;
  const [side] = await db.all<{ dx: number; dy: number; m2: number }>(`
    SELECT ST_X(d) - ST_X(a) AS dx, ST_Y(d) - ST_Y(a) AS dy, m2 FROM (
      SELECT ST_PointN(ST_ExteriorRing(p), 1) AS a, ST_PointN(ST_ExteriorRing(p), 4) AS d, m2
      FROM (SELECT ${geom} AS p, ST_Area(${geom}) AS m2))`);
  const share = 1 - m2 / side.m2;
  return {
    ...(await added('city-0000009')),
    geom: await movedGeom(mappedRow(bid).geom!, share * side.dx, share * side.dy)
  };
}

const centre = async (table: string, bid: string): Promise<{ x: number; y: number }> =>
  (
    await db.all<{ x: number; y: number }>(`
      SELECT ST_X(ST_Centroid(geom)) AS x, ST_Y(ST_Centroid(geom)) AS y
      FROM ${table} WHERE bid = '${bid}'`)
  )[0];
const near = (from: { x: number; y: number }, [dx, dy]: [number, number]) => ({
  x: expect.closeTo(from.x + dx, 6),
  y: expect.closeTo(from.y + dy, 6)
});
const landOf = () =>
  rows(`SELECT id, l.status, l.dry_m2, ST_AsText(p.geom) AS wkt
    FROM parcel_land l JOIN parcels p USING (id) ORDER BY id`);
const count = (key: string) => one(`SELECT value FROM report_counts WHERE key = 'outlines.${key}'`);
async function overlapsWith(list: readonly Row[]): Promise<unknown> {
  await load(withRest(list));
  await runSql(db, '35_outlines.sql');
  return count('overlaps');
}

beforeAll(async () => {
  db = await openMiniDuck();
});

describe('without chosen outlines', () => {
  it('stops, but not for the files before them', async () => {
    await db.run('DROP TABLE src_outlines');
    await expect(runSql(db)).rejects.toThrow('no chosen outlines are loaded');
    await runSql(db, '30_buildings.sql');
    expect(await one('SELECT count(*) FROM buildings_mapped')).toBe(12);
  });

  it('does not take the outlines that a mapped run made', async () => {
    await runSql(db, '35_outlines.sql', 'mapped');
    await expect(runSql(db)).rejects.toThrow('no chosen outlines are loaded');
  });
});

describe('35_outlines', () => {
  beforeAll(async () => {
    await runSql(db, undefined, 'mapped');
    mapped = await readMapped();
  });

  it('gives the tables of before when every outline is as mapped', async () => {
    await runSql(db, undefined, 'mapped');
    expect(
      await rows(
        'SELECT bid, height_m, base_m, hs, ST_AsText(geom) AS wkt FROM buildings ORDER BY bid'
      )
    ).toEqual(before.buildings);
    expect(await landOf()).toEqual(before.land);
    const sources = await rows(`SELECT key, value FROM report_counts
      WHERE key LIKE 'outlines.%' AND value > 0`);
    expect(sources).toEqual([{ key: 'outlines.source.overture', value: 12 }]);
  });

  it('matches the City height of the outline most alike, beside a height of its own', async () => {
    const b01 = `ST_GeomFromWKB(unhex('${mappedRow('b01').geom}'))`;
    await db.run(`CREATE OR REPLACE TEMP TABLE prints(mblr, sf16_bldgid, hgt_median_m, geom) AS
      VALUES
      ('CN0000001', '201006.0000001', 30.0, ${b01}),
      ('SF3512001', '201006.0000002', 0.0, ${b01}),
      ('SF3512001', '201006.0000003', 11.0, ST_Affine(${b01}, 1, 0, 0, 1, 1, 0)),
      ('SF3512001', '201006.0000005', 12.0, ${b01}),
      ('SF3512001', '201006.0000004', 13.0, ${b01}),
      -- on b02, with under half of the ground the two take together
      ('SF3512002', '201006.0000006', 14.0, ST_Affine(${b01}, 1, 0, 0, 1, 12.5, 0))`);
    expect(await rows(cityHeightsSql('buildings_mapped', 'prints'))).toEqual([
      { bid: 'b01', city_height_m: 13 }
    ]);
    expect(mappedRow('b13').city_height_m).toBe(21.3);
  });

  it('draws the chosen outline, and keeps the land under the mapped one', async () => {
    // bbay stands over the shore: its ground is dry only because it is there
    await load(withRest([await chosen('b01', 1, -0.3), await chosen('bbay', 3, 2)]));
    await runSql(db);
    for (const [bid, by] of [
      ['b01', [1, -0.3]],
      ['bbay', [3, 2]]
    ] as const)
      expect(await centre('buildings', bid)).toEqual(
        near(await centre('buildings_mapped', bid), [...by])
      );
    expect(await landOf()).toEqual(before.land);
  });

  it('takes a gone building off and adds a City one with its height', async () => {
    await load(withRest([gone('b02'), await added('city-0000007', { heightM: 8.4 })]));
    await runSql(db);
    expect(await one("SELECT count(*) FROM buildings WHERE bid = 'b02'")).toBe(0);
    expect(
      await rows("SELECT height_m, hs, datasets FROM buildings WHERE bid = 'city-0000007'")
    ).toEqual([{ height_m: 8.4, hs: 1, datasets: [] }]);
    expect(await one('SELECT count(*) FROM buildings')).toBe(12);
  });

  it('adds a piece, and nothing outside the city or without an answer', async () => {
    await load(
      withRest([
        await added('city-0000001', { dx: 50_000 }),
        await added('piece-1', { source: 'piece', dy: 30 }),
        await added('piece-2', { source: 'unanswered', dy: 60 }),
        { ...mappedRow('b03'), cut_m2: 2.5 },
        { ...(await added('city-0000002', { dx: 20, dy: 30 })), split_from: 'b02' },
        { ...mappedRow('b04'), bid: 'not-a-building' }
      ])
    );
    await runSql(db);
    expect(
      await rows("SELECT bid, height_m, hs FROM buildings WHERE bid NOT LIKE 'b%' ORDER BY bid")
    ).toEqual([
      { bid: 'city-0000002', height_m: 7, hs: 3 },
      { bid: 'piece-1', height_m: 7, hs: 3 }
    ]);
    const counted = await rows(`SELECT key, value FROM report_counts
      WHERE key LIKE 'outlines.%' ORDER BY key`);
    expect(Object.fromEntries(counted.map((c) => [c.key, c.value]))).toEqual({
      'outlines.cut': 1,
      'outlines.missing': 0,
      // city-0000001 and not-a-building
      'outlines.not_drawn': 2,
      'outlines.overlaps': 0,
      'outlines.roofs_unanswered': 1,
      'outlines.source.city': 0,
      'outlines.source.city-joined': 0,
      'outlines.source.city-only': 2,
      'outlines.source.none': 0,
      'outlines.source.overture': 13,
      'outlines.source.piece': 1,
      'outlines.source.unanswered': 1,
      'outlines.split': 1
    });
  });

  it('adds a piece of a building of the city, wherever it stands', async () => {
    const far = { dx: 50_000 };
    await load(
      withRest([
        { ...(await added('city-0000001', far)), split_from: 'b02' },
        { ...(await added('piece-1', { ...far, source: 'piece', dy: 30 })), split_from: 'b03' },
        // of a building that is not one of the city's
        { ...(await added('piece-2', { ...far, source: 'piece', dy: 60 })), split_from: 'who' }
      ])
    );
    await runSql(db, '35_outlines.sql');
    expect(await rows("SELECT bid FROM b_base WHERE bid NOT LIKE 'b%' ORDER BY bid")).toEqual([
      { bid: 'city-0000001' },
      { bid: 'piece-1' }
    ]);
    expect(await count('not_drawn')).toBe(1);
  });

  it('adds a building only the City has on a City lot in no neighborhood, and none beside it', async () => {
    // b02 and its lot again, about 1.8 km east of the last neighborhood
    const east = 'ST_Affine(geom::GEOMETRY, 1, 0, 0, 1, 0.04, 0)';
    await db.run(`CREATE OR REPLACE TEMP TABLE kept AS SELECT * FROM src_parcels;
      INSERT INTO src_parcels BY NAME
        SELECT * REPLACE ('far' AS mapblklot, 'far' AS blklot, ${east} AS geom)
        FROM src_parcels WHERE mapblklot = (
          SELECT p.id FROM parcels p JOIN buildings_mapped b
            ON ST_Contains(p.geom, ST_PointOnSurface(b.geom)) WHERE b.bid = 'b02')`);
    try {
      const geom = (await one(`SELECT hex(ST_AsWKB(
        ST_Transform(${east}, 'EPSG:4326', 'EPSG:7131', always_xy := true)))
        FROM src_overture WHERE id = 'b02'`)) as string;
      await load(
        withRest([
          { ...(await added('city-0000001')), geom },
          { ...(await added('city-0000002')), geom: await movedGeom(geom, 200, 0) }
        ])
      );
      await runSql(db, '35_outlines.sql');
      expect(await rows("SELECT bid FROM b_base WHERE bid NOT LIKE 'b%'")).toEqual([
        { bid: 'city-0000001' }
      ]);
      expect(await count('not_drawn')).toBe(1);
    } finally {
      await db.run('CREATE OR REPLACE TABLE src_parcels AS SELECT * FROM kept');
    }
  });

  it('names a piece that a rule leaves out though its building is drawn', async () => {
    await load(withRest([{ ...(await added('city-0000001', { dx: 50_000 })), split_from: 'b02' }]));
    await runSql(db, '30_buildings.sql');
    // the rule of before: a neighborhood, for a piece too
    await db.run(`CREATE OR REPLACE TEMP MACRO stands_in_city(src) AS TABLE
      SELECT s.id FROM query_table(src) s, b_nb_union u
      WHERE ST_Within(ST_PointOnSurface(s.geom), u.geom)`);
    await expect(
      runSqlFile(db, join(import.meta.dirname, '../sql/35_outlines.sql'))
    ).rejects.toThrow('city-0000001 is not drawn, and its building b02 is');
  });

  it('names a building that has no outline, or two', async () => {
    await load(mapped.filter((m) => m.bid !== 'b01'));
    await expect(runSql(db)).rejects.toThrow('no outline for b01');
    await load(withRest([{ ...mappedRow('b04'), geom: null }]));
    await expect(runSql(db)).rejects.toThrow('no outline for b04');
    await load(withRest([{ ...mappedRow('b06'), source: 'piece' }]));
    await expect(runSql(db)).rejects.toThrow('no outline for b06');
    await load([...mapped, mappedRow('b03')]);
    await expect(runSql(db)).rejects.toThrow('two outlines for b03');
  });

  it('names a building whose outline crosses itself', async () => {
    const bow = (await one(`SELECT hex(ST_AsWKB(ST_GeomFromText(
      'POLYGON ((0 0, 10 10, 10 0, 0 10, 0 0))')))`)) as string;
    await load(withRest([{ ...mappedRow('b04'), geom: bow }]));
    await expect(runSql(db)).rejects.toThrow('an invalid outline for b04');
  });
});

describe('the count of overlaps', () => {
  /** Overture has b02 over b01, some degrees east of it, for as long as `run` takes. */
  async function withOverlap<T>(east: number, run: (own: Row[]) => Promise<T>): Promise<T> {
    const all = mapped;
    await db.run(`CREATE OR REPLACE TEMP TABLE kept AS SELECT * FROM src_overture;
      UPDATE src_overture SET geom = (
        SELECT ST_SetCRS(ST_Affine(geom::GEOMETRY, 1, 0, 0, 1, ${east}, 0), 'EPSG:4326')
        FROM kept WHERE id = 'b01')
      WHERE id = 'b02'`);
    try {
      await runSql(db, '35_outlines.sql', 'mapped');
      mapped = await readMapped();
      return await run([mappedRow('b01'), mappedRow('b02')]);
    } finally {
      mapped = all;
      await db.run('CREATE OR REPLACE TABLE src_overture AS SELECT * FROM kept');
    }
  }

  it('counts a pair with a City outline, and not one Overture has itself', async () => {
    expect(await overlapsWith([await cityOver('b01', { m2: 5.1 })])).toBe(1);
    expect(await overlapsWith([await cityOver('b01', { m2: 4.9 })])).toBe(0);
    // about 65 m2
    await withOverlap(0.00003, async ([a, b]) => {
      expect(await overlapsWith([a, b])).toBe(0);
      expect(await overlapsWith([a, { ...b, source: 'city' }])).toBe(1);
      expect(await overlapsWith([a, gone('b02'), { ...b, bid: 'piece-1', source: 'piece' }])).toBe(
        1
      );
    });
  });

  it('counts two Overture outlines that share more than as mapped', async () => {
    // about 0.2 m of the 6 m, so 4 m2; then 1 m nearer
    await withOverlap(0.000066, async ([a, b]) => {
      expect(await overlapsWith([a, b])).toBe(0);
      const nearer = { ...(await chosen('b02', -1, 0)), source: 'overture' } as const;
      expect(await overlapsWith([a, nearer])).toBe(1);
    });
  });
});
