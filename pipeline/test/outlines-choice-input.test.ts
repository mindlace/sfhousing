// What `chooseOutlines` is told of made squares: their main lots, who touches, whose ground is
// another group's, and which pieces count.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { area, intersect, toGeoJson, type MultiPoly } from '../geom';
import { openDuck, type Duck } from '../lib/duck';
import type { LidarMosaic } from '../lib/lidar/mosaic';
import { seenHash } from '../lib/outlines/answers';
import { choiceInput } from '../lib/outlines/choice-input';
import type { ChoiceInput } from '../lib/outlines/choose';
import { groupOutlines } from '../lib/outlines/groups';
import type { Placed } from '../lib/outlines/placing';
import type { Outlines } from '../lib/outlines/sources';
import { rect, synthWindow } from './lidar-synth';
import { withSurvey } from './outlines-survey';

type Shapes = Record<string, MultiPoly>;
const box = (x0: number, y0: number, x1: number, y1: number): MultiPoly => [[rect(x0, y0, x1, y1)]];

let db: Duck;
beforeAll(async () => {
  db = await openDuck();
  await db.run('CREATE TABLE parcels(id VARCHAR, geom GEOMETRY)');
});
afterAll(() => db.close());

/** Everything on the ground is built, 3 m over the bare earth. */
const built: LidarMosaic['window'] = (view) =>
  synthWindow({ ground: () => 5, boxes: [{ ring: rect(-99, -99, 99, 99), top: 8 }] }, view);

const outlinesOf = (shapes: Shapes): Outlines =>
  new Map(
    Object.entries(shapes).map(([id, shape]) => [
      id,
      { id, shape, areaM2: area(shape), at: [0, 0] as [number, number] }
    ])
  );

/** The input for outlines that already stand at the survey, on `lots`. */
async function inputOf(s: { overture: Shapes; city: Shapes; lots?: Shapes }): Promise<ChoiceInput> {
  await db.run('DELETE FROM parcels');
  for (const [id, shape] of Object.entries(s.lots ?? {}))
    await db.run(`INSERT INTO parcels VALUES ('${id}', ST_GeomFromGeoJSON('${toGeoJson(shape)}'))`);
  const [overture, city] = [outlinesOf(s.overture), outlinesOf(s.city)];
  const common = [...overture.values()].flatMap((o) =>
    [...city.values()]
      .map((c) => ({ overture: o.id, city: c.id, m2: area(intersect(o.shape, c.shape)) }))
      .filter(({ m2 }) => m2 > 0)
  );
  const placed: Placed = {
    overture: new Map(Object.entries(s.overture)),
    city: new Map(Object.entries(s.city)),
    moves: new Map(),
    offsets: new Map(),
    groups: groupOutlines([...overture.values()], [...city.values()], common),
    common,
    sure: 0
  };
  const published = (shapes: Shapes) => (id: string) => ({ id, shape: shapes[id] });
  const seen = { overture: published(s.overture), city: published(s.city) };
  return withSurvey(built, (survey) => choiceInput(db, survey, placed, city, [], seen));
}
const groupWith = (i: ChoiceInput, id: string) => i.groups.find((g) => g.overture.includes(id))!;

describe('the buildings of a group', () => {
  // o: c1 and c2 touch, c1 with a metre on c2's lot; the small one touches neither
  // n, next door: n1 and n2 touch each other, and c2, on the lot of c2
  const row = {
    overture: { o: box(2, 0, 20, 10), n: box(20, 0, 30, 10) },
    city: {
      c1: box(0, 0, 10, 8),
      c2: box(10, 0, 20, 10),
      small: box(4, 8.5, 6, 9.5),
      n1: box(20, 0, 25, 10),
      n2: box(25, 0, 30, 10)
    },
    lots: { west: box(0, 0, 9, 10), east: box(9, 0, 30, 10) }
  };

  it('are apart on two main lots, first the one with most of the Overture outline', async () => {
    const i = await inputOf(row);
    const o = groupWith(i, 'o');
    expect(o.city).toEqual(['c1', 'c2', 'small']);
    expect(i.buildings(o, false)).toEqual([['c2'], ['c1']]);
    expect(i.buildings(o, true)).toEqual([['c1', 'c2']]);
  });

  it('are one where the pieces touch on one lot, and never with the next group', async () => {
    const i = await inputOf(row);
    expect(i.buildings(groupWith(i, 'n'), false)).toEqual([['n1', 'n2']]);
    const apart = { ...row, city: { ...row.city, n2: box(25.5, 0, 30, 10) } };
    const j = await inputOf(apart);
    expect(j.buildings(groupWith(j, 'n'), false)).toEqual([['n1'], ['n2']]);
  });

  it('are asked about by the pieces of 10 m2 or more', async () => {
    const i = await inputOf(row);
    const as = (shapes: Shapes, ...ids: string[]) => ids.map((id) => ({ id, shape: shapes[id] }));
    expect(i.seen(groupWith(i, 'o'))).toBe(
      seenHash(as(row.overture, 'o'), as(row.city, 'c1', 'c2'))
    );
  });
});

describe('the ground of a group', () => {
  // the City's a stops at x = 10; the strip from there to 10.75, all built, only o has
  const own = { o: box(0, 0, 10.75, 10) };
  const a = box(0, 0, 10, 10);
  const wrongOf = async (overture: Shapes, city: Shapes) => {
    const i = await inputOf({ overture: { ...own, ...overture }, city: { a, ...city } });
    return { i, city: i.ground.get(groupWith(i, 'o').id)!.cityWrongM2 };
  };

  it("counts what the City's outline misses when no other group has it", async () => {
    expect((await wrongOf({}, {})).city).toBe(7.5);
  });

  it("leaves out what another group's City outline has, and its own Overture one too", async () => {
    const next = box(10, 0, 20, 10);
    const { i, city } = await wrongOf({ m: box(12, 0, 20, 10) }, { next });
    expect(city).toBe(0);
    // next has 2 m that m lacks: o has 0.75 of them, so only 1.25 are wrong
    expect(i.ground.get(groupWith(i, 'm').id)!.overtureWrongM2).toBe(12.5);
    expect((await wrongOf({}, { next })).city).toBe(0);
  });

  it('counts it where the other group has only a piece under 10 m2', async () => {
    const { i, city } = await wrongOf({ m: box(11, 0, 20, 10) }, { small: box(10, 0, 12, 4) });
    const m = groupWith(i, 'm');
    expect(m.city).toEqual(['small']);
    expect(i.ground.has(m.id)).toBe(false);
    expect(city).toBe(7.5);
  });
});
