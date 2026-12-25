import { beforeAll, describe, expect, it } from 'vitest';
import { FRONT_KIND } from '../../src/lib/data/front-faces';
import { pieceSolid, solidEdgeUse, solidTriangles } from '../../src/lib/solids/piece';
import { area, difference, inflate, region, type Pt, type Ring } from '../../src/lib/solids/rings';
import { emptyFrontCounts, frontRows, Outlines, type CityFronts } from '../lib/front-kit/city';
import { cleanBody, cleanPieces, cleanRuns, withFalseFront } from '../lib/front-kit/clean-body';
import {
  bodyOf,
  CLEAN_BODY_WORSE_M,
  contestOf,
  KEPT_REASONS,
  type HouseRoof
} from '../lib/front-kit/contest';
import { houseFront, type House } from '../lib/front-kit/house';
import { lowBefore } from '../lib/front-kit/low-before';
import { recordAtStair } from '../lib/front-kit/measured-stair';
import { readRoofSurvey } from '../lib/front-kit/roof-survey';
import { openDuck } from '../lib/duck';
import { createFrontBuilder, wholeOf, type FrontBuilder } from '../lib/front-kit/join';
import { planOf, sideFrame } from '../lib/front-kit/pavement';
import { bodyAt } from '../lib/front-kit/body';
import type { KitSolid } from '../lib/front-kit/solid';
import type { FrontRecord } from '../lib/fronts/record';
import type { StreetSide } from '../lib/fronts/sides';
import { frontFromBlobs } from '../lib/front-kit/blob';
import { solidFromBlobs } from '../lib/solids/blob';
import { measuredCells } from '../lib/roofs/roof-error';
import { mosaic } from './fit-faces';
import { GROUND_M, house, inCity, onGrid, pieceOn, record, rect, sideOf } from './front-house';
import { openEdges, volumeOf } from './front-solids';

const [WIDE_M, DEEP_M] = [7.6, 15];
const side = sideOf(WIDE_M);
type Heights = (u: number, v: number) => number;

/** The clean body of a plan in the side's (u, v), under a roof given there. */
const bodyFor = (plan: Pt[], roofM: (u: number, v: number) => number | null): KitSolid => {
  const body = cleanBody({ footprint: [inCity(side, plan)], side, roofM });
  if (!body) throw new Error('no clean body');
  return body;
};
const box = rect(0, -DEEP_M, WIDE_M, 0);
/** The heights of the flat tops of a solid, highest first, to a centimetre. */
const topsOf = (s: KitSolid): number[] => {
  const tops = new Set<number>();
  for (let t = 0; t < s.indices.length; t += 3) {
    const zs = [0, 1, 2].map((k) => s.positions[3 * s.indices[t + k] + 2]);
    if (zs.every((z) => z === zs[0] && z > 0)) tops.add(Math.round(100 * zs[0]) / 100);
  }
  return [...tops].sort((a, b) => b - a);
};
const planOfBody = (s: KitSolid): Ring[] => planOf([s]);

describe('cleanBody', () => {
  it('gives a flat roof one run and a stepped one two', () => {
    const flat = bodyFor(box, () => 9);
    expect(topsOf(flat)).toEqual([9]);
    expect(openEdges(flat)).toBe(0);
    expect(volumeOf(flat)).toBeCloseTo(9 * WIDE_M * DEEP_M, 0);

    const stepped = bodyFor(box, (_, v) => (v > -8 ? 9 : 6));
    expect(topsOf(stepped)).toEqual([9, 6]);
    expect(openEdges(stepped)).toBe(0);
    expect(volumeOf(stepped)).toBeCloseTo((9 * 8 + 6 * 7) * WIDE_M, -1);
  });

  it('takes the middle height of a ragged run, and one run where a step is worth nothing', () => {
    const ragged: Heights = (u, v) => 9 + ((Math.floor(4 * u) + Math.floor(4 * v)) % 3) * 0.1;
    expect(topsOf(bodyFor(box, ragged))).toHaveLength(1);
    expect(topsOf(bodyFor(box, ragged))[0]).toBeCloseTo(9, 0);
    // a chimney and a parapet are not runs
    const withBits: Heights = (u, v) => (v > -0.5 ? 10 : u < 1 && v > -6 && v < -5 ? 12 : 9);
    expect(topsOf(bodyFor(box, withBits))).toEqual([9]);
  });

  it('never gives more than three runs', () => {
    const stairs: Heights = (_, v) => 12 + 2 * Math.ceil(v / 3);
    const body = bodyFor(box, stairs);
    expect(topsOf(body)).toHaveLength(3);
    expect(openEdges(body)).toBe(0);
  });

  it('smooths outline jogs under 0.35 m and keeps an L', () => {
    const jogged: Pt[] = [
      [0, -15],
      [7.6, -15],
      [7.6, -9],
      [7.4, -9],
      [7.4, -6],
      [7.1, -6],
      [7.1, 0],
      [0, 0]
    ];
    const straight = planOfBody(bodyFor(jogged, () => 9));
    expect(straight).toHaveLength(1);
    expect(straight[0]).toHaveLength(4);
    // the wall goes to the inner line, never out over the lot beside it
    expect(area(difference(straight, [jogged]))).toBeLessThan(0.01);
    expect(area(straight)).toBeCloseTo(7.1 * 15, 0);

    const ell: Pt[] = [
      [0, -15],
      [4, -15],
      [4, -8],
      [7.6, -8],
      [7.6, 0],
      [0, 0]
    ];
    const kept = planOfBody(bodyFor(ell, () => 9));
    expect(kept[0]).toHaveLength(6);
    expect(area(kept)).toBeCloseTo(7.6 * 8 + 4 * 7, 1);
  });

  it('leaves a narrow notch rather than shave the walls beside it', () => {
    const notched: Pt[] = [
      [0, -15],
      [7.6, -15],
      [7.6, -8.6],
      [7.3, -8.6],
      [7.3, -8],
      [7.6, -8],
      [7.6, 0],
      [0, 0]
    ];
    expect(area(planOfBody(bodyFor(notched, () => 9)))).toBeCloseTo(7.6 * 15 - 0.3 * 0.6, 1);
  });

  it('keeps a light well', () => {
    const body = cleanBody({
      footprint: [inCity(side, box), inCity(side, rect(3, -9, 5, -6))],
      side,
      roofM: () => 9
    })!;
    expect(area(planOfBody(body))).toBeCloseTo(WIDE_M * DEEP_M - 6, 0);
    expect(openEdges(body)).toBe(0);
  });

  it('is none where the LiDAR has no roof', () => {
    expect(cleanBody({ footprint: [inCity(side, box)], side, roofM: () => null })).toBeNull();
  });
});

