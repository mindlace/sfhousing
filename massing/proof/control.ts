import { cleanSolids, columnsToSolids } from '../geom/clean';
import { measureReal } from '../judge/fitted';
import type { JudgeRow } from '../judge/forest';
import { foldsFor, runStrategy } from '../judge/run';
import { scoreRows, scoreRun, type StrategyScore } from '../judge/score';
import type { Strategy } from '../strategies/types';
import { rngFor } from '../lib/rng';
import { measureVector } from '../measures';
import type { Population } from '../population/types';

/** The half of the city blocks labelled simulated: a stream per block, never a bit of a hash. */
export const controlHalf = (block: string): 0 | 1 => (rngFor('control', block)() < 0.5 ? 1 : 0);

/**
 * Real against real: in each hidden group the real buildings of half the blocks are labelled
 * simulated and the judge scores them like any strategy. Each building is one row, measured with
 * the homes its fold's library wants and its own lot. Reads about 0.50 when the judge is fair.
 * With `groups`, only those hidden groups are read.
 */
export function realControl(
  pop: Population,
  opts: { groups?: readonly number[] } = {}
): StrategyScore {
  const rows: JudgeRow[] = [];
  for (const fold of foldsFor(pop))
    for (const b of opts.groups && !opts.groups.includes(fold.group) ? [] : fold.hidden)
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

/**
 * Each hidden building sent down the path every strategy's solids take: its columns as solids,
 * the shared tidy, then the run's height field and detail level. Its source is the hidden
 * building itself, outside the library by design, so it never enters the strategy registry and
 * its guards are not read.
 */
export function copyStrategy(pop: Population): Strategy {
  const byId = new Map(pop.buildings.map((b) => [b.id, b]));
  return {
    id: 'copy',
    version: 1,
    name: 'The real building through the path',
    run: ({ lot }) => {
      const b = byId.get(lot.id);
      if (!b) return null;
      return { solids: cleanSolids(columnsToSolids(b.massing), lot.rings), sources: [b.id] };
    }
  };
}

/** The path control: the copies scored against the real buildings. Reads 0.50 when the path keeps nothing apart. */
export function pathControl(pop: Population): StrategyScore {
  const score = scoreRun(pop, runStrategy(pop, copyStrategy(pop), 0));
  return { ...score, strategy: 'real through the path' };
}
