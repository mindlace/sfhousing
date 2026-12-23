// When a request for one of the ground's files that failed is made again: the terrain's
// (terrain-retry.ts) and ground.bin's (mesh/worker-core.ts). Apart from terrain-retry.ts, whose
// waits a browser spec replaces: a module so replaced cannot be loaded in the mesh worker.

/** pmtiles' words, and the mesh worker's, for a file that is not there. */
const MISSING = /\b404\b/;

/** The wait before a file is asked for again, having been asked `asked` times more; null: give up. */
export function retryWaitMs(
  asked: number,
  message: string,
  waits: readonly number[]
): number | null {
  return MISSING.test(message) ? null : (waits[asked] ?? null);
}
