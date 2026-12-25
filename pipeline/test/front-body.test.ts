import { beforeAll, describe, expect, it } from 'vitest';
import { pieceSolid, solidEdgeUse } from '../../src/lib/solids/piece';
import { area, difference, inflate, region, type Pt, type Ring } from '../../src/lib/solids/rings';
import { emptyFrontCounts, frontRows, Outlines, type CityFronts } from '../lib/front-kit/city';
import { cleanBody, cleanPieces, cleanRuns, withFalseFront } from '../lib/front-kit/clean-body';
import { bodyOf, CLEAN_BODY_WORSE_M, contestOf, type HouseRoof } from '../lib/front-kit/contest';
import type { House } from '../lib/front-kit/house';
import { readRoofSurvey } from '../lib/front-kit/roof-survey';
import { openDuck } from '../lib/duck';
import { createFrontBuilder, wholeOf, type FrontBuilder } from '../lib/front-kit/join';
import { planOf, sideFrame } from '../lib/front-kit/pavement';
import { bodyAt } from '../lib/front-kit/body';
import type { KitSolid } from '../lib/front-kit/solid';
import type { StreetSide } from '../lib/fronts/sides';
import { frontFromBlobs } from '../lib/front-kit/blob';
import { solidFromBlobs } from '../lib/solids/blob';
import { measuredCells } from '../lib/roofs/roof-error';
import { mosaic } from './fit-faces';
import { GROUND_M, house, inCity, pieceOn, rect, sideOf } from './front-house';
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
  return {
    footprint: [ring],
    cells: measuredCells([[ring]], { dx: 0, dy: 0 }, mosaic(scene))!
  };
}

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
      const survey = await readRoofSurvey(db, tiles, bids, (bid) => outlines.get(bid) ?? []);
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
  const runs = cleanRuns({ footprint: [inCity(side, box)], side, roofM: () => 6 })!;
  it('puts a parapet of 0.3 to 2 m over the first run, and nothing else', () => {
    for (const edgeM of [null, 5, 6.2, 8.1]) expect(withFalseFront(runs, edgeM)).toEqual(runs);
    const [, wall] = withFalseFront(runs, 7.2);
    expect(wall.topM).toBe(7.2);
    expect(area(wall.rings)).toBeCloseTo(0.5 * WIDE_M, 1);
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
    ['clean', 'today', 'no_lidar', 'clean_given_up'].map((k) => counts[`solids.fronts.body.${k}`]);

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
    expect(bodies(counts)).toEqual([1, 0, 0, 0]);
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
    expect(rows[0]).toMatchObject({ body: 'today', fallback: null });
    expect(bodies(counts)).toEqual([0, 1, 0, 1]);
    const throws: FrontBuilder = (i) => {
      if (i.today) throw new Error('as told');
      return build(i);
    };
    expect(run(h, cityOf(h, roof, throws)).rows[0]).toMatchObject({
      body: 'today',
      fallback: null
    });
  });

  it('keeps a false front as high as it stands today', () => {
    // a parapet 1.2 m over the roof, half a metre deep, as the boxes draw one
    const h = house([7.6], { heightM: 6 });
    const wall = pieceOn(h.sides[0], 'A', rect(0, -0.5, WIDE_M, 0), 7.2);
    const boxesOf = (p: typeof wall) => bodyAt(sideFrame(h.sides[0]), [p.mesh]).plan();
    const inSteps = (rings: Ring[]) =>
      rings.map((ring) =>
        ring.map(([u, v]) => sideFrame(h.sides[0]).toGrid(u, v).map(Math.round) as Pt)
      );
    h.pieces[0].mesh = pieceSolid([
      { rings: inSteps(boxesOf(h.pieces[0])), baseM: 0, heightM: 6 },
      { rings: inSteps(boxesOf(wall)), baseM: 0, heightM: 7.2 }
    ]);
    const roof = roofOver(h.sides[0], box, (_, v) => (v > -0.5 ? 7.2 : 6));
    const { rows, counts } = run(h, cityOf(h, roof));
    expect(bodies(counts)).toEqual([1, 0, 0, 0]);
    const { body, front } = drawn(rows[0]);
    expect(Math.max(...front.zDm)).toBeGreaterThanOrEqual(71);
    // the front stands in the wall's place, and the roof behind is the LiDAR's
    expect(Math.max(...body.zDm)).toBe(60);
  });

  it("keeps today's body where the LiDAR has nothing of the house", () => {
    const h = house();
    const { rows, counts } = run(h, cityOf(h, null));
    expect(rows[0].body).toBe('today');
    expect(bodies(counts)).toEqual([0, 0, 1, 0]);
  });

  it("counts the triangles added from today's shape", () => {
    const h = house();
    const { rows } = run(
      h,
      cityOf(
        h,
        roofOver(h.sides[0], box, () => 9)
      )
    );
    const plain = run(h, { ...cityOf(h, null) });
    expect(rows[0].added_triangles).toBe(plain.rows[0].added_triangles);
  });
});
