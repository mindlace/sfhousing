import { describe, expect, it } from 'vitest';
import { checkSolids, staircaseRuns } from '../geom/clean';
import type { Ring } from '../geom/frame';
import { boxesToMassing, STORY_M, type Solid } from '../geom/massing';
import { area, boundsOf, intersect, pointInPolygon, region } from '../geom/rings';
import { makeLibrary } from '../judge/library';
import { foldsFor } from '../judge/run';
import { bandOf, type RealBuilding } from '../population/types';
import {
  buildingOn,
  cornerLot,
  lotOf,
  rect,
  rowLot,
  skewLot,
  syntheticPopulation,
  wedgeLot,
  type FixtureLot
} from '../test/fixtures';
import {
  layPart,
  partRangesFor,
  partsGrowth,
  planParts,
  rearYardDepth,
  type LaidPart
} from './parts-growth';
import { STRATEGIES } from './registry';
import { floorWanted } from './shared';

const sum = (a: number, b: number) => a + b;
const library = foldsFor(syntheticPopulation())[0].library;

/** A plain rectangular lot, the street on the front (edge 0) unless said. */
const plainLot = (
  id: string,
  width: number,
  depth: number,
  streetSides = [true, false, false, false]
) =>
  lotOf({
    id,
    outer: rect(0, 0, width, depth),
    rings: [rect(0, 0, width, depth)],
    areaM2: width * depth,
    streetSides
  } satisfies FixtureLot);

/**
 * Six towers on lots of 150 x 150 m (22,500 m², far in area from every lot below, so no recipe
 * is one): a two-story base 60 x 60 m and a tower 22 to 27 m by 20 to 25 m rising 18 stories
 * above it. Their parts give the library towers and bases to size from.
 */
const towers: RealBuilding[] = [0, 1, 2, 3, 4, 5].map((k) => {
  const lot = plainLot(`T${k}`, 150, 150);
  const towerRing = rect(40, 40, 62 + k, 60 + k);
  const massing = boxesToMassing(
    [rect(20, 20, 80, 80)],
    [
      { ring: null, baseM: 0, topM: 2 * STORY_M },
      { ring: towerRing, baseM: 2 * STORY_M, topM: 20 * STORY_M }
    ],
    lot.rings
  );
  return { ...buildingOn({ ...lot, block: `T${k}` }, massing, 120) };
});
const towerLibrary = makeLibrary([
  ...foldsFor(syntheticPopulation())[0].library.buildings,
  ...towers
]);

/** A laid part's rectangle in the frame, before the lot clips it. */
const rectOf = (p: LaidPart): Ring =>
  p.turned
    ? rect(p.at[0], p.at[1], p.at[0] + p.depthM, p.at[1] + p.widthM)
    : rect(p.at[0], p.at[1], p.at[0] + p.widthM, p.at[1] + p.depthM);

const builtAt = (solids: Solid[], x: number, y: number): boolean =>
  solids.some((s) => pointInPolygon([x, y], [s.ring]));

