import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { area, intersect, toGeoJson, union, type MultiPoly, type Ring } from '../geom';
import { openDuck, type Duck } from '../lib/duck';
import type { RasterWindow } from '../lib/lidar/mosaic';
import type { OutlineAnswer } from '../lib/outlines/answers';
import { applyRoofs, roofsLeft, type RoofLeft } from '../lib/outlines/leftover';
import type { PlacedOutline } from '../lib/outlines/overlaps';
import { rect, synthWindow, type SynthScene } from './lidar-synth';

let db: Duck;
beforeAll(async () => {
  db = await openDuck();
});
afterAll(() => db.close());

const areaOf = (geom: MultiPoly | null): number => area(geom ?? []);
const placedAt = (bid: string, geom: MultiPoly): PlacedOutline => ({
  bid,
  source: 'overture',
  why: 'overture-kept',
  cityIds: [],
  splitFrom: null,
  geom,
  cutM2: 0
});

type From = RoofLeft['from'];
interface Scene {
  chosen: Ring[];
  sources: { from: From; geom: MultiPoly }[];
  /** What the survey has; without it, everything is built. */
  scene?: Partial<SynthScene>;
  window?: null;
}
const windowOf =
  (s: Scene) =>
  async (outline: MultiPoly): Promise<RasterWindow | null> => {
    if (s.window === null) return null;
    const points = outline.flat(2);
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const box = {
      x0: Math.min(...xs),
      y0: Math.min(...ys),
      x1: Math.max(...xs),
      y1: Math.max(...ys)
    };
    const all = [{ ring: rect(-1000, -1000, 1000, 1000), top: 8 }];
    return synthWindow({ ground: () => 5, boxes: all, ...s.scene }, box);
  };
const left = (s: Scene): Promise<RoofLeft[]> =>
  roofsLeft(
    db,
    s.chosen.map((ring, i) => placedAt(`o${i + 1}`, [[ring]])),
    s.sources.map((source) => ({ ...source, under: 'o1' })),
    windowOf(s)
  );

const FROM_CITY: From = { city: '201006.0000001' };
const main = rect(0, 0, 10, 10);
/** The main part, and a wing 10 m deep beside it, 3 m further north. */
const wingTo = (x0: number, x1: number): MultiPoly =>
  union([[[main]], [[rect(x0, 3, x1, 13)]], [[rect(0, 0, x0, 10)]]]);
const sameWingFromBoth: Scene = {
  chosen: [main],
  sources: [
    { from: { overture: 'o2' }, geom: wingTo(10, 15) },
    { from: FROM_CITY, geom: wingTo(10, 15) }
  ]
};
const wingWith = (g: {
  heightM?: number;
  veg?: boolean;
  builtWidthM?: number;
  window?: null;
}): Scene => {
  const ground = { ring: rect(10, 3, 10 + (g.builtWidthM ?? 5), 13), top: g.heightM ?? 0 };
  return {
    chosen: [main],
    sources: [{ from: FROM_CITY, geom: wingTo(10, 15) }],
    scene: g.veg ? { boxes: [], veg: [ground] } : { boxes: [ground] },
    ...(g.window === null ? { window: null } : {})
  };
};
const yardWithRoof = (o: { yardM2: number; roof: [number, number] }): Scene => ({
  chosen: [main],
  sources: [{ from: { overture: 'o1' }, geom: [[rect(0, 0, 10, 10 + o.yardM2 / 10)]] }],
  scene: { boxes: [{ ring: rect(2, 20, 2 + o.roof[0], 20 + o.roof[1]), top: 3 }] }
});

