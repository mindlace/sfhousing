// What follows from the review a shape file keeps: whether it is still of the shape that is there, and
// whether it keeps today's shape on the map. Nothing here reads the LiDAR.
import { createHash } from 'node:crypto';
import { TOWERS } from '../../solids-config.js';
import { canonicalJson } from '../lock.js';
import type { ModelFallback } from './pieces.js';
import type { ReviewHashes } from './review-hashes.js';
import type { Point2, ShapeFile } from './shape.js';

type Ring = Point2[];

/**
 * In the points hash. The other hashes see a file's text, not the code, so raise this when a change
 * to the code can change what a verdict rests on: the mesh a file makes (solids.ts, join.ts), the
 * point set or a measure (rust/measure, `pastFootprint` in check.ts), or the limits and the measures
 * of a review's packet (`REVIEW_LIMITS`, `patches` and the walls in rust/measure).
 * towers-review.test.ts and rust/measure/tests/measures.rs pin the meshes and the measures on made
 * shapes. Every review is old once it is raised.
 */
export const REVIEW_RULES = 4;

/** A length for a hash: whole millimetres, and never -0. */
const inMillimetres = (m: number): number => Math.round(m * 1000) + 0;

const ringsInMillimetres = (rings: Ring[]): Ring[] =>
  rings.map((ring) => ring.map(([x, y]): Point2 => [inMillimetres(x), inMillimetres(y)]));

/**
 * sha256 of what decides the points besides the shapes: the survey (`lidar`, the `entryHash` of its
 * lock entry), where the building stands in it, the ground around it, and the rules. Lengths count
 * to 1 mm, since another build of PROJ or another processor can give other last digits.
 */
export function pointsHash(i: {
  lidar: string;
  shift: Point2;
  groundM: number;
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[] }[];
}): string {
  const of = {
    rules: REVIEW_RULES,
    lidar: i.lidar,
    shift: i.shift.map(inMillimetres),
    ground: inMillimetres(i.groundM),
    footprint: ringsInMillimetres(i.footprint),
    neighbours: i.neighbours.map(({ bid, rings }) => ({ bid, rings: ringsInMillimetres(rings) }))
  };
  return createHash('sha256').update(canonicalJson(of)).digest('hex');
}

/** sha256 of the parts that the file says stand outside: `shapeHash` leaves them out. */
export const outsideHash = ({ outside = [] }: Pick<ShapeFile, 'outside'>): string =>
  createHash('sha256').update(canonicalJson(outside)).digest('hex');

/** Whether the file has a review, given on the shape and the points as they are `now`. */
export function isReviewed({ review }: ShapeFile, now: ReviewHashes): boolean {
  if (!review) return false;
  const { shape, outside, points } = review.hashes;
  return shape === now.shape && outside === now.outside && points === now.points;
}

/** What is drawn, as tower-report says it. */
export const describeDrawn = (drawn: 'today' | 'model'): string =>
  drawn === 'model' ? 'the model' : "today's shape";

/** A reason a model is not drawn, and what a person is told of it. */
export interface Fallback {
  fallback: ModelFallback;
  why: string;
}

/** The check that needs no more than a number: null for a model that passes. */
export const trianglesFallback = (triangles: number): Fallback | null =>
  triangles > TOWERS.triangles
    ? { fallback: 'triangles', why: `${triangles} triangles, ${TOWERS.triangles} at most` }
    : null;

/**
 * Null unless the file's review says that today's shape is nearer to the building. An old one still
 * says so: a shape that was made again is drawn once it has been reviewed again.
 */
export function reviewFallback({ review }: ShapeFile): Fallback | null {
  if (review?.verdict !== 'worse') return null;
  return { fallback: 'worse', why: `the review by ${review.by} of ${review.date}: ${review.why}` };
}
