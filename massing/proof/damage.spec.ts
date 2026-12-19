import { describe, expect, it } from 'vitest';
import { faceProfiles, isFlair, isSmallRoofPart, roofParts, footprintOf } from '../geom/faces';
import { boxesToMassing, floorAreaM2, type Massing } from '../geom/massing';
import { area, boundsOf, union } from '../geom/rings';
import { foldsFor } from '../judge/run';
import { rngFor } from '../lib/rng';
import {
  bayBuilding,
  boxBuilding,
  roofPartBuilding,
  threeWingsBuilding,
  threeWingsMassing,
  buildingOn,
  rect,
  cornerLot,
  courtBuilding,
  lotOf,
  podiumTower,
  slab,
  syntheticPopulation
} from '../test/fixtures';
import { asSimulated, damage, damagedScore, DAMAGES, damagesFor } from './damage';

const pop = syntheticPopulation();
const lib = foldsFor(pop)[0].library;
const rng = rngFor('damage-spec');
const corner = lotOf(cornerLot(), 21);
const on = (m: Massing) => buildingOn(corner, m);
const boxes = (b: ReturnType<typeof slab>) => boxesToMassing([cornerLot().outer], b, corner.rings);
const ground = (m: Massing) => union(...m.columns.map((c) => c.rings));