describe('bodyOf', () => {
  it('takes the clean body up to 0.3 m worse, not past it', () => {
    expect(CLEAN_BODY_WORSE_M).toBe(0.3);
    expect(bodyOf({ todayMeanM: 0.4, cleanMeanM: 0.7 })).toBe('clean');
    expect(bodyOf({ todayMeanM: 0.4, cleanMeanM: 0.71 })).toBe('today');
    expect(bodyOf({ todayMeanM: 0.4, cleanMeanM: 0.1 })).toBe('clean');
  });

  it("keeps today's body with no measured cells", () => {
    expect(bodyOf({ todayMeanM: NaN, cleanMeanM: NaN })).toBe('today');
    expect(bodyOf({ todayMeanM: 0.4, cleanMeanM: NaN })).toBe('today');
  });
});

/** A house's roof as the LiDAR has it: its plan's cells, `roofM` high at (u, v) of its side. */
function roofOver(at: StreetSide, plan: Pt[], roofM: Heights): HouseRoof {
  const { fromCity } = sideFrame(at);
  const ring = inCity(at, plan);
  const scene = {
    ground: () => GROUND_M,
    boxes: [{ ring, top: (x: number, y: number) => roofM(...fromCity([x, y])) }]
  };
  const still = { dx: 0, dy: 0 };
  return {
    footprint: [ring],
    cells: measuredCells([[ring]], still, mosaic(scene))!,
    low: lowBefore([[ring]], at, still, mosaic(scene))
  };
}

describe('recordAtStair', () => {
  const guessed = record({ source: 'guessed', type: 'GB', doorSide: 'right' });

  it.each([
    [0.4, 'left'],
    [2.3, 'left'],
    [2.5, 'centre'],
    [5.1, 'centre'],
    [5.3, 'right'],
    [7.2, 'right']
  ] as const)('puts the door nearest to a stair at %d m', (middleU, doorSide) => {
    expect(recordAtStair(guessed, { lengthM: WIDE_M, middleU })).toEqual({
      ...guessed,
      doorSide,
      doorLevel: 'upper',
      stair: 'straight'
    });
  });
});

describe('lowBefore', () => {
  /** The house with a part 2 m wide before its front line, from `u0`, so far out and so high. */
  const withPart = (o: { u0?: number; outM?: number; wideM?: number; roofM: Heights }): Ring[] => {
    const { u0 = 1, outM = 2.6, wideM = 2, roofM } = o;
    const plan: Pt[] = [
      [0, -15],
      [WIDE_M, -15],
      [WIDE_M, 0],
      [u0 + wideM, 0],
      [u0 + wideM, outM],
      [u0, outM],
      [u0, 0],
      [0, 0]
    ];
    const { fromCity } = sideFrame(side);
    return region(
      (roofOver(side, plan, roofM).low?.ground ?? []).map((ring) => ring.map(fromCity))
    );
  };
  const over =
    (partM: Heights): Heights =>
    (u, v) =>
      v > 0 ? partM(u, v) : 9;

  it('is the ground of a stair, down to the line and a little past its sides', () => {
    const stair = withPart({ roofM: over((_, v) => 2.6 - v) });
    const [us, vs] = [0, 1].map((k) => stair.flat().map((p) => p[k]));
    expect(Math.min(...us)).toBeCloseTo(0.7, 1);
    expect(Math.max(...us)).toBeCloseTo(3.3, 1);
    expect(Math.min(...vs)).toBeCloseTo(0, 1);
    expect(Math.max(...vs)).toBeCloseTo(2.9, 1);
  });

  it('is a flight though most of it is over 2 m, since it slopes', () => {
    expect(withPart({ roofM: over((_, v) => 3.4 - v) })).not.toEqual([]);
  });

  it('is a stair with a roof over a third of it', () => {
    expect(withPart({ roofM: over((_, v) => (v > 1.7 ? 6 : 1.2)) })).not.toEqual([]);
  });

  it.each<[string, Parameters<typeof withPart>[0]]>([
    ['a part of the house as tall as it', { roofM: () => 9 }],
    ['an enclosed entry of one floor', { roofM: over(() => 3.4) }],
    ['a stair with a room over most of it', { roofM: over((_, v) => (v > 1 ? 6 : 1.2)) }],
    ['a porch room of one low floor', { roofM: over(() => 2.6) }],
    ['a step out of half a metre', { outM: 0.5, roofM: over(() => 1) }],
    ['one under 1.5 square metres', { outM: 1.3, roofM: over(() => 1) }],
    ['a part over half as high as a low house', { roofM: (_, v) => (v > 0 ? 1.7 : 3) }]
  ])('is nothing of %s', (_, part) => {
    expect(withPart(part)).toEqual([]);
  });
});

