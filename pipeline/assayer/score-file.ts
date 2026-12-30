// What was measured of a tower's two shapes, put into its file and said in a line.
import type { Duck } from '../lib/duck.js';
import { pastFallback, spaceOf } from '../lib/towers/boundary.js';
import {
  comparisonHashes,
  describeErrors,
  describePoints,
  drawnShape,
  staleComparison,
  placesOf,
  type ListedPlace
} from '../lib/towers/comparison.js';
import { shapeMesh } from '../lib/towers/join.js';
import { reviewHashes } from '../lib/towers/review-hashes.js';
import { describeDrawn, isReviewed, trianglesFallback } from '../lib/towers/review.js';
import {
  parseShapeFile,
  shapeFileName,
  type Comparison,
  type ShapeErrors,
  type ShapeFile
} from '../lib/towers/shape.js';
import { replacedBy, siteOf, todayPieces, type RawFiles } from '../lib/towers/site.js';
import { Refused } from './buildings.js';
import { replaceShape } from './review-file.js';

type MeasuredErrors = Omit<ShapeErrors, 'roofM'> & { roofM: number | null };

/** The measures of today's shape and the file's; null for an error no point measured. */
export interface Measured {
  points: number;
  versions: Record<'today' | 'model', MeasuredErrors>;
}

/** What a score takes of a file before anything is measured. */
export interface ScoreHeld {
  /** What makes its comparison out of date; null when nothing does, or it was not asked. */
  why: string | null;
  /** The places whose points are to be left out. */
  trees: ListedPlace[];
  /** All others of the review, which no tree may be mistaken for. */
  others: ListedPlace[];
}

const hashesNow = async (o: RawFiles, db: Duck, file: ShapeFile): Promise<Comparison['hashes']> => {
  const bids = replacedBy(file);
  const site = await siteOf(db, file.bid, bids);
  return comparisonHashes(o, file, site, await todayPieces(db, o, [file.bid, ...bids]));
};

export async function scoreHeld(
  o: RawFiles,
  db: Duck,
  file: ShapeFile,
  stale: boolean
): Promise<ScoreHeld> {
  if (stale) {
    const why = staleComparison(file, await hashesNow(o, db, file));
    return { why, trees: [], others: [] };
  }
  const site = await siteOf(db, file.bid, replacedBy(file));
  return { why: null, ...placesOf(file, reviewHashes(o, file, site)) };
}

/** Why no point of a building was left out as a tree. */
function whyAllCount(o: RawFiles, file: ShapeFile, site: Awaited<ReturnType<typeof siteOf>>) {
  if (!file.review) return 'nobody has reviewed it';
  if (!isReviewed(file, reviewHashes(o, file, site))) return 'its review is old';
  return file.review.excused ? 'its review excuses no tree' : 'its review lists no places';
}

/**
 * Puts what was measured into the file, unless it is a dry run, and gives both errors, what of the
 * points was left out and what is drawn, with every reason against the model: one line.
 */
export async function writeScore(
  o: RawFiles,
  db: Duck,
  given: {
    towersDir: string;
    name: string;
    text: string;
    measured: Measured;
    trees: Comparison['trees'];
    dryRun: boolean;
  }
): Promise<string> {
  const { towersDir, name, text, measured, trees, dryRun } = given;
  const file = parseShapeFile(text, name);
  const errorsOf = (of: 'today' | 'model'): ShapeErrors => {
    const { wallM, roofM, triangles } = measured.versions[of];
    if (roofM === null) {
      const whose = of === 'today' ? "today's" : "the model's";
      throw new Refused(`${name}: no point measures ${whose} roofs: no score`, 1);
    }
    return { wallM, roofM, triangles };
  };
  const site = await siteOf(db, file.bid, replacedBy(file));
  const beyond = pastFallback(await shapeMesh(file), spaceOf(site, file.frame));
  if (beyond) throw new Refused(`${name}: ${beyond.why}: no score`, 1);
  const comparison: Comparison = {
    hashes: await hashesNow(o, db, file),
    points: measured.points,
    trees,
    today: errorsOf('today'),
    model: errorsOf('model')
  };
  const scored: ShapeFile = { ...file, comparison };
  if (!dryRun) replaceShape(towersDir, file, scored, 'scored');

  const { fallback, why } = drawnShape(scored);
  const against = [fallback, trianglesFallback(comparison.model.triangles)];
  const said = against.filter((f) => f !== null).map((f) => `${f.fallback}: ${f.why}`);
  const which = trees ? '' : `, all points count: ${whyAllCount(o, file, site)}`;
  return (
    `${shapeFileName(file)}: wall / roof error in metres on ${describePoints(comparison)}${which}; ` +
    `${describeErrors(comparison)}; draws ${describeDrawn(said.length ? 'today' : 'model')}: ` +
    (said.join('; ') || why)
  );
}