describe('roofsLeft', () => {
  it('finds the wing the chosen outline lacks, from either side', async () => {
    // An L-shaped house, all built; the chosen outline has only its 10 x 10 m main part.
    for (const from of [FROM_CITY, { overture: 'o2' }])
      expect(
        await left({ chosen: [main], sources: [{ from, geom: wingTo(10, 15) }] })
      ).toMatchObject([{ from, under: 'o1', areaM2: 50, touches: ['o1'] }]);
  });

  it('counts ground that both sources claim once, as the City piece', async () => {
    expect((await left(sameWingFromBoth)).map((p) => p.from)).toEqual([FROM_CITY]);
  });

  it('gives Overture the ground that only it claims', async () => {
    const [cityWing, overtureEnd] = await left({
      ...sameWingFromBoth,
      sources: [
        { from: { overture: 'o2' }, geom: wingTo(10, 20) },
        { from: FROM_CITY, geom: wingTo(10, 15) }
      ]
    });
    expect([cityWing.areaM2, overtureEnd.areaM2]).toEqual([50, 50]);
    expect(overtureEnd).toMatchObject({ from: { overture: 'o2' }, touches: [] });
  });

  it('counts ground of two outlines of one source once', async () => {
    const pieces = await left({
      chosen: [main],
      sources: [
        { from: { overture: 'o3' }, geom: wingTo(10, 15) },
        { from: { overture: 'o2' }, geom: wingTo(10, 15) }
      ]
    });
    expect(pieces.map((p) => p.from)).toEqual([{ overture: 'o2' }]);
  });

  it.each([
    ['a yard', { heightM: 0 }],
    ['a tree', { heightM: 9, veg: true }],
    ['a wall 1.5 m wide', { heightM: 9, builtWidthM: 1.5 }],
    ['no survey', { window: null }]
  ] as const)('leaves out %s', async (_, ground) => {
    expect(await left(wingWith(ground))).toEqual([]);
  });

  it('keeps a roof of 20 m2 in a yard of 400', async () => {
    const pieces = await left(yardWithRoof({ yardM2: 400, roof: [5, 4.5] }));
    expect(pieces).toHaveLength(1);
    expect(pieces[0].areaM2).toBeCloseTo(400, 1);
    expect(pieces[0].roofM2).toBeGreaterThan(20);
    expect(pieces[0].roofM2).toBeLessThanOrEqual(22.5);
    expect(await left(yardWithRoof({ yardM2: 400, roof: [5, 3.9] }))).toEqual([]);
  });

  it('does not add up patches that a gap parts', async () => {
    const two = yardWithRoof({ yardM2: 400, roof: [3, 4] });
    two.scene!.boxes!.push({ ring: rect(6, 20, 9, 24), top: 3 });
    expect(await left(two)).toEqual([]);
  });

  it('leaves out narrow strips and small pieces, and asks for no window there', async () => {
    let windows = 0;
    const source = (geom: MultiPoly) =>
      roofsLeft(db, [placedAt('o1', [[main]])], [{ from: FROM_CITY, under: 'o1', geom }], () => {
        windows++;
        return Promise.resolve(null);
      });
    await source([[rect(0, 0, 10, 40)]]);
    expect(windows).toBe(1);
    await source(wingTo(10, 11.9));
    await source([[rect(0, 0, 10, 11.9)]]);
    expect(windows).toBe(1);
  });

  it('is not misled by two final outlines on the same ground', async () => {
    // 100 m2 under both, so the outlines hold 200 in sum but leave 50 of the 150
    const pieces = await left({
      chosen: [main, main],
      sources: [{ from: FROM_CITY, geom: wingTo(10, 15) }]
    });
    expect(pieces).toMatchObject([{ areaM2: 50, touches: ['o1', 'o2'] }]);
  });

  it('names a point inside the piece', async () => {
    const [piece] = await left(sameWingFromBoth);
    expect(piece.piece).toMatch(/^-?\d+\.\d{7},-?\d+\.\d{7},50\.0$/);
    const answer = { ...asked, city: ['201006.0000001'], piece: piece.piece };
    expect(applyRoofs([house], [piece], [answer], seen).unanswered).toEqual([]);
  });
});

