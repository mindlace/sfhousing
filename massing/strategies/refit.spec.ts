import { describe, expect, it } from 'vitest';
import { checkSolids, staircaseRuns } from '../geom/clean';
import { floorAreaM2, solidsToMassing, STORY_M, type Massing, type Solid } from '../geom/massing';
import { area, region, union } from '../geom/rings';
import { makeLibrary } from '../judge/library';
import { foldsFor } from '../judge/run';
import { bandOf, type RealBuilding } from '../population/types';
import {
  buildingOn,
  cornerLot,
  lotOf,
  rect,
  skewLot,
  syntheticPopulation,
  wedgeLot
} from '../test/fixtures';
import { mirrorFor, refit, refitOnto, streetBar } from './refit';
import { STRATEGIES } from './registry';
import { floorWanted, nearestLibrary } from './shared';

const pop = syntheticPopulation();
const library = foldsFor(pop)[0].library;
const sum = (a: number, b: number) => a + b;

/**
 * The synthetic buildings with 0.9 m of roof on each top (a 3-story top of 10.2 m measures 3.29
 * stories by top / 3.1, 3 whole), each with the homes (not whole here) that put exactly
 * `perHome` m² a home in whole stories.
 */
function libraryAt(perHome: number) {
  const buildings: RealBuilding[] = syntheticPopulation().buildings.map((b) => {
    const massing: Massing = {
      columns: b.massing.columns.map((c) => ({ rings: c.rings, topM: c.topM + 0.9 }))
    };
    const wholeStories = b.massing.columns.reduce(
      (s, c) => s + (area(c.rings) * c.topM) / STORY_M,
      0
    );
    const floor = floorAreaM2(massing);
    return {
      ...b,
      homesRoll: wholeStories / perHome,
      massing,
      floorAreaM2: floor,
      band: bandOf(floor)
    };
  });
  return makeLibrary(buildings);
}

/** Floor area and the largest roof level's ground of solids, as the judge reads them. */
function floorAndLevel(solids: Solid[]) {
  const m = solidsToMassing(solids);
  const byTop = new Map<number, number>();
  for (const c of m.columns) byTop.set(c.topM, (byTop.get(c.topM) ?? 0) + area(c.rings));
  return { floor: floorAreaM2(m), largestLevel: Math.max(...byTop.values()) };
}

