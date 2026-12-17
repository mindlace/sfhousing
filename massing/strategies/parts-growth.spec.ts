import { describe, expect, it } from 'vitest';
import { checkSolids, staircaseRuns } from '../geom/clean';
import type { Ring } from '../geom/frame';
import { boxesToMassing, STORY_M, type Massing } from '../geom/massing';
import { area, difference, intersect, region, union } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { makeLibrary, type Library } from '../judge/library';
import { foldsFor } from '../judge/run';
import type { RealBuilding } from '../population/types';
import {
  buildingOn,
  cornerLot,
  lotOf,
  rect,
  skewLot,
  syntheticPopulation,
  wedgeLot,
  type FixtureLot
} from '../test/fixtures';
import {
  GROWTH,
  lengthRangeOf,
  partRangesFor,
  partsGrowth,
  planFrom,
  groundPolygons,
  planParts,
  solidsOf,
  storyLimits,
  topOf,
  type PartsPlan
} from './parts-growth';
import { STRATEGIES } from './registry';
import { floorWanted } from './shared';

const synthetic = foldsFor(syntheticPopulation())[0].library;

const plainFixture = (
  id: string,
  width: number,
  depth: number,
  streetSides = [true, false, false, false]
): FixtureLot => ({
  id,
  outer: rect(0, 0, width, depth),
  rings: [rect(0, 0, width, depth)],
  areaM2: width * depth,
  streetSides
});
const plainLot = (id: string, width: number, depth: number, streetSides?: boolean[]) =>
  lotOf(plainFixture(id, width, depth, streetSides));

/** Columns of whole stories, each over its own outline. */
const columnsOf = (...columns: [Ring, number][]): Massing => ({
  columns: columns.map(([ring, stories]) => ({ rings: [ring], topM: stories * STORY_M }))
});

/**
 * Forty L-shaped buildings on lots 20 to 59 m wide and 50 m deep: a front bar 12 m deep over
 * 60 to 99% of the width, a wing 7 m wide on the left running back to a rear yard 10 to 25 m
 * deep, 2 to 6 stories. With six towers on lots of 150 x 150 m (a two-story base 60 x 60 m, a
 * tower 22 to 27 m by 20 to 25 m to 20 stories), the only towers, all in the largest band.
 */
const varied: RealBuilding[] = Array.from({ length: 40 }, (_, k) => {
  const width = 20 + k;
  const yard = 10 + (k % 16);
  const stories = 2 + (k % 5);
  const lot = plainLot(`V${k}`, width, 50);
  const bar = rect(0, 0, Math.round(width * (0.6 + 0.01 * k)), 12);
  const wing = rect(0, 12, 7, 50 - yard);
  return buildingOn({ ...lot, block: `V${k}` }, columnsOf([bar, stories], [wing, stories]), 20);
});
const towers: RealBuilding[] = [0, 1, 2, 3, 4, 5].map((k) => {
  const lot = plainLot(`T${k}`, 150, 150);
  const massing = boxesToMassing(
    [rect(20, 20, 80, 80)],
    [
      { ring: null, baseM: 0, topM: 2 * STORY_M },
      { ring: rect(40, 40, 62 + k, 60 + k), baseM: 2 * STORY_M, topM: 20 * STORY_M }
    ],
    lot.rings
  );
  return buildingOn({ ...lot, block: `T${k}` }, massing, 120);
});
/** Twelve row houses on lots 6 to 9 m wide and 25 m deep, 2 or 3 stories: the smallest band. */
const rows: RealBuilding[] = Array.from({ length: 12 }, (_, k) => {
  const width = 6 + (k % 4);
  const lot = plainLot(`R${k}`, width, 25);
  const bar = rect(0, 0, width, 10 + (k % 4));
  return buildingOn({ ...lot, block: `R${k}` }, columnsOf([bar, 2 + (k % 2)]), 2);
});
const library = makeLibrary([...rows, ...varied, ...towers]);

/** On a 40 x 50 m lot: a bar over 70% of the front, two wings 6 m wide back to a 20 m yard. */
const twoWings = buildingOn(
  plainLot('W', 40, 50),
  columnsOf([rect(0, 0, 28, 12), 3], [rect(0, 12, 6, 30), 3], [rect(14, 12, 20, 30), 3]),
  20
);

const footprint = (solids: { ring: Ring }[]): Ring[] =>
  solids.length ? union(...solids.map((s) => region([s.ring]))) : [];

const plansOver = (lib: Library, lots: ReturnType<typeof plainLot>[], homes: number[]) =>
  lots.flatMap((lot) => homes.map((h) => ({ input: { lot, homes: h, seed: 7, library: lib } })));

