import type { Pt, Ring } from './frame';
import { STORY_M, type Massing } from './massing';
import { boundsOf } from './rings';

/** 1 m cells in the lot's frame, shared by real and simulated buildings. */
export const CELL_M = 1;
/** A cell is built when its top reaches this. */
const BUILT_M = 2.4;

/**
 * The raster sampled from a massing, cell (i, j) at index j × nx + i, its centre at
 * ((i + 0.5) × cellM, (j + 0.5) × cellM). Outside the lot every value is 0; inside, `top` and
 * `stories` are the building over the centre and the distances run from the centre to the nearest
 * street side, the nearest other side, and the rear. Where the lot has no side of a kind, that
 * distance is the lot's diagonal (its bounding box in the frame), so every value is finite.
 */
export interface HeightGrid {
  cellM: number;
  nx: number;
  ny: number;
  inLot: Uint8Array;
  top: Float32Array;
  stories: Uint8Array;
  toStreet: Float32Array;
  toSide: Float32Array;
  toRear: Float32Array;
}

/** What a top stands above its stories' floors (the roof and parapet): `storiesOf` takes it off. */
export const ROOF_ALLOWANCE_M = 1.2;

/** 0 under 2.4 m, else max(1, round((top − ROOF_ALLOWANCE_M) / 3.1)), as in the trial. */
export function storiesOf(topM: number): number {
  if (topM < BUILT_M) return 0;
  return Math.max(1, Math.round((topM - ROOF_ALLOWANCE_M) / STORY_M));
}

function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const nearest = (p: Pt, edges: [Pt, Pt][]): number =>
  edges.reduce((best, [a, b]) => Math.min(best, segmentDistance(p, a, b)), Infinity);

/**
 * The x of each edge of `ring` that crosses the line y = `py`, sorted: the same edges and the same
 * arithmetic as `pointInRing`, so a point (x, py) is in the ring when an odd count lie above x.
 */
function crossingsAt(ring: Ring, py: number): number[] {
  const xs: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > py !== yj > py) xs.push(((xj - xi) * (py - yi)) / (yj - yi) + xi);
  }
  return xs.sort((a, b) => a - b);
}

/**
 * Writes `pointInRing`'s answer for each cell centre of a row into `out` (1 in, 0 out): `xs` are
 * the row's crossings (`crossingsAt`), and a centre is in when an odd count lie above it.
 */
function fillRow(xs: readonly number[], nx: number, cellM: number, out: Uint8Array): void {
  let atOrBelow = 0;
  for (let i = 0; i < nx; i++) {
    const px = (i + 0.5) * cellM;
    while (atOrBelow < xs.length && xs[atOrBelow] <= px) atOrBelow++;
    out[i] = (xs.length - atOrBelow) & 1;
  }
}

/** What `rasterize` throws for a lot that does not lie in its frame (x and y at least 0). */
export const OUTSIDE_FRAME_MESSAGE =
  'rasterize: the lot must lie in its frame, at x >= 0 and y >= 0';

/**
 * Samples the massing by cell centre over the lot's frame from (0, 0). `streetSides[i]` marks the
 * edge from lotOuter[i] to lotOuter[i + 1]. The rear is the edge whose midpoint lies farthest from
 * the front (largest y), the longer at a tie. A row at a time: the crossings of the lot's ring and
 * of each column's rings with the line through the row's centres give the cells inside, exactly
 * as `pointInRing` and `pointInPolygon` would for each centre.
 */
