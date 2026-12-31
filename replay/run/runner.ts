/** Runs an engine once a seed, from one start state through the market, and measures each run. */

import { officeLawOf } from '../law/office-rules';
import { duringRun, refuse } from '../lib/during-run';
import type {
  CityState,
  Engine,
  EngineState,
  Laws,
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
 * is without the counts, which tell how much is known only from later, and without the lots'
 * `outline`, false for those retired since, and `onRoll`: most lots that are not on the first roll,
 * of 2007, were redrawn in the two years before it.
 */
function givenTo({ counts: _counts, ...start }: CityState): EngineState {
  const given = structuredClone({
    ...start,
    lots: start.lots.map(({ outline: _outline, onRoll: _onRoll, ...lot }) => lot)
  });
  freeze(given);
  return given;
}

/** The law up to the month `reached` gives, null while the market has not been asked. */
const lawsTo = (reached: () => Month | null): Laws => ({
  officeLaw(at) {
    const last = reached();
    if (last === null || at > last) {
      const so = last === null ? 'has not been asked' : `has been asked only to ${last}`;
      refuse(`asked for the law of ${at}, but the market ${so}`);
    }
    const law = officeLawOf(at);
    if (!law) throw new Error(`there was no limit on offices in ${at}`);
    return law;
  }
});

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
      // The last month the market gave: one it refused is not one it has come to.
      let given: Month | null = null;
      const watched: Market = {
        month(at, city) {
          asked = at;
          const conditions = market.month(at, city);
          given = at;
          return conditions;
        }
      };
      const laws = lawsTo(() => given);
      const history = duringRun(() => engine.run(start, watched, o.months, seed, laws));
      if (history instanceof Promise) throw new Error('its run may not be async');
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
