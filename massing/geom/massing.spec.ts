import { describe, expect, it } from 'vitest';
import { rngFor } from '../lib/rng';
import type { RealBuilding } from '../population/types';
import sample from '../test/sample.json';
import { courtBuilding, podiumTower, rect, skewLot, wedgeLot } from '../test/fixtures';
import { checkSolids, columnsToSolids, cleanSolids, plainForm, staircaseRunsOf } from './clean';
import type { Pt, Ring } from './frame';
import {
  boxesToMassing,
  DETAIL,
  floorAreaM2,
  simplifyToDetail,
  solidsToMassing,
  type Massing,
  type Solid
} from './massing';
import { area, difference, inflate, intersect, polygons, region, ringArea, union } from './rings';

const areaOf = (m: Massing): number => m.columns.reduce((s, c) => s + area(c.rings), 0);
const tops = (m: Massing): number[] => m.columns.map((c) => c.topM).sort((a, b) => a - b);

const lot = rect(0, 0, 20, 30); // 600 m²
const fp = rect(0, 0, 20, 30);

describe('boxes to a height field', () => {
  it('turns a base and a step into two disjoint columns', () => {
    const tower = rect(5, 5, 15, 15); // 100 m²
    const m = boxesToMassing(
      [fp],
      [
        { ring: null, baseM: 0, topM: 9.3 },
        { ring: tower, baseM: 9.3, topM: 40 }
      ],
      [lot]
    );
    expect(m.columns).toHaveLength(2);
    expect(areaOf(m)).toBeCloseTo(ringArea(fp), 1); // 600: no double counting
    // (600 − 100) × 9.3 / 3.1 + 100 × 40 / 3.1 = 1,500 + 1,290.32 = 2,790.32
    expect(floorAreaM2(m)).toBeCloseTo(
      (ringArea(fp) - ringArea(tower)) * 3 + (ringArea(tower) * 40) / 3.1,
      0
    );
    expect(floorAreaM2(m)).toBeCloseTo(2790.32, 1);
    // the base keeps the tower's footprint as a hole
    const base = m.columns.find((c) => c.topM === 9.3)!;
    expect(base.rings).toHaveLength(2);
    expect(area(base.rings)).toBeCloseTo(500, 6);
  });

  it('gives the taller box the ground where boxes overlap in plan', () => {
    const m = boxesToMassing(
      [fp],
      [
        { ring: rect(0, 0, 10, 10), baseM: 0, topM: 6 },
        { ring: rect(5, 5, 15, 15), baseM: 0, topM: 9 }
      ],
      [lot]
    );
    // 100 at 9 m; the lower box loses its 5 × 5 overlap: 75 at 6 m
    expect(m.columns.map((c) => [c.topM, Math.round(area(c.rings))])).toEqual([
      [9, 100],
      [6, 75]
    ]);
    // (100 × 9 + 75 × 6) / 3.1 = 1,350 / 3.1 = 435.48
    expect(floorAreaM2(m)).toBeCloseTo(435.48, 1);
  });

  it('clips boxes to the lot', () => {
    const m = boxesToMassing(
      [rect(-5, -5, 10, 10)],
      [
        { ring: null, baseM: 0, topM: 9.3 },
        { ring: rect(15, 25, 25, 35), baseM: 0, topM: 6 },
        { ring: rect(30, 0, 40, 10), baseM: 0, topM: 12 }
      ],
      [lot]
    );
    // footprint ∩ lot = 10 × 10; box ∩ lot = 5 × 5; the third box is wholly outside
    expect(m.columns).toHaveLength(2);
    expect(areaOf(m)).toBeCloseTo(125, 6);
    for (const c of m.columns)
      for (const ring of c.rings)
        for (const [x, y] of ring) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(20);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(30);
        }
  });

  it('reads a box ring with repeated points as the same box', () => {
    const repeated: Ring = [
      [5, 5],
      [5, 5],
      [15, 5],
      [15, 15],
      [15, 15],
      [5, 15],
      [5, 5]
    ];
    const m = boxesToMassing([fp], [{ ring: repeated, baseM: 0, topM: 9.3 }], [lot]);
    expect(m.columns).toHaveLength(1);
    expect(area(m.columns[0].rings)).toBeCloseTo(100, 6);
    expect(m.columns[0].rings[0]).toHaveLength(4);
  });

  it('gives an empty building no columns and no floor', () => {
    const none = boxesToMassing([fp], [], [lot]);
    expect(none.columns).toEqual([]);
    expect(floorAreaM2(none)).toBe(0);
    expect(simplifyToDetail(none).columns).toEqual([]);
    const flat = boxesToMassing([fp], [{ ring: null, baseM: 0, topM: 0 }], [lot]);
    expect(flat.columns).toEqual([]);
  });

  it('gives the same columns for the same boxes', () => {
    const run = () => boxesToMassing([fp], podiumTower(), [lot]);
    expect(run()).toEqual(run());
  });
});

