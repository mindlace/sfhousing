import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { area, intersect, toGeoJson, union, type MultiPoly, type Ring } from '../geom';
import { openDuck, type Duck } from '../lib/duck';
import { settleOverlaps, type PlacedOutline } from '../lib/outlines/overlaps';
import { cutAway } from '../lib/outlines/shared-ground';
import { rect } from './lidar-synth';

let db: Duck;
beforeAll(async () => {
  db = await openDuck();
});
afterAll(() => db.close());

const areaOf = (geom: MultiPoly | null): number => area(geom ?? []);
const overture = (bid: string, ring: Ring): PlacedOutline => ({
  bid,
  source: 'overture',
  why: 'overture-kept',
  cityIds: [],
  splitFrom: null,
  geom: [[ring]],
  cutM2: 0
});
const city = (bid: string, ring: Ring): PlacedOutline => ({
  ...overture(bid, ring),
  source: 'city',
  why: 'city-alike',
  cityIds: [`201006.${bid}`]
});

interface Rules {
  built?: number | null | ((outline: MultiPoly) => number | null);
  kept?: string[];
  mappedPairs?: string[];
  misplaced?: string[];
}
const settle = (placed: PlacedOutline[], o: Rules = {}) => {
  const { built = 1 } = o;
  return settleOverlaps(db, placed, {
    mappedPairs: new Set(o.mappedPairs),
    built: async (outline) => (typeof built === 'function' ? built(outline) : built),
    kept: new Set(o.kept),
    misplaced: new Set(o.misplaced ?? ['201006.misplaced'])
  });
};

const halfCut = [overture('o', rect(5, 0, 15, 10)), city('c', rect(0, 0, 10, 10))];
const twoOverture = [overture('o1', rect(0, 0, 10, 10)), overture('o2', rect(9, 0, 18, 10))];
const misplacedCity: PlacedOutline = {
  ...city('misplaced', rect(0, 0, 8, 20)),
  source: 'city-only',
  why: 'answer:add'
};
const leftoverBeside = overture('leftover', rect(9, 0, 17, 20));
// in the same row, so that its extent lines up with the misplaced one's
const openHouseFarOff = overture('far', rect(60, 0, 68, 20));

describe('an Overture outline that a City one overlaps', () => {
  it('cuts a kept Overture outline at the City wall and leaves no strip', async () => {
    const [o] = (await settle([overture('o', rect(9, 0, 20, 10)), city('c', rect(0, 0, 10, 10))]))
      .placed;
    expect(areaOf(o.geom)).toBeCloseTo(100, 1);
    expect(o).toMatchObject({ source: 'overture', cutM2: 10 });
  });

  it('takes a strip under 1 m wide with the cut, and keeps the corners square', async () => {
    const around = overture('o', rect(-0.9, 0, 20, 10));
    const [o] = (await settle([around, city('c', rect(0, 0, 10, 10))])).placed;
    expect(o.geom).toHaveLength(1);
    expect(areaOf(o.geom)).toBeCloseTo(100, 3);
    expect(areaOf(intersect(o.geom!, [[rect(10, 0, 20, 10)]]))).toBeCloseTo(100, 3);
  });

  it('leaves it whole when they share 1 m2 or less', async () => {
    const o = overture('o', rect(9.9, 0, 20, 10));
    const { placed, report } = await settle([o, city('c', rect(0, 0, 10, 10))]);
    expect([placed[0], report.cut]).toEqual([o, 0]);
  });

  it('is cut by every City outline, split off and added ones too', async () => {
    const added = { ...city('a', rect(18, 0, 30, 10)), source: 'city-only' as const };
    const o = overture('o', rect(8, 0, 20, 10));
    const { placed } = await settle([o, city('c', rect(0, 0, 10, 10)), added]);
    expect(placed[0].cutM2).toBeCloseTo(40, 6);
  });

  it.each([
    ['a rest under 10 m2', rect(0, 0, 11, 9), 1, 'cut:rest'],
    ['the open end of a row', rect(5, 0, 15, 10), 0.49, 'cut:open']
  ])('drops %s', async (_, shape, built, why) => {
    const { placed, report } = await settle([overture('o', shape), city('c', rect(0, 0, 10, 10))], {
      built
    });
    expect(placed[0]).toMatchObject({ source: 'none', geom: null, why });
    expect(report.dropped).toEqual([{ bid: 'o', why }]);
  });

  it('keeps a built rest for a look', async () => {
    expect((await settle(halfCut, { built: 0.5 })).report.toLook).toEqual([
      { bid: 'o', cutShare: 0.5 }
    ]);
  });

  it('never drops where the survey cannot say, or where somebody kept it', async () => {
    const unread = (await settle(halfCut, { built: null })).report;
    expect(unread.dropped).toEqual([]);
    expect(unread.toLook).toHaveLength(1);
    const kept = (await settle(halfCut, { built: 0, kept: ['o'] })).report;
    expect(kept).toEqual({ cut: 1, dropped: [], toLook: [] });
  });

  it('keeps a small rest that somebody kept, and drops it only when nothing is left', async () => {
    const c = city('c', rect(0, 0, 10, 10));
    const small = [overture('o', rect(5, 0, 14, 2)), c];
    expect((await settle(small)).report.dropped).toHaveLength(1);
    const { placed, report } = await settle(small, { kept: ['o'] });
    expect([areaOf(placed[0].geom), report.dropped]).toEqual([8, []]);
    const under = [overture('o', rect(1, 1, 9, 9)), c];
    expect((await settle(under, { kept: ['o'] })).report.dropped).toHaveLength(1);
  });

  it('reads the survey only for a cut of 30% or more', async () => {
    const asked: number[] = [];
    const built = (outline: MultiPoly) => {
      asked.push(areaOf(outline));
      return 0;
    };
    const c = city('c', rect(0, 0, 10, 10));
    const { report } = await settle([overture('o', rect(8, 0, 18, 10)), c], { built });
    expect([report.dropped, asked]).toEqual([[], []]);
    await settle([overture('o', rect(7, 0, 17, 10)), c], { built });
    expect(asked).toEqual([70]);
  });
});