describe('damage', () => {
  it('changes nothing for a court fill on a building with no court', () => {
    const noCourt = on(boxes(slab()));
    expect(damage('fill-courts', noCourt, lib, rng)).toBeNull();
  });

  it('fills a closed court to the lowest roof around it', () => {
    // four bars of 15.5 m round a 26 x 36 m court; one bar lowered to 12.4 m
    const bars = courtBuilding();
    bars[3] = { ...bars[3], topM: 12.4 };
    const filled = damage('fill-courts', on(boxes(bars)), lib, rng)!;
    const court = filled.columns.filter((c) => {
      const b = boundsOf(c.rings);
      return b.minX >= 11.9 && b.maxX <= 38.1 && b.minY >= 11.9 && b.maxY <= 48.1;
    });
    expect(court).toHaveLength(1);
    expect(court[0].topM).toBe(12.4);
    expect(area(court[0].rings)).toBeCloseTo(26 * 36, 1);
    expect(area(ground(filled))).toBeCloseTo(3000, 1);
  });

  it('changes nothing for a court fill when the yard reaches the lot edge', () => {
    // an L: the open ground runs out to the lot's side
    const bars = courtBuilding().slice(0, 3);
    expect(damage('fill-courts', on(boxes(bars)), lib, rng)).toBeNull();
  });

  it('levels roofs to one height and keeps the floor area within a story', () => {
    // a 3,000 m² podium at 12.4 m and a 400 m² tower to 60 m: the area-weighted mean top is
    // (2,600 x 12.4 + 400 x 60) / 3,000 = 18.75 m, 6.05 stories, so 6 stories, 18.6 m
    const before = boxes(podiumTower());
    const levelled = damage('level-roofs', on(before), lib, rng)!;
    expect(new Set(levelled.columns.map((c) => c.topM))).toEqual(new Set([18.6]));
    expect(area(ground(levelled))).toBeCloseTo(3000, 1);
    // one story of the footprint is 3,000 m² of floor
    expect(Math.abs(floorAreaM2(levelled) - floorAreaM2(before))).toBeLessThanOrEqual(3000);
    expect(floorAreaM2(levelled)).toBeCloseTo(18000, 0);
  });

  it('leaves columns under one story alone when levelling roofs', () => {
    // a slab at 18.6 m, a 2 m wall at the back and the podium-and-tower test's tower
    const before: Massing = {
      columns: [
        { rings: [rect(5, 5, 45, 20)], topM: 18.6 },
        { rings: [rect(5, 20, 45, 30)], topM: 2 },
        { rings: [rect(20, 30, 30, 40)], topM: 30.8 }
      ]
    };
    const levelled = damage('level-roofs', on(before), lib, rng)!;
    const tops = levelled.columns.map((c) => c.topM);
    // (600 x 18.6 + 100 x 30.8) / 700 = 20.34 m, 6.6 stories, so 7, 21.7 m; the wall stays 2 m
    expect(tops).toEqual([21.7, 2, 21.7]);
  });

  it('changes nothing when levelling a building of one roof level and a low wall', () => {
    const before: Massing = {
      columns: [
        { rings: [rect(5, 5, 45, 20)], topM: 18.6 },
        { rings: [rect(5, 20, 45, 30)], topM: 2 }
      ]
    };
    expect(damage('level-roofs', on(before), lib, rng)).toBeNull();
  });

  it('changes nothing when levelling a building of one roof level', () => {
    expect(damage('level-roofs', on(boxes(slab())), lib, rng)).toBeNull();
  });

  it('pushes the front 3 m off the street line', () => {
    // a slab from y 5 to 20 and a bar on the street line from y 0 to 10, clipped at the rear
    const front = boxes([
      {
        ring: [
          [5, 0],
          [20, 0],
          [20, 10],
          [5, 10]
        ],
        baseM: 0,
        topM: 9.3
      },
      {
        ring: [
          [30, 52],
          [45, 52],
          [45, 60],
          [30, 60]
        ],
        baseM: 0,
        topM: 6.2
      }
    ]);
    const pushed = damage('push-front', on(front), lib, rng)!;
    const bar = pushed.columns.find((c) => c.topM === 9.3)!;
    expect(boundsOf(bar.rings)).toEqual({ minX: 5, minY: 3, maxX: 20, maxY: 13 });
    const rear = pushed.columns.find((c) => c.topM === 6.2)!;
    expect(boundsOf(rear.rings)).toEqual({ minX: 30, minY: 55, maxX: 45, maxY: 60 });
    const moved = damage('push-front', on(boxes(slab())), lib, rng)!;
    expect(boundsOf(moved.columns[0].rings)).toEqual({ minX: 5, minY: 8, maxX: 45, maxY: 23 });
  });

  it('puts a library building of another size band on the lot, warped to it, inside it', () => {
    const b = on(boxes(slab()));
    const other = damage('other-lot', b, lib, rngFor('other-lot-spec'))!;
    expect(other.columns.length).toBeGreaterThan(0);
    const box = boundsOf(other.columns.flatMap((c) => c.rings));
    expect(box.minX).toBeGreaterThanOrEqual(-0.001);
    expect(box.maxX).toBeLessThanOrEqual(50.001);
    expect(box.minY).toBeGreaterThanOrEqual(-0.001);
    expect(box.maxY).toBeLessThanOrEqual(60.001);
    const tops = new Set(lib.buildings.flatMap((l) => l.massing.columns.map((c) => c.topM)));
    for (const c of other.columns) expect(tops.has(c.topM)).toBe(true);
    // the draw is L0161: a 14 x 32 m lot, an L of 4 stories (12.4 m) whose inner corner is
    // (6, 21), (6, 27) and (14, 21). Onto 50 x 60 m: x keeps 6.3 m (0.45 x 14) at each edge, so
    // 6 stays 6 and 14 goes to 50; y keeps 14.4 m (0.45 x 32), so 21 goes to 60 - 11 = 49 and
    // 27 to 60 - 5 = 55
    const corners = other.columns.flatMap((c) => c.rings.flat());
    for (const [x, y] of [
      [6, 49],
      [6, 55],
      [50, 49]
    ])
      expect(Math.min(...corners.map((p) => Math.hypot(p[0] - x, p[1] - y)))).toBeLessThan(0.002);
    // the library is frozen and left as it was
    expect(Object.isFrozen(lib.buildings[0].massing.columns[0].rings[0])).toBe(true);
  });

  it('scores only the buildings a damage changes, the first share of them spoiled', () => {
    const half = damagedScore(pop, 'push-front', 0.5);
    const whole = damagedScore(pop, 'push-front', 1);
    const real = (rows: typeof half.rows) => rows.filter((r) => r.label === 0).length;
    // every synthetic building is changed by moving it back
    expect(real(whole.rows)).toBe(300);
    expect(real(half.rows)).toBe(300);
    const changed = (s: typeof half) => {
      let count = 0;
      for (let i = 0; i < s.rows.length; i += 2)
        if (s.rows[i].x.some((v, k) => v !== s.rows[i + 1].x[k])) count++;
      return count;
    };
    expect(changed(whole)).toBe(300);
    expect(changed(half)).toBe(150);
    expect(whole.tellingApart.headline.estimate).toBeGreaterThan(
      half.tellingApart.headline.estimate
    );
    expect(DAMAGES).toEqual([
      'fill-courts',
      'level-roofs',
      'push-front',
      'other-lot',
      'straighten-faces',
      'clear-roofs',
      'shuffle-parts'
    ]);
  });

  it('sends a spoiled building down the whole simulated path, the tidy included', () => {
    // a 5 m fin 0.5 m thick off the slab's side is what the tidy opens away
    const finned: Massing = {
      columns: [
        { rings: [rect(5, 5, 45, 20)], topM: 24.8 },
        { rings: [rect(45, 10, 50, 10.5)], topM: 24.8 }
      ]
    };
    const out = asSimulated(finned, corner.rings);
    expect(area(ground(out))).toBeCloseTo(600, 1);
  });
});

