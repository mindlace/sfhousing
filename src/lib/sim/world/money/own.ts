import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { affordableUpTo, type AffordableBuilding } from '../affordable';
import { dayOf } from '../dates';
import { oddsStepOf, rateOf } from '../rates';
import { OWN_ENTITY, P, drawOn, seedHash, streamOf } from '../rules/rng';
import { BACKING_OWN, type StepCtx } from '../types';

/** One sponsor's own project arising: its day, its index j in its year, and its homes. */
export interface OwnArrival {
  day: Day;
  j: number;
  homes: number;
}

/**
 * The arrivals of calendar `year` for run seed `seed`, in day order then j, leaving out those
 * dated on or before `asOf`. A function of (seed, year, own, asOf) only.
 *
 * Tiers: the count per year and the sizes are C1's `own` (its provenance); an even day within the
 * year is the model's own (tier 4). Indices j are drawn before the cut, so cutting at `asOf`
 * keeps the same j values and never renumbers.
 */
export function ownArrivals(
  seed: number,
  year: number,
  own: AffordableModel['own'],
  asOf: Day
): OwnArrival[] {
  const stream = streamOf(seedHash(seed), OWN_ENTITY, year);
  const whole = Math.floor(own.perYear);
  const count = whole + (drawOn(stream, P.OWN_COUNT, 0) < own.perYear - whole ? 1 : 0);
  if (count > 0 && own.homes.length === 0) {
    throw new Error('ownArrivals: own.homes is empty, so a project has no size to draw');
  }
  const first = dayOf(year, 1, 1);
  const daysInYear = dayOf(year + 1, 1, 1) - first;
  const out: OwnArrival[] = [];
  for (let j = 0; j < count; j++) {
    const day = first + Math.floor(drawOn(stream, P.OWN_DAY, j) * daysInYear);
    const homes = own.homes[Math.floor(drawOn(stream, P.OWN_HOMES, j) * own.homes.length)];
    if (day > asOf) out.push({ day, j, homes });
  }
  return out.sort((a, b) => a.day - b.day || a.j - b.j);
}

/** The calendar year of `day`. */
function yearOf(day: Day): number {
  return new Date(day * 86_400_000).getUTCFullYear();
}

/**
 * System: starts the sponsors' own projects that arise this month (E5).
 *
 * The arrivals are `ownArrivals` of the calendar years of `firstDay` and `lastDay`, those from
 * `firstDay` to `lastDay`, in day then j order. For each, a lot is open when `affordableUpTo`
 * gives a building of at most the arrival's homes, the lot's largest affordable building
 * (`affordableUpTo` with no cap) holds at least those homes, and its market start rate in the
 * month's frame (`-rateOf`, the rate of starting; `rateOf` gives the log-survival rate) is a finite
 * number above 0. The lot is the first, in lot order, whose running weight exceeds `u` times the
 * total, `u` the draw `P.OWN_LOT` at index j on `streamOf(seedHash(seed), OWN_ENTITY, year)` (the
 * last open lot on rounding). It starts on the arrival's day through `startAffordable` with
 * `BACKING_OWN` and the building `affordableUpTo` gave. The open lots are found again for each
 * arrival, so a lot an earlier arrival took is no longer free. An arrival with no open lot is
 * dropped. Nothing with no finance or no affordable model.
 *
 * Tiers: the weight by market start odds is tier 2, an inference (two of the four on record began
 * as market-rate designs), listed in the docs as a limit; the rest is tier 4, the model's own.
 */
export function startOwn(ctx: StepCtx): void {
  const frame = ctx.frame;
  const model = frame.finance ? frame.calibration.affordable : undefined;
  if (!model) return;
  const asOf = ctx.statics.asOf;
  const years = [...new Set([yearOf(ctx.firstDay), yearOf(ctx.lastDay)])];
  const arrivals = years
    .flatMap((year) => ownArrivals(ctx.seed, year, model.own, asOf).map((a) => ({ ...a, year })))
    .filter((a) => a.day >= ctx.firstDay && a.day <= ctx.lastDay)
    .sort((a, b) => a.day - b.day || a.j - b.j);
  if (arrivals.length === 0) return;

  const step = oddsStepOf(frame);
  const n = ctx.statics.parcelId.length;
  for (const a of arrivals) {
    const lots: number[] = [];
    const buildings: AffordableBuilding[] = [];
    const weights: number[] = [];
    let total = 0;
    for (let lot = 0; lot < n; lot++) {
      const building = affordableUpTo(ctx, lot, a.homes);
      if (building === null) continue;
      if (affordableUpTo(ctx, lot, Infinity)!.units < a.homes) continue;
      const weight = -rateOf(frame.view, frame.market, frame.parking, lot, step);
      if (!(Number.isFinite(weight) && weight > 0)) continue;
      lots.push(lot);
      buildings.push(building);
      weights.push(weight);
      total += weight;
    }
    if (lots.length === 0) continue;
    const u = drawOn(streamOf(seedHash(ctx.seed), OWN_ENTITY, a.year), P.OWN_LOT, a.j);
    let pick = lots.length - 1;
    let running = 0;
    for (let i = 0; i < weights.length; i++) {
      running += weights[i];
      if (running > u * total) {
        pick = i;
        break;
      }
    }
    const b = buildings[pick];
    ctx.startAffordable(lots[pick], a.day, {
      backing: BACKING_OWN,
      view: frame.view,
      f: b.f,
      units: b.units,
      stories: b.stories
    });
  }
}