describe('a row that stands half a house away', () => {
  it('drops the leftover at the end of a misplaced row, and no open house elsewhere', async () => {
    const { report } = await settle([misplacedCity, leftoverBeside, openHouseFarOff], {
      built: 0.2
    });
    expect(report.dropped).toEqual([{ bid: 'leftover', why: 'cut:row' }]);
  });

  it('drops the leftover beside a dropped one, and stops there', async () => {
    const row = [
      city('c', rect(0, 0, 10, 20)),
      overture('o1', rect(5, 0, 15, 20)),
      overture('o2', rect(15, 0, 25, 20)),
      overture('o3', rect(25, 0, 35, 20))
    ];
    expect((await settle(row, { built: 0 })).report.dropped).toEqual([
      { bid: 'o1', why: 'cut:open' },
      { bid: 'o2', why: 'cut:row' }
    ]);
  });

  it.each([
    ['is half built', { built: 0.5 }],
    ['cannot be read', { built: null }],
    ['somebody kept', { built: 0, kept: ['leftover'] }],
    ['stands beside a City building in its right place', { built: 0, misplaced: [] }]
  ])('leaves a leftover that %s', async (_, rules) => {
    expect((await settle([misplacedCity, leftoverBeside], rules)).report.dropped).toEqual([]);
  });

  it('leaves one over 1.5 m away', async () => {
    const away = overture('away', rect(9.6, 0, 17, 20));
    expect((await settle([misplacedCity, away], { built: 0 })).report.dropped).toEqual([]);
  });
});

describe('two outlines of one source', () => {
  it('leaves what Overture itself overlaps', async () => {
    expect((await settle(twoOverture, { mappedPairs: ['o1|o2'] })).report.cut).toBe(0);
    expect((await settle(twoOverture, { mappedPairs: [] })).report.cut).toBe(1);
  });

  it('takes the shared ground from the smaller', async () => {
    const areas = async (placed: PlacedOutline[]) =>
      (await settle(placed)).placed.map((p) => Math.round(areaOf(p.geom)));
    expect(await areas(twoOverture)).toEqual([100, 80]);
    const cities = [city('c1', rect(8.8, 0, 18, 10)), city('c2', rect(0, 0, 10, 10))];
    expect(await areas(cities)).toEqual([80, 100]);
    // of two as large, the first by its id stays whole
    const alike = [overture('b', rect(0, 0, 10, 10)), overture('a', rect(9, 0, 19, 10))];
    expect(await areas(alike)).toEqual([90, 100]);
  });

  it('cuts City outlines from 1 m2 and Overture ones from 5', async () => {
    const pair = (make: typeof city, m: number) => [
      make('x1', rect(0, 0, 10, 10)),
      make('x2', rect(10 - m / 10, 0, 19, 10))
    ];
    const cuts = async (make: typeof city, m: number) => (await settle(pair(make, m))).report.cut;
    expect([await cuts(city, 0.9), await cuts(city, 1.1)]).toEqual([0, 1]);
    expect([await cuts(overture, 4.9), await cuts(overture, 5.1)]).toEqual([0, 1]);
  });

  it('gives ground to the largest only, and takes no more than that one holds', async () => {
    // b loses its west end to c; a then loses to b only what b still has
    const chain = [
      city('a', rect(10, 5, 14, 15)),
      city('b', rect(8, 0, 18, 10)),
      city('c', rect(0, 0, 12, 20))
    ];
    const { placed } = await settle(chain);
    for (const [i, j] of [
      [0, 1],
      [0, 2],
      [1, 2]
    ])
      expect(areaOf(intersect(placed[i].geom!, placed[j].geom!))).toBeLessThan(0.01);
    expect(placed.map((p) => Math.round(areaOf(p.geom)))).toEqual([10, 60, 240]);
  });
});