const seen = (): string => 'now';
const house = placedAt('o1', [[main]]);
const wing: RoofLeft = {
  from: FROM_CITY,
  under: 'o1',
  geom: [[rect(10, 3, 15, 13)]],
  piece: '',
  areaM2: 50,
  roofM2: 48,
  touches: ['o1']
};
/** Longitude and latitude of (12, 8), a point in the wing, from the database's own PROJ. */
let inWing = '';
beforeAll(async () => {
  const [{ x, y }] = await db.all<{ x: number; y: number }>(`
    SELECT ST_X(p) AS x, ST_Y(p) AS y FROM (SELECT ST_Transform(ST_Point(12, 8),
      'EPSG:7131', 'EPSG:4326', always_xy := true) AS p)`);
  inWing = `${x.toFixed(7)},${y.toFixed(7)}`;
});
const asked: OutlineAnswer = {
  overture: [],
  city: ['201006.0000001'],
  choice: 'leave',
  better: '',
  sure: 'high',
  reason: 'a deck',
  date: '2026-12-29',
  reader: 'somebody',
  seen: 'now',
  piece: '',
  to: ''
};
const answerOf = (a: Partial<OutlineAnswer>, m2 = 50): OutlineAnswer => ({
  ...asked,
  piece: `${inWing},${m2}`,
  ...a
});
const withAnswer = (
  a: Partial<OutlineAnswer>,
  change: { seen?: string; areaM2?: number; to?: string } = {}
) => {
  const { areaM2, ...cells } = change;
  return applyRoofs([house], [wing], [answerOf({ ...a, ...cells }, areaM2)], seen);
};

describe('applyRoofs', () => {
  it('adds nothing without an answer', () => {
    const { placed, unanswered } = applyRoofs([house], [wing], [], seen);
    expect([areaOf(placed[0].geom), unanswered.length]).toEqual([100, 1]);
  });

  it('joins, stands alone or is left out, as answered', () => {
    expect(areaOf(withAnswer({ choice: 'part', to: 'o1' }).placed[0].geom)).toBeCloseTo(150, 1);
    expect(withAnswer({ choice: 'own' }).placed[1]).toMatchObject({
      bid: expect.stringMatching(/^piece-[0-9a-f]{8}$/),
      source: 'piece',
      splitFrom: 'o1'
    });
    expect(withAnswer({ choice: 'leave' })).toMatchObject({ placed: [house], unanswered: [] });
  });

  it.each([
    ['another outline', { seen: 'other' }],
    ['another size', { areaM2: 56 }],
    ['a building that is not drawn', { to: 'gone' }]
  ])('does not use an answer about %s', (_, change) => {
    expect(withAnswer({ choice: 'part', to: 'o1' }, change)).toMatchObject({
      placed: [house],
      unanswered: [{}],
      staleAnswers: [expect.any(String)]
    });
  });

  it('does not use one whose point lies outside, or of an outline that lost nothing', () => {
    const outside = answerOf({ piece: '-122.4,37.7,50' });
    const other = answerOf({ city: ['201006.0000002'] });
    const { unanswered, staleAnswers } = applyRoofs([house], [wing], [outside, other], seen);
    expect([unanswered.length, staleAnswers.length]).toEqual([1, 2]);
  });

  it('reads no answer about whole outlines', () => {
    const whole = { ...asked, overture: ['o1'], choice: 'city' as const };
    expect(applyRoofs([house], [wing], [whole], seen).staleAnswers).toEqual([]);
  });

  it('lists what somebody should draw', () => {
    expect(withAnswer({ choice: 'leave', reason: 'draw: a garage' }).toDraw).toEqual([
      `|201006.0000001|${inWing},50`
    ]);
    expect(withAnswer({ choice: 'leave' }).toDraw).toEqual([]);
  });

  it('uses the newest of two answers about one piece, whatever their order', () => {
    const old = answerOf({ choice: 'part', to: 'o1' });
    const last = answerOf({ choice: 'own', date: '2027-01-02' }, 51);
    for (const answers of [
      [old, last],
      [last, old]
    ]) {
      const { placed, staleAnswers } = applyRoofs([house], [wing], answers, seen);
      expect(placed.map((p) => areaOf(p.geom))).toEqual([100, 50]);
      expect(staleAnswers).toEqual([`|201006.0000001|${inWing},50`]);
    }
  });

  it('joins a piece to one that stands alone', () => {
    const own = answerOf({ choice: 'own' });
    const { bid } = applyRoofs([house], [wing], [own], seen).placed[1];
    const end: RoofLeft = {
      ...wing,
      from: { overture: 'o2' },
      geom: [[rect(10, 3, 15, 13).map(([x, y]) => [x + 5, y])]] as MultiPoly
    };
    // the point of the wing, 5 m further east
    const [lon, lat] = inWing.split(',').map(Number);
    const piece = `${lon + 5 / 88_000},${lat},50`;
    const part = answerOf({ overture: ['o2'], city: [], choice: 'part', to: bid, piece });
    const { placed, staleAnswers } = applyRoofs([house], [wing, end], [part, own], seen);
    expect(staleAnswers).toEqual([]);
    expect(placed.map((p) => Math.round(areaOf(p.geom)))).toEqual([100, 100]);
  });

  it('makes one sound outline of a slanted wing, with no slit at the wall', async () => {
    const turn = (ring: Ring): Ring =>
      ring.map(([x, y]) => [
        52000 + x * Math.cos(0.7) - y * Math.sin(0.7),
        28000 + x * Math.sin(0.7) + y * Math.cos(0.7)
      ]);
    const [a, b] = [turn(main), turn(rect(0, 0, 20, 30))];
    const next = placedAt('n', [[turn(rect(20, 0, 30, 30))]]);
    const placed = [placedAt('o1', [[a]]), next];
    const [piece] = await roofsLeft(
      db,
      placed,
      [{ from: FROM_CITY, under: 'o1', geom: [[b]] }],
      windowOf({ chosen: [], sources: [], scene: { boxes: [{ ring: b, top: 9 }] } })
    );
    expect(piece.touches).toEqual(['n', 'o1']);
    const answer = { ...asked, choice: 'part' as const, to: 'o1', piece: piece.piece };
    const [joined] = applyRoofs(placed, [piece], [answer], seen).placed;
    expect(joined.geom!.map((part) => part.length)).toEqual([1]);
    // 1 mm along its 100 m of wall
    expect(Math.abs(areaOf(joined.geom) - 600)).toBeLessThan(0.1);
    expect(areaOf(intersect(joined.geom!, next.geom!))).toBeLessThan(0.05);
    const [{ ok }] = await db.all<{ ok: boolean }>(
      `SELECT ST_IsValid(ST_GeomFromGeoJSON('${toGeoJson(joined.geom!)}')) AS ok`
    );
    expect(ok).toBe(true);
  });
});

