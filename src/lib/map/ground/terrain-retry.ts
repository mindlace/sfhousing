// When a terrain request that failed before any heights came is made again.
const WAITS_MS: readonly number[] = [1000, 3000, 9000];
/** pmtiles' words for a file that is not there. */
const MISSING = /\b404\b/;

/** The wait before the terrain is asked for again, having been asked `asked` times more; null: give up. */
export function terrainWaitMs(
  asked: number,
  message: string,
  waits: readonly number[] = WAITS_MS
): number | null {
  return MISSING.test(message) ? null : (waits[asked] ?? null);
}
