import { retryWaitMs } from './retry';

// When a terrain request that failed before any heights came is made again.
const WAITS_MS: readonly number[] = [1000, 3000, 9000];

/** The wait before the terrain is asked for again, having been asked `asked` times more; null: give up. */
export function terrainWaitMs(
  asked: number,
  message: string,
  waits: readonly number[] = WAITS_MS
): number | null {
  return retryWaitMs(asked, message, waits);
}