/** The largest less the smallest gap between the rear wings' middles in x. */
function spacingSpread(m: Massing): number {
  const middles = m.columns
    .flatMap((c) => c.rings.map((ring) => boundsOf([ring])))
    .filter((b) => b.minY >= 11.5 && b.maxY > 19)
    .map((b) => (b.minX + b.maxX) / 2)
    .sort((p, q) => p - q);
  const gaps = middles.slice(1).map((x, i) => x - middles[i]);
  return Math.max(...gaps) - Math.min(...gaps);
}

describe('the damages that remove what the new measures read', () => {
  it('straightens a bay face and leaves a plain box alone', () => {
    const flat = damage('straighten-faces', bayBuilding(), lib, rngFor('t'))!;
    const front = faceProfiles(footprintOf(flat), new Set(['front'])).find(
      (f) => f.direction === 'front'
    )!;
    expect(front.features.filter(isFlair)).toEqual([]);
    expect(Math.abs(floorAreaM2(flat) / floorAreaM2(bayBuilding().massing) - 1)).toBeLessThan(0.05);
    expect(damage('straighten-faces', boxBuilding(), lib, rngFor('t'))).toBeNull();
  });

  it('clears small roof parts down to the roof under them', () => {
    const cleared = damage('clear-roofs', roofPartBuilding(), lib, rngFor('t'))!;
    expect(roofParts(cleared).filter(isSmallRoofPart)).toEqual([]);
    expect(damage('clear-roofs', boxBuilding(), lib, rngFor('t'))).toBeNull();
  });

  it('moves repeated parts off their even spacing, columns staying disjoint', () => {
    const moved = damage('shuffle-parts', threeWingsBuilding(), lib, rngFor('t'))!;
    expect(spacingSpread(moved)).toBeGreaterThan(spacingSpread(threeWingsMassing()) + 0.5);
    const total = moved.columns.reduce((sum, c) => sum + area(c.rings), 0);
    expect(area(union(...moved.columns.map((c) => c.rings)))).toBeCloseTo(total, 3);
    const again = damage('shuffle-parts', threeWingsBuilding(), lib, rngFor('other'))!;
    expect(again).toEqual(moved);
    expect(damage('shuffle-parts', boxBuilding(), lib, rngFor('t'))).toBeNull();
  });

  it('runs shuffle-parts only while mirrorFit is a measure', () => {
    expect(damagesFor(['mirrorFit'])).toContain('shuffle-parts');
    expect(damagesFor([])).not.toContain('shuffle-parts');
    expect(damagesFor([])).toContain('straighten-faces');
    expect(DAMAGES).toContain('clear-roofs');
  });
});
