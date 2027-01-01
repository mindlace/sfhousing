import { SHARED_SQL_VARS } from './config/shared.js';

/** The rules that choose between the City's and Overture's building outlines. */
export const OUTLINES = {
  /** From a City outline to the survey, east and north: where the first matching looks. */
  startOffsetM: [1.15, -0.28],
  /** Two outlines belong together from this share of the smaller one. */
  linkShare: 0.5,
  /**
   * A City piece under this does not count. Its area is measured in EPSG:7131 after ST_MakeValid:
   * the keys of `outlines/answers.tsv` were made so, and another measure can miss an answer.
   */
  smallCityM2: 10,
  /** City pieces this near each other touch. */
  touchM: 0.1,

  /** A local offset is the median over this many sure buildings. */
  nearest: 150,
  /** A building is sure when its two outlines, matched, share this much of their united ground, */
  sureShare: 0.8,
  /** and no other place fits the survey this well beside the best (`Shift.ratio`). */
  sureRatioMax: 0.6,
  /** Two outlines that share less than this where they stand are not matched. */
  matchShareMin: 0.5,

  /** Ground this high over the bare earth is built. */
  builtM: 2.5,
  /** Overture's is better when it has less wrong ground by this and by this share, */
  clearM2: 10,
  clearShare: 0.08,
  /** and somebody looks when the two differ by over this and this share. */
  lookM2: 40,
  lookShare: 0.3,
  /** A building only the City has is asked about from this size. An answer about a smaller counts. */
  addMinM2: 50,
  /** A split at a lot line is looked at over this size and under this step in height. */
  joinLookM2: 500,
  joinLookStepM: 0.5,

  /** An Overture outline loses the ground of a City one that shares over this with it. */
  cutFromM2: 1,
  /** No strip narrower than this is left by a cut, */
  stripM: 1,
  /** and no rest smaller than this. */
  restMinM2: 10,
  /** A cut of this share or more is looked at, or dropped when under `openShare` is built. */
  cutLookShare: 0.3,
  openShare: 0.5,
  /** An open Overture outline this near a misplaced or dropped one goes with it. */
  rowGapM: 1.5,

  /** The smallest and narrowest roof left over that counts. */
  roofMinM2: 20,
  roofWideM: 2,
  /** An answer about one holds while its area is within this share. */
  roofSameShare: 0.1,

  /** Two drawn outlines may share this much. */
  overlapMaxM2: SHARED_SQL_VARS.overlap_max_m2
} as const;
