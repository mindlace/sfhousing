/**
 * Today's public money on the start's calendar. Every fund, programme and round of the engine is
 * dated from the day of its dataset on, so unmoved there would be none in the years replayed: each
 * day moves back by the same whole years, and no amount and no rule changes. The limits on what one
 * application may ask are dated from 2019 and move alike.
 */

import type { SimInput } from '../../src/lib/sim/world/input/types';
import type { Day } from '../../src/lib/timelapse/time';
import type { RoundsModel } from '../../src/lib/timelapse/types';
import { shiftYears } from '../lib/days';
import { dayOf, isoOf } from './days';

type Money = NonNullable<SimInput['finance']>;

/** `years` is negative to move back. What a fund holds before `asOf` it holds on `asOf`. */
export function movedMoney(money: Money, years: number, asOf: Day): Money {
  const moved = (day: Day): Day => dayOf(shiftYears(isoOf(day), years));
  const orNone = (day: Day | null): Day | null => (day === null ? null : moved(day));
  const rounds = (model: RoundsModel): RoundsModel => ({
    ...model,
    programmes: model.programmes.map((p) => ({
      ...p,
      recorded: p.recorded.map(moved),
      caps: p.caps.map((cap) => ({ ...cap, from: moved(cap.from) }))
    }))
  });
  return {
    ...money,
    pools: money.pools.map((pool) => ({
      ...pool,
      inflows: pool.inflows.map((inflow) =>
        inflow.kind === 'once'
          ? { ...inflow, day: Math.max(asOf, moved(inflow.day)) }
          : { ...inflow, from: moved(inflow.from), to: orNone(inflow.to) }
      )
    })),
    programmes: money.programmes.map((p) => ({ ...p, from: moved(p.from), to: orNone(p.to) })),
    off: money.off.map((span) => ({ ...span, from: moved(span.from), to: orNone(span.to) })),
    ...(money.rounds ? { rounds: rounds(money.rounds) } : {})
  };
}
