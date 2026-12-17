import { beforeAll, describe, expect, it } from 'vitest';
import { splitHoles } from '../geom/clean';
import { storiesOf } from '../geom/grid';
import { STORY_M, type Massing, type Solid } from '../geom/massing';
import { area } from '../geom/rings';
import { rngFor } from '../lib/rng';
import type { ShapeSource } from '../population/types';
import type { Strategy } from '../strategies/types';
import { rect, syntheticPopulation } from '../test/fixtures';
import { auc } from './auc';
import { runStrategy, type StrategyRun } from './run';
import {
  compare,
  emptyGuards,
  neighbourCopy,
  scoreRun,
  unfitOf,
  type StrategyScore
} from './score';

const pop = syntheticPopulation();
const byId = new Map(pop.buildings.map((b) => [b.id, b]));

/** A massing as solids standing on the ground, one per hole-free piece of each column. */
const solidsOf = (m: Massing, extraStories = 0): Solid[] =>
  m.columns.flatMap((column) =>
    splitHoles(column.rings).map((ring) => {
      const topM = column.topM + extraStories * STORY_M;
      return { ring, bottomM: 0, topM, stories: storiesOf(topM) };
    })
  );

/** The test-only seam: the oracle reads the hidden building of the lot it is given. */
const oracle: Strategy = {
  id: 'oracle',
  name: 'oracle',
  run: ({ lot }) => ({ solids: solidsOf(byId.get(lot.id)!.massing), sources: [] })
};

/** The whole lot at the height that gives the floor the library wants for the homes. */
const slab: Strategy = {
  id: 'slab',
  name: 'slab',
  run: ({ lot, homes, seed, library }) => {
    const floor = homes * library.floorPerHome.forHomes(homes, rngFor('slab', seed));
    const stories = Math.max(1, Math.round(floor / lot.areaM2));
    return {
      solids: [{ ring: lot.outer, bottomM: 0, topM: stories * STORY_M, stories }],
      sources: []
    };
  }
};

const strategy = (id: string, run: Strategy['run']): Strategy => ({ id, name: id, run });

/** A column from x0 to x0 + 8 m and from the street to `depth`, `stories` high. */
const column = (x0: number, depth: number, stories: number) => ({
  rings: [rect(x0, 0, x0 + 8, depth)],
  topM: stories * STORY_M
});

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const bandAuc = (score: StrategyScore, band: number): number => {
  const idx = score.rows.map((_, i) => i).filter((i) => score.rows[i].band === band);
  return auc(
    idx.map((i) => score.scores[i]),
    idx.map((i) => score.rows[i].label)
  );
};

