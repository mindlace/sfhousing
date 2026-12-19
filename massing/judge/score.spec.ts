import { beforeAll, describe, expect, it } from 'vitest';
import { splitHoles } from '../geom/clean';
import { storiesOf } from '../geom/grid';
import { floorAreaM2, STORY_M, type Massing, type Solid } from '../geom/massing';
import type { Ring } from '../geom/frame';
import { area } from '../geom/rings';
import { rngFor } from '../lib/rng';
import { measureVector } from '../measures';
import { bandOf, ERAS, type Population, type ShapeSource } from '../population/types';
import type { Strategy } from '../strategies/types';
import { rect, SKEW_SHIFT_M, syntheticPopulation } from '../test/fixtures';
import { auc } from './auc';
import { DISTANCE_MEASURES, distanceBetween, homesWanted, measureReal } from './fitted';
import type { JudgeRow } from './forest';
import { realControl } from '../proof/control';
import { groupOf } from '../population/sample';
import { reportMarkdown } from './report';
import { foldsFor, runStrategy, type StrategyRun } from './run';
import {
  compare,
  emptyGuards,
  neighbourCopy,
  NOTHING_SCORE,
  oneHeightGroundM2,
  oneHeightOver,
  scoreRows,
  scoreRun,
  sameGroups,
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
  version: 1,
  run: ({ lot }) => ({ solids: solidsOf(byId.get(lot.id)!.massing), sources: [] })
};

/** The whole lot at the height that gives the floor the library wants for the homes. */
const slab: Strategy = {
  id: 'slab',
  name: 'slab',
  version: 1,
  run: ({ lot, homes, seed, library }) => {
    const floor = homes * library.floorPerHome.forHomes(homes, rngFor('slab', seed));
    const stories = Math.max(1, Math.round(floor / lot.areaM2));
    return {
      solids: [{ ring: lot.outer, bottomM: 0, topM: stories * STORY_M, stories }],
      sources: []
    };
  }
};

const strategy = (id: string, run: Strategy['run']): Strategy => ({
  id,
  name: id,
  version: 1,
  run
});

/** A column from x0 to x0 + 8 m and from the street to `depth`, `stories` high. */
const column = (x0: number, depth: number, stories: number) => ({
  rings: [rect(x0, 0, x0 + 8, depth)],
  topM: stories * STORY_M
});

/** Each hidden building's real row, with every measure, in its fold's order. */
const realRows = (population = pop): JudgeRow[] =>
  foldsFor(population).flatMap((fold) =>
    fold.hidden.map((b) => ({
      id: b.id,
      block: b.lot.block,
      band: b.band,
      era: b.era,
      label: 0 as const,
      x: measureVector(measureReal(b, fold.library.floorPerHome))
    }))
  );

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

/** The real columns of each lot as solids: a strategy that reads about 0.50. */
const copyLike: Strategy = oracle;

/** The copy-like run on every group and its score, made once for the whole file. */
let copyLikeAll: { run: StrategyRun; score: StrategyScore } | undefined;
const copyLikeOnAll = () => {
  if (!copyLikeAll) {
    const run = runStrategy(pop, copyLike, 0);
    copyLikeAll = { run, score: scoreRun(pop, run) };
  }
  return copyLikeAll;
};

describe('scoring on one group', () => {
  let one: StrategyScore;
  let all: StrategyScore;
  let allRun: StrategyRun;
  beforeAll(() => {
    one = scoreRun(pop, runStrategy(pop, copyLike, 0, { groups: [0] }));
    ({ run: allRun, score: all } = copyLikeOnAll());
  });

  it('scores a one-group run on its own group', () => {
    expect(one.groups).toEqual([0]);
    expect(new Set(one.rows.map((r) => groupOf(byId.get(r.id)!.lot.block)))).toEqual(new Set([0]));
    expect(all.groups).toEqual([0, 1, 2, 3, 4]);
  });

  it('reads a run file with no groups as all five', () => {
    const old = { ...allRun, groups: undefined } as unknown as StrategyRun;
    expect(scoreRun(pop, old).groups).toEqual([0, 1, 2, 3, 4]);
  });

  it('refuses to compare or report scores of different groups', () => {
    expect(() => compare(one, all)).toThrow(/groups/);
    expect(() => reportMarkdown([one, all], pop)).toThrow(/groups/);
    expect(() => reportMarkdown([one], pop, realControl(pop, { groups: [0] }))).not.toThrow();
    expect(() => reportMarkdown([one], pop, realControl(pop))).toThrow(/groups/);
    expect(reportMarkdown([one], pop, realControl(pop, { groups: [0] }))).toContain('group 0');
  });

  it('names the groups in the error', () => {
    expect(() => sameGroups([{ groups: [0] }, { groups: undefined }] as never)).toThrow(
      'scores of groups 0 and 0,1,2,3,4 are never compared'
    );
  });
});