it('gives the same pieces in any order', async () => {
  const chosen = Array.from({ length: 40 }, (_, i) => rect(i * 12, 0, i * 12 + 10, 10));
  const sources = chosen.flatMap((_, i) => [
    { from: { overture: `s${i}` }, geom: [[rect(i * 12 - 3, 0, i * 12 + 14, 17)]] as MultiPoly },
    { from: { city: `c${i}` }, geom: [[rect(i * 12, 5, i * 12 + 10, 15)]] as MultiPoly }
  ]);
  const one = await left({ chosen, sources });
  expect(await left({ chosen, sources: sources.toReversed() })).toEqual(one);
  expect(one.filter((p) => 'city' in p.from)).toHaveLength(40);
  const mostSharedM2 = (shapes: MultiPoly[]) =>
    Math.max(...shapes.flatMap((a, i) => shapes.slice(i + 1).map((b) => areaOf(intersect(a, b)))));
  expect(mostSharedM2(one.map((p) => p.geom))).toBeLessThan(0.01);

  // each joined to a building or on its own: still no ground is held twice
  const answers = one.map(({ from, piece, touches }): OutlineAnswer => {
    const part = 'city' in from && touches.length > 0;
    const [overture, city] = 'city' in from ? [[], [from.city]] : [[from.overture], []];
    return {
      ...asked,
      overture,
      city,
      piece,
      ...(part ? { choice: 'part', to: touches[0] } : { choice: 'own' })
    };
  });
  const placed = chosen.map((ring, i) => placedAt(`o${i + 1}`, [[ring]]));
  const all = applyRoofs(placed, one, answers, seen);
  expect(all).toMatchObject({ unanswered: [], staleAnswers: [] });
  expect(mostSharedM2(all.placed.map((p) => p.geom!))).toBeLessThan(0.05);
});
