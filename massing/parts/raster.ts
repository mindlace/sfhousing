import type { Pt } from '../geom/frame';
import type { HeightGrid } from '../geom/grid';

/** Cell sets on the 1 m raster: components, neighbours, extents and spans. */

export function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** 4-connected components of the cells `inSet` marks, in index order. */
export function components(
  g: HeightGrid,
  inSet: (k: number) => boolean,
  cells?: readonly number[]
): number[][] {
  const seen = new Uint8Array(g.nx * g.ny);
  const out: number[][] = [];
  const starts = cells ?? Array.from({ length: g.nx * g.ny }, (_, k) => k);
  for (const start of starts) {
    if (seen[start] || !inSet(start)) continue;
    const found: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const k = stack.pop()!;
      found.push(k);
      for (const r of neighbours(g, k))
        if (!seen[r] && inSet(r)) {
          seen[r] = 1;
          stack.push(r);
        }
    }
    found.sort((a, b) => a - b);
    out.push(found);
  }
  return out;
}

/** Each cell's 4 neighbours inside the grid. */
export function neighbours(g: HeightGrid, k: number): number[] {
  const i = k % g.nx;
  const j = (k - i) / g.nx;
  const out: number[] = [];
  if (i > 0) out.push(k - 1);
  if (i < g.nx - 1) out.push(k + 1);
  if (j > 0) out.push(k - g.nx);
  if (j < g.ny - 1) out.push(k + g.nx);
  return out;
}

export const onEdge = (g: HeightGrid, k: number): boolean => {
  const i = k % g.nx;
  const j = (k - i) / g.nx;
  return i === 0 || j === 0 || i === g.nx - 1 || j === g.ny - 1;
};

/** Bounding box of cells in metres along x and y. */
export function extents(
  g: HeightGrid,
  cells: readonly number[]
): { widthM: number; depthM: number } {
  let minI = Infinity;
  let maxI = -Infinity;
  let minJ = Infinity;
  let maxJ = -Infinity;
  for (const k of cells) {
    const i = k % g.nx;
    const j = (k - i) / g.nx;
    minI = Math.min(minI, i);
    maxI = Math.max(maxI, i);
    minJ = Math.min(minJ, j);
    maxJ = Math.max(maxJ, j);
  }
  return { widthM: (maxI - minI + 1) * g.cellM, depthM: (maxJ - minJ + 1) * g.cellM };
}

/** Extent of a per-cell distance over cells, cell edge to cell edge. */
export function spanOf(values: ArrayLike<number>, cells: readonly number[], cellM: number): number {
  let low = Infinity;
  let high = -Infinity;
  for (const k of cells) {
    low = Math.min(low, values[k]);
    high = Math.max(high, values[k]);
  }
  return high - low + cellM;
}

/** Twice the most steps from a cell of the set to the nearest cell outside it: its width. */
export function inscribedWidthM(g: HeightGrid, cells: readonly number[]): number {
  const inSet = new Uint8Array(g.nx * g.ny);
  for (const k of cells) inSet[k] = 1;
  const steps = new Int32Array(g.nx * g.ny);
  const queue: number[] = [];
  for (const k of cells)
    if (onEdge(g, k) || neighbours(g, k).some((r) => !inSet[r])) {
      steps[k] = 1;
      queue.push(k);
    }
  let most = 0;
  for (let head = 0; head < queue.length; head++) {
    const k = queue[head];
    most = Math.max(most, steps[k]);
    for (const r of neighbours(g, k))
      if (inSet[r] && !steps[r]) {
        steps[r] = steps[k] + 1;
        queue.push(r);
      }
  }
  return 2 * most * g.cellM;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const FAR = 1e20;

/** One row of the squared distance transform (Felzenszwalb and Huttenlocher), in place. */
function distanceRow(f: Float64Array, n: number, out: Float64Array): void {
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    out[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
  }
}

/**
 * Each cell's squared distance, in cells centre to centre, to the nearest cell `isTarget` marks;
 * with `outsideIsTarget`, the cells just off the grid count as targets too.
 */
export function squaredDistanceTo(
  g: HeightGrid,
  isTarget: (k: number) => boolean,
  outsideIsTarget: boolean
): Float64Array {
  const w = g.nx + 2;
  const h = g.ny + 2;
  const f = new Float64Array(w * h).fill(FAR);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const border = i === 0 || j === 0 || i === w - 1 || j === h - 1;
      if (border ? outsideIsTarget : isTarget((j - 1) * g.nx + (i - 1))) f[j * w + i] = 0;
    }
  const column = new Float64Array(h);
  const columnOut = new Float64Array(h);
  for (let i = 0; i < w; i++) {
    for (let j = 0; j < h; j++) column[j] = f[j * w + i];
    distanceRow(column, h, columnOut);
    for (let j = 0; j < h; j++) f[j * w + i] = columnOut[j];
  }
  const row = new Float64Array(w);
  const rowOut = new Float64Array(w);
  const out = new Float64Array(g.nx * g.ny);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) row[i] = f[j * w + i];
    distanceRow(row, w, rowOut);
    if (j === 0 || j === h - 1) continue;
    for (let i = 1; i < w - 1; i++) out[(j - 1) * g.nx + (i - 1)] = rowOut[i];
  }
  return out;
}
