import type { Day } from '$lib/timelapse/time';
import { drawOn, P, roundEntity, streamOf } from './rng';

/**
 * Whether the row's application to pool `pool`'s round of `day` wins at `odds`, on the row's own
 * stream.
 *
 * Tier 4. The rule is the model's own (rounds-engine spec, "The outcome"): one future, a round's
 * outcome is a draw on the project's seeded stream.
 */
export function wins(stream: number, pool: string, day: Day, odds: number): boolean {
  return drawOn(streamOf(stream, roundEntity(pool), day), P.ROUND, 0) < odds;
}
