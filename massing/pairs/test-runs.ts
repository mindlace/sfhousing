import { columnsToSolids } from '../geom/clean';
import { STORY_M, type Massing } from '../geom/massing';
import type { StrategyRun } from '../judge/run';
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
    source: pop.source,
    detail: pop.detail,
    populationKey: pop.key,
    seed: 0,
    lots: pop.buildings.map((b) => {
      const massing = simulatedOn(b.massing, index);
      return {
        lotId: b.id,
        homes: b.homesRoll,
        output: { solids: columnsToSolids(massing), sources: [] },
        error: null,
        invalidReason: null,
        ms: 1,
        massing
      };
    })
  }));
}

/** The synthetic population with runs of the four strategies on it. */
export function pairsFixture(count = 300): { pop: Population; runs: StrategyRun[] } {
  const pop = syntheticPopulation(count);
  return { pop, runs: syntheticRuns(pop) };
}
