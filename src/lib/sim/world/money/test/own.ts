import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { ensureLot } from '../../columns';
import { miniAffordableModel } from '../../fixtures/money-mini';
import { monthFirstDay, monthLastDay } from '../../months';
import type { ParkingShift } from '../../policy/frame';
import { LOT_LIVE, type World } from '../../types';
import { ownArrivals, type OwnArrival } from '../own';
import { cityModel } from './city';
import { asOf, statics } from './hand';

// The own-projects unit's test helper: test values (tier 4), never dataset figures.

/** The calendar year of `day`. */
export function yearOf(day: Day): number {
  return new Date(day * 86_400_000).getUTCFullYear();
}

/** `cityModel()` with `own` laid on the mini model's `own`. */
export function ownModel(own: Partial<AffordableModel['own']>): AffordableModel {
  return cityModel({ own: { ...miniAffordableModel().own, ...own } });
}

/** The arrivals of model month `month` of the hand timeline for `seed`, in day then j order. */
export function monthArrivals(
  seed: number,
  own: AffordableModel['own'],
  month: number
): OwnArrival[] {
  const first = monthFirstDay(asOf, month);
  const last = monthLastDay(asOf, month);
  const years = [...new Set([yearOf(first), yearOf(last)])];
  return years
    .flatMap((y) => ownArrivals(seed, y, own, asOf))
    .filter((a) => a.day >= first && a.day <= last)
    .sort((a, b) => a.day - b.day || a.j - b.j);
}

/** The first hand month from `from` (default 2) holding an arrival for `seed`, with its arrivals. */
export function monthWithArrival(
  seed: number,
  own: AffordableModel['own'],
  from = 2
): { month: number; arrivals: OwnArrival[] } {
  for (let month = from; month < from + 240; month++) {
    const arrivals = monthArrivals(seed, own, month);
    if (arrivals.length > 0) return { month, arrivals };
  }
  throw new Error(`monthWithArrival: no arrival for seed ${seed} in 240 months`);
}

/** Marks every hand lot but those of `keep` live, so only `keep` can be free. */
export function closeAllBut(world: World, keep: readonly number[]): void {
  const l = world.lots;
  for (let lot = 0; lot < statics.parcelId.length; lot++) {
    if (keep.includes(lot)) continue;
    const row = ensureLot(l, lot, asOf); // before reading l.state: growing replaces it
    l.state[row] = LOT_LIVE;
  }
}

/**
 * A parking shift of -Infinity on every hand lot but those of `keep` (each lot its own zone), so
 * their market start rate is 0; the lots of `keep` have no shift.
 */
export function zeroExcept(keep: readonly number[]): ParkingShift {
  const zeroed = (lot: number) => !keep.includes(lot);
  return {
    shift: (lot) => (zeroed(lot) ? -Infinity : 0),
    zoneOf: (lot) => lot,
    indexInZone: () => 0,
    zoneLots: (zone) => Int32Array.of(zone),
    zoneKey: (zone) => (zeroed(zone) ? `own-zero:${zone}` : null)
  };
}
