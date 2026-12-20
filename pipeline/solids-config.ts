/**
 * Thresholds of the `building-solids` artifact. Their canonical JSON is hashed into the
 * artifact's inputs, so a change here makes the recorded solids stale.
 */
export const SOLIDS = {
  /** The least share of a building's footprint its solid must cover. */
  coverageMin: 0.98,
  /** Steps a point may sit inside a solid and still count as inside. */
  insideSteps: 1,
  /** The most triangles one piece may hold. */
  pieceTriangleCap: 16_384
} as const;
