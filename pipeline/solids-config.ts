/**
 * Thresholds of the `building-solids` artifact. Their canonical JSON and `TOWERS`' are hashed into
 * the artifact's inputs, so a change here makes the recorded solids stale.
 */
export const SOLIDS = {
  /** The least share of a building's footprint its solid must cover. */
  coverageMin: 0.98,
  /** Steps a point may sit inside a solid and still count as inside. */
  insideSteps: 1,
  /** The most triangles one piece may hold. */
  pieceTriangleCap: 65_536,
  /**
   * Grid steps a box outline's corner may lie from the simplified outline the mesher is given (the
   * z15 MVT unit, as buildings.pmtiles stores them); 0: no simplification.
   */
  simplifySteps: 2,
  /** The most edges a hole in a piece's mesh may have and still be filled before it falls back. */
  holeFillMaxEdges: 8,
  /** The largest area, in square metres in its own plane, a hole may have and still be filled. */
  holeFillMaxAreaM2: 1
} as const;

/** Limits of the hand-made towers (`pipeline/towers/`), for `towers` and for their pieces alike. */
export const TOWERS = {
  /** The most triangles a plain shape may have once it is cleaned. */
  plainTriangles: 1500,
  /** The most a detailed shape may have. */
  detailedTriangles: 25_000,
  /** Plain limits of their own, by the file's first lot: Sutro Tower's lattice. */
  plainTrianglesOf: { '2724003': 1346 } as Readonly<Record<string, number>>,
  /** Metres a shape may pass its mapped footprint. */
  pastFootprintM: 8,
  /** Metres the walls past the footprint may stand from the LiDAR's points (`pastSupportM`). */
  pastSupportM: 1,
  /** Square metres of a neighbour a model may cover before a person has to look. */
  overlapLookM2: 5,
  /** The share by which the pieces' volumes may miss the whole model's. */
  volumeShare: 0.001,
  /** Metres between the points of a lot's outline that say which lot is nearest. */
  regionStepM: 0.5
} as const;
