import { columnsToSolids } from '../geom/clean';
import { STORY_M, type Massing } from '../geom/massing';
import type { JudgeRow } from '../judge/forest';
import type { StrategyRun } from '../judge/run';
import type { RowScores } from '../judge/score';
import { rngFor } from '../lib/rng';
import { syntheticPopulation } from '../test/fixtures';
import type { Population } from '../population/types';
import type { StrategyId } from '../strategies/types';

/** The four strategies' ids, as the runs on disk name them. */
export const STRATEGY_IDS: StrategyId[] = ['today', 'refit', 'pieces', 'parts'];

const bounds = (m: Massing): { width: number; depth: number; topM: number } => {
  const points = m.columns.flatMap((c) => c.rings.flat());
  return {
    width: Math.max(...points.map((p) => p[0])),
    depth: Math.max(...points.map((p) => p[1])),
    topM: Math.max(...m.columns.map((c) => c.topM))
  };
};

/**
 * A strategy's building on a synthetic lot: a front bar across the real building's width, of a
 * depth and height that differ by strategy, so it is never the real building's shape.
 */
export function simulatedOn(m: Massing, strategyIndex: number): Massing {
  const { width, depth, topM } = bounds(m);
  const barDepth = Math.max(4, Math.round(depth * (0.45 + 0.1 * strategyIndex)));
  return {
    columns: [
      {
        rings: [
          [
            [0, 0],
            [width, 0],
            [width, barDepth],
            [0, barDepth]
          ]
        ],
        topM: topM + (strategyIndex + 1) * STORY_M
      }
    ]
  };
}

/** A run of each strategy over every synthetic building, each lot a valid building. */
export function syntheticRuns(pop: Population, ids: string[] = STRATEGY_IDS): StrategyRun[] {
  return ids.map((strategy, index) => ({
    strategy,
    version: 1,
    source: pop.source,
    detail: pop.detail,
    populationKey: pop.key,
    seed: 0,
    groups: [0, 1, 2, 3, 4],
    lots: pop.buildings.map((b) => {
      const massing = simulatedOn(b.massing, index);
      return {
        lotId: b.id,
        homes: b.homesRoll,
        output: { solids: columnsToSolids(massing), sources: [] },
        error: null,
        invalidReason: null,
        ms: 1,
        massing,
        triangles: null,
        openEdges: null,
        pinchedEdges: null,
        description: null
      };
    })
  }));
}

/** The synthetic population with runs of the four strategies on it. */
export function pairsFixture(count = 300): { pop: Population; runs: StrategyRun[] } {
  const pop = syntheticPopulation(count);
  return { pop, runs: syntheticRuns(pop) };
}

/**
 * A stand-in score per run: a real and a simulated row for every building, each scored at
 * random but the simulated side raised by the strategy's index, so the judge orders them.
 */
export function scoresOf(pop: Population, runs: StrategyRun[]): RowScores[] {
  return runs.map((run, index) => {
    const rng = rngFor('scores-of', run.strategy);
    const rows: JudgeRow[] = pop.buildings.flatMap((b) =>
      ([0, 1] as const).map((label) => ({
        id: b.id,
        block: b.lot.block,
        band: b.band,
        era: b.era,
        label,
        x: Float64Array.of(label, b.floorAreaM2)
      }))
    );
    const scores = Float64Array.from(rows, (row) => rng() + row.label * 0.1 * (index + 1));
    return {
      strategy: run.strategy,
      source: pop.source,
      detail: pop.detail,
      populationKey: pop.key,
      rows,
      scores
    };
  });
}
