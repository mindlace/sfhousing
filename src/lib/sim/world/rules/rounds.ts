import type { Day } from '$lib/timelapse/time';

/** Whether the row's application to pool `pool`'s round of `day` wins at `odds`, on the row's own stream. */
export function wins(stream: number, pool: string, day: Day, odds: number): boolean {
  void [stream, pool, day, odds];
  throw new Error('not implemented: wins');
}