describe('parts', () => {
  it('is in the registry after the pieces', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(['today', 'refit', 'pieces', 'parts']);
    expect(partsGrowth.id).toBe('parts');
  });

  describe('layPart', () => {
    it('lays a frame-aligned rectangle clipped to the lot, its stories high', () => {
      const lot = lotOf(skewLot());
      // x 0 to 30, y 0 to 15 on a parallelogram whose left side leans out from (0, 0): the
      // triangle left of the side (15 m high, 15 tan 27° = 7.64 m wide) is cut off
      const solids = layPart(lot, 'street-bar', 30, 15, 4, [0, 0]);
      const ground = solids.map((s) => area(region([s.ring]))).reduce(sum, 0);
      const cut = (15 * 15 * Math.tan((27 * Math.PI) / 180)) / 2;
      expect(ground).toBeCloseTo(30 * 15 - cut, 1);
      for (const s of solids) {
        expect(s.bottomM).toBe(0);
        expect(s.topM).toBeCloseTo(4 * STORY_M, 9);
        expect(s.stories).toBe(4);
      }
    });

    it('lays nothing for open ground', () => {
      const lot = plainLot('open', 20, 30);
      expect(layPart(lot, 'rear-yard', 20, 8, 1, [0, 22])).toEqual([]);
      expect(layPart(lot, 'court', 10, 10, 1, [5, 10])).toEqual([]);
    });
  });

  it('lays a street bar along each street side first', () => {
    // the corner lot: streets on the front (y = 0) and on the left side (x = 0)
    const lot = lotOf(cornerLot());
    const input = { lot, homes: 30, seed: 2, library };
    const plan = planParts(input)!;
    const firstOther = plan.laid.findIndex((p) => p.kind !== 'street-bar');
    const bars = plan.laid.slice(0, firstOther < 0 ? plan.laid.length : firstOther);
    expect(bars.every((p) => p.kind === 'street-bar')).toBe(true);
    // one along the front, from y = 0; one turned along the left side, from x = 0
    const front = bars.find((p) => !p.turned && p.at[1] <= 0);
    const side = bars.filter((p) => p.turned && p.at[0] <= 0);
    expect(front).toBeDefined();
    expect(side.length).toBeGreaterThan(0);
    // street bars come before every other part and none is laid after
    expect(plan.laid.slice(bars.length).some((p) => p.kind === 'street-bar')).toBe(false);
    // built along the front, and along the side street past the front bar's depth
    const sideEnd = Math.max(...side.map((p) => p.at[1] + p.widthM));
    expect(sideEnd).toBeGreaterThan(front!.depthM);
    const solids = partsGrowth.run(input)!.solids;
    expect(builtAt(solids, front!.at[0] + front!.widthM / 2, 1)).toBe(true);
    expect(builtAt(solids, 1, (front!.depthM + sideEnd) / 2)).toBe(true);

    // a mid-block row lot: one bar, along the front, the whole 7.6 m
    const row = planParts({ lot: lotOf(rowLot()), homes: 2, seed: 2, library })!;
    const rowBars = row.laid.filter((p) => p.kind === 'street-bar');
    expect(rowBars).toHaveLength(1);
    expect(rowBars[0].turned).toBe(false);
    expect(rowBars[0].at[1]).toBe(0);
    const b = boundsOf([rectOf(rowBars[0])]);
    expect(b.minX).toBeLessThanOrEqual(0);
    expect(b.maxX).toBeGreaterThanOrEqual(7.6);
  });

  it('adds wings until the floor wanted has a place', () => {
    // a 30 x 60 m mid-block lot
    const lot = plainLot('wings', 30, 60);
    const yard = rearYardDepth(library, 60);
    expect(yard).toBeGreaterThan(0);
    const few = planParts({ lot, homes: 4, seed: 1, library })!;
    const many = planParts({ lot, homes: 30, seed: 1, library })!;
    // few homes: the street bar holds them, nothing goes back
    expect(few.laid.some((p) => p.kind === 'side-wing' || p.kind === 'rear-bar')).toBe(false);
    expect(few.floorHeldM2).toBeGreaterThanOrEqual(few.floorWantedM2);
    // many: wings or a rear bar go back from the bar, laid after it
    const back = many.laid.findIndex((p) => p.kind === 'side-wing' || p.kind === 'rear-bar');
    expect(back).toBeGreaterThan(0);
    expect(many.laid.slice(0, back).some((p) => p.kind === 'street-bar')).toBe(true);
    expect(many.floorHeldM2).toBeGreaterThanOrEqual(many.floorWantedM2);
    // keeping the rear yard: no part reaches past 60 m less the yard
    for (const p of many.laid)
      expect(boundsOf([rectOf(p)]).maxY).toBeLessThanOrEqual(60 - yard + 1e-9);
  });

  it('goes up with a base and a tower sooner on a small lot', () => {
    const small = plainLot('small', 24, 30);
    const large = plainLot('large', 70, 90);
    const homes = 110;
    const onSmall = { lot: small, homes, seed: 4, library: towerLibrary };
    const onLarge = { lot: large, homes, seed: 4, library: towerLibrary };
    // the premise: the same homes want a band-3 floor (10,000 m² or more) on both
    expect(bandOf(floorWanted(onSmall))).toBe(3);
    expect(bandOf(floorWanted(onLarge))).toBe(3);
    const smallPlan = planParts(onSmall)!;
    const largePlan = planParts(onLarge)!;
    expect(smallPlan.laid.some((p) => p.kind === 'tower')).toBe(true);
    expect(smallPlan.laid.some((p) => p.kind === 'base')).toBe(true);
    expect(largePlan.laid.some((p) => p.kind === 'tower')).toBe(false);
    expect(largePlan.floorHeldM2).toBeGreaterThanOrEqual(largePlan.floorWantedM2);
    expect(smallPlan.floorHeldM2).toBeGreaterThanOrEqual(smallPlan.floorWantedM2);
  });

  it('stands a tower on ground the lot has, not the middle of its box', () => {
    // an L: the front arm 60 x 15 m, the left arm 15 m wide running back to 60 m; the middle of
    // its box (30, 30) is outside it
    const outer: Ring = [
      [0, 0],
      [60, 0],
      [60, 15],
      [15, 15],
      [15, 60],
      [0, 60]
    ];
    const lot = lotOf({
      id: 'ell',
      outer,
      rings: [outer],
      areaM2: 60 * 15 + 15 * 45,
      streetSides: [true, false, false, false, false, false]
    });
    const plan = planParts({ lot, homes: 200, seed: 4, library: towerLibrary })!;
    const tower = plan.laid.find((p) => p.kind === 'tower');
    expect(tower).toBeDefined();
    const plate = tower!.widthM * tower!.depthM;
    const onLot = area(intersect(region([rectOf(tower!)]), region([outer])));
    expect(onLot).toBeGreaterThan(plate / 2);
    // short of the floor at every part's p95, all of them rise together: the tower alone never
    // holds more than the floor wanted and a story of its plate
    const top = tower!.onStories + tower!.stories;
    expect(top * onLot).toBeLessThanOrEqual(plan.floorWantedM2 + plate);
  });

  it('keeps every part inside its library range', () => {
    const lots = [
      lotOf(rowLot()),
      lotOf(cornerLot()),
      lotOf(skewLot()),
      lotOf(wedgeLot()),
      plainLot('mid', 30, 40),
      plainLot('small', 24, 30)
    ];
    let checked = 0;
    for (const lib of [library, towerLibrary])
      for (const lot of lots)
        for (const homes of [2, 10, 40, 120]) {
          const plan = planParts({ lot, homes, seed: 7, library: lib })!;
          const ranges = partRangesFor(lib, plan.band);
          for (const p of plan.laid) {
            if (plan.passed.includes(p.kind)) continue;
            const range = ranges[p.kind];
            const near = 1e-9;
            expect(p.widthM).toBeGreaterThanOrEqual(range.widthM[0] - near);
            expect(p.widthM).toBeLessThanOrEqual(range.widthM[1] + near);
            expect(p.depthM).toBeGreaterThanOrEqual(range.depthM[0] - near);
            expect(p.depthM).toBeLessThanOrEqual(range.depthM[1] + near);
            // stories are whole: the range rounded out to whole stories
            expect(p.stories).toBeGreaterThanOrEqual(Math.floor(range.stories[0] + near));
            expect(p.stories).toBeLessThanOrEqual(Math.ceil(range.stories[1] - near));
            checked++;
          }
        }
    expect(checked).toBeGreaterThan(48);
  });

  it('returns clean solids on the skew, wedge and corner lots', () => {
    for (const fixture of [skewLot(), wedgeLot(), cornerLot()])
      for (const angle of [0, 27, 133])
        for (const homes of [6, 40]) {
          const lot = lotOf(fixture, angle);
          const out = partsGrowth.run({ lot, homes, seed: 3, library })!;
          expect(out.solids.length).toBeGreaterThan(0);
          expect(out.sources.length).toBeGreaterThan(0);
          for (const id of out.sources) expect(library.ids.has(id)).toBe(true);
          expect(out.solids.map((s) => staircaseRuns(s.ring)).reduce(sum, 0)).toBe(0);
          expect(checkSolids(out.solids, lot.rings)).toEqual({
            outsideLot: 0,
            overlapping: 0,
            unsupported: 0
          });
        }
  });

  it('gives the same building for the same inputs', () => {
    const lot = lotOf(wedgeLot());
    const input = { lot, homes: 25, seed: 9, library };
    const first = partsGrowth.run(input);
    expect(first).not.toBeNull();
    expect(partsGrowth.run(input)).toEqual(first);
    expect(partsGrowth.run({ ...input, lot: lotOf(wedgeLot()) })).toEqual(first);
  });
});
