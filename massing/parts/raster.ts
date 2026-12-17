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