describe('solids to a height field', () => {
  it('stacks a tower on a podium as two columns', () => {
    const m = solidsToMassing([
      { ring: rect(0, 0, 20, 20), bottomM: 0, topM: 12.4, stories: 4 },
      { ring: rect(5, 5, 15, 15), bottomM: 12.4, topM: 60, stories: 15 }
    ]);
    expect(tops(m)).toEqual([12.4, 60]);
    expect(areaOf(m)).toBeCloseTo(400, 6);
    // 300 × 12.4 / 3.1 + 100 × 60 / 3.1 = 1,200 + 1,935.48
    expect(floorAreaM2(m)).toBeCloseTo(3135.48, 1);
  });
});

describe('the detail level', () => {
  it('names the level it applies', () => {
    expect(DETAIL).toEqual({ id: 'flat-3.1m-20m2-tidy', stepMergeM: 3.1, minRoofPartM2: 20 });
  });

  it('merges a step under one story and a roof part under 20 m2', () => {
    // a 1.7 m step: 200 m² at 11 m beside 400 m² at 9.3 m; the smaller takes the larger's top
    const step = boxesToMassing(
      [fp],
      [
        { ring: null, baseM: 0, topM: 9.3 },
        { ring: rect(0, 20, 20, 30), baseM: 9.3, topM: 11 }
      ],
      [lot]
    );
    expect(step.columns).toHaveLength(2);
    const merged = simplifyToDetail(step);
    expect(merged.columns).toHaveLength(1);
    expect(merged.columns[0].topM).toBe(9.3);
    expect(area(merged.columns[0].rings)).toBeCloseTo(600, 6);
    expect(floorAreaM2(merged)).toBeCloseTo(1800, 6); // 600 × 9.3 / 3.1

    // a 16 m² part 30.7 m above its base: too small, folded into the only neighbour
    const part = boxesToMassing(
      [fp],
      [
        { ring: null, baseM: 0, topM: 9.3 },
        { ring: rect(8, 8, 12, 12), baseM: 9.3, topM: 40 }
      ],
      [lot]
    );
    expect(part.columns).toHaveLength(2);
    const folded = simplifyToDetail(part);
    expect(folded.columns).toHaveLength(1);
    expect(folded.columns[0].topM).toBe(9.3);
    expect(folded.columns[0].rings).toHaveLength(1); // the hole closes
    expect(area(folded.columns[0].rings)).toBeCloseTo(600, 6);
  });

  it('keeps a tower of 100 m² and a step of a story or more', () => {
    const m = boxesToMassing([fp], podiumTower(), [lot]);
    // podium 600 − 400 at 12.4 m, the 20 × 20 tower at 60 m
    expect(simplifyToDetail(m).columns).toHaveLength(2);
    const storyStep = boxesToMassing(
      [fp],
      [
        { ring: null, baseM: 0, topM: 9.3 },
        { ring: rect(0, 20, 20, 30), baseM: 9.3, topM: 12.4 }
      ],
      [lot]
    );
    expect(simplifyToDetail(storyStep).columns).toHaveLength(2); // 3.1 m is not under a story
  });

  it('merges a step into the neighbour within a story, not the largest one', () => {
    // A 300 m² at 9.3 m; B 200 m² at 18 m; S 100 m² at 16 m touches both along 10 m edges
    const m = boxesToMassing(
      [fp],
      [
        { ring: rect(0, 0, 10, 30), baseM: 0, topM: 9.3 },
        { ring: rect(10, 0, 20, 20), baseM: 0, topM: 18 },
        { ring: rect(10, 20, 20, 30), baseM: 0, topM: 16 }
      ],
      [lot]
    );
    const out = simplifyToDetail(m);
    expect(out.columns.map((c) => [c.topM, Math.round(area(c.rings))])).toEqual([
      [18, 300],
      [9.3, 300]
    ]);
    // 300 × 9.3 / 3.1 + 300 × 18 / 3.1 = 900 + 1,741.94
    expect(floorAreaM2(out)).toBeCloseTo(2641.94, 1);
  });

  it('leaves a lone roof part with no neighbour alone', () => {
    const m = boxesToMassing([fp], [{ ring: rect(2, 2, 5, 5), baseM: 0, topM: 6 }], [lot]);
    expect(simplifyToDetail(m).columns).toHaveLength(1);
  });

  it('keeps a merged column out of the ground of a column beside it', () => {
    // Two columns meet along a 10 m LiDAR stair of 0.25 m steps, turned 30° off the frame; 16
    // crumbs of 0.5 x 0.2 m at the lower one's top merge into it one by one. Closing the whole
    // column at every merge, rounded to the millimetre, crept into the stair's teeth: 0.19 m²
    // of the other column taken and 0.15 m² of ground lost.
    const turn = (p: Pt): Pt => {
      const angle = Math.PI / 6;
      return [
        p[0] * Math.cos(angle) - p[1] * Math.sin(angle),
        p[0] * Math.sin(angle) + p[1] * Math.cos(angle)
      ];
    };
    const stair: Pt[] = [];
    for (let k = 0; k < 40; k++) stair.push([k * 0.25, k * 0.25], [(k + 1) * 0.25, k * 0.25]);
    stair.push([10, 10]);
    const crumbs = Array.from({ length: 16 }, (_, k) => ({
      rings: [rect(2 + k * 0.5, -0.2, 2.5 + k * 0.5, 0).map(turn)],
      topM: 12.4
    }));
    const m: Massing = {
      columns: [
        { rings: region([([...stair, [10, 0]] as Pt[]).map(turn)]), topM: 12.4 },
        { rings: region([([...stair, [0, 10]] as Pt[]).map(turn)]), topM: 24.8 },
        ...crumbs
      ]
    };
    const out = simplifyToDetail(m);
    expect(tops(out)).toEqual([12.4, 24.8]);
    expectDisjointKeepingGround(m, out);
    // the taller column is left as it was
    expect(area(out.columns.find((c) => c.topM === 24.8)!.rings)).toBeCloseTo(
      area(m.columns[1].rings),
      3
    );
  });

  it('keeps columns disjoint and loses no built ground, over the sample and random columns', () => {
    const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
    for (const b of buildings) {
      expect(sumOverUnion(b.massing), b.id).toBeLessThanOrEqual(0.05);
      expectDisjointKeepingGround(b.massing, simplifyToDetail(b.massing));
    }
    for (let seed = 0; seed < 25; seed++) {
      const m = randomColumns(seed);
      expectDisjointKeepingGround(m, simplifyToDetail(m));
    }
  });
});