/** The strategy, giving nothing on the lots named. */
const nothingOn = (inner: Strategy, ids: Set<string>): Strategy => ({
  ...inner,
  run: (input) => (ids.has(input.lot.id) ? null : inner.run(input))
});

const tenLots = new Set(
  foldsFor(pop)
    .flatMap((fold) => fold.hidden.map((b) => b.id))
    .slice(0, 10)
);

describe('a lot given nothing', () => {
  let given: StrategyScore;
  let gaveUp: StrategyScore;
  beforeAll(() => {
    given = copyLikeOnAll().score;
    gaveUp = scoreRun(pop, runStrategy(pop, nothingOn(copyLike, tenLots), 0));
  });

  it('scores a lot given nothing as told apart for certain', () => {
    const marked = gaveUp.rows.flatMap((r, i) => (r.nothing ? [i] : []));
    expect(marked).toHaveLength(10);
    expect(marked.every((i) => gaveUp.scores[i] === NOTHING_SCORE)).toBe(true);
    expect(gaveUp.rows.filter((r) => r.label === 0)).toHaveLength(given.rows.length / 2);
    expect(gaveUp.tellingApart.headline.estimate).toBeGreaterThan(
      given.tellingApart.headline.estimate
    );
    expect(gaveUp.guards.nothing).toBe(10);
  });

  it('scores a run with a building on every lot exactly as before', () => {
    const viaRun = given;
    const viaRows = scoreRows(pop, viaRun.rows, { strategy: 'copy-like' });
    expect(Array.from(viaRun.scores)).toEqual(Array.from(viaRows.scores));
    expect(viaRun.rows.some((r) => r.nothing)).toBe(false);
  });

  it('leaves marked rows out of variety, odd, sameness and giveaways', () => {
    const withoutThem = scoreRows(
      pop,
      gaveUp.rows.filter((r) => !r.nothing),
      { strategy: 'x' }
    );
    expect(gaveUp.variety.estimate).toBeCloseTo(withoutThem.variety.estimate, 12);
    expect(gaveUp.giveaways).toEqual(withoutThem.giveaways);
    expect(gaveUp.odd.of).toBe(withoutThem.odd.of);
  });
});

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
    // 95% of the built ground: 8 x 21 holds 8 m² the neighbour lacks, 4.8%; 8 x 22, 9.1%
    const longer = (depth: number): Massing => ({ columns: [column(0, depth, 5)] });
    expect(neighbourCopy(longer(21), beside)).toBe(true);
    expect(neighbourCopy(longer(22), beside)).toBe(false);
  });

  it('reads the ground at the most common story count, the fewer stories on a tie', () => {
    const m: Massing = { columns: [column(0, 10, 2), column(8, 30, 5), column(16, 5, 7)] };
    expect(oneHeightGroundM2(m)).toBeCloseTo(240, 6);
    const tie: Massing = { columns: [column(0, 10, 3), column(8, 10, 2)] };
    expect(oneHeightGroundM2(tie)).toBeCloseTo(80, 6);
    expect(oneHeightGroundM2({ columns: [] })).toBe(0);
  });

  it("counts a one-story slab over its band's real one-height ground per home, no real one", () => {
    const library = foldsFor(pop)[0].library;
    for (const b of library.buildings)
      expect(oneHeightOver(b.massing, homesWanted(b, library.floorPerHome), library), b.id).toBe(
        false
      );
    // one story over the whole of the largest lot, for two homes
    const lot = [...pop.buildings].sort((a, b) => b.lot.areaM2 - a.lot.areaM2)[0].lot;
    const slab: Massing = { columns: [{ rings: [lot.outer], topM: STORY_M }] };
    expect(oneHeightOver(slab, 2, library)).toBe(true);
    // the same ground at its real homes' floor in stories is not counted for many homes
    expect(oneHeightOver(slab, 1000, library)).toBe(false);
    // a band with no library building has no maximum: nothing in it is counted
    const band = bandOf(floorAreaM2(slab));
    const without = { ...library, buildings: library.buildings.filter((b) => b.band !== band) };
    expect(oneHeightOver(slab, 2, without)).toBe(false);
  });

  it('counts one-height slabs for each strategy and for real buildings under the same test', () => {
    const flat = strategy('flat', ({ lot }) => ({
      solids: [{ ring: lot.outer, bottomM: 0, topM: STORY_M, stories: 1 }],
      sources: []
    }));
    const score = scoreRun(pop, runStrategy(pop, flat, 1));
    expect(score.guards.oneHeightOver).toBeGreaterThan(0);
    // the oracle's buildings are the real ones: the same count on both sides
    const oracleCount = oracleScore.guards.oneHeightOver;
    expect(oracleCount).toBeTypeOf('number');
    expect(oracleCount).toBe(oracleScore.guards.realOneHeightOver);
    expect(score.guards.oneHeightOver).toBeGreaterThan(oracleCount!);
    expect(score.guards.realOneHeightOver).toBe(oracleScore.guards.realOneHeightOver);
  });

  it('counts a copy of a narrow house wherever it falls, also on a skewed street', () => {
    // a 25 ft house moved across by its own width, at every tenth of a metre of phase; on the
    // skewed street its sides lean as the lot's do
    const width = 7.62;
    for (const lean of [0, SKEW_SHIFT_M / 35])
      for (let tenth = 0; tenth < 10; tenth++) {
        const house = (x0: number, y0 = 0): Ring => [
          [x0, y0],
          [x0 + width, y0],
          [x0 + width + 20 * lean, y0 + 20],
          [x0 + 20 * lean, y0 + 20]
        ];
        const phase = tenth / 10;
        const beside = {
          neighbours: { columns: [{ rings: [house(phase - width)], topM: 3 * STORY_M }] },
          neighbourLots: ['A']
        };
        const copy = (x0: number, y0 = 0, stories = 3): Massing => ({
          columns: [{ rings: [house(x0, y0)], topM: stories * STORY_M }]
        });
        expect(neighbourCopy(copy(phase), beside)).toBe(true);
        // set back from the street, still the same building
        expect(neighbourCopy(copy(phase, 1.3), beside)).toBe(true);
        // tops two stories apart are not a copy
        expect(neighbourCopy(copy(phase, 0, 5), beside)).toBe(false);
      }
  });

  it('does not count a small house that fits inside a larger one next door', () => {
    // 8 x 10 m inside the 8 x 20 m house beside it: all of its ground matches, half of the other's
    const beside = { neighbours: { columns: [column(-8, 20, 5)] }, neighbourLots: ['A'] };
    expect(neighbourCopy({ columns: [column(0, 10, 5)] }, beside)).toBe(false);
    // 8 x 19 m covers 95% of the other's ground: not over it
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

  describe('sameness over pairs of one side, of one fold, within 200 m', () => {
    // every simulated building is one of two far apart: a pair is a near copy when both are
    // the same one; each lot a little larger than the one before, so no two real buildings are
    // alike and the near-copy distance is above zero
    const distinct: Population = {
      ...pop,
      key: 'synthetic-distinct',
      buildings: pop.buildings.map((b, k) => ({
        ...b,
        lot: { ...b.lot, areaM2: b.lot.areaM2 * (1 + k / 1000) }
      }))
    };
    const kind = new Map<string, boolean>();
    const rows: JudgeRow[] = [];
    let score: StrategyScore;
    let oneKind: StrategyScore;
    beforeAll(() => {
      const distinctRows = realRows(distinct);
      for (const fold of foldsFor(distinct)) {
        const { scaler, nearCopy } = fold.library;
        const bySize = [...fold.hidden].sort((a, b) => a.floorAreaM2 - b.floorAreaM2);
        const [first, second] = [bySize[0], bySize[bySize.length - 1]].map((b) =>
          measureVector(measureReal(b, fold.library.floorPerHome))
        );
        const [firstNear, secondNear] = [bySize[0], bySize[bySize.length - 1]].map((b) =>
          measureVector(measureReal(b, fold.library.floorPerHome), DISTANCE_MEASURES)
        );
        expect(nearCopy.distance).toBeGreaterThan(0);
        expect(distanceBetween(firstNear, secondNear, scaler)).toBeGreaterThanOrEqual(
          nearCopy.distance
        );
        const hidden = new Set(fold.hidden.map((b) => b.id));
        for (const row of distinctRows.filter((r) => hidden.has(r.id))) {
          // by side of the city and by fold, so other folds' pairs and farther ones differ
          const b = distinct.buildings.find((building) => building.id === row.id)!;
          const isFirst = b.lot.centre7131[0] < 600 !== (b.group % 2 === 0);
          kind.set(row.id, isFirst);
          rows.push(row, { ...row, label: 1, x: isFirst ? first : second });
        }
      }
      score = scoreRows(distinct, rows, { strategy: 'two kinds' });
      // one kind only: every pair is a near copy in every draw
      oneKind = scoreRows(
        distinct,
        rows.map((row) =>
          row.label === 1 ? { ...row, x: rows.find((r) => r.label === 1)!.x } : row
        ),
        { strategy: 'one kind' }
      );
    });
    const share = (radius: number, sameFold: boolean): number => {
      let pairs = 0;
      let near = 0;
      for (let a = 0; a < distinct.buildings.length; a++)
        for (let b = a + 1; b < distinct.buildings.length; b++) {
          const [p, q] = [distinct.buildings[a], distinct.buildings[b]];
          if (sameFold && p.group !== q.group) continue;
          const [px, py] = p.lot.centre7131;
          const [qx, qy] = q.lot.centre7131;
          if (Math.hypot(px - qx, py - qy) > radius) continue;
          pairs++;
          if (kind.get(p.id) === kind.get(q.id)) near++;
        }
      return near / pairs;
    };

    it('counts sameness over pairs of one side, of one fold, within 200 m', () => {
      expect(score.sameness.simulated.estimate).toBeCloseTo(share(200, true), 12);
      // the judge's own interval over blocks, around the share: the two kinds are mixed in blocks
      const { low, high, skipped } = score.sameness.simulated;
      expect(low).toBeLessThan(share(200, true));
      expect(high).toBeGreaterThan(share(200, true));
      expect(skipped).toBe(0);
    });

    it('reads 1 to 1 when every simulated building is one kind, the real side unchanged', () => {
      expect(oneKind.sameness.simulated).toEqual({ estimate: 1, low: 1, high: 1, skipped: 0 });
      // the real side is the same in both runs: its interval too
      expect(oneKind.sameness.real).toEqual(score.sameness.real);
      expect(score.sameness.real.low).toBeLessThanOrEqual(score.sameness.real.estimate);
      expect(score.sameness.real.high).toBeGreaterThanOrEqual(score.sameness.real.estimate);
    });

    it('is moved by the rules: other folds’ pairs or a wider radius would differ', () => {
      expect(Math.abs(share(200, false) - share(200, true))).toBeGreaterThan(0.01);
      expect(Math.abs(share(400, true) - share(200, true))).toBeGreaterThan(0.01);
    });
  });

  it('tells apart by era', () => {
    // 1990 to 2022 gets one building copied everywhere; the older eras their own real one
    const rows: JudgeRow[] = [];
    const real = realRows();
    const stamp = real[0].x;
    for (const row of real)
      rows.push(row, { ...row, label: 1, x: row.era === '1990-2022' ? stamp : row.x });
    const score = scoreRows(pop, rows, { strategy: 'by era' });
    expect(score.byEra['1990-2022'].estimate).toBeGreaterThan(0.9);
    for (const era of ERAS.filter((e) => e !== '1990-2022'))
      expect(score.byEra[era].estimate).toBe(0.5);
  });

  it('reads about 0.5 for variety and telling apart, real against real', () => {
    // half the blocks, by hash, stand in for simulated: both sides are real buildings
    const rows = realRows().map((row) => ({
      ...row,
      label: (rngFor('variety-spec', row.block)() < 0.5 ? 1 : 0) as 0 | 1
    }));
    expect(rows.filter((row) => row.label === 1).length).toBeGreaterThan(100);
    expect(rows.filter((row) => row.label === 0).length).toBeGreaterThan(100);
    const score = scoreRows(pop, rows, { strategy: 'real against real' });
    expect(Math.abs(score.variety.estimate - 0.5)).toBeLessThan(0.1);
    expect(Math.abs(score.tellingApart.headline.estimate - 0.5)).toBeLessThan(0.1);
  });

  it('compares runs of different seeds but not of different populations', () => {
    const other = scoreRun(pop, runStrategy(pop, slab, 2));
    expect(compare(other, slabScore).verdict).toBe('too close to call');
    expect(() => compare(slabScore, { ...oracleScore, populationKey: 'another' })).toThrow(
      /population/
    );
  });
});
