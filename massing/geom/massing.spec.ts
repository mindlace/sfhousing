import { describe, expect, it } from 'vitest';
import { podiumTower, rect } from '../test/fixtures';
import type { Ring } from './frame';
import {
  boxesToMassing,
  DETAIL,
  floorAreaM2,
  simplifyToDetail,
  solidsToMassing,
  type Massing
} from './massing';
import { area, ringArea } from './rings';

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
    expect(DETAIL).toEqual({ id: 'flat-3.1m-20m2', stepMergeM: 3.1, minRoofPartM2: 20 });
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
});