export function rasterize(m: Massing, lotOuter: Ring, streetSides: boolean[]): HeightGrid {
  if (streetSides.length !== lotOuter.length)
    throw new Error(
      `rasterize: ${streetSides.length} street flags for ${lotOuter.length} lot edges`
    );
  lotOuter.forEach((p, i) => {
    if (!p.every(Number.isFinite))
      throw new Error(`rasterize: lot vertex ${i} is not a finite number (${p.join(', ')})`);
  });
  m.columns.forEach((c, index) => {
    if (!Number.isFinite(c.topM))
      throw new Error(`rasterize: column ${index} has a height that is not finite (${c.topM})`);
    for (const ring of c.rings)
      for (const p of ring)
        if (!p.every(Number.isFinite))
          throw new Error(
            `rasterize: column ${index} has a vertex that is not finite (${p.join(', ')})`
          );
  });
  const bounds = boundsOf([lotOuter]);
  const diagonalM = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  if (bounds.minX < -1e-6 || bounds.minY < -1e-6) throw new Error(OUTSIDE_FRAME_MESSAGE);
  const cellM = CELL_M;
  const nx = Math.max(1, Math.ceil(bounds.maxX / cellM - 1e-9));
  const ny = Math.max(1, Math.ceil(bounds.maxY / cellM - 1e-9));
  const cells = nx * ny;
  const grid: HeightGrid = {
    cellM,
    nx,
    ny,
    inLot: new Uint8Array(cells),
    top: new Float32Array(cells),
    stories: new Uint8Array(cells),
    toStreet: new Float32Array(cells),
    toSide: new Float32Array(cells),
    toRear: new Float32Array(cells)
  };

  const edges = lotOuter.map((a, i): [Pt, Pt] => [a, lotOuter[(i + 1) % lotOuter.length]]);
  const street = edges.filter((_, i) => streetSides[i]);
  const side = edges.filter((_, i) => !streetSides[i]);
  let rear = edges[0];
  let rearMid = -Infinity;
  let rearLength = 0;
  for (const [a, b] of edges) {
    const mid = (a[1] + b[1]) / 2;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) continue;
    if (mid > rearMid + 1e-9 || (Math.abs(mid - rearMid) <= 1e-9 && length > rearLength)) {
      rear = [a, b];
      rearMid = mid;
      rearLength = length;
    }
  }
  // a column with no ring holds no point (pointInPolygon)
  const columns = m.columns
    .filter((c) => c.rings.length > 0)
    .map((c) => ({ ...c, bounds: boundsOf(c.rings.slice(0, 1)), row: new Uint8Array(nx) }));
  const lotRow = new Uint8Array(nx);
  const holeRow = new Uint8Array(nx);

  for (let j = 0; j < ny; j++) {
    const py = (j + 0.5) * cellM;
    fillRow(crossingsAt(lotOuter, py), nx, cellM, lotRow);
    // the columns whose bounds hold the row, each with its cells in the outer ring and no hole
    const active = columns.filter((c) => py >= c.bounds.minY && py <= c.bounds.maxY);
    for (const c of active) {
      fillRow(crossingsAt(c.rings[0], py), nx, cellM, c.row);
      for (let h = 1; h < c.rings.length; h++) {
        fillRow(crossingsAt(c.rings[h], py), nx, cellM, holeRow);
        for (let i = 0; i < nx; i++) c.row[i] &= holeRow[i] ^ 1;
      }
    }
    for (let i = 0; i < nx; i++) {
      if (!lotRow[i]) continue;
      const p: Pt = [(i + 0.5) * cellM, py];
      const k = j * nx + i;
      grid.inLot[k] = 1;
      let topM = 0;
      for (const c of active) {
        const b = c.bounds;
        if (p[0] < b.minX || p[0] > b.maxX) continue;
        if (c.row[i]) {
          topM = c.topM;
          break;
        }
      }
      grid.top[k] = topM;
      grid.stories[k] = storiesOf(topM);
      grid.toStreet[k] = street.length ? nearest(p, street) : diagonalM;
      grid.toSide[k] = side.length ? nearest(p, side) : diagonalM;
      grid.toRear[k] = segmentDistance(p, rear[0], rear[1]);
    }
  }
  return grid;
}

/** The raster's floor: cell area times stories, summed. */
export function gridFloorAreaM2(g: HeightGrid): number {
  let stories = 0;
  for (let k = 0; k < g.stories.length; k++) stories += g.stories[k];
  return stories * g.cellM * g.cellM;
}