/** The columns' areas summed less the area of their union: 0 when they are disjoint. */
const sumOverUnion = (m: Massing): number =>
  areaOf(m) - area(union(...m.columns.map((c) => c.rings)));

const groundOf = (m: Massing): number => area(union(...m.columns.map((c) => c.rings)));

function expectDisjointKeepingGround(before: Massing, after: Massing): void {
  expect(sumOverUnion(after)).toBeLessThanOrEqual(0.05);
  expect(groundOf(after)).toBeGreaterThanOrEqual(groundOf(before) - 0.05);
}

/**
 * Up to 8 boxes turned by one random angle, of random sizes and tops a few metres apart, and 30
 * crumbs along their edges near their tops: steps and roof parts to merge, off the frame's axes.
 */
function randomColumns(seed: number): Massing {
  const rng = rngFor('random-columns', seed);
  const angle = rng() * Math.PI;
  const turn = ([x, y]: Pt): Pt => [
    x * Math.cos(angle) - y * Math.sin(angle),
    x * Math.sin(angle) + y * Math.cos(angle)
  ];
  const solids = [];
  const boxes = 3 + Math.floor(rng() * 6);
  const placed: { x: number; y: number; w: number; d: number; top: number }[] = [];
  for (let k = 0; k < boxes; k++) {
    const box = {
      x: rng() * 30,
      y: rng() * 30,
      w: 3 + rng() * 20,
      d: 3 + rng() * 20,
      top: 6.2 + Math.floor(rng() * 8) * 1.8
    };
    placed.push(box);
    solids.push({ ring: rect(box.x, box.y, box.x + box.w, box.y + box.d).map(turn), top: box.top });
  }
  for (let k = 0; k < 30; k++) {
    const box = placed[Math.floor(rng() * placed.length)];
    const along = box.x + rng() * (box.w - 0.6);
    solids.push({
      ring: rect(along, box.y - 0.2, along + 0.6, box.y).map(turn),
      top: box.top + (rng() - 0.5) * 2
    });
  }
  return solidsToMassing(
    solids.map((s) => ({ ring: s.ring, bottomM: 0, topM: s.top, stories: 1 }))
  );
}

