import { log } from '$lib/timelapse/math';
import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { affordableUpTo, type AffordableBuilding } from '../../affordable';
import { ensureLot } from '../../columns';
import { miniAffordableModel } from '../../fixtures/money-mini';
import { monthFirstDay, monthLastDay } from '../../months';
import type { ParkingShift } from '../../policy/frame';
import { lotEntity, oddsStepOf, rateOf } from '../../rates';
import { P, drawOn, seedHash, streamOf } from '../../rules/rng';
import { BACKING_OWN, LOT_LIVE, type StepCtx, type World } from '../../types';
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

/**
 * The first hand month from `from` (default 2) holding an arrival for `seed`, with its arrivals.
 */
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

/** Marks each lot of `lots` live, as taken before the month. */
export function takeLots(world: World, lots: readonly number[]): void {
  for (const lot of lots) {
    const row = ensureLot(world.lots, lot, asOf); // before reading state: growing replaces it
    world.lots.state[row] = LOT_LIVE;
  }
}

/**
 * The spec's key of `lot` for the arrival (year, j) under the ctx's seed and frame, as compared:
 * log of the draw `P.OWN_LOT` at j on the lot's own stream at `year`, over the lot's weight.
 */
export function ownKey(ctx: StepCtx, lot: number, year: number, j: number): number {
  const f = ctx.frame;
  const weight = -rateOf(f.view, f.market, f.parking, lot, oddsStepOf(f));
  const stream = streamOf(seedHash(ctx.seed), lotEntity(ctx.statics, lot), year);
  return log(drawOn(stream, P.OWN_LOT, j)) / weight;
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

/**
 * The bound's reference (test-only): startOwn's scan with no bound, as it was before the bound.
 * Every lot of the city is tested for every arrival: `affordableUpTo` at the arrival's homes, then
 * with no cap, then the weight and the key; the open lot of the greatest key, the lower lot on a
 * tie, starts through `ctx.startAffordable` with `BACKING_OWN`.
 */
export function ownScan(ctx: StepCtx): void {
  const frame = ctx.frame;
  const model = frame.finance ? frame.calibration.affordable : undefined;
  if (!model) return;
  const years = [...new Set([yearOf(ctx.firstDay), yearOf(ctx.lastDay)])];
  const arrivals = years
    .flatMap((year) =>
      ownArrivals(ctx.seed, year, model.own, ctx.statics.asOf).map((a) => ({ ...a, year }))
    )
    .filter((a) => a.day >= ctx.firstDay && a.day <= ctx.lastDay)
    .sort((a, b) => a.day - b.day || a.j - b.j);
  const step = oddsStepOf(frame);
  const n = ctx.statics.parcelId.length;
  const seedH = seedHash(ctx.seed);
  for (const a of arrivals) {
    let pick = -1;
    let top = -Infinity;
    let building: AffordableBuilding | null = null;
    for (let lot = 0; lot < n; lot++) {
      const b = affordableUpTo(ctx, lot, a.homes);
      if (b === null) continue;
      if (affordableUpTo(ctx, lot, Infinity)!.units < a.homes) continue;
      const weight = -rateOf(frame.view, frame.market, frame.parking, lot, step);
      if (!(Number.isFinite(weight) && weight > 0)) continue;
      const u = drawOn(streamOf(seedH, lotEntity(ctx.statics, lot), a.year), P.OWN_LOT, a.j);
      const key = log(u) / weight;
      if (pick < 0 || key > top) {
        pick = lot;
        top = key;
        building = b;
      }
    }
    if (building === null) continue;
    ctx.startAffordable(pick, a.day, {
      backing: BACKING_OWN,
      view: frame.view,
      f: building.f,
      units: building.units,
      stories: building.stories
    });
  }
}

/** The most homes of any option of `lot` in the view's option table, before any cap. */
export function topOption(ctx: StepCtx, lot: number): number {
  const t = ctx.frame.view.pre.choice.t;
  let top = 0;
  for (let j = t.offset[lot]; j < t.offset[lot + 1]; j++) top = Math.max(top, t.homes[j]);
  return top;
}
