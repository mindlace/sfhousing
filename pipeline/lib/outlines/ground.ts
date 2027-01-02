// The ground that the City's and Overture's outlines of a building get wrong, and how high and how
// built an outline is, in the cells of the 2023 laser survey.
import { area, inset, union, type MultiPoly } from '../../geom.js';
import { OUTLINES } from '../../outlines-config.js';
import type { RasterWindow } from '../lidar/mosaic.js';
import { cellMask } from '../lidar/raster.js';

/** A height is read this far inside an outline, clear of its walls. */
const INSIDE_M = 0.6;

export interface GroupGround {
  cityM2: number;
  overtureM2: number;
  /**
   * Open ground that only the City covers, and built ground that only Overture does. Open ground
   * under both, ground that cannot be read and ground of another group's outline are not in it.
   */
  cityWrongM2: number;
  /** The reverse. */
  overtureWrongM2: number;
  /**
   * All ground that only one of them covers: the wrong ground of both, what cannot be read there,
   * and what one gives to another group.
   */
  differsM2: number;
}

/** Outlines of both sources. */
export interface Sides {
  city: MultiPoly[];
  overture: MultiPoly[];
}

const readable = (w: RasterWindow, k: number): boolean => !Number.isNaN(w.hag[k]) && !w.veg[k];
const built = (w: RasterWindow, k: number): boolean => w.hag[k] > OUTLINES.builtM;

/** The cells that any of the outlines covers. */
function coveredBy(w: RasterWindow, outlines: readonly MultiPoly[]): Uint8Array {
  if (outlines.length === 0) return new Uint8Array(w.nx * w.ny);
  const [mask, ...rest] = outlines.map((outline) => cellMask(w, outline));
  for (const other of rest) for (let k = 0; k < mask.length; k++) mask[k] |= other[k];
  return mask;
}

/**
 * `placed`: both sides at the survey. `others`: the outlines of other groups in the window. The
 * window must hold all of `placed`. With no survey the sizes are the outlines' own, and nothing is
 * wrong.
 */
export function groundOfGroup(w: RasterWindow | null, placed: Sides, others: Sides): GroupGround {
  if (!w)
    return {
      cityM2: area(union(placed.city)),
      overtureM2: area(union(placed.overture)),
      cityWrongM2: 0,
      overtureWrongM2: 0,
      differsM2: 0
    };
  const [city, overture] = [coveredBy(w, placed.city), coveredBy(w, placed.overture)];
  const [otherCity, otherOverture] = [coveredBy(w, others.city), coveredBy(w, others.overture)];
  let [cityCells, overtureCells, cityWrong, overtureWrong, differs] = [0, 0, 0, 0, 0];
  for (let k = 0; k < city.length; k++) {
    cityCells += city[k];
    overtureCells += overture[k];
    if (city[k] === overture[k]) continue;
    differs++;
    if ((city[k] ? otherOverture : otherCity)[k] || !readable(w, k)) continue;
    // one covers it: that one is wrong where it is open, the other where it is built
    if (built(w, k) === (city[k] === 1)) overtureWrong++;
    else cityWrong++;
  }
  const cellM2 = w.res * w.res;
  return {
    cityM2: cityCells * cellM2,
    overtureM2: overtureCells * cellM2,
    cityWrongM2: cityWrong * cellM2,
    overtureWrongM2: overtureWrong * cellM2,
    differsM2: differs * cellM2
  };
}

/** Built cells over the cells that can be read; null when none can. */
export function builtShare(w: RasterWindow | null, outline: MultiPoly): number | null {
  if (!w) return null;
  let [read, up] = [0, 0];
  cellMask(w, outline).forEach((inside, k) => {
    if (!inside || !readable(w, k)) return;
    read++;
    if (built(w, k)) up++;
  });
  return read === 0 ? null : up / read;
}

/**
 * Median height above ground of the cells with a height, those under trees too, 0.6 m or more
 * inside; null when none.
 */
export function medianHeight(w: RasterWindow | null, outline: MultiPoly): number | null {
  if (!w) return null;
  const inside = cellMask(w, inset(outline, INSIDE_M));
  const heights = w.hag.filter((h, k) => inside[k] === 1 && !Number.isNaN(h)).sort();
  if (heights.length === 0) return null;
  const middle = heights.length >> 1;
  return heights.length % 2 ? heights[middle] : (heights[middle - 1] + heights[middle]) / 2;
}