describe('contestOf', () => {
  const heldTo = (h: House, roofM: Heights, plan = box) =>
    contestOf({ ...h, side: h.sides[0], roof: roofOver(h.sides[0], plan, roofM) });

  it('measures both bodies over the same cells', () => {
    // today's shape is a metre high over the back half
    const { todayMeanM, cleanMeanM, pieces } = heldTo(house(), (_, v) => (v > -7.5 ? 9 : 8));
    expect(todayMeanM).toBeCloseTo(0.5, 1);
    expect(cleanMeanM).toBeLessThan(0.1);
    expect(pieces).toHaveLength(1);
  });

  it("keeps today's shape where the roof is a pitched one", () => {
    const pitch: Heights = (u) => 9 + 3 * (1 - Math.abs(u - WIDE_M / 2) / (WIDE_M / 2));
    const h = house();
    const gable = heldTo(h, pitch);
    expect(gable.cleanMeanM).toBeGreaterThan(0.6);
    // held here to a flat box, which is no nearer
    expect(gable.todayMeanM).toBeGreaterThan(gable.cleanMeanM);
    // and to the pitch itself, which is
    expect(bodyOf({ todayMeanM: 0.1, cleanMeanM: gable.cleanMeanM })).toBe('today');
  });

  it('keeps the clean body inside the footprint and off the neighbours', () => {
    // two lots, the second house's wall 0.2 m short of its lot line for half its depth
    const plan: Pt[] = [
      [0, -15],
      [7.4, -15],
      [7.4, -7],
      [7.6, -7],
      [7.6, 0],
      [0, 0]
    ];
    const h = house([3.8, 3.8]);
    const { pieces } = heldTo(h, (_, v) => (v > -8 ? 9 : 6), plan);
    expect(pieces!.map((p) => p.parcelId)).toEqual(['A', 'B']);
    const frame = sideFrame(h.sides[0]);
    // to the z15 grid's step, 12 cm across
    const isWithin = (own: Ring[], ground: Ring[]) =>
      expect(area(difference(own, inflate(region(ground), 0.12)))).toBeLessThan(0.01);
    const drawn = pieces!.map((p) => bodyAt(frame, [p.mesh]).plan());
    for (const [k, own] of drawn.entries()) {
      expect(solidEdgeUse(pieces![k].mesh).open).toBe(0);
      isWithin(own, [plan]);
      isWithin(own, [k ? rect(3.8, -20, 7.6, 2) : rect(0, -20, 3.8, 2)]);
      expect(area(own)).toBeGreaterThan(50);
    }
  });

  it("keeps today's body where the clean street edge is over 2 m lower", () => {
    // a low strip along the street, which today's shape has at 9 m
    const streetAt = (stripM: number) => heldTo(house(), (_, v) => (v > -3 ? stripM : 9));
    expect(streetAt(7)).toMatchObject({ kept: null, pieces: [{}] });
    expect(streetAt(6.9)).toMatchObject({ kept: 'low_front', pieces: null });
    expect(streetAt(6.9).cleanMeanM).toBeLessThan(streetAt(6.9).todayMeanM);
  });

  it("keeps today's body where the LiDAR has little of the house", () => {
    const seen = (h: House, plan: Pt[], cells: number) => {
      const roof = roofOver(h.sides[0], plan, () => 9);
      const { k, heightM } = roof.cells;
      expect(k.length).toBeGreaterThan(cells);
      const some = { ...roof.cells, k: k.slice(0, cells), heightM: heightM.slice(0, cells) };
      return contestOf({ ...h, side: h.sides[0], roof: { ...roof, cells: some } }).kept;
    };
    // a quarter of its 114 m² is 456 cells
    expect(seen(house(), box, 450)).toBe('few_cells');
    expect(seen(house(), box, 460)).toBeNull();
    // a quarter of 9.6 m² is 38
    const small = house([3.2]);
    small.pieces[0] = pieceOn(small.sides[0], 'A', rect(0, -3, 3.2, 0), 9);
    expect(seen(small, rect(0, -3, 3.2, 0), 39)).toBe('few_cells');
    expect(seen(small, rect(0, -3, 3.2, 0), 40)).toBeNull();
  });

  it("says why it keeps today's body", () => {
    const pitch: Heights = (u) => 9 + 6 * (1 - Math.abs(u - WIDE_M / 2) / (WIDE_M / 2));
    const low = house([7.6], { heightM: 12 });
    expect(heldTo(low, pitch)).toMatchObject({ kept: null });
    const near = house([7.6], { heightM: 9 });
    const steps = Array.from({ length: 19 }, (_, k) => {
      const u = 0.4 * k;
      return {
        rings: [onGrid(near.sides[0], rect(u, -15, u + 0.4, 0))],
        heightM: pitch(u + 0.2, 0)
      };
    });
    near.pieces[0].mesh = pieceSolid(
      steps.map(({ rings, heightM }) => ({
        rings: rings.map((ring) => ring.map(([x, y]): Pt => [Math.round(x), Math.round(y)])),
        baseM: 0,
        heightM
      }))
    );
    expect(heldTo(near, pitch)).toMatchObject({ kept: 'worse', pieces: null });
    // the second lot holds nothing of the house
    expect(heldTo(house([7.6, 7.6]), () => 9)).toMatchObject({ kept: 'off_lots', pieces: null });
  });
});

