/** Runs an engine once a seed, from one start state through the market, and measures each run. */

import type {
  CityState,
  Engine,
  EngineState,
  Market,
  MeasureContext,
  Month,
  ReplayedHistory
} from '../lib/form';
import { runsOf, type Runs } from '../score/score';

export const SEEDS: number[] = Array.from({ length: 100 }, (_, i) => i + 1);

/** An engine threw, or gave a history that cannot be scored. */
export class EngineFailed extends Error {}

function freeze(value: unknown): void {
  if (value === null || typeof value !== 'object') return;
  for (const held of Object.values(value)) freeze(held);
  Object.freeze(value);
}

/**
 * The start state an engine gets: a copy, frozen, so that no seed changes the start of the next. It
 * is without the lots' `outline`, false for those retired since, and `onRoll`: most lots that are
 * not on the first roll, of 2007, were redrawn in the two years before it.
 */
function givenTo(start: CityState): EngineState {
  const given = structuredClone({
    ...start,
    lots: start.lots.map(({ outline: _outline, onRoll: _onRoll, ...lot }) => lot)
  });
  freeze(given);
  return given;
}

/**
 * `market` gives a market not yet asked: each seed gets its own. `each` is shown every run's
 * history, which is not kept.
 */
export function runEngine(o: {
  engine: Engine;
  start: CityState;
  market: () => Market;
  months: number;
  seeds: number[];
  context: MeasureContext;
  each?: (history: ReplayedHistory) => void;
}): Runs {
  const { engine, context } = o;
  const start = givenTo(o.start);
  // The seed at work and the last month it asked for, to name in a failure.
  let seed = 0;
  let asked: Month | null = null;
  const failed = (cause: unknown): EngineFailed => {
    const when = asked === null ? '' : `, last month asked for ${asked}`;
    const said = cause instanceof Error ? cause.message : String(cause);
    return new EngineFailed(`engine ${engine.id}, seed ${seed}${when}: ${said}`, { cause });
  };
  function* histories() {
    for (seed of o.seeds) {
      const market = o.market();
      asked = null;
      const watched: Market = {
        month(at, city) {
          asked = at;
          return market.month(at, city);
        }
      };
      const history: ReplayedHistory = engine.run(start, watched, o.months, seed);
      if (history.from > context.from || history.until < context.until) {
        throw new Error(
          `its history runs from ${history.from} to ${history.until}, ` +
            `not over ${context.from} to ${context.until}`
        );
      }
      o.each?.(history);
      yield history;
    }
  }
  // The histories are made as they are measured, so a failure of either is of the seed at work.
  try {
    return runsOf(engine.id, histories(), context, engine.sameEveryRun);
  } catch (cause) {
    throw failed(cause);
  }
}
