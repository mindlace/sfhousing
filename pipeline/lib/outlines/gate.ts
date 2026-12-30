// What stops every step that stands on the buildings' outlines, before it reads anything else.
import { readFileSync } from 'node:fs';
import type { Lock } from '../lock.js';
import { ANSWERS_TSV, answersHash } from './answers.js';
import { OUTLINES_ID, outlinesLockProblem } from './artifact.js';

/** The hash of the table of answers a lock's outlines are held to; `fixture`: the mini's lock. */
export const answersNow = (fixture: boolean): string =>
  answersHash(readFileSync(ANSWERS_TSV[fixture ? 'fixture' : 'live'], 'utf8'));

/**
 * Why no step may read the lock's outlines, or null: it has none, or they were chosen from other
 * sources or by other answers than those of now. Every message ends with the command to run.
 */
export function outlinesRefusal(lock: Lock, fixture: boolean): string | null {
  return lock.sources.some((s) => s.id === OUTLINES_ID)
    ? outlinesLockProblem(lock, answersNow(fixture))
    : `no ${OUTLINES_ID} in the lock: run npm run pipeline -- outlines`;
}
