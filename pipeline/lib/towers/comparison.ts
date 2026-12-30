// The comparison a shape file keeps (`scripts/assay score` writes it): how far today's shape and the
// file's are from the same points, the hashes that say what was compared, when it is out of date, and
// which of the two is drawn. Nothing here reads the LiDAR.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../lock.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
import { shapeFileName } from './drawn.js';
import { reviewHashes, type ReviewHashes } from './review-hashes.js';
import { isReviewed, outsideHash, reviewFallback, type Fallback } from './review.js';
import { shapeHash, type Comparison, type ReviewedPatch, type ShapeFile } from './shape.js';
import type { RawFiles, TowerSite } from './site.js';

const sha256 = (value: unknown): string =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');

/** sha256 of the pieces drawn today: each one's lot, number and mesh, in order. */
export function todayHash(
  pieces: readonly Pick<ArtifactPiece, 'parcelId' | 'ordinal' | 'mesh'>[]
): string {
  const hash = createHash('sha256');
  for (const { parcelId, ordinal, mesh } of pieces) {
    const { vertices, indices } = solidToBlobs(mesh);
    hash.update(canonicalJson([parcelId, ordinal, vertices.length, indices.length]));
    hash.update(vertices);
    hash.update(indices);
  }
  return hash.digest('hex');
}

/** A place that a review lists, as it is found again: by its kind, its size and its bounds. */
export type ListedPlace = Pick<ReviewedPatch, 'kind' | 'areaM2' | 'bounds'>;

/**
 * The places that the file's review lists: `trees`, those it excuses as a tree, whose points count
 * for neither shape, and all `others`. None when the review is old, as its places may be gone.
 */
export function placesOf(
  file: ShapeFile,
  now: ReviewHashes
): Record<'trees' | 'others', ListedPlace[]> {
  const { excused = [], unexplained = [] } = (isReviewed(file, now) && file.review) || {};
  const isTree = ({ named }: ReviewedPatch) => named?.what === 'tree';
  const listed = (places: ReviewedPatch[]) =>
    places.map(({ kind, areaM2, bounds }) => ({ kind, areaM2, bounds }));
  return {
    trees: listed(excused.filter(isTree)),
    others: listed([...excused.filter((place) => !isTree(place)), ...unexplained])
  };
}

/** What a comparison of the file would be held to now. */
export function comparisonHashes(
  o: Pick<RawFiles, 'byName' | 'lidarLockPath'>,
  file: ShapeFile,
  site: TowerSite,
  today: readonly ArtifactPiece[]
): Comparison['hashes'] {
  const now = reviewHashes(o, file, site);
  return {
    shape: now.shape,
    today: todayHash(today),
    points: now.points,
    trees: sha256(placesOf(file, now).trees)
  };
}

/** What each hash of a comparison stands for, as `score --stale` and `solids` name it. */
const HELD_TO: Readonly<Record<keyof Comparison['hashes'], string>> = {
  shape: 'its shape',
  today: "today's mesh",
  points: 'the source of its points',
  trees: 'the trees that its review excuses'
};

/** Why the file has to be scored again, or null when its comparison is in date. */
export function staleComparison(file: ShapeFile, now: Comparison['hashes']): string | null {
  const { comparison } = file;
  if (!comparison) return 'not scored';
  const held = Object.keys(HELD_TO) as (keyof Comparison['hashes'])[];
  const changed = held.filter((of) => comparison.hashes[of] !== now[of]).map((of) => HELD_TO[of]);
  return changed.length ? `scored before a change of ${changed.join(' and ')}` : null;
}

export interface Drawn {
  /** Null when the file's shape is drawn. */
  fallback: Fallback | null;
  why: string;
}

/**
 * Which of the two shapes is drawn, by the review and the comparison. `worse` keeps today's, and an
 * owner's `draw` that is in date draws the file's. For any other the file's has to be closer to the
 * points on the walls and on the roofs, and a tie is not closer. With no wall error, on a building
 * too low for one, the roofs alone decide. Whether the comparison is in date is `staleComparison`'s
 * question.
 */
export function drawnShape(file: ShapeFile): Drawn {
  const { comparison, review } = file;
  const worse = reviewFallback(file);
  if (worse) return { fallback: worse, why: worse.why };
  if (!comparison) throw new Error(`${shapeFileName(file)}: not scored`);
  const now = {
    shape: shapeHash(file),
    outside: outsideHash(file),
    points: comparison.hashes.points
  };
  if (review?.verdict === 'draw' && review.by === 'owner' && isReviewed(file, now))
    return { fallback: null, why: `the owner said draw on ${review.date}` };
  const { today, model } = comparison;
  const wallWins = model.wallM === null || today.wallM === null || model.wallM < today.wallM;
  const lost = [wallWins ? '' : 'wall', model.roofM < today.roofM ? '' : 'roof']
    .filter(Boolean)
    .join(' and ');
  if (!lost) return { fallback: null, why: "it is closer to the points than today's shape" };
  const why = `it is no closer to the points than today's shape on its ${lost} error`;
  return { fallback: { fallback: 'score', why }, why };
}

/** An error as `score` and tower-report print it, metres. */
export const describeError = (metres: number | null): string => metres?.toFixed(3) ?? 'none';

/** The wall and the roof errors of both shapes. */
export const describeErrors = ({ today, model }: Pick<Comparison, 'today' | 'model'>): string =>
  Object.entries({ today, model })
    .map(([of, { wallM, roofM }]) => `${of} ${describeError(wallM)} / ${describeError(roofM)}`)
    .join(', ');

/** Which points the errors rest on. */
export const describePoints = ({ points, trees }: Pick<Comparison, 'points' | 'trees'>): string =>
  trees
    ? `${points} points, ${trees.points} more left out as trees at ${trees.places} ` +
      `${trees.places === 1 ? 'place' : 'places'} that the review excuses`
    : `${points} points`;
