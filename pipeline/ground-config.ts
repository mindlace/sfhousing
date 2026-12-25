/**
 * Extent and thresholds of the `ground-surface` artifact. Their canonical JSON is hashed into the
 * artifact's inputs, so a change here makes the recorded surface stale.
 */
export const GROUND = {
  /** In z15 pixels: 18 by 18 tiles, from 5231, 12658. */
  grid: { x0: 5231 * 256, y0: 12658 * 256, width: 4608, height: 4608 },
  /**
   * The ground past the grid, in pixels of its own zoom, about 60 m each: the four z8 tiles the
   * grid touches, 40 and 41 by 98 and 99. Its land is read from the basemap at `maskZoom`.
   */
  far: { zoom: 11, x0: 320 * 256, y0: 784 * 256, width: 4096, height: 4096, maskZoom: 10 },
  /** Ground beside a deck is its abutment when it is less than this below the deck. */
  abutmentM: 2,
  /** How far from a deck unmeasured ground counts as under it. */
  shadowM: 4,
  /** The width in cells of the measured ground round a deck that the fill is drawn from. */
  rimCells: 2,
  /** The least share of that rim that must be below the abutment for a deck to be filled under. */
  lowShare: 0.1,
  /** The deepest point cloud level read to find decks and the survey's edge. */
  scanDepth: 7,
  /** A gap in the survey up to this wide counts as covered. */
  surveyGapM: 60,
  /** How far past the survey its offset from the USGS elevation fades to nothing. */
  blendM: 100,
  /** The height of the sea and the bay. */
  seaM: 1,
  /** The share of a lake's shore that lies below the height it takes. */
  lakeRimShare: 0.1,
  /**
   * Streets under a deck that the fill cannot find, laid at a straight grade between the measured
   * ground at both ends. Blanken Avenue goes under 101 through a strip with no ground points, wider
   * than `shadowM`: the fill saw only the embankment, 10 m above the street.
   */
  streetsUnder: [
    {
      name: 'Blanken Avenue',
      line: [
        [-122.395901, 37.710897],
        [-122.395088, 37.711006]
      ],
      widthM: 12
    }
  ]
} as const;