describe('scoreRun', () => {
  let oracleScore: StrategyScore;
  let slabRun: StrategyRun;
  let slabScore: StrategyScore;
  beforeAll(() => {
    oracleScore = scoreRun(pop, runStrategy(pop, oracle, 1));
    slabRun = runStrategy(pop, slab, 1);
    slabScore = scoreRun(pop, slabRun);
  });

  it('scores the oracle near 0.5 and the slab near 1 on a synthetic population', () => {
    expect(oracleScore.tellingApart.headline.estimate).toBeCloseTo(0.5, 1);
    for (const band of oracleScore.tellingApart.byBand) expect(band.estimate).toBeCloseTo(0.5, 1);
    expect(slabScore.tellingApart.headline.estimate).toBeGreaterThan(0.95);
    expect(slabScore.tellingApart.headline.low).toBeGreaterThan(0.9);
    // the oracle's buildings are the real ones: each real one has a simulated one as close as
    // its nearest real one; the slab's are all alike
    expect(oracleScore.variety.estimate).toBe(1);
    expect(slabScore.variety.estimate).toBeLessThan(0.2);
    expect(oracleScore.rows).toHaveLength(2 * pop.buildings.length);
    expect(oracleScore.guards.nothing).toBe(0);
    expect(oracleScore.unfit).toEqual([]);
  });

  it('takes the headline as the plain mean of the four bands', () => {
    // the slab on the smallest lots (band 0 lots are at most 10 x 25 m), the oracle elsewhere:
    // band 0 near 1, the others near 0.5, so the mean of the bands is near 0.625
    const mixed = strategy('mixed', (input) =>
      input.lot.areaM2 <= 250 ? slab.run(input) : oracle.run(input)
    );
    const score = scoreRun(pop, runStrategy(pop, mixed, 1));
    const bands = [0, 1, 2, 3].map((band) => bandAuc(score, band));
    score.tellingApart.byBand.forEach((interval, band) =>
      expect(interval.estimate).toBeCloseTo(bands[band], 12)
    );
    const mean = bands.reduce((sum, value) => sum + value, 0) / 4;
    expect(score.tellingApart.headline.estimate).toBeCloseTo(mean, 12);
    expect(bands[0]).toBeGreaterThan(0.95);
    expect(score.tellingApart.headline.estimate).toBeGreaterThan(0.575);
    expect(score.tellingApart.headline.estimate).toBeLessThan(0.675);
  });

  it('leaves floor area, height and density out of the score without size', () => {
    // the real building two stories taller: only floor area, height and density differ
    const taller = strategy('taller', ({ lot }) => ({
      solids: solidsOf(byId.get(lot.id)!.massing, 2),
      sources: []
    }));
    const score = scoreRun(pop, runStrategy(pop, taller, 1));
    expect(score.tellingApart.headline.estimate).toBeGreaterThan(0.9);
    expect(score.withoutSize.headline.estimate).toBeCloseTo(0.5, 1);
    for (const band of score.withoutSize.byBand) expect(band.estimate).toBeCloseTo(0.5, 1);
  });

  it('names coverage among the giveaways of the slab with both medians in words', () => {
    const coverage = slabScore.giveaways.find((g) => g.measure === 'coverage');
    expect(coverage).toBeDefined();
    // every real building is one column of whole metres on a lot of whole metres: its coverage
    // is its footprint over the lot
    const realMedian = median(
      pop.buildings.map((b) => area(b.massing.columns[0].rings) / b.lot.areaM2)
    );
    expect(coverage!.realMedian).toBeCloseTo(realMedian, 9);
    expect(coverage!.simulatedMedian).toBe(1);
    expect(coverage!.separation).toBeGreaterThan(0.95);
    expect(coverage!.words).toBe(
      `covers 100% of the lot; real ones: covers ${Math.round(realMedian * 100)}% of the lot`
    );
    expect(slabScore.giveaways).toHaveLength(5);
    for (const g of slabScore.giveaways)
      expect(['logLotArea', 'logHomes', 'hasNeighbours']).not.toContain(g.measure);
    const separations = slabScore.giveaways.map((g) => g.separation);
    expect(separations).toEqual([...separations].sort((a, b) => b - a));
  });

  it('marks unfit above 2% invalid lots and above twice the real floor-per-home rate', () => {
    const base = { ...emptyGuards(), lots: 100, realModern: 50, realFloorPerHomeOutside: 5 };
    // 2 of 100 invalid is 2%, not above it; real buildings fall outside at 10%, twice is 20%
    expect(unfitOf({ ...base, invalid: 2, floorPerHomeOutside: 20 })).toEqual([]);
    expect(unfitOf({ ...base, invalid: 3 })).toEqual(['3 of 100 lots invalid (3.0%, over 2%)']);
    expect(unfitOf({ ...base, floorPerHomeOutside: 21 })).toEqual([
      'floor per home outside the 5th to 95th percentile on 21.0% of buildings, ' +
        'over twice the real 10.0%'
    ]);
    // the rate is over the lots that gave a building
    expect(unfitOf({ ...base, nothing: 10, floorPerHomeOutside: 19 })).toHaveLength(1);
  });

  it('counts a source outside the library as invalid', () => {
    const foreign = strategy('foreign', (input) => ({
      ...oracle.run(input)!,
      sources: [input.lot.id]
    }));
    const score = scoreRun(pop, runStrategy(pop, foreign, 1));
    expect(score.guards.foreignSources).toBe(pop.buildings.length);
    expect(score.guards.invalid).toBe(pop.buildings.length);
    expect(score.unfit[0]).toMatch(/^300 of 300 lots invalid/);

    const cited = strategy('cited', (input) => ({
      ...oracle.run(input)!,
      sources: [input.library.buildings[0].id]
    }));
    const fair = scoreRun(pop, runStrategy(pop, cited, 1));
    expect(fair.guards.foreignSources).toBe(0);
    expect(fair.guards.invalid).toBe(0);
  });

  it('counts a copy of the building next door', () => {
    // the building on the left, moved onto the lot: a shape taken from a neighbour
    const nextDoor = strategy('next-door', ({ lot }) => {
      const left = lot.neighbours.columns.find((c) => c.rings[0].every(([x]) => x <= 0))!;
      const width = -Math.min(...left.rings[0].map(([x]) => x));
      const ring = left.rings[0].map(([x, y]): [number, number] => [x + width, y]);
      return {
        solids: [{ ring, bottomM: 0, topM: left.topM, stories: storiesOf(left.topM) }],
        sources: []
      };
    });
    const score = scoreRun(pop, runStrategy(pop, nextDoor, 1));
    expect(score.guards.neighbourCopies).toBe(pop.buildings.length);
    expect(oracleScore.guards.neighbourCopies).toBe(0);
    expect(score.guards.realNeighbourCopies).toBe(0);
    expect(slabScore.guards.neighbourCopies).toBe(0);

    // within one story still counts; two stories off does not
    const beside = { neighbours: { columns: [column(-8, 20, 5)] }, neighbourLots: ['A'] };
    const moved = (stories: number): Massing => ({ columns: [column(0, 20, stories)] });
    expect(neighbourCopy(moved(6), beside)).toBe(true);
    expect(neighbourCopy(moved(7), beside)).toBe(false);
    // 95% of the built cells: 8 x 21 holds 8 cells the neighbour lacks, 4.8%; 8 x 22, 9.1%
    const longer = (depth: number): Massing => ({ columns: [column(0, depth, 5)] });
    expect(neighbourCopy(longer(21), beside)).toBe(true);
    expect(neighbourCopy(longer(22), beside)).toBe(false);
  });

  it('does not count a small house that fits inside a larger one next door', () => {
    // 8 x 10 m inside the 8 x 20 m house beside it: all of its cells match, half of the other's
    const beside = { neighbours: { columns: [column(-8, 20, 5)] }, neighbourLots: ['A'] };
    expect(neighbourCopy({ columns: [column(0, 10, 5)] }, beside)).toBe(false);
    // 8 x 19 m covers 19 of the other's 20 rows of cells, 95%: not over it
    expect(neighbourCopy({ columns: [column(0, 19, 5)] }, beside)).toBe(false);
  });

  it('counts an exact copy of the one next door, one adjoining lot at a time', () => {
    // two houses side by side, A next to the lot and B beyond it, alike: a copy of A matches all
    // of A, though only half of the two together
    const two = {
      neighbours: {
        columns: [column(-8, 20, 5), { ...column(-8, 20, 5), rings: [rect(-16, 0, -8, 20)] }]
      },
      neighbourLots: ['A', 'B']
    };
    expect(neighbourCopy({ columns: [column(0, 20, 5)] }, two)).toBe(true);
    // the same two columns as one lot: the copy is half of it
    expect(
      neighbourCopy({ columns: [column(0, 20, 5)] }, { ...two, neighbourLots: ['A', 'A'] })
    ).toBe(false);
  });
  it('flags only a building beyond the 99th percentile as odd', () => {
    // one lot gets a 2 x 2 m needle of 40 stories; every other lot its own real building
    const needle = strategy('needle', (input) =>
      input.lot.id === 'L0001'
        ? {
            solids: [{ ring: rect(0, 0, 2, 2), bottomM: 0, topM: 40 * STORY_M, stories: 40 }],
            sources: []
          }
        : oracle.run(input)
    );
    const score = scoreRun(pop, runStrategy(pop, needle, 1));
    expect(score.odd).toEqual({ flagged: ['L0001'], of: pop.buildings.length });
    expect(oracleScore.odd).toEqual({ flagged: [], of: pop.buildings.length });
  });

  it('refuses to compare scores from different sources or detail levels', () => {
    expect(() => compare(slabScore, { ...oracleScore, detail: 'flat-6.2m-40m2' })).toThrow(
      /detail/
    );
    expect(() =>
      compare(slabScore, { ...oracleScore, source: 'meshes' as unknown as ShapeSource })
    ).toThrow(/source/);
    // the slab is told apart far more often: the second, the oracle, is ahead
    expect(compare(slabScore, oracleScore).verdict).toBe('second ahead');
    expect(compare(oracleScore, slabScore).verdict).toBe('first ahead');
  });

  it('gives the same score twice for the same run', () => {
    const again = runStrategy(pop, slab, 1);
    const withoutTimes = (run: StrategyRun) => run.lots.map(({ ms: _ms, ...rest }) => rest);
    expect(withoutTimes(again)).toEqual(withoutTimes(slabRun));
    expect(scoreRun(pop, slabRun)).toEqual(slabScore);
  });
});