describe('cleanPieces', () => {
  const runsOn = (h: House, plan: Pt[]) => {
    const i = { footprint: [inCity(h.sides[0], plan)], side: h.sides[0], roofM: () => 9 };
    return { i, runs: cleanRuns(i)! };
  };

  it('gives what is on no lot to the piece there', () => {
    const h = house();
    const over = pieceOn(h.sides[0], null, rect(WIDE_M, -15, WIDE_M + 1, 0), 9);
    const { i, runs } = runsOn(h, rect(0, -15, WIDE_M + 1, 0));
    const [own, rest] = cleanPieces(runs, i, [...h.pieces, over], h.lots)!;
    const planM2 = (p: typeof own) => area(bodyAt(sideFrame(h.sides[0]), [p.mesh]).plan());
    expect(planM2(own)).toBeCloseTo(planM2(h.pieces[0]), 0);
    expect(planM2(rest)).toBeCloseTo(planM2(over), 0);
  });

  it('draws every lot, one that the straight walls leave nothing on as its footprint was', () => {
    // the second lot holds a strip 0.25 m wide, which is a jog of the outline
    const plan: Pt[] = [
      [0, -15],
      [7.6, -15],
      [7.6, -9],
      [7.85, -9],
      [7.85, -2],
      [7.6, -2],
      [7.6, 0],
      [0, 0]
    ];
    const h = house([7.6, 7.6]);
    const { i, runs } = runsOn(h, plan);
    const pieces = cleanPieces(runs, i, h.pieces, h.lots)!;
    expect(pieces.map((p) => p.parcelId)).toEqual(['A', 'B']);
    for (const { mesh } of pieces) expect(mesh.indices.length).toBeGreaterThan(0);
  });

  it('is none when a lot would be lost', () => {
    const h = house([7.6, 7.6]);
    const { i, runs } = runsOn(h, box);
    expect(cleanPieces(runs, i, h.pieces, h.lots)).toBeNull();
  });
});