it('refuses two outlines of one id', async () => {
  const o = overture('o', rect(0, 0, 10, 10));
  await expect(settle([o, o])).rejects.toThrow('two outlines for o');
});

/** The same row of made numbers each time. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}
/** A rectangle, or one with a corner out, at an angle. */
function houseAt(at: () => number, x: number, y: number): Ring {
  const [w, d, turn] = [4 + 10 * at(), 4 + 14 * at(), at() * Math.PI];
  const ring: Ring = [
    [0, 0],
    [w, 0],
    [w, d],
    ...(at() < 0.5
      ? ([
          [w / 2, d],
          [w / 2, d / 2],
          [0, d / 2]
        ] as Ring)
      : ([[0, d]] as Ring))
  ];
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return ring.map(([a, b]) => [x + a * c - b * s, y + a * s + b * c]);
}

/** The outlines that are no valid geometry, as text. */
const invalid = (outlines: MultiPoly[]) => {
  const values = outlines.map((g) => `(ST_GeomFromGeoJSON('${toGeoJson(g)}'))`);
  return db.all(`SELECT ST_AsText(g) AS g FROM (VALUES ${values.join(',')}) t(g)
    WHERE NOT ST_IsValid(g)`);
};

it('parts an outline where a cut leaves two corners in one point', async () => {
  const at = numbers(5);
  const cell = (n: number) => 1 + Math.floor(at() * n);
  const cuts = Array.from({ length: 300 }, () => {
    const others = Array.from({ length: 6 }, (): MultiPoly => {
      const [x, y] = [50000 + cell(18), 25000 + cell(18)];
      return [[rect(x, y, x + cell(6), y + cell(6))]];
    });
    return { others, rest: cutAway([[rect(50000, 25000, 50020, 25020)]], others, 1) };
  });
  expect(await invalid(cuts.map((c) => c.rest))).toEqual([]);
  const shared = cuts.map((c) => areaOf(intersect(c.rest, union(c.others))));
  expect(Math.max(...shared)).toBeLessThan(0.01);
});

it('gives valid outlines without slivers, the same in any order', async () => {
  const at = numbers(7);
  const placed = Array.from({ length: 500 }, (_, i) => {
    const ring = houseAt(at, 52000 + 160 * at(), 28000 + 160 * at());
    return (i % 2 ? city : overture)(`b${i}`, ring);
  });
  const built = (outline: MultiPoly) => (Math.round(areaOf(outline) * 10) % 3) / 2;
  const one = await settle(placed, { built });
  const other = await settle(placed.toReversed(), { built });
  expect(other.placed.toReversed()).toEqual(one.placed);
  expect(other.report).toEqual(one.report);
  expect(one.report.cut).toBeGreaterThan(300);

  const cut = one.placed.filter((p) => p.geom && p.cutM2 > 0);
  expect(await invalid(cut.map((p) => p.geom!))).toEqual([]);
  expect(Math.min(...cut.flatMap((p) => p.geom!.map((part) => area([part]))))).toBeGreaterThan(0.9);

  const drawn = one.placed.filter((p) => p.geom);
  for (const c of drawn.filter((p) => p.source === 'city'))
    for (const p of drawn)
      if (p.source === 'overture' && areaOf(intersect(p.geom!, c.geom!)) > 1.01)
        expect.fail(`${p.bid} still stands on ${c.bid}`);
});
