import { beforeAll, describe, expect, it } from 'vitest';
import { checkSolids, staircaseRuns } from '../geom/clean';
import type { Ring } from '../geom/frame';
import { boxesToMassing, STORY_M, type Massing } from '../geom/massing';
import { area, difference, intersect, polygons, region, union } from '../geom/rings';
import { homesWanted } from '../judge/fitted';
import { makeLibrary, type Library } from '../judge/library';
import { foldsFor } from '../judge/run';
import type { Lot, RealBuilding } from '../population/types';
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
  floorOf,
  GROWTH,
  layOut,
  lengthRangeOf,
  partRangesFor,
  partsGrowth,
  planFrom,
  groundPolygons,
  planParts,
  rearYardLow,
  SHRINK,
  solidsOf,
  storyLimits,
  topOf,
  type Laid,
  type PartsPlan
} from './parts-growth';
import { arrangementOf } from './part-shapes';
import { floorWanted } from './shared';
import { bandOf } from '../population/types';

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

/** What rises a story at a time, as the strategy says. */
const RAISED = ['street-bar', 'deep-block', 'side-wing', 'rear-bar', 'other'];
/** Bars, wings, blocks and the rest on the ground or on a base: what the stories step raises. */
const storied = (laid: Laid[]): Laid[] =>
  laid.filter((p) => RAISED.includes(p.kind) && (!p.parent || p.parent.kind === 'base'));

/** The floor a plan's own parts hold with every storied part at its band's p95. */
function ceilingOf(plan: PartsPlan, lot: Lot, lib: Library): number {
  const kept = plan.laid.filter((p) => p.kind !== 'tower' && !p.added);
  const ranges = partRangesFor(lib, plan.band);
  const saved = kept.map((p) => p.own);
  for (const p of storied(kept))
    if (ranges[p.kind].widthM[1] > 0)
      p.own = Math.max(p.own, storyLimits(ranges[p.kind].stories)[1]);
  const { held } = floorOf(kept, lot);
  kept.forEach((p, i) => (p.own = saved[i]));
  return held;
}

/** Whether the floor still holds with `change` made to a plan, undone after. */
function holdsWith(plan: PartsPlan, lot: Lot, change: () => () => void): boolean {
  const undo = change();
  try {
    const { held } = floorOf(plan.laid, lot);
    return held >= plan.floorWantedM2 - 1e-6;
  } finally {
    undo();
  }
}

/** A story off one part. */
const storyOff = (p: Laid) => () => {
  p.own--;
  return () => void p.own++;
};

/** 0.1 m off a part's free end: the end away from the side of the lot it stands nearer. */
const endOff = (p: Laid, lot: Lot) => () => {
  const before = p.at;
  const xs = lot.rings[0].map((q) => q[0]);
  const ys = lot.rings[0].map((q) => q[1]);
  const cut = 0.1;
  if (p.part.axis === 'x') {
    const high = p.at.x0 - Math.min(...xs) <= Math.max(...xs) - (p.at.x0 + p.at.w);
    p.at = high ? { ...p.at, w: p.at.w - cut } : { ...p.at, x0: p.at.x0 + cut, w: p.at.w - cut };
  } else {
    const high = p.at.y0 - Math.min(...ys) <= Math.max(...ys) - (p.at.y0 + p.at.d);
    p.at = high ? { ...p.at, d: p.at.d - cut } : { ...p.at, y0: p.at.y0 + cut, d: p.at.d - cut };
  }
  return () => void (p.at = before);
};

/** A part dropped, with what stands on it. */
const dropped = (plan: PartsPlan, p: Laid) => () => {
  const before = plan.laid;
  const gone = (q: Laid): boolean => q === p || (q.parent !== null && gone(q.parent));
  plan.laid = plan.laid.filter((q) => !gone(q));
  return () => void (plan.laid = before);
};

const lengthOfLaid = (p: Laid): number => (p.part.axis === 'x' ? p.at.w : p.at.d);