describe('readRoofSurvey', () => {
  it('reads each roof at its own shift, whatever the order it is asked in', async () => {
    const plan = (x: number): Ring => rect(x, 100, x + 8, 112);
    const outlines = new Map([
      ['a', [[plan(100)]]],
      ['b', [[plan(700)]]],
      ['c', [[plan(130)]]],
      ['d', [[plan(150)]]]
    ]);
    // the survey has a and b 2 m to the east, and nothing of d's ground is known
    const tiles = mosaic({
      ground: () => GROUND_M,
      boxes: [
        { ring: plan(102), top: 9 },
        { ring: plan(702), top: 6 }
      ]
    });
    const db = await openDuck();
    try {
      await db.run(`CREATE TABLE bx_roofs AS SELECT * FROM (VALUES
        ('a', 2.0, 0.0, 20.0), ('b', 2.0, 0.0, 20.0), ('c', NULL, NULL, 20.0),
        ('d', 0.0, 0.0, NULL)) t(bid, shift_dx, shift_dy, ground_m)`);
      const bids = [...outlines.keys()];
      const survey = await readRoofSurvey(db, tiles, bids, {
        outlinesOf: (bid) => outlines.get(bid) ?? [],
        mainSideOf: () => undefined
      });
      const heightsAt = (bid: string) => [...new Set(survey.of(bid)?.cells.heightM)];
      expect(heightsAt('b')).toEqual([6]);
      expect(heightsAt('a')).toEqual([9]);
      expect(survey.of('a')!.footprint).toEqual([plan(100)]);
      // no roof measured, no ground, and one that is not of the run
      for (const bid of ['c', 'd', 'e']) expect(survey.of(bid)).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

describe('withFalseFront', () => {
  const input = { footprint: [inCity(side, box)], side, roofM: () => 6 };
  const runs = cleanRuns(input)!;
  /** With today's edge at `todayM`, the clean one at 6 m and the LiDAR's at the wall. */
  const walled = (todayM: number | null, wallM: number | null = todayM, cutM = 1) =>
    withFalseFront(runs, { side, roofM: () => wallM, todayM, cleanM: 6, cutM });

  it('puts a parapet of 0.3 to 2 m over the clean street edge, and nothing else', () => {
    for (const edgeM of [null, 5, 6.2, 8.1]) expect(walled(edgeM)).toEqual(runs);
    const [, wall] = walled(7.2);
    expect(wall.topM).toBe(7.2);
    // up to a grid step from the ends of the front
    expect(area(wall.rings)).toBeCloseTo(0.5 * (WIDE_M - 0.24), 1);
  });

  it('stays within what the front takes off', () => {
    const [, wall] = walled(7.2, 7.2, 0.55);
    const { fromCity } = sideFrame(side);
    expect(fromCity(inCity(side, [[0, 0]])[0])[0]).toBeCloseTo(0, 6);
    for (const [u, v] of wall.rings.flat()) {
      expect(v).toBeGreaterThan(-0.55 + 0.1);
      expect(u).toBeGreaterThan(0.1);
      expect(u).toBeLessThan(WIDE_M - 0.1);
    }
  });

  it('is only where the LiDAR has the wall within half a metre of it', () => {
    expect(walled(7.2, 6.7)).toHaveLength(2);
    expect(walled(7.2, 7.7)).toHaveLength(2);
    for (const wallM of [6.6, 7.8, null]) expect(walled(7.2, wallM)).toEqual(runs);
    // a narrow parapet with the roof close behind it: the highest tenth has it
    const narrow = (_: number, v: number) => (v > -0.4 ? 7.2 : 6);
    expect(
      withFalseFront(runs, { side, roofM: narrow, todayM: 7.2, cleanM: 6, cutM: 1 })
    ).toHaveLength(2);
  });
});

describe('frontRows with the LiDAR', () => {
  let build: FrontBuilder;
  beforeAll(async () => {
    build = await createFrontBuilder();
  });
  const cityOf = (h: House, roof: HouseRoof | null, builder = build): CityFronts => ({
    records: new Map([['b', h.record]]),
    sides: new Map([['b', h.sides]]),
    neighbours: new Outlines(),
    lots: new Outlines(),
    build: builder,
    roofs: { of: () => roof ?? undefined }
  });
  const lotsOf = (h: House) => new Map([...h.lots].map(([lot, rings]) => [lot, [rings]]));
  const run = (h: House, city: CityFronts) => {
    const counts = emptyFrontCounts();
    return { rows: frontRows(city, h.pieces, lotsOf(h), counts), counts };
  };
  const drawn = (row: Record<string, unknown>) => {
    const blob = (name: string) => Buffer.from(row[name] as string, 'base64');
    return {
      body: solidFromBlobs(blob('body_vertices'), blob('body_indices')),
      front: frontFromBlobs(blob('front_vertices'), blob('front_indices'), blob('front_faces'))
    };
  };
  const bodies = (counts: Record<string, number>) =>
    ['clean', 'today', 'no_lidar'].map((k) => counts[`solids.fronts.body.${k}`]);
  /** The reasons today's body stands, those that count something. */
  const reasons = (counts: Record<string, number>) =>
    Object.fromEntries(
      [...KEPT_REASONS, 'given_up'].flatMap((k) => {
        const n = counts[`solids.fronts.body.today_${k}`];
        return n === 0 ? [] : [[k, n]];
      })
    );

  it('asks for the roofs in the order of the ids, whatever the order of the pieces', () => {
    // the survey is read a block of ids at a time: pieces in the order of their lots would have a
    // batch that straddles two blocks read them again for nearly every house
    const h = house([7.6]);
    const asked: string[] = [];
    const city = cityOf(h, null);
    const bids = ['c', 'a', 'd', 'b'];
    const roofs = {
      of(bid: string) {
        asked.push(bid);
        return undefined;
      }
    };
    const records = new Map(bids.map((bid) => [bid, { ...h.record, bid }]));
    const sides = new Map(bids.map((bid) => [bid, h.sides]));
    const pieces = bids.map((bid) => ({ ...h.pieces[0], bid }));
    frontRows({ ...city, records, sides, roofs }, pieces, lotsOf(h), emptyFrontCounts());
    expect(asked).toEqual(['a', 'b', 'c', 'd']);
  });

  it('stands the front on the clean body', () => {
    const h = house();
    const was = structuredClone(h.pieces);
    const { rows, counts } = run(
      h,
      cityOf(
        h,
        roofOver(h.sides[0], box, (_, v) => (v > -8 ? 9 : 6))
      )
    );
    expect(bodies(counts)).toEqual([1, 0, 0]);
    expect(rows[0]).toMatchObject({ body: 'clean', fallback: null });
    const blob = (name: string) => Buffer.from(rows[0][name] as string, 'base64');
    const body = solidFromBlobs(blob('body_vertices'), blob('body_indices'));
    const front = frontFromBlobs(
      blob('front_vertices'),
      blob('front_indices'),
      blob('front_faces')
    );
    expect(solidEdgeUse(wholeOf({ body, front })).open).toBe(0);
    // the back of it is as low as the LiDAR has it, and today's shape is left alone
    const at = bodyAt(sideFrame(h.sides[0]), [body]);
    expect(at.roofM).toBeCloseTo(9, 1);
    expect([...body.zDm]).toContain(60);
    expect(h.pieces).toEqual(was);
  });

  it("tries today's body when the front does not close on the clean one", () => {
    const h = house();
    const roof = roofOver(h.sides[0], box, () => 9);
    const open: FrontBuilder = (i) =>
      i.today ? { fallback: 'open', why: 'as told', side: i.fronts[0].side } : build(i);
    const { rows, counts } = run(h, cityOf(h, roof, open));
    expect(rows[0]).toMatchObject({ body: 'today', fallback: null, why: 'clean body: as told' });
    expect(bodies(counts)).toEqual([0, 1, 0]);
    expect(reasons(counts)).toEqual({ given_up: 1 });
    const throws: FrontBuilder = (i) => {
      if (i.today) throw new Error('as told');
      return build(i);
    };
    expect(run(h, cityOf(h, roof, throws)).rows[0]).toMatchObject({
      body: 'today',
      fallback: null,
      why: 'clean body: Error: as told'
    });
  });

  it("counts why today's body stands, each house once", () => {
    const lost = house([7.6, 7.6]);
    const h = house();
    const cases: [House, HouseRoof, Record<string, number>][] = [
      [lost, roofOver(lost.sides[0], box, () => 9), { off_lots: 1 }],
      [h, roofOver(h.sides[0], box, (_, v) => (v > -3 ? 6 : 9)), { low_front: 1 }]
    ];
    for (const [own, roof, why] of cases) {
      const { rows, counts } = run(own, cityOf(own, roof));
      expect(rows[0]).toMatchObject({ body: 'today', fallback: null, why: null });
      expect(bodies(counts)).toEqual([0, 1, 0]);
      expect(reasons(counts)).toEqual(why);
    }
  });

  /** A house of boxes on the plan (u, v), all on lot A, whose front is 7.6 m long. */
  const boxes = (type: FrontRecord['type'], ...parts: [plan: Pt[], heightM: number][]): House => {
    const h = house();
    const steps = (ring: Pt[]) =>
      onGrid(h.sides[0], ring).map(([x, y]): Pt => [Math.round(x), Math.round(y)]);
    h.pieces[0].mesh = pieceSolid(
      parts.map(([plan, heightM]) => ({ rings: [steps(plan)], baseM: 0, heightM }))
    );
    return { ...h, record: record({ type }) };
  };

  describe('a stair that is mapped as a part of the building', () => {
    const plan: Pt[] = [
      [0, -15],
      [WIDE_M, -15],
      [WIDE_M, 0],
      [3, 0],
      [3, 2.6],
      [1, 2.6],
      [1, 0],
      [0, 0]
    ];
    const upper = { doorLevel: 'upper', stair: 'straight' } as const;
    const stairs = (partM: Heights, over: Partial<FrontRecord> = upper) => {
      const h = boxes('GB', [plan, 9]);
      h.record = record({ type: 'GB', ...over });
      const roofM: Heights = (u, v) => (v > 0 ? partM(u, v) : 9);
      return { h, roof: roofOver(h.sides[0], plan, roofM) };
    };
    /** The body's highest corner over 0.4 m before the front line; 0 with none there. */
    const beforeLine = (h: House, row: Record<string, unknown>): number => {
      const { body } = drawn(row);
      const { fromGrid } = sideFrame(h.sides[0]);
      const highs = [...body.zDm].filter((_, i) => fromGrid(body.x[i], body.y[i])[1] > 0.4);
      return Math.max(0, ...highs);
    };

    it("gives its place to the kit's stair, on either body", () => {
      const { h, roof } = stairs((_, v) => 2.6 - v);
      expect(roof.low!.middleU).toBeCloseTo(2, 1);
      expect(Math.max(...roof.low!.ground.flat(2))).toBeGreaterThan(0);
      const few = { ...roof, cells: { ...roof.cells, k: roof.cells.k.slice(0, 9) } };
      for (const [on, body] of [
        [roof, 'clean'],
        [few, 'today']
      ] as const) {
        const { rows, counts } = run(h, cityOf(h, on));
        expect(rows[0]).toMatchObject({ body, fallback: null });
        expect(beforeLine(h, rows[0])).toBe(0);
        expect(counts['solids.fronts.stair_cleared']).toBe(1);
        const made = drawn(rows[0]);
        expect(made.front.faces.some((f) => f.kind === FRONT_KIND.steps)).toBe(true);
        expect(solidEdgeUse(wholeOf(made)).open).toBe(0);
      }
    });

    /** The middle of the drawn stair along the front; null with none. */
    const stairAt = (h: House, row: Record<string, unknown>): number | null => {
      const { front } = drawn(row);
      const { fromGrid } = sideFrame(h.sides[0]);
      const us = [...front.faceOf].flatMap((f, i) =>
        front.faces[f].kind === FRONT_KIND.steps ? [fromGrid(front.x[i], front.y[i])[0]] : []
      );
      return us.length ? (Math.min(...us) + Math.max(...us)) / 2 : null;
    };
    const noStair = { doorLevel: 'ground', stair: 'none' } as const;

    it.each<[string, Partial<FrontRecord>, number | null, number, number]>([
      ['with the stair on the other side', { ...upper, doorSide: 'right' }, 1, 1, 0],
      ['with no stair', { ...noStair, doorSide: 'left' }, 1, 0, 1],
      [
        'with a tunnel at the other side',
        { ...noStair, doorSide: 'right', entry: 'tunnel' },
        1,
        1,
        1
      ],
      ['that has it there', { ...upper, doorSide: 'left' }, 1, 0, 0],
      ['of a type with no stair', { ...noStair, type: 'AP', doorSide: 'right' }, null, 1, 0]
    ])('sets a guessed record %s', (_, over, atU, moved, given) => {
      const { h, roof } = stairs((_u, v) => 2.6 - v, { source: 'guessed', ...over });
      const { rows, counts } = run(h, cityOf(h, roof));
      expect(rows[0]).toMatchObject({ type: h.record.type, fallback: null });
      if (atU === null) expect(stairAt(h, rows[0])).toBeNull();
      else expect(stairAt(h, rows[0])).toBeCloseTo(atU, 0);
      expect(counts['solids.fronts.stair_moved_door']).toBe(moved);
      expect(counts['solids.fronts.stair_given']).toBe(given);
      expect(counts['solids.fronts.stair_not_drawn']).toBe(atU === null ? 1 : 0);
      // an AP is not missing one: its type has none
      expect(counts['solids.fronts.stair_missed']).toBe(0);
    });

    it('counts a house that is cleared for a stair and drawn with none', () => {
      const { h, roof } = stairs((_u, v) => 2.6 - v, { source: 'guessed', ...upper });
      // as beside a neighbour: no front with a stair can be built, so the door is set at the pavement
      const noRoom: FrontBuilder = (i) =>
        i.fronts[0].front.add.some((s) => s.faces.some((f) => f.kind === FRONT_KIND.steps))
          ? { fallback: 'neighbour', why: 'its stair' }
          : build(i);
      const { rows, counts } = run(h, cityOf(h, roof, noRoom));
      expect(stairAt(h, rows[0])).toBeNull();
      expect(counts).toMatchObject({
        'solids.fronts.stair_cleared': 1,
        'solids.fronts.stair_not_drawn': 1,
        'solids.fronts.stair_missed': 1
      });
    });

    it('leaves a read record as it was read', () => {
      const right = stairs((_, v) => 2.6 - v, { ...upper, doorSide: 'right' });
      const rows = run(right.h, cityOf(right.h, right.roof)).rows;
      expect(stairAt(right.h, rows[0])).toBeCloseTo(WIDE_M - 1, 0);
      const none = stairs((_, v) => 2.6 - v, noStair);
      const { rows: bare, counts } = run(none.h, cityOf(none.h, none.roof));
      expect(stairAt(none.h, bare[0])).toBeNull();
      expect(counts['solids.fronts.stair_cleared']).toBe(1);
      expect(counts['solids.fronts.stair_not_drawn']).toBe(1);
      expect(counts['solids.fronts.stair_missed']).toBe(0);
      expect(counts['solids.fronts.stair_moved_door']).toBe(0);
      expect(counts['solids.fronts.stair_given']).toBe(0);
    });

    it('stays where it is as tall as the house', () => {
      const { h, roof } = stairs(() => 9);
      const { rows, counts } = run(h, cityOf(h, roof));
      expect(beforeLine(h, rows[0])).toBe(90);
      expect(counts['solids.fronts.stair_cleared']).toBe(0);
    });

    describe('with a corner side on it', () => {
      const wide: Pt[] = [
        [0, -15],
        [WIDE_M, -15],
        [WIDE_M, 0],
        [3.4, 0],
        [3.4, 2.6],
        [0, 2.6]
      ];
      /** The house with a stair 3.4 m wide at its left end, and a side from `a` to `b` in (u, v). */
      const withCorner = (a: Pt, b: Pt) => {
        const h = boxes('GB', [wide, 9]);
        const [main] = h.sides;
        const [from, to] = inCity(main, [a, b]);
        const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const pavementM = Array.from({ length: Math.ceil(lengthM) + 1 }, () => GROUND_M);
        const at = { a: from, b: to, lengthM, pavementM };
        h.sides = [main, { ...main, ...at, ordinal: 1, role: 'corner' }];
        h.record = record({ type: 'FC', roof: 'plain', bay: 'none', bays: 0, ...upper });
        const lots = [onGrid(main, rect(-3, -20, WIDE_M, 5))];
        const roof = roofOver(main, wide, (_, v) => (v > 0 ? 2.6 - v : 9));
        // with no cells of its roof the house stands on today's shape, as tall over the stair
        const cells = { ...roof.cells, k: new Uint32Array(), heightM: new Float64Array() };
        return run({ ...h, lots: new Map([['A', lots]]) }, cityOf(h, { ...roof, cells }));
      };
      /** How far out the front stands over 3.5 m high, along the main side's (u, v). */
      const tallTo = (row: Record<string, unknown>): number => {
        const { front } = drawn(row);
        const { fromGrid } = sideFrame(sideOf(WIDE_M));
        const vs = [...front.zDm].flatMap((z, i) =>
          z > 35 ? [fromGrid(front.x[i], front.y[i])[1]] : []
        );
        return Math.max(...vs);
      };

      it("leaves out one on the stair's street face", () => {
        const { rows, counts } = withCorner([0, 2.6], [3.4, 2.6]);
        expect(rows[0].fallback).toBeNull();
        expect(counts['solids.fronts.stair_cleared']).toBe(1);
        expect(counts['solids.fronts.retry.corner_left_out']).toBe(1);
        expect(tallTo(rows[0])).toBeLessThan(0.5);
      });

      it('ends one along the house and the stair where the house does', () => {
        const { rows, counts } = withCorner([0, -10], [0, 2.6]);
        expect(rows[0].fallback).toBeNull();
        expect(counts['solids.fronts.stair_cleared']).toBe(1);
        expect(counts['solids.fronts.retry.corner_left_out']).toBe(0);
        expect(tallTo(rows[0])).toBeLessThan(0.5);
      });
    });

    it('stays where no front can be built without it', () => {
      const { h, roof } = stairs(() => 1.2);
      const only: FrontBuilder = (i) =>
        i.low?.length ? { fallback: 'cut', why: 'nothing is left' } : build(i);
      const { rows, counts } = run(h, cityOf(h, roof, only));
      expect(rows[0]).toMatchObject({ body: 'clean', fallback: null });
      expect(beforeLine(h, rows[0])).toBe(90);
      expect(counts['solids.fronts.stair_cleared']).toBe(0);
    });
  });

  it('keeps a false front as high as it stands today', () => {
    // a parapet 1.2 m over the roof, half a metre deep, as the boxes draw one
    const h = boxes('FCB', [box, 6], [rect(0, -0.5, WIDE_M, 0), 7.2]);
    const roof = roofOver(h.sides[0], box, (_, v) => (v > -0.5 ? 7.2 : 6));
    const { rows, counts } = run(h, cityOf(h, roof));
    expect(bodies(counts)).toEqual([1, 0, 0]);
    expect(counts['solids.fronts.body.false_front']).toBe(1);
    const { body, front } = drawn(rows[0]);
    expect(Math.max(...front.zDm)).toBeGreaterThanOrEqual(71);
    // the front stands in the wall's place, and the roof behind is the LiDAR's
    expect(Math.max(...body.zDm)).toBe(60);
    const plain = run(
      h,
      cityOf(
        h,
        roofOver(h.sides[0], box, () => 6)
      )
    );
    expect(plain.counts['solids.fronts.body.false_front']).toBe(0);
  });

  it.each([
    ['FCB', 0],
    ['CO', 0],
    ['CO', 0.35],
    ['CR', 0.6]
  ] as const)(
    'leaves nothing of the false front of a %s set back %d m, a wing beside its front',
    (type, backM) => {
      // the house goes on 4 m past the end of its front, no higher there
      const plan = rect(0, -15, 11.6, -backM);
      const wall = rect(0, -backM - 0.5, WIDE_M, -backM);
      const h = boxes(type, [plan, 6], [wall, 7.7]);
      const lots = [onGrid(h.sides[0], rect(0, -20, 11.6, 2))];
      const wide = { ...h, lots: new Map([['A', lots]]) };
      const roof = roofOver(h.sides[0], plan, (u, v) => (u < WIDE_M && v > -backM - 0.5 ? 7.7 : 6));
      const { rows, counts } = run(wide, cityOf(wide, roof));
      expect(rows[0]).toMatchObject({ body: 'clean', fallback: null });
      expect(Math.max(...drawn(rows[0]).body.zDm)).toBe(60);
      if (!backM) expect(counts['solids.fronts.body.false_front']).toBe(1);
    }
  );

  it('leaves nothing of the false front where the front is shortened at a neighbour', () => {
    // the right wall runs in under the front at a sharp corner, with the neighbour right behind it
    const [corner, inner]: Pt[] = [
      [7.6, 0],
      [5, -2.9]
    ];
    const plan: Pt[] = [[0, -15], [5, -15], inner, corner, [0, 0]];
    const wall: Pt[] = [[0, -0.5], [7.15, -0.5], corner, [0, 0]];
    const h = boxes('FCB', [plan, 6], [wall, 7.2]);
    const roof = roofOver(h.sides[0], plan, (_, v) => (v > -0.5 ? 7.2 : 6));
    const neighbours = new Outlines();
    neighbours.add('n', [inCity(h.sides[0], [inner, [5, -12], [14, -12], [14, 0], corner])]);
    const { rows, counts } = run(h, { ...cityOf(h, roof), neighbours });
    expect(rows[0]).toMatchObject({ body: 'clean', fallback: null });
    expect(counts['solids.fronts.retry.shortened']).toBe(1);
    expect(Math.max(...drawn(rows[0]).body.zDm)).toBe(60);
    expect(counts['solids.fronts.body.false_front']).toBe(0);
    // with no neighbour the false front stays
    expect(run(h, cityOf(h, roof)).counts['solids.fronts.body.false_front']).toBe(1);
  });

  it.each([2.9, 4.5])(
    'fills a notch %d m deep beside a false front no higher than the roof behind it',
    (deepM) => {
      const plan: Pt[] = [
        [0, -15],
        [WIDE_M, -15],
        [WIDE_M, -deepM],
        [6.8, -deepM],
        [6.8, 0],
        [0, 0]
      ];
      const h = boxes('FCB', [plan, 6], [rect(0, -0.5, 6.8, 0), 7.2]);
      const roof = roofOver(h.sides[0], plan, (_, v) => (v > -0.5 ? 7.2 : 6));
      const { rows, counts } = run(h, cityOf(h, roof));
      expect(rows[0]).toMatchObject({ body: 'clean', fallback: null });
      expect(counts['solids.fronts.body.false_front']).toBe(1);
      expect(Math.max(...drawn(rows[0]).body.zDm)).toBe(60);
      // on today's body the block goes up to today's edge, as the houses there were fitted
      expect(Math.max(...drawn(run(h, cityOf(h, null)).rows[0]).body.zDm)).toBe(71);
    }
  );

  it("keeps today's body where the LiDAR has nothing of the house", () => {
    const h = house();
    const { rows, counts } = run(h, cityOf(h, null));
    expect(rows[0].body).toBe('today');
    expect(bodies(counts)).toEqual([0, 0, 1]);
  });

  describe("the triangles added to today's shape", () => {
    /** Two rows of small blocks on the back of the roof: some 500 triangles more. */
    const ragged = () => {
      const bits = Array.from({ length: 40 }, (_, k): [Pt[], number] => {
        const [u, v] = [0.6 + 0.8 * (k % 8), -6 - 1.6 * Math.floor(k / 8)];
        return [rect(u, v - 0.4, u + 0.4, v), 9.5];
      });
      return boxes('FCB', [box, 9], ...bits);
    };

    it('are counted from it and not from the clean body', () => {
      const h = ragged();
      const { rows, counts } = run(
        h,
        cityOf(
          h,
          roofOver(h.sides[0], box, () => 9)
        )
      );
      expect(bodies(counts)).toEqual([1, 0, 0]);
      const drawnTriangles = solidTriangles(wholeOf(drawn(rows[0])));
      const todays = solidTriangles(h.pieces[0].mesh);
      expect(todays).toBeGreaterThan(drawnTriangles + 100);
      expect(rows[0].added_triangles).toBe(drawnTriangles - todays);
    });

    it('are held to the limit from it too', () => {
      const [plain, rich] = [house(), ragged()];
      const more = solidTriangles(rich.pieces[0].mesh) - solidTriangles(plain.pieces[0].mesh);
      expect(more).toBeGreaterThan(250);
      const on = { ...rich, record: plain.record };
      expect(houseFront(build, on)).not.toHaveProperty('fallback');
      expect(houseFront(build, { ...on, today: plain.pieces })).toMatchObject({
        fallback: 'triangles'
      });
    });
  });
});
