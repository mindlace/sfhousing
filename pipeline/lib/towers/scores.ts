// The scores a shape file keeps (`towers score` writes them): the hashes that say what was scored,
// when a score is old, and which version it has drawn. Nothing here reads the LiDAR.
import { createHash } from 'node:crypto';
import { canonicalJson } from '../lock.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { solidToBlobs } from '../solids/blob.js';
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
export const SCORE_RULES = 2;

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
  far: 'today' | 'plain';
  near: 'today' | 'plain' | 'detailed';
  why: string;
}

/** The errors in which a version is no better than today's shape; a tie is not better. */
const lostErrors = (version: VersionScore, today: VersionScore): string[] => [
  ...(version.wallM < today.wallM ? [] : ['wall']),
  ...(version.roofM < today.roofM ? [] : ['roof'])
];

/**
 * What the scores have drawn, far and near. A version has to be closer to the LiDAR than today's
 * shape on the walls and on the roofs; an accepted landmark does not compete. Whether the scores
 * are in date is `staleScores`' question.
 */
export function drawnVersions(file: ShapeFile): Drawn {
  if (file.accepted !== undefined) {
    const near = file.detailed ? 'detailed' : 'plain';
    return { far: 'plain', near, why: `a landmark accepted by ${file.accepted}` };
  }
  if (!file.scores) throw new Error(`${shapeFileName(file)}: not scored`);
  const { today, plain, detailed } = file.scores;
  const lost = lostErrors(plain, today);
  if (lost.length)
    return {
      far: 'today',
      near: 'today',
      why: `the plain shape is no closer than today's on its ${lost.join(' and ')} error`
    };
  const lostNear = detailed ? lostErrors(detailed, today) : [];
  if (!detailed || lostNear.length)
    return {
      far: 'plain',
      near: 'plain',
      why: detailed
        ? `the detailed shape is no closer than today's on its ${lostNear.join(' and ')} error`
        : 'there is no detailed shape'
    };
  return { far: 'plain', near: 'detailed', why: "both are closer than today's shape" };
}
