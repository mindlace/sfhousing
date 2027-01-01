// What a review's packet needs of the shape files: the hashes it is held to, what the file says of
// itself, and the neighbours' shapes that stand on the same ground, to be drawn beside this one.
import type { Duck } from '../lib/duck.js';
import { endsTheRun } from '../lib/towers/made.js';
import { shapeMesh } from '../lib/towers/join.js';
import { reviewHashes, type ReviewHashes } from '../lib/towers/review-hashes.js';
import { parseShapeFile, toFrame, type ShapeFile, type ShapeGuess } from '../lib/towers/shape.js';
import { replacedBy, siteOf, type RawFiles } from '../lib/towers/site.js';
import { readShape } from './buildings.js';
import { cornersOf } from './corners.js';
import { toCity } from './plans.js';
import { groundsOf } from './shared-ground.js';

/** What `review-hold` answers. */
export interface ReviewHeld {
  hashes: ReviewHashes;
  outside: { part: string; why: string }[];
  guesses: ShapeGuess[];
  sources: string[];
  /** The building's own, which a packet under another name hides. */
  name?: string;
}

export async function reviewHold(
  o: RawFiles,
  db: Duck,
  { name, text }: { name: string; text: string }
): Promise<ReviewHeld> {
  const file = parseShapeFile(text, name);
  const site = await siteOf(db, file.bid, replacedBy(file));
  return {
    hashes: reviewHashes(o, file, site),
    outside: file.outside ?? [],
    guesses: file.guesses,
    sources: file.sources,
    name: file.name?.text
  };
}

/**
 * The corners of the shapes in the files of those names, in the frame of this file and over its
 * ground; none of a file that cannot be read or joined as it is now, which others write.
 */
export async function reviewBeside(
  db: Duck,
  {
    towersDir,
    name,
    text,
    names
  }: { towersDir: string; name: string; text: string; names: string[] }
): Promise<Float64Array[]> {
  const file = parseShapeFile(text, name);
  const { groundM } = await siteOf(db, file.bid, replacedBy(file));
  const made: Float64Array[] = [];
  for (const other of names) made.push(await cornersIn(db, file, groundM, towersDir, other));
  return made;
}

async function cornersIn(
  db: Duck,
  file: ShapeFile,
  groundM: number,
  towersDir: string,
  name: string
): Promise<Float64Array> {
  let other: ShapeFile;
  let corners: Float64Array;
  try {
    other = readShape(towersDir, name);
    corners = cornersOf(await shapeMesh(other));
  } catch (error) {
    if (endsTheRun(error)) throw error;
    return new Float64Array();
  }
  const grounds = await groundsOf(db, [other.bid]);
  const higherM = (grounds.get(other.bid) ?? groundM) - groundM;
  for (let i = 0; i < corners.length; i += 3) {
    const [x, y] = toFrame(file.frame, toCity(other.frame, [corners[i], corners[i + 1]]));
    corners.set([x, y, corners[i + 2] + higherM], i);
  }
  return corners;
}