describe('parts', () => {
  it('has its id', () => {
    expect(partsGrowth.id).toBe('parts');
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
            const real =
              p.part.axis === 'x' ? p.part.box.x1 - p.part.box.x0 : p.part.box.y1 - p.part.box.y0;
            // past the longest only when no longer than in its source, or where one more copy
            // would fall under the shortest (with no gap, the longest copies can be)
            if (length > range[1] + 1e-6) {
              const copies = plan.laid.filter((q) => q.part === p.part).length;
              const fewest = (length * copies) / (copies + 1) < range[0];
              expect(length <= real + 1e-6 || fewest, `${p.kind} on ${input.lot.id}`).toBe(true);
            }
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

  it('drops a ring clipper cannot make whole, keeping the rest', () => {
    // a 10 x 10 m square and a sliver of 0.18 m² that crosses itself, from lot 0678037
    const square = rect(0, 0, 10, 10);
    const sliver: Ring = [
      [35.998, 34.426],
      [36.376, 34.422],
      [37.489, 34.244],
      [37.515, 34.412],
      [38.046, 34.407],
      [38.762, 34.293],
      [38.779, 34.401],
      [39.036, 34.399],
      [36.09, 34.425],
      [35.999, 34.426],
      [35.615, 34.429],
      [35.878, 34.249],
      [35.968, 34.235]
    ];
    expect(() => polygons([square, sliver])).toThrow(/no polygon holds the hole/);
    const pieces = groundPolygons([square, sliver]);
    expect(pieces).toHaveLength(1);
    expect(area(pieces[0])).toBeCloseTo(100, 6);
  });

  it('raises the bars a base carries before any tower', () => {
    // a two-story base over a 50 x 80 m lot carrying a bar 12 m deep and a wing 8 m wide, each
    // 4 stories of its own: 8,000 m² in the base and 3,360 m² above it, in the band of towers
    const lot = plainLot('podium', 50, 80);
    const podium = buildingOn(
      lot,
      boxesToMassing(
        [rect(0, 0, 50, 80)],
        [
          { ring: null, baseM: 0, topM: 2 * STORY_M },
          { ring: rect(0, 0, 50, 12), baseM: 2 * STORY_M, topM: 6 * STORY_M },
          { ring: rect(0, 12, 8, 42), baseM: 2 * STORY_M, topM: 6 * STORY_M }
        ],
        lot.rings
      ),
      120
    );
    expect(library.parts.some((p) => p.kind === 'tower' && p.band === 3)).toBe(true);
    let rose = 0;
    for (let homes = 40; homes <= 400; homes += 2)
      for (const seed of [1, 2]) {
        const plan = planFrom({ lot, homes, seed, library }, podium, false);
        if (plan.band !== 3 || ceilingOf(plan, lot, library) < plan.floorWantedM2) continue;
        // the floor fits with the bars on the base at the band's p95: no tower
        expect(
          plan.laid.some((p) => p.kind === 'tower'),
          `${homes} homes`
        ).toBe(false);
        if (!plan.steps.includes('stories')) continue;
        const onBase = plan.laid.filter((p) => p.parent?.kind === 'base');
        expect(onBase.length).toBeGreaterThan(0);
        expect(Math.max(...onBase.map((p) => p.own))).toBeGreaterThan(4);
        // the base keeps its height
        for (const p of plan.laid.filter((q) => q.kind === 'base')) expect(p.own).toBe(2);
        rose++;
      }
    expect(rose).toBeGreaterThan(0);
  });

  it('lays no tower where the band shows towers but the floor fits at p95', () => {
    // six bar buildings 8 to 13 stories on 60 x 60 m lots, in the band of the towers
    const bigBars = [8, 9, 10, 11, 12, 13].map((stories, k) => {
      const l = plainLot(`B${k}`, 60, 60);
      return buildingOn(
        { ...l, block: `B${k}` },
        columnsOf(
          [rect(0, 0, 60, 14), stories],
          [rect(0, 14, 10, 40), stories],
          [rect(50, 14, 60, 40), stories]
        ),
        120
      );
    });
    const lib = makeLibrary([...rows, ...varied, ...towers, ...bigBars]);
    expect(lib.parts.some((p) => p.kind === 'tower' && p.band === 3)).toBe(true);
    const lot = plainLot('fits', 60, 60);
    const source = buildingOn(
      lot,
      columnsOf([rect(0, 0, 60, 14), 9], [rect(0, 14, 10, 40), 9], [rect(50, 14, 60, 40), 9]),
      120
    );
    let rose = 0;
    for (let homes = 40; homes <= 300; homes += 2) {
      const plan = planFrom({ lot, homes, seed: 1, library: lib }, source, false);
      if (plan.band !== 3 || ceilingOf(plan, lot, lib) < plan.floorWantedM2) continue;
      expect(
        plan.laid.some((p) => p.kind === 'tower'),
        `${homes} homes`
      ).toBe(false);
      if (plan.steps.includes('stories')) rose++;
    }
    expect(rose).toBeGreaterThan(0);
  });

  it('keeps open a light well that touches its outline', () => {
    // a 10 x 10 m square less a triangle 2 m across at x = 6 whose point touches x = 10
    const square = rect(0, 0, 10, 10);
    const well: Ring = [
      [6, 4],
      [6, 6],
      [10, 5]
    ];
    const pieces = groundPolygons([square, well]);
    expect(pieces.reduce((s, rings) => s + area(rings), 0)).toBeCloseTo(96, 6);
  });

  it('lays an attached bar too long for its range as bars end to end over its share', () => {
    // a bar over 21 of 30 m from the left side line, on a lot 100 m wide: 70 m, past the band's
    // longest, so the fewest bars of one length within it, end to end from x = 0
    const source = buildingOn(plainLot('A', 30, 40), columnsOf([rect(0, 0, 21, 12), 3]), 20);
    const lot = plainLot('attached', 100, 40);
    let checked = 0;
    for (const homes of [10, 20, 40]) {
      const input = { lot, homes, seed: 1, library };
      const longest = partRangesFor(library, bandOf(floorWanted(input)))['street-bar'].widthM[1];
      expect(longest).toBeLessThan(70);
      const bars = layOut(input, source, false)
        .filter((p) => p.kind === 'street-bar')
        .sort((a, b) => a.at.x0 - b.at.x0);
      expect(bars).toHaveLength(Math.ceil(70 / longest - 1e-9));
      expect(bars[0].at.x0).toBeCloseTo(0, 6);
      for (const [i, bar] of bars.entries()) {
        expect(bar.repeated).toBe(true);
        expect(bar.at.w).toBeCloseTo(70 / bars.length, 6);
        expect(bar.at.w).toBeLessThanOrEqual(longest + 1e-9);
        if (i) expect(bar.at.x0).toBeCloseTo(bars[i - 1].at.x0 + bars[i - 1].at.w, 6);
      }
      checked++;
    }
    expect(checked).toBe(3);
  });

  it('lays a detached house too long for its range as a row at its own gap', () => {
    // twelve houses 12 to 16 m wide, 8 m from each side line of lots 30 m deep, 2 stories: the
    // smallest band's bars are 12 to 16 m long
    const houses = Array.from({ length: 12 }, (_, k) => {
      const width = 12 + (k % 5);
      const l = plainLot(`H${k}`, width + 16, 30);
      return buildingOn({ ...l, block: `H${k}` }, columnsOf([rect(8, 3, 8 + width, 13), 2]), 2);
    });
    const lib = makeLibrary([...houses, ...varied, ...towers]);
    const [shortest, longest] = partRangesFor(lib, 0)['street-bar'].widthM;
    expect(longest).toBeLessThan(42);
    // a house 14 m wide 8 m from each side line of a lot 30 m wide, on a lot 90 m wide: its share
    // is x 24 to 66, 42 m; at its gap of 16 m two houses of (42 - 16) / 2 = 13 m fill it
    expect(shortest).toBeLessThanOrEqual(13);
    const source = buildingOn(plainLot('S', 30, 30), columnsOf([rect(8, 3, 22, 13), 2]), 2);
    const lot = plainLot('long', 90, 30);
    const bars = layOut({ lot, homes: 2, seed: 1, library: lib }, source, false)
      .filter((p) => p.kind === 'street-bar')
      .sort((a, b) => a.at.x0 - b.at.x0);
    expect(bars).toHaveLength(2);
    expect(bars[0].at.x0).toBeCloseTo(24, 6);
    expect(bars[1].at.x0 + bars[1].at.w).toBeCloseTo(66, 6);
    for (const bar of bars) expect(bar.at.w).toBeCloseTo(13, 6);
    expect(bars[1].at.x0 - (bars[0].at.x0 + bars[0].at.w)).toBeCloseTo(16, 6);
  });

  it('keeps whole a part longer than its range that is no longer than in its source', () => {
    // the widest of the L buildings on its own lot: its bar passes the band's longest
    let checked = 0;
    for (const b of varied) {
      const homes = 20;
      const input = { lot: b.lot, homes, seed: 1, library };
      const longest = partRangesFor(library, bandOf(floorWanted(input)))['street-bar'].widthM[1];
      const bar = layOut(input, b, false).filter((p) => p.kind === 'street-bar');
      const own = arrangementOf(b).parts.find((p) => p.kind === 'street-bar')!;
      if (own.box.x1 - own.box.x0 <= longest) continue;
      expect(bar).toHaveLength(1);
      expect(bar[0].repeated).toBe(false);
      expect(bar[0].at.w).toBeCloseTo(own.box.x1 - own.box.x0, 6);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('keeps a base whole under what it carries, past its longest, and names it passed', () => {
    // a one-story base 40 x 30 m carrying a street bar 10 x 12 m 3 stories of its own; on a lot
    // 130 m wide the base maps to 130 m, past the longest base (the towers' 60 m) and its own 40:
    // as copies it would be two of 65 m end to end
    const source = buildingOn(
      plainLot('carrier', 40, 40),
      boxesToMassing(
        [rect(0, 0, 40, 30)],
        [
          { ring: null, baseM: 0, topM: STORY_M },
          { ring: rect(0, 0, 10, 12), baseM: STORY_M, topM: 4 * STORY_M }
        ],
        plainLot('carrier', 40, 40).rings
      ),
      10
    );
    const lot = plainLot('wide', 130, 40);
    const input = { lot, homes: 10, seed: 1, library };
    const longest = partRangesFor(library, bandOf(floorWanted(input))).base.widthM[1];
    expect(longest).toBeLessThan(65);
    const laid = layOut(input, source, false);
    const bases = laid.filter((p) => p.kind === 'base');
    expect(bases).toHaveLength(1);
    expect(bases[0].repeated).toBe(false);
    expect(bases[0].at.x0).toBeCloseTo(0, 6);
    expect(bases[0].at.w).toBeCloseTo(130, 6);
    // the bar, 10 of 40 m, maps to 32.5 m and stands whole on the base
    const bars = laid.filter((p) => p.kind === 'street-bar');
    expect(bars).toHaveLength(1);
    expect(bars[0].parent).toBe(bases[0]);
    expect(bars[0].at.w).toBeCloseTo(32.5, 6);
    expect(planFrom(input, source, false).passed).toContain('base');
  });

  it('drops a part with no ground and says when the floor falls short', () => {
    // a block 8 x 8 m at the back right corner of a lot 30 m square, 2 stories; the lot is a
    // triangle with its corner there cut away, so the block has no ground on it
    const source = buildingOn(plainLot('corner', 30, 30), columnsOf([rect(22, 22, 30, 30), 2]), 2);
    const triangle: Ring = [
      [0, 0],
      [30, 0],
      [0, 30]
    ];
    const lot = lotOf({
      id: 'triangle',
      outer: triangle,
      rings: [triangle],
      areaM2: 450,
      streetSides: [true, false, false]
    });
    for (const homes of [1, 4, 12]) {
      const input = { lot, homes, seed: 1, library };
      expect(layOut(input, source, false)).toHaveLength(0);
      const plan = planFrom(input, source, false);
      expect(plan.laid).toHaveLength(0);
      expect(plan.floorHeldM2).toBe(0);
      expect(plan.short).toBe(true);
    }
  });

  it('cuts back in the order of rule 10 and stops within half a top plate', () => {
    const lot = plainLot('shrink', 40, 50);
    let settledCount = 0;
    let exhausted = 0;
    for (let homes = 1; homes <= 40; homes++)
      for (const seed of [1, 2, 3]) {
        const plan = planFrom({ lot, homes, seed, library }, twoWings, false);
        if (plan.steps.some((s) => (GROWTH as readonly string[]).includes(s))) continue;
        const at = plan.steps.map((s) => (SHRINK as readonly string[]).indexOf(s));
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        expect(new Set(at).size).toBe(at.length);
        expect(plan.floorHeldM2).toBeGreaterThanOrEqual(plan.floorWantedM2 - 1e-6);
        if (plan.floorHeldM2 - plan.floorWantedM2 <= plan.topPlateM2 / 2 + 1e-6) {
          settledCount++;
          continue;
        }
        // over by more than half a plate only when no step could take more
        const ranges = partRangesFor(library, plan.band);
        for (const p of storied(plan.laid)) {
          const [low] = storyLimits(ranges[p.kind].stories);
          if (p.own - 1 >= Math.max(1, low))
            expect(holdsWith(plan, lot, storyOff(p)), `${homes}/${seed} story`).toBe(false);
        }
        for (const p of plan.laid.filter((q) => !q.parent && !q.repeated)) {
          const range = lengthRangeOf(p, ranges);
          if (!range || lengthOfLaid(p) < range[0] + 0.1) continue;
          expect(holdsWith(plan, lot, endOff(p, lot)), `${homes}/${seed} end`).toBe(false);
        }
        for (const p of plan.laid.filter((q) => q.kind === 'side-wing' || q.kind === 'rear-bar'))
          expect(holdsWith(plan, lot, dropped(plan, p)), `${homes}/${seed} drop`).toBe(false);
        exhausted++;
      }
    expect(settledCount).toBeGreaterThan(0);
    expect(settledCount + exhausted).toBeGreaterThan(20);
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
      // the homes whose floor wanted is nearest its own floor and not over it: over it, growth
      // must add something (a wing at a side line repeats beside itself, rule 7)
      let best: { homes: number; miss: number } | null = null;
      for (let homes = 1; homes <= 200; homes++) {
        const miss = b.floorAreaM2 - floorWanted({ lot: b.lot, homes, seed: 1, library: lib });
        if (miss >= 0 && (!best || miss < best.miss)) best = { homes, miss };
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

/** The 40 x 50 m lot a growth sweep runs on, by the name that steers its plans. */
const SWEEP_SEEDS = [1, 2, 3, 4];

describe('parts growth sweeps', () => {
  // each lot's plans for homes 2 to 200 and four seeds, one hook to a lot and seed, shared by the
  // test that reads that lot
  const sweeps = new Map<string, { lot: Lot; bySeed: Map<number, PartsPlan[]> }>();
  for (const name of ['grow', 'back', 'yard']) {
    const lot = plainLot(name, 40, 50);
    const bySeed = new Map<number, PartsPlan[]>();
    sweeps.set(name, { lot, bySeed });
    for (const seed of SWEEP_SEEDS)
      beforeAll(() => {
        bySeed.set(
          seed,
          Array.from({ length: 199 }, (_, k) =>
            planFrom({ lot, homes: k + 2, seed, library }, twoWings, false)
          )
        );
      });
  }
  /** A lot's plans by homes then seed, with the homes and seed each was made for. */
  const sweepOf = (name: string) => {
    const { lot, bySeed } = sweeps.get(name)!;
    return {
      lot,
      plans: () =>
        Array.from({ length: 199 }, (_, k) =>
          SWEEP_SEEDS.map((seed) => ({ homes: k + 2, seed, plan: bySeed.get(seed)![k] }))
        ).flat()
    };
  };

  it('holds 796 plans on each of the three lots, 2,388 in all', () => {
    for (const name of ['grow', 'back', 'yard']) expect(sweepOf(name).plans()).toHaveLength(796);
  });

  it('grows by stretching, then repeats, then a shallower yard, then stories, then a tower', () => {
    const plans: PartsPlan[] = [];
    for (const { plan } of sweepOf('grow').plans()) {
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
    // the first plan to stretch grows no other way
    const stretchOnly = plans.find((p) => p.floorWantedM2 === first[0])!;
    expect(stretchOnly.steps.filter((s) => (GROWTH as readonly string[]).includes(s))).toEqual([
      'stretch'
    ]);
  });

  it('takes back after growth what the floor does not need', () => {
    const { lot, plans } = sweepOf('back');
    let checked = 0;
    for (const { homes, seed, plan } of plans()) {
      const grew = plan.steps.some((s) => (GROWTH as readonly string[]).includes(s));
      if (!grew || plan.steps.some((s) => s === 'repeat' || s === 'tower' || s === 'past'))
        continue;
      const ranges = partRangesFor(library, plan.band);
      // no story growth raised could come off
      for (const p of storied(plan.laid))
        if (p.own > p.part.stories)
          expect(holdsWith(plan, lot, storyOff(p)), `${homes}/${seed} ${p.kind} story`).toBe(false);
      // no bar or wing could be shorter within its range
      for (const p of plan.laid.filter((q) => !q.parent && !q.repeated)) {
        const range = lengthRangeOf(p, ranges);
        if (!range || lengthOfLaid(p) < range[0] + 0.1) continue;
        expect(holdsWith(plan, lot, endOff(p, lot)), `${homes}/${seed} ${p.kind} end`).toBe(false);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(15);
  });

  it('moves the yard only as far as the floor needs', () => {
    // the wings run back to a yard 20 m deep; lots 50 m deep in the library keep 10 m or more
    const low = rearYardLow(library, 50)!;
    expect(low).toBeGreaterThanOrEqual(10);
    const ends: number[] = [];
    for (const { plan } of sweepOf('yard').plans()) {
      if (!plan.steps.includes('yard') || plan.steps.includes('stories')) continue;
      const wings = plan.laid.filter((p) => p.kind === 'side-wing' && !p.repeated);
      ends.push(Math.max(...wings.map((p) => p.at.y0 + p.at.d)));
    }
    expect(ends.length).toBeGreaterThan(0);
    // the yard went part of the way: some wing stops well short of the shallowest yard
    expect(Math.min(...ends)).toBeLessThan(50 - low - 2);
    for (const end of ends) expect(end).toBeGreaterThan(30);
  });
});