describe('refit', () => {
  it('is in the registry after today', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(['today', 'refit']);
  });

  it('wants floor from the library curve, refitted for each library', () => {
    const lot = lotOf(cornerLot());
    for (const perHome of [60, 120]) {
      const lib = libraryAt(perHome);
      const input = { lot, homes: 40, seed: 3, library: lib };
      // every library building has the same floor a home in whole stories, so any draw is that,
      // not the larger floor its tops measure with their roofs
      expect(floorWanted(input)).toBeCloseTo(40 * perHome, 9);
      const out = refit.run(input)!;
      const { floor, largestLevel } = floorAndLevel(out.solids);
      const gap = Math.abs(floor - 40 * perHome);
      expect(gap <= 0.04 * 40 * perHome || gap <= largestLevel).toBe(true);
    }
  });

  it('returns clean solids on the skew, wedge and corner lots', () => {
    for (const fixture of [skewLot(), wedgeLot(), cornerLot()])
      for (const angle of [0, 27, 133]) {
        const lot = lotOf(fixture, angle);
        const out = refit.run({ lot, homes: 40, seed: 3, library })!;
        expect(out.solids.length).toBeGreaterThan(0);
        // a library building, not the street bar
        expect(out.sources).toHaveLength(1);
        expect(out.solids.map((s) => staircaseRuns(s.ring)).reduce(sum, 0)).toBe(0);
        expect(checkSolids(out.solids, lot.rings)).toEqual({
          outsideLot: 0,
          overlapping: 0,
          unsupported: 0
        });
      }
  });

  it('draws only on library buildings and names them in sources', () => {
    const lot = lotOf(skewLot());
    const plain = refit.run({ lot, homes: 30, seed: 5, library })!;
    expect(plain.sources).toHaveLength(1);
    expect(library.ids.has(plain.sources[0])).toBe(true);
    // the source is one of the five nearest
    const nearest = nearestLibrary(library, lot, 30, 15)
      .slice(0, 5)
      .map((b) => b.id);
    expect(nearest).toContain(plain.sources[0]);
    // a tower next door is never a shape: the building is the same with or without it
    const tower: Massing = { columns: [{ rings: [rect(-30, 0, 0, 35)], topM: 120 }] };
    const beside = refit.run({ lot: { ...lot, neighbours: tower }, homes: 30, seed: 5, library })!;
    expect(beside).toEqual(plain);
    // drawn from that building alone: its warped columns on the lot, settled
    const source = library.buildings.find((b) => b.id === plain.sources[0])!;
    const input = { lot, homes: 30, seed: 5, library };
    const onto = refitOnto(source, input, mirrorFor(source, input));
    expect(onto.bar).toBe(false);
    expect(plain.solids).toEqual(onto.solids);
  });

  it('gives the same building for the same lot, homes, seed and library', () => {
    const lot = lotOf(wedgeLot(), 12);
    const first = refit.run({ lot, homes: 40, seed: 9, library });
    expect(first).not.toBeNull();
    expect(refit.run({ lot, homes: 40, seed: 9, library })).toEqual(first);
    // and the seed picks among the five nearest: across seeds more than one is used
    const picked = new Set<string>();
    for (let seed = 0; seed < 40; seed++)
      picked.add(refit.run({ lot, homes: 40, seed, library })!.sources[0]);
    expect(picked.size).toBeGreaterThan(1);
    expect(picked.size).toBeLessThanOrEqual(5);
  });

  it('mirrors by the seed on a mid-block lot, never at random on a corner', () => {
    const midBlock = lotOf(skewLot());
    const source = library.buildings[0];
    const flips = new Set<boolean>();
    for (let seed = 0; seed < 40; seed++)
      flips.add(mirrorFor(source, { lot: midBlock, homes: 30, seed, library }));
    expect(flips).toEqual(new Set([true, false]));
    // a corner lot with its second street on the left
    const corner = lotOf(cornerLot());
    const leftCorner = buildingOn(lotOf(cornerLot()), { columns: [] });
    const rightCorner = buildingOn(
      lotOf({ ...cornerLot(), streetSides: [true, true, false, false] }),
      { columns: [] }
    );
    for (let seed = 0; seed < 20; seed++) {
      const input = { lot: corner, homes: 40, seed, library };
      // a source not on a corner, or cornered on the same side, is never mirrored
      expect(mirrorFor(source, input)).toBe(false);
      expect(mirrorFor(leftCorner, input)).toBe(false);
      // one cornered on the other side is mirrored so its corner meets the lot's
      expect(mirrorFor(rightCorner, input)).toBe(true);
    }
  });

  it('keeps a court and a separate building through the refit', () => {
    // a perimeter block of five stories round a 26 x 36 m court and a separate two-story house
    const block: Massing = {
      columns: [
        { rings: [rect(0, 0, 50, 48), [...rect(12, 12, 38, 36)].reverse()], topM: 15.5 },
        { rings: [rect(10, 52, 30, 60)], topM: 2 * STORY_M }
      ]
    };
    const source = buildingOn(lotOf(cornerLot()), block, 40);
    const lot = lotOf({ ...cornerLot(), outer: rect(0, 0, 55, 65), rings: [rect(0, 0, 55, 65)] });
    const { solids } = refitOnto(source, { lot, homes: 40, seed: 0, library }, false);
    const ground = union(...solids.map((s) => region([s.ring])));
    const holes = ground.filter((r) => area([r]) < 0);
    expect(holes).toHaveLength(1);
    // the court's 26 m in x (12 to 38 of 50 onto 55) and 24 m in y (12 to 36 of 60 onto 65)
    // stretch by 5 m each way through the middle: 31 x 29
    expect(-area(holes)).toBeGreaterThan(0.9 * 31 * 29);
    expect(ground.filter((r) => area([r]) > 0)).toHaveLength(2);
  });

  it('never stacks the floor the warp crushed into a spike', () => {
    // a 40 x 30 m block of three stories (3,600 m²) in the middle of a 50 x 60 m lot, refitted
    // onto a 20 x 25 m lot: under 40 m the warp keeps 45% of the shorter length true at each
    // edge (9 m in x, 11.25 m in y), so x 5 to 45 goes to 5 to 15 and y 15 to 45 to 11.5 to 13.5,
    // 20 m². 40 homes at 60 m² want 2,400 m², which on 20 m² would be 120 stories; the peak is
    // the source's own height settled on its own ground, 3 x 2,400 / 3,600 = 2 stories
    const source = buildingOn(lotOf(cornerLot()), {
      columns: [{ rings: [rect(5, 15, 45, 45)], topM: 3 * STORY_M }]
    });
    const small = lotOf({ ...cornerLot(), outer: rect(0, 0, 20, 25), rings: [rect(0, 0, 20, 25)] });
    const input = { lot: small, homes: 40, seed: 0, library: libraryAt(60) };
    const out = refitOnto(source, input, false);
    expect(out.bar).toBe(false);
    expect(Math.max(...out.solids.map((s) => s.stories))).toBe(2);
    expect(area(union(...out.solids.map((s) => region([s.ring]))))).toBeCloseTo(20, 1);
  });

  it('puts a three-story bar 15 m deep on the street when the building misses the lot', () => {
    const lot = lotOf(cornerLot());
    const bar = streetBar(lot);
    // the front 50 x 15 and the left side 15 x 60 overlap in a 15 x 15 corner
    expect(area(union(...bar.map((c) => c.rings)))).toBeCloseTo(50 * 15 + 15 * 60 - 15 * 15, 6);
    for (const c of bar) expect(c.topM).toBeCloseTo(3 * STORY_M, 9);
    // a building in the far corner of a 50 x 60 lot, refitted onto a triangle of the same
    // extents, falls past its long side: the bar, 15 m deep on the front, 50 m along it narrowing
    // to 37.5 m, 656.25 m² at 3 stories (1,968.75 m²), which 33 homes at 60 m² (1,980) keep
    const corner = buildingOn(lotOf(cornerLot()), {
      columns: [{ rings: [rect(40, 50, 50, 60)], topM: 9.3 }]
    });
    const triangle = lotOf({
      id: 'triangle',
      outer: [
        [0, 0],
        [50, 0],
        [0, 60]
      ],
      rings: [
        [
          [0, 0],
          [50, 0],
          [0, 60]
        ]
      ],
      areaM2: 1500,
      streetSides: [true, false, false]
    });
    const input = { lot: triangle, homes: 33, seed: 0, library: libraryAt(60) };
    const out = refitOnto(corner, input, false);
    expect(out.bar).toBe(true);
    expect(new Set(out.solids.map((s) => s.stories))).toEqual(new Set([3]));
    // the tidy's opening rounds off the sharp corner where the long side meets the front
    const ground = area(union(...out.solids.map((s) => region([s.ring]))));
    expect(ground).toBeGreaterThan(0.99 * 656.25);
    expect(ground).toBeLessThan(656.25 + 0.01);
  });
});
