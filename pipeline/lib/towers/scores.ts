// The scores a shape file keeps (`towers score` writes them): the hashes that say what was scored,
// when a score is old, and whether the file's shape is drawn. Nothing here reads the LiDAR.
import { createHash } from 'node:crypto';
import { TOWERS } from '../../solids-config.js';
import { canonicalJson } from '../lock.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
import type { ModelFallback } from './pieces.js';
import {
  shapeFileName,
  shapeHash,
  type Point2,
  type ShapeFile,
  type ShapeScores,
  type VersionScore
} from './shape.js';

export type { ShapeScores, VersionScore };

type Ring = Point2[];

/**
 * In the points hash. The other hashes see a file's text and today's mesh, not the code, so raise
 * this when a change to the code can change a score: the mesh a file makes (solids.ts, join.ts), or
 * the point set or a measure (sfh_towers, `pastFootprint` in check.ts). A test here and one in
 * sfh_towers' suite pin both on made shapes.
 */
export const SCORE_RULES = 4;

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

/**
 * sha256 of what decides the points besides the shapes: the survey (`lidar`, the `entryHash` of its
 * lock entry), where the building stands in it, the ground around it, and the rules.
 */
export function pointsHash(i: {
  lidar: string;
  shift: Point2;
  groundM: number;
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[] }[];
}): string {
  const { lidar, shift, groundM, footprint } = i;
  const neighbours = i.neighbours.map(({ bid, rings }) => ({ bid, rings }));
  const of = { rules: SCORE_RULES, lidar, shift, groundM, footprint, neighbours };
  return createHash('sha256').update(canonicalJson(of)).digest('hex');
}

/** Why the file has to be scored again, or null when its scores are in date. */
export function staleScores(
  file: ShapeFile,
  now: { today: string; points: string }
): string | null {
  if (!file.scores) return 'not scored';
  const { hashes } = file.scores;
  const changed = [
    hashes.shape !== shapeHash(file) && 'its shape',
    hashes.today !== now.today && "today's mesh",
    hashes.points !== now.points && 'the source of its points'
  ].filter((what) => what !== false);
  return changed.length ? `scored before a change of ${changed.join(' and ')}` : null;
}

export interface Drawn {
  /** Today's shape or the file's, at every zoom. */
  drawn: 'today' | 'model';
  why: string;
}

/** An error as `score` and tower-report print it, metres. */
export const describeError = (metres: number | null): string => metres?.toFixed(3) ?? 'none';

/** What is drawn, as `score` and tower-report say it. */
export const describeDrawn = (drawn: Drawn['drawn']): string =>
  drawn === 'model' ? 'the model' : "today's shape";

/**
 * Which of the two the scores have drawn. The file's shape has to be closer to the LiDAR than
 * today's on the walls and on the roofs, and a tie is not closer; an accepted landmark does not
 * compete. With no wall error, on a building too low for one, the roofs alone decide. Whether the scores are in date is `staleScores`' question.
 */
export function drawnVersions(file: ShapeFile): Drawn {
  if (file.accepted !== undefined)
    return { drawn: 'model', why: `a landmark accepted by ${file.accepted}` };
  if (!file.scores) throw new Error(`${shapeFileName(file)}: not scored`);
  const { today, model } = file.scores;
  const wallWins = model.wallM === null || today.wallM === null || model.wallM < today.wallM;
  const lost = [wallWins ? '' : 'wall', model.roofM < today.roofM ? '' : 'roof']
    .filter(Boolean)
    .join(' and ');
  return lost
    ? { drawn: 'today', why: `it is no closer than today's shape on its ${lost} error` }
    : { drawn: 'model', why: "it is closer than today's shape" };
}

/** A reason a model is not drawn, and what a person is told of it. */
export interface Fallback {
  fallback: ModelFallback;
  why: string;
}

/**
 * The two reasons that the LiDAR's points decide: today's shape is then the better one, and the
 * dataset may be published with it. Any other is a fault in the file or the code: V43 fails on it.
 */
export const POINTS_FALLBACKS: readonly ModelFallback[] = ['score', 'support'];

/** The checks that need no more than a number: null for a model that passes. */
export const trianglesFallback = (triangles: number): Fallback | null =>
  triangles > TOWERS.triangles
    ? { fallback: 'triangles', why: `${triangles} triangles, ${TOWERS.triangles} at most` }
    : null;

/** `spareM`: how far over the limit is still at it, where the measure is not the file's own. */
export const pastFallback = (pastSpaceM: number, spareM: number): Fallback | null =>
  pastSpaceM > TOWERS.pastFootprintM + spareM
    ? {
        fallback: 'past',
        why: `${pastSpaceM.toFixed(2)} m past its lots and footprint, ${TOWERS.pastFootprintM} m at most`
      }
    : null;

/** Whether points stand by the walls past the footprint; an accepted landmark is not asked. */
export function supportFallback({ accepted, scores }: ShapeFile): Fallback | null {
  const support = accepted === undefined ? (scores?.pastSupportM ?? null) : null;
  if (support === null || support <= TOWERS.pastSupportM) return null;
  const why = `its walls past the footprint are ${support} m from a point, ${TOWERS.pastSupportM} m at most`;
  return { fallback: 'support', why };
}

/**
 * Everything the file's scores already say will stop `modelBuilding` drawing it, in the order it
 * looks. How far it stands past its lots they do not hold (`check` measures it), and only `solids`,
 * which cuts the model by lot, can find the rest.
 */
export function scoreFallbacks(file: ShapeFile): Fallback[] {
  const { drawn, why } = drawnVersions(file);
  return [
    drawn === 'today' ? { fallback: 'score' as const, why } : null,
    file.scores ? trianglesFallback(file.scores.model.triangles) : null,
    supportFallback(file)
  ].filter((f) => f !== null);
}
