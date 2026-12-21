import { SOLIDS } from './solids-config.js';

/**
 * Thresholds of the fitted roofs (stage 2): which buildings get a fit, what points roofer reads
 * and when a fit is accepted. Metres unless the name says otherwise.
 */
export const ROOF_FITS = {
  /** A footprint of this area or more is not fitted. */
  maxFootprintM2: 1500,
  /** Pad around a 500 m LiDAR tile in the point stream, so a footprint at an edge has its roof. */
  pointsPadM: 50,
  /** The top filter's cell, and the band below a cell's highest point that its points may fill. */
  topCellM: 1,
  topBandM: 1.5,
  /** Which rule removes canopy from the point stream. */
  canopyFilter: 'raster' as 'raster' | 'nir',
  /** The near-infrared canopy rule (NDVI and the point-cloud shape tests). */
  nir: {
    ndviThreshold: 0.15,
    darkMin: 40,
    cellM: 0.5,
    pcaNeighbours: 48,
    roughnessP90M: 0.06,
    spreadM: 1.5,
    smoothRoughnessM: 0.025,
    supportNeighbours: 32,
    supportDistanceM: 6,
    aboveSupportM: 2,
    closeM: 0.24,
    dilateM: 0.6
  },
  complexityFactor: 0.888,
  simplerComplexityFactor: 0.4,
  triangleBudget: 1024,
  roofErrorMaxM: 1.0,
  /**
   * Over roofErrorMaxM, a fit still passes when this share of its cells is within 1 m of the raster
   * and its RMSE is no worse than its boxes' (a few tall cells, a tree or a chimney, pull the RMSE
   * up for both). A starting value to tune.
   */
  within1mShareMin: 0.9,
  /** A fit this much worse than its boxes is refused (equal, as a flat roof is, is not worse). */
  worseThanBoxesM: 0.01,
  heightRangeM: [2.5, 340] as [number, number],
  /** A fit whose highest point stands more than this over its boxes' highest top is refused. */
  aboveBoxesMaxM: 5,
  holeFill: { maxEdges: SOLIDS.holeFillMaxEdges, maxAreaM2: SOLIDS.holeFillMaxAreaM2 },
  coplanarAngleDeg: 1,
  coplanarDistanceM: 0.02,
  insideFootprintM: 0.25,
  eaveSearchM: 2,
  facadeBandM: 0.5
} as const;

/** Sample areas for a trial run: WGS84 west, south, east, north. */
export const ROOF_SAMPLE_AREAS: { id: string; bounds: [number, number, number, number] }[] = [
  { id: 'noe-valley', bounds: [-122.44, 37.744, -122.424, 37.756] },
  { id: 'mission', bounds: [-122.423, 37.75, -122.408, 37.765] }
];
