import type { Day } from '$lib/timelapse/time';
import type { AffordableModel } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import { OWN_ENTITY, P, drawOn, seedHash, streamOf } from '../rules/rng';
import type { StepCtx } from '../types';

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

/** Starts the sponsors' own projects that arise this month. */
export function startOwn(ctx: StepCtx): void {
  void ctx;
  throw new Error('not implemented: startOwn');
}
