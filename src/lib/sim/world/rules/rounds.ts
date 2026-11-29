import type { Day } from '$lib/timelapse/time';
import { drawOn, P, roundEntity, streamOf } from './rng';

/** Whether the row's application to pool `pool`'s round of `day` wins at `odds`, on the row's own stream. */
export function wins(stream: number, pool: string, day: Day, odds: number): boolean {
  return drawOn(streamOf(stream, roundEntity(pool), day), P.ROUND, 0) < odds;
}