describe('parts', () => {
  it('is in the registry after the pieces', () => {
    expect(STRATEGIES.map((s) => s.id)).toEqual(['today', 'refit', 'pieces', 'parts']);
    expect(partsGrowth.id).toBe('parts');
  });

  it('grows by stretching, then repeats, then a shallower yard, then stories, then a tower', () => {
    const lot = plainLot('grow', 40, 50);
    const plans: PartsPlan[] = [];
    for (let homes = 2; homes <= 200; homes++)
      for (const seed of [1, 2, 3, 4]) {
        const plan = planFrom({ lot, homes, seed, library }, twoWings, false);
        // within a plan, the steps taken come in the order of growth
        const at = plan.steps
          .map((s) => (GROWTH as readonly string[]).indexOf(s))
          .filter((i) => i >= 0);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        expect(new Set(at).size).toBe(at.length);
        expect(plan.floorHeldM2).toBeGreaterThanOrEqual(plan.floorWantedM2 - 1e-6);
        plans.push(plan);
      }
    // as the floor wanted rises, each step is first needed after the one before it
    const order = ['stretch', 'repeat', 'yard', 'stories', 'tower'] as const;
    const first = order.map((step) =>
      Math.min(...plans.filter((p) => p.steps.includes(step)).map((p) => p.floorWantedM2))
    );
    for (const [i, step] of order.entries()) expect(first[i], step).toBeLessThan(Infinity);
    for (let i = 1; i < order.length; i++) expect(first[i], order[i]).toBeGreaterThan(first[i - 1]);
    // the first plan to stretch does nothing else
    const stretchOnly = plans.find((p) => p.floorWantedM2 === first[0])!;
    expect(stretchOnly.steps).toEqual(['stretch']);
  });

  it('repeats a wing at the source spacing where the ground is open', () => {
    const lot = plainLot('repeat', 40, 50);
    for (let homes = 2; homes <= 200; homes += 2) {
      const plan = planFrom({ lot, homes, seed: 3, library }, twoWings, false);
      if (!plan.steps.includes('repeat')) continue;
      const wings = plan.laid.filter((p) => p.kind === 'side-wing');
      const copy = wings.find((p) => p.repeated)!;
      expect(copy).toBeDefined();
      // the wings 14 m apart, the copy 14 m past the second
      expect(copy.at.x0).toBeCloseTo(28, 0);
      return;
    }
    throw new Error('no plan repeated a wing');
  });

  it('plans no tower on a band 0 lot', () => {
    const lot = plainLot('small', 6, 25);
    let checked = 0;
    for (let homes = 2; homes <= 12; homes++)
      for (const seed of [1, 2, 3]) {
        const input = { lot, homes, seed, library };
        if (floorWanted(input) >= 500) continue;
        const plan = planParts(input)!;
        expect(plan.band).toBe(0);
        expect(plan.laid.some((p) => p.kind === 'tower' || p.kind === 'base')).toBe(false);
        expect(plan.floorHeldM2).toBeGreaterThanOrEqual(plan.floorWantedM2 - 1e-6);
        checked++;
      }
    expect(checked).toBeGreaterThan(5);
  });

  it('lays a stepped top only where the source has one', () => {
    for (const { input } of plansOver(
      library,
      [plainLot('a', 30, 50), plainLot('b', 45, 50), plainLot('c', 12, 30)],
      [4, 20, 60]
    )) {
      const plan = planParts(input)!;
      expect(plan.laid.some((p) => p.kind === 'stepped-top')).toBe(false);
    }
    // a bar 5 stories whose top story is set back 4 m from the street keeps its step
    const lot = plainLot('stepped', 30, 40);
    const stepped = buildingOn(lot, columnsOf([rect(0, 0, 30, 4), 4], [rect(0, 4, 30, 14), 5]), 20);
    const homes = homesWanted(stepped, library.floorPerHome);
    const plan = planFrom({ lot, homes, seed: 1, library }, stepped, false);
    expect(plan.laid.filter((p) => p.kind === 'stepped-top').length).toBe(1);
  });

  it('takes a side street its source lacks from another building, a rectangle only when none has one', () => {
    const corner = lotOf(cornerLot());
    const source = varied[30];
    const homes = 60;
    // no building in the library stands on a corner: the side street gets a rectangle
    const bare = planFrom({ lot: corner, homes, seed: 1, library }, source, false);
    expect(bare.rectangles).toBeGreaterThan(0);
    for (const p of bare.laid.filter((l) => l.rectangle)) {
      expect(p.kind).toBe('street-bar');
      expect(p.facing).toBe('left');
      expect(p.at.x0).toBeCloseTo(0, 6);
    }
    // one that does gives its own bar
    const cornerBuilding = buildingOn(
      lotOf({ ...cornerLot(), id: 'C' }),
      columnsOf([rect(0, 0, 50, 12), 4], [rect(0, 12, 12, 50), 4]),
      40
    );
    const withCorner = makeLibrary([...rows, ...varied, ...towers, cornerBuilding]);
    const plan = planFrom({ lot: corner, homes, seed: 1, library: withCorner }, source, false);
    expect(plan.rectangles).toBe(0);
    const side = plan.laid.filter((p) => p.from === 'C' && p.facing === 'left');
    expect(side.length).toBeGreaterThan(0);
  });

  it('keeps every part inside its library range', () => {
    let checked = 0;
    for (const lib of [synthetic, library])
      for (const { input } of plansOver(
        lib,
        [
          plainLot('r1', 8, 30),
          plainLot('r2', 30, 40),
          plainLot('r3', 24, 30),
          lotOf(cornerLot()),
          lotOf(skewLot()),
          lotOf(wedgeLot())
        ],
        [2, 10, 40, 120]
      )) {
        const plan = planParts(input)!;
        const ranges = partRangesFor(lib, plan.band);
        for (const p of plan.laid) {
          const range = lengthRangeOf(p, ranges);
          if (range) {
            const length = p.part.axis === 'x' ? p.at.w : p.at.d;
            expect(length, `${p.kind} on ${input.lot.id}`).toBeLessThanOrEqual(range[1] + 1e-6);
          }
          if (plan.passed.includes(p.kind)) continue;
          const [low, high] = storyLimits(ranges[p.kind].stories);
          expect(p.own, `${p.kind} stories on ${input.lot.id}`).toBeGreaterThanOrEqual(low);
          expect(p.own, `${p.kind} stories on ${input.lot.id}`).toBeLessThanOrEqual(high);
          checked++;
        }
      }
    expect(checked).toBeGreaterThan(48);
  });

  it('holds the floor wanted', () => {
    for (const { input } of plansOver(
      library,
      [plainLot('h1', 10, 30), plainLot('h2', 40, 50), lotOf(cornerLot()), lotOf(wedgeLot())],
      [2, 12, 50, 150]
    )) {
      const plan = planParts(input)!;
      expect(plan.floorHeldM2).toBeGreaterThanOrEqual(plan.floorWantedM2 - 1e-6);
      expect(plan.floorWantedM2).toBe(floorWanted(input));
    }
  });

  it('returns clean solids on the skew, wedge and corner lots', () => {
    for (const fixture of [skewLot(), wedgeLot(), cornerLot()])
      for (const angle of [0, 27, 133])
        for (const homes of [6, 40]) {
          const lot = lotOf(fixture, angle);
          const out = partsGrowth.run({ lot, homes, seed: 5, library: synthetic })!;
          expect(out.solids.length).toBeGreaterThan(0);
          expect(out.sources.length).toBeGreaterThan(0);
          for (const id of out.sources) expect(synthetic.ids.has(id)).toBe(true);
          for (const s of out.solids) expect(staircaseRuns(s.ring)).toBe(0);
          const problems = checkSolids(out.solids, lot.rings);
          expect(problems.outsideLot + problems.overlapping + problems.unsupported).toBe(0);
        }
  });

  it('drops a stray hole clipper leaves outside every outline', () => {
    // a 10 x 10 m square and, beside it, a hole (clockwise) no outline holds
    const square = rect(0, 0, 10, 10);
    const stray: Ring = [...rect(20, 0, 22, 2.5)].reverse();
    const pieces = groundPolygons([square, stray]);
    expect(pieces).toHaveLength(1);
    expect(area(pieces[0])).toBeCloseTo(100, 6);
    // a hole inside its outline stays
    const hole: Ring = [...rect(2, 2, 4, 4)].reverse();
    expect(area(groundPolygons([square, hole])[0])).toBeCloseTo(96, 6);
  });

  it('gives the same building for the same inputs', () => {
    const input = { lot: lotOf(wedgeLot()), homes: 25, seed: 9, library };
    const a = partsGrowth.run(input);
    expect(partsGrowth.run(input)).toEqual(a);
    expect(partsGrowth.run({ ...input, lot: lotOf(wedgeLot()) })).toEqual(a);
  });

  it('grows a library building on its own lot to its own floor back into nearly itself', () => {
    let checked = 0;
    for (const b of [...synthetic.buildings.slice(0, 24), ...varied.slice(0, 12)]) {
      const lib = synthetic.ids.has(b.id) ? synthetic : library;
      // the homes whose floor wanted is nearest its own floor
      let best: { homes: number; miss: number } | null = null;
      for (let homes = 1; homes <= 200; homes++) {
        const miss = Math.abs(
          floorWanted({ lot: b.lot, homes, seed: 1, library: lib }) - b.floorAreaM2
        );
        if (!best || miss < best.miss) best = { homes, miss };
      }
      if (!best || best.miss > 0.05 * b.floorAreaM2) continue;
      const input = { lot: b.lot, homes: best.homes, seed: 1, library: lib };
      const plan: PartsPlan = planFrom(input, b, false);
      const own = union(...b.massing.columns.map((c) => region(c.rings)));
      const grown = footprint(solidsOf(plan, input.lot));
      const shared = area(intersect(own, grown));
      expect(shared / area(union(own, grown)), b.id).toBeGreaterThan(0.85);
      expect(area(difference(grown, own)) / area(own), b.id).toBeLessThan(0.15);
      const tallest = Math.max(...plan.laid.map(topOf));
      const ownTallest = Math.max(...b.massing.columns.map((c) => Math.round(c.topM / STORY_M)));
      expect(Math.abs(tallest - ownTallest), b.id).toBeLessThanOrEqual(1);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });
});