describe('the plain form', () => {
  /** splitHoles, cleanSolids, solidsToMassing and simplifyToDetail: what every strategy goes through. */
  const again = (m: Massing, lotRings: Ring[]): Massing =>
    simplifyToDetail(solidsToMassing(cleanSolids(columnsToSolids(m), lotRings)));
  const builtGround = (m: Massing): number =>
    area(union(...m.columns.filter((c) => c.topM >= 2.4).map((c) => c.rings)));

  function expectStable(m: Massing, lotRings: Ring[], name: string): void {
    const form = plainForm(m, lotRings);
    const back = again(form, lotRings);
    const ground = builtGround(form);
    const floor = floorAreaM2(form);
    expect(Math.abs(builtGround(back) - ground), name).toBeLessThanOrEqual(0.01 * ground);
    expect(Math.abs(floorAreaM2(back) - floor), name).toBeLessThanOrEqual(0.01 * floor);
  }

  it("is the detail level with the tidy every strategy's solids get", () => {
    expect(DETAIL.id).toBe('flat-3.1m-20m2-tidy');
    const m = boxesToMassing([fp], podiumTower(), [lot]);
    expect(plainForm(m, [lot])).toEqual(again(simplifyToDetail(m), [lot]));
  });

  it('comes back nearly the same through the simulated path, over the sample, odd lots and random columns', () => {
    const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
    for (const b of buildings) expectStable(b.massing, b.lot.rings, b.id);
    for (const odd of [skewLot(), wedgeLot()])
      for (const boxes of [courtBuilding(), podiumTower()])
        expectStable(boxesToMassing(odd.rings, boxes, odd.rings), odd.rings, odd.id);
    const wide = [rect(-80, -80, 80, 80)];
    for (let seed = 0; seed < 25; seed++) expectStable(randomColumns(seed), wide, `random ${seed}`);
  });

  /**
   * Random stacks on skewed lots: ground blocks with thin tongues, a tower on some, and two blocks
   * of one height with a solid across both.
   */
  function randomStack(seed: number): { lot: Ring[]; solids: Solid[] } {
    const rng = rngFor('random-stacks', seed);
    const turn = rng() * (Math.PI / 2);
    const skew = (rng() - 0.5) * 0.8;
    const width = 25 + rng() * 60;
    const depth = 25 + rng() * 60;
    const at = ([x, y]: Pt): Pt => {
      const sx = x + skew * y;
      return [Math.cos(turn) * sx - Math.sin(turn) * y, Math.sin(turn) * sx + Math.cos(turn) * y];
    };
    const box = (x0: number, y0: number, x1: number, y1: number): Ring =>
      rect(x0, y0, x1, y1).map(at);
    const solids: Solid[] = [];
    const add = (ring: Ring, bottomM: number, topM: number) =>
      solids.push({ ring, bottomM, topM, stories: Math.round((topM - bottomM) / 3.1) });
    for (let k = 2 + Math.floor(rng() * 4); k > 0; k--) {
      const x0 = rng() * width * 0.6;
      const y0 = rng() * depth * 0.6;
      const x1 = x0 + 4 + rng() * width * 0.5;
      const y1 = y0 + 4 + rng() * depth * 0.5;
      const top = 3.1 * (1 + Math.floor(rng() * 6));
      add(box(x0, y0, Math.min(x1, width), Math.min(y1, depth)), 0, top);
      if (rng() < 0.5) add(box(x1 - 0.1, y0 + 2, x1 + 3 + rng() * 4, y0 + 2.8), 0, top);
      if (rng() < 0.6) {
        const tx = x0 + 1 + rng() * 3;
        const ty = y0 + 1 + rng() * 3;
        const tower = box(tx, ty, tx + 3 + rng() * (x1 - x0), ty + 3 + rng() * (y1 - y0));
        add(tower, top, top + 3.1 * (1 + Math.floor(rng() * 10)));
      }
    }
    if (rng() < 0.7) {
      const top = 3.1 * (2 + Math.floor(rng() * 4));
      const y0 = rng() * depth * 0.5;
      const gap = rng() < 0.5 ? 0 : 2 + rng() * 6;
      const a0 = rng() * width * 0.3;
      const a1 = a0 + 5 + rng() * 8;
      const b0 = a1 + gap;
      const b1 = b0 + 5 + rng() * 8;
      add(box(a0, y0, a1, y0 + 10), 0, top);
      add(box(b0, y0, b1, y0 + 10), 0, top);
      add(box(a0 + 2, y0 + 2, b1 - 2, y0 + 8), top, top + 6.2);
    }
    return { lot: [box(0, 0, width, depth)], solids };
  }

  const holesOf = (rings: Ring[]): Ring[][] =>
    polygons(rings).flatMap((polygon) => polygon.slice(1).map((hole) => region([hole])));
  const filled = (rings: Ring[]): Ring[] =>
    union(...polygons(rings).map((polygon) => region([polygon[0]])));

  /** What the tidy did to one set of solids: the counts the properties hold. */
  function tidyOf(solids: Solid[], lotRings: Ring[]) {
    const out = cleanSolids(solids, lotRings);
    // the ground floor's footprint: raised solids may lose what nothing holds up
    // sealed by a centimetre: walls meeting at a point close a court, clipper's cracks open none
    const footprint = (ss: Solid[]) =>
      inflate(
        inflate(union(...ss.filter((s) => s.bottomM === 0).map((s) => region([s.ring]))), 0.01),
        -0.01
      );
    // what stands in the lot: ground past it is never kept
    const before = intersect(footprint(solids), region(lotRings));
    const after = footprint(out);
    // a hole of the result over ground that was built
    const newHoles = holesOf(after).filter((h) => area(intersect(h, before)) > 0.05).length;
    // a court of 4 m² or more no longer enclosed, or built on
    const courtsLost = holesOf(before).filter(
      (c) =>
        area(c) >= 4 &&
        (area(intersect(c, after)) > 0.05 || area(difference(c, filled(after))) > 0.05)
    ).length;
    const field = (ss: Solid[]) => solidsToMassing(ss).columns;
    let raised = 0;
    for (const a of field(out))
      for (const b of field(solids))
        if (a.topM - b.topM >= 3.1 - 0.05) raised += area(intersect(a.rings, b.rings));
    // a stair run with a corner off every edge the input had is one the input lacked
    const edges = solids.flatMap((x) => x.ring.map((p, i) => [p, x.ring[(i + 1) % x.ring.length]]));
    const onInput = ([x, y]: Pt): boolean =>
      edges.some(([[ax, ay], [bx, by]]) => {
        const dx = bx - ax;
        const dy = by - ay;
        const t = Math.max(
          0,
          Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))
        );
        return Math.hypot(x - ax - t * dx, y - ay - t * dy) <= 0.02;
      });
    const newStairs = out
      .flatMap((x) => staircaseRunsOf(x.ring))
      .filter((run) => !run.every(onInput)).length;
    return {
      problems: checkSolids(out, lotRings),
      newHoles,
      courtsLost,
      raised,
      ground: area(before),
      newStairs
    };
  }

  function expectTidy(
    cases: { solids: Solid[]; lot: Ring[]; name: string }[],
    countRaised = true
  ): void {
    let raised = 0;
    let ground = 0;
    for (const c of cases) {
      const t = tidyOf(c.solids, c.lot);
      expect(t.problems, c.name).toEqual({ outsideLot: 0, overlapping: 0, unsupported: 0 });
      expect(t.newHoles, `${c.name}: new holes`).toBe(0);
      expect(t.courtsLost, `${c.name}: courts lost`).toBe(0);
      expect(t.newStairs, `${c.name}: new staircase runs`).toBe(0);
      raised += t.raised;
      ground += t.ground;
    }
    if (countRaised) expect(raised, 'ground raised a story or more').toBeLessThan(0.001 * ground);
  }

  it('opens no hole, keeps every court, raises almost nothing and adds no staircase: the sample', () => {
    const buildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
    expectTidy(
      buildings.map((b) => ({ solids: columnsToSolids(b.massing), lot: b.lot.rings, name: b.id }))
    );
  });

  it('opens no hole, keeps every court, raises almost nothing and adds no staircase: odd lots', () => {
    const cases = [skewLot(), wedgeLot()].flatMap((odd) =>
      [courtBuilding(), podiumTower()].map((boxes) => ({
        solids: columnsToSolids(boxesToMassing(odd.rings, boxes, odd.rings)),
        lot: odd.rings,
        name: odd.id
      }))
    );
    expectTidy(cases);
    // random columns with thirty slivers each: a sliver touching only taller columns is raised,
    // so the share raised is not held here
    const wide = [rect(-80, -80, 80, 80)];
    const random = [];
    for (let seed = 0; seed < 25; seed++)
      random.push({
        solids: columnsToSolids(randomColumns(seed)),
        lot: wide,
        name: `random ${seed}`
      });
    expectTidy(random, false);
  });

  it('opens no hole, keeps every court, raises almost nothing and adds no staircase: stacks', () => {
    const cases = [];
    for (let seed = 0; seed < 100; seed++)
      cases.push({ ...randomStack(seed), name: `stack ${seed}` });
    expectTidy(cases);
  });
});
