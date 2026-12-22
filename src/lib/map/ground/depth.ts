// How far the drawn ground is off the grid, and drawing a thing nearer in depth to clear it.

/**
 * The drawn ground's error by zoom, metres: the most MapLibre's coarser terrain mesh was off the
 * grid in the spec's test.
 */
const ERROR_M: readonly (readonly [zoom: number, errorM: number])[] = [
  [12.2, 9.7],
  [13, 5.4],
  [14, 3.7],
  [15.5, 2.2]
];
const MAX_SHARE = 0.2;

/** The lowest and highest ground of the map area, metres: an off-screen test's box holds both. */
export const GROUND_MIN_M = -21;
export const GROUND_MAX_M = 290;

/** The drawn ground's error at a zoom: linear between the measured ones, flat outside. */
export function groundErrorM(zoom: number): number {
  const next = ERROR_M.findIndex(([z]) => z > zoom);
  if (next < 0) return ERROR_M[ERROR_M.length - 1][1];
  if (next === 0) return ERROR_M[0][1];
  const [fromZoom, fromM] = ERROR_M[next - 1];
  const [toZoom, toM] = ERROR_M[next];
  return fromM + ((toM - fromM) * (zoom - fromZoom)) / (toZoom - fromZoom);
}

/**
 * How far over the grid a point is tried for being in sight: twice the drawn ground's error, so
 * ground that shows is not taken for hidden.
 */
export const sightLiftM = (zoom: number) => 2 * groundErrorM(zoom);

/** The share of its eye distance a thing on the ground is drawn nearer to clear that error. */
export function nearerShare(zoom: number, pitchDeg: number, centreDistanceM: number): number {
  const slantM = Math.cos((pitchDeg * Math.PI) / 180) * centreDistanceM;
  return Math.min(MAX_SHARE, groundErrorM(zoom) / slantM);
}

/**
 * Added to clip z, draws a point as if `share` of its eye distance nearer; negative: farther.
 * `matrix` is column-major. Its clip z is A * w + B for every point, so depth is A + B / w, and at
 * w * (1 - share) the depth is what B * share / (1 - share) more clip z gives.
 */
export function depthNudge(matrix: ArrayLike<number>, share: number): number {
  const m = matrix;
  const a =
    (m[2] * m[3] + m[6] * m[7] + m[10] * m[11]) / (m[3] * m[3] + m[7] * m[7] + m[11] * m[11]);
  return ((m[14] - a * m[15]) * share) / (1 - share);
}
