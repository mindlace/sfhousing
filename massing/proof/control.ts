import { measureReal } from '../judge/fitted';
import type { JudgeRow } from '../judge/forest';
import { foldsFor } from '../judge/run';
import { scoreRows, type StrategyScore } from '../judge/score';
import { rngFor } from '../lib/rng';
import { measureVector } from '../measures';
import type { Population } from '../population/types';

/** The half of the city blocks labelled simulated: a stream per block, never a bit of a hash. */
export const controlHalf = (block: string): 0 | 1 => (rngFor('control', block)() < 0.5 ? 1 : 0);

/**
 * Real against real: in each hidden group the real buildings of half the blocks are labelled
 * simulated and the judge scores them like any strategy. Each building is one row, measured with
 * the homes its fold's library wants and its own lot. Reads about 0.50 when the judge is fair.
 */
export function realControl(pop: Population): StrategyScore {
  const rows: JudgeRow[] = [];
  for (const fold of foldsFor(pop))
    for (const b of fold.hidden)
      rows.push({
        id: b.id,
        block: b.lot.block,
        band: b.band,
        era: b.era,
        label: controlHalf(b.lot.block),
        x: measureVector(measureReal(b, fold.library.floorPerHome))
      });
  return scoreRows(pop, rows, { strategy: 'real against real' });
}
