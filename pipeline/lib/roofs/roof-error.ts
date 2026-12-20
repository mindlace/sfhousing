// How far a roof model stands from the LiDAR: per 0.25 m raster cell, the model's height against
// the raster's, over the cells the boxes' roof is read from. One measure for a fit and its boxes.
import { BOXES } from '../../boxes-config.js';
import { groundOf, isVegCell } from '../lidar/derive.js';
import type { LidarMosaic, RasterWindow } from '../lidar/mosaic.js';
import { cellMask } from '../lidar/raster.js';
import type { Shift } from '../lidar/register.js';
import type { FitMesh } from './fit-solid.js';

export interface RoofErrorResult {
  /** Cells measured; 0 leaves rmseM NaN. */
  cells: number;
  rmseM: number;
  /** The share of cells whose model height is within 1 m of the raster's. */
  within1mShare: number;
}

type MultiPolygon = [number, number][][][];
type Footprint = MultiPolygon;

/** A cell 1 m off is still "within 1 m". */
const WITHIN_M = 1;

/** The distance from (x, y) to the nearest edge of the polygons. */
function distanceToEdges(x: number, y: number, polygons: MultiPolygon): number {
  let best = Infinity;
  for (const poly of polygons)
    for (const ring of poly)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const [bx, by] = ring[i];
        const [dx, dy] = [bx - ax, by - ay];
        const length2 = dx * dx + dy * dy;
        const t =
          length2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
        best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
  return best;
}

/**
 * The measured cells: the footprint's cells farther than BOXES.marginM inside its edges, read at
 * footprint + shift, raised (hag at least BOXES.raisedHagM) and not vegetation, with the raster's
 * height over the building's ground (its median ground under the footprint, as the boxes take it).
 */
interface Cells {
  w: RasterWindow;
  /** Cell indices of w. */
  k: number[];
  /** Raster height over the building's ground, per measured cell. */
  heightM: number[];
}

function measuredCells(
  footprint: Footprint,
  shift: { dx: number; dy: number },
  mosaic: LidarMosaic
): Cells | null {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const poly of footprint)
    for (const [x, y] of poly[0]) {
      [x0, y0] = [Math.min(x0, x), Math.min(y0, y)];
      [x1, y1] = [Math.max(x1, x), Math.max(y1, y)];
    }
  const { dx, dy } = shift;
  const w = mosaic.window({ x0: x0 + dx - 1, y0: y0 + dy - 1, x1: x1 + dx + 1, y1: y1 + dy + 1 });
  if (!w) return null;
  // groundOf reads only the shift's dx and dy.
  const ground = groundOf(w, { bid: '', shape: footprint, heightM: 0, baseM: 0, hs: 0 }, {
    dx,
    dy
  } as Shift);
  if (!ground) return null;
  const mask = cellMask(w, footprint, dx, dy);
  const k: number[] = [];
  const heightM: number[] = [];
  for (let j = 0; j < w.ny; j++)
    for (let i = 0; i < w.nx; i++) {
      const c = j * w.nx + i;
      if (!mask[c]) continue;
      const hag = w.hag[c];
      if (!(hag >= BOXES.raisedHagM) || isVegCell(w, c) || !Number.isFinite(w.ground[c])) continue;
      const x = w.x0 + (i + 0.5) * w.res - dx;
      const y = w.y0 + (j + 0.5) * w.res - dy;
      if (distanceToEdges(x, y, footprint) <= BOXES.marginM) continue;
      k.push(c);
      heightM.push(hag + w.ground[c] - ground.groundM);
    }
  return { w, k, heightM };
}

function resultOf(cells: Cells | null, modelAt: (c: number) => number): RoofErrorResult {
  if (!cells || cells.k.length === 0) return { cells: 0, rmseM: NaN, within1mShare: 0 };
  let sum = 0;
  let within = 0;
  cells.k.forEach((c, n) => {
    const d = modelAt(c) - cells.heightM[n];
    sum += d * d;
    if (Math.abs(d) <= WITHIN_M) within++;
  });
  return {
    cells: cells.k.length,
    rmseM: Math.sqrt(sum / cells.k.length),
    within1mShare: within / cells.k.length
  };
}

/**
 * The fit's roof error: at each measured cell's centre (in the footprint's frame), the highest
 * up-facing triangle over it against the raster; a cell no triangle covers stands at 0.
 */
export function roofErrorOfMesh(
  m: FitMesh,
  footprint: Footprint,
  shift: { dx: number; dy: number },
  mosaic: LidarMosaic
): RoofErrorResult {
  const cells = measuredCells(footprint, shift, mosaic);
  if (!cells) return resultOf(null, () => 0);
  const { w } = cells;
  const top = new Float64Array(w.nx * w.ny).fill(-Infinity);
  const px = (v: number) => m.xy7131[2 * v];
  const py = (v: number) => m.xy7131[2 * v + 1];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    const [ax, ay, bx, by, cx, cy] = [px(a), py(a), px(b), py(b), px(c), py(c)];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!(area > 0)) continue; // up-facing only: counter-clockwise seen from above
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) + shift.dx - w.x0) / w.res - 0.5));
    const i1 = Math.min(w.nx - 1, Math.ceil((Math.max(ax, bx, cx) + shift.dx - w.x0) / w.res));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) + shift.dy - w.y0) / w.res - 0.5));
    const j1 = Math.min(w.ny - 1, Math.ceil((Math.max(ay, by, cy) + shift.dy - w.y0) / w.res));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const x = w.x0 + (i + 0.5) * w.res - shift.dx;
        const y = w.y0 + (j + 0.5) * w.res - shift.dy;
        const u = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
        const v = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
        const s = 1 - u - v;
        if (u < 0 || v < 0 || s < 0) continue;
        const z = u * m.zM[a] + v * m.zM[b] + s * m.zM[c];
        if (z > top[j * w.nx + i]) top[j * w.nx + i] = z;
      }
  }
  return resultOf(cells, (c) => (top[c] === -Infinity ? 0 : top[c]));
}

function inRings(x: number, y: number, rings: [number, number][][]): boolean {
  let inside = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  return inside;
}

/** The boxes' roof error: at each measured cell, the highest box top over it (0 under none). */
export function roofErrorOfBoxes(
  boxes: { rings7131: [number, number][][]; topM: number }[],
  footprint: Footprint,
  shift: { dx: number; dy: number },
  mosaic: LidarMosaic
): RoofErrorResult {
  const cells = measuredCells(footprint, shift, mosaic);
  if (!cells) return resultOf(null, () => 0);
  const { w } = cells;
  return resultOf(cells, (c) => {
    const x = w.x0 + ((c % w.nx) + 0.5) * w.res - shift.dx;
    const y = w.y0 + (Math.floor(c / w.nx) + 0.5) * w.res - shift.dy;
    let top = 0;
    for (const b of boxes) if (b.topM > top && inRings(x, y, b.rings7131)) top = b.topM;
    return top;
  });
}
