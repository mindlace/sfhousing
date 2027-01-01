// Which of a building's two shapes the map draws, the plain one that a program makes or the one of
// its file, in the words of this page's readers. The rule is `drawnShape`'s, which `solids` asks too.
// Its own words are older; they stay, as their files are in the code hash of the locked solids.
import { describeErrors, drawnShape, staleComparison } from '../lib/towers/comparison.js';
import { reviewFallback, trianglesFallback, type Fallback } from '../lib/towers/review.js';
import type { Comparison, ShapeFile } from '../lib/towers/shape.js';

export interface DrawnTold {
  drawn: 'the model' | 'the plain shape';
  /** Every reason against the model; none when it is drawn. */
  against: Fallback[];
  /** Why the model is drawn, or the reasons against it. */
  why: string;
}

/** What is drawn of a file that has a comparison, by its review and that comparison. */
export function drawnTold(file: ShapeFile & { comparison: Comparison }): DrawnTold {
  const { fallback, why } = drawnShape(file);
  const inWords = (text: string) =>
    text.replace(/^it is /, 'the model is ').replace("today's shape", 'the plain shape');
  const against = [fallback, trianglesFallback(file.comparison.model.triangles)]
    .filter((one) => one !== null)
    // the why of `worse` is a reviewer's own
    .map((one) => (one.fallback === 'score' ? { ...one, why: inWords(one.why) } : one));
  return against.length
    ? { drawn: 'the plain shape', against, why: against.map((one) => one.why).join('; ') }
    : { drawn: 'the model', against, why: inWords(why) };
}

/** The wall and the roof errors of both shapes. */
export const errorsTold = (comparison: Comparison): string =>
  describeErrors(comparison).replace(/^today /, 'plain ');

/** Why a file has to be scored again, or null when its comparison is in date. */
export const staleTold = (file: ShapeFile, now: Comparison['hashes']): string | null =>
  staleComparison(file, now)?.replace("today's mesh", 'the plain shape') ?? null;

/** The line of a packet that says which of the two the map draws: `now` is what a score is held to. */
export function drawnLine(file: ShapeFile, now: Comparison['hashes']): string {
  const { bid, comparison } = file;
  // no score brings back a model that its review calls worse
  const worse = reviewFallback(file);
  if (worse) return `The map draws the plain shape: ${worse.why}`;
  const settles = `scripts/assay score ${bid} settles it`;
  if (!comparison)
    return `Which of the two the map draws is open, as nobody has scored it: ${settles}`;
  const { drawn, why } = drawnTold({ ...file, comparison });
  const stale = staleTold(file, now);
  return stale
    ? `By its last score the map draws ${drawn}: ${why}. That is old, ${stale}: ${settles}`
    : `The map draws ${drawn}: ${why}`;
}
