// A hand-made tower on the coarser grids of the z13 and z12 tiles, and what it covers seen level.
import { GRID_EXTENT, gridTileOf, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { gridStepsPerUnit } from '../../src/lib/data/mesh-tile';
import type { SolidMesh } from '../../src/lib/solids/piece';

export type Side = 'north' | 'east';
export const SIDES = ['north', 'east'] as const;
/** Each far zoom and the z15 grid steps in one of its tile's units. */
export const FAR = [13, 12].map((zoom): [zoom: number, steps: number] => [
  zoom,
  gridStepsPerUnit(zoom)
]);

/** Metres: the side of a silhouette's cells. */
const CELL_M = 0.25;

/**
 * The mesh with x and y on every `steps`th grid line, its triangles of no area gone. `keepFlat`
 * keeps those that still have three corners, all on one line: such a triangle covers nothing, but
 * the triangles beside it meet along it, so without it an edge count finds three edges unpaired.
 */
export function rounded(m: SolidMesh, steps: number, keepFlat = false): SolidMesh {
  const onLine = (of: Int32Array) => of.map((v) => Math.round(v / steps) * steps);
  const [x, y] = [onLine(m.x), onLine(m.y)];
  const isDrawn = (triangle: number[]): boolean => {
    const [a, b, c] = triangle.map((v) => [x[v], y[v], m.zDm[v]]);
    if (keepFlat) return new Set([a, b, c].map(String)).size === 3;
    const [u, w] = [b, c].map((to) => to.map((v, k) => v - a[k]));
    return (
      u[1] * w[2] !== u[2] * w[1] || u[2] * w[0] !== u[0] * w[2] || u[0] * w[1] !== u[1] * w[0]
    );
  };
  const triangles = Array.from({ length: m.indices.length / 3 }, (_, t) => [
    ...m.indices.subarray(3 * t, 3 * t + 3)
  ]);
  return { ...m, x, y, indices: Uint32Array.from(triangles.filter(isDrawn).flat()) };
}

/** What a mesh covers seen level from one side: cells by row, upward, then along. */
interface Silhouette {
  covered: Uint8Array;
  columns: number;
  cells: number;
}

/** Drawn on cells about the corner of `about`, so that two meshes' silhouettes compare. */
function silhouette(m: SolidMesh, side: Side, about: SolidMesh = m): Silhouette {
  const [along, aboutAlong] = side === 'north' ? [m.x, about.x] : [m.y, about.y];
  const unit = tileUnitMetres(15, gridTileOf(about.x[0], about.y[0], 15)[1], GRID_EXTENT);
  // a metre to spare all round, more than rounding moves a corner
  const start = aboutAlong.reduce((least, v) => Math.min(least, v), Infinity) - 1 / unit;
  const end = aboutAlong.reduce((most, v) => Math.max(most, v), -Infinity) + 1 / unit;
  const top = about.zDm.reduce((most, v) => Math.max(most, v), 0) / 10 + 1;
  const columns = Math.ceil(((end - start) * unit) / CELL_M);
  const covered = new Uint8Array(columns * Math.ceil(top / CELL_M));
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)].map((v) => [
      ((along[v] - start) * unit) / CELL_M,
      m.zDm[v] / 10 / CELL_M
    ]);
    const [low, high] = [
      Math.min(...corners.map(([, up]) => up)),
      Math.max(...corners.map(([, up]) => up))
    ];
    // every row whose middle the triangle crosses, from its left edge there to its right one
    for (let row = Math.ceil(low - 0.5); row + 0.5 <= high; row++) {
      const crossings = corners.flatMap(([x0, up0], k) => {
        const [x1, up1] = corners[(k + 1) % 3];
        const isCrossed = up0 !== up1 && (up0 - row - 0.5) * (up1 - row - 0.5) <= 0;
        return isCrossed ? [x0 + ((row + 0.5 - up0) / (up1 - up0)) * (x1 - x0)] : [];
      });
      if (!crossings.length) continue;
      const first = Math.ceil(Math.min(...crossings) - 0.5);
      for (let column = first; column + 0.5 <= Math.max(...crossings); column++)
        covered[row * columns + column] = 1;
    }
  }
  return { covered, columns, cells: covered.reduce((sum, v) => sum + v, 0) };
}

/** The share of the true outline that the far one covers. */
export function silhouetteShare(far: SolidMesh, whole: SolidMesh, side: Side): number {
  const own = silhouette(far, side, whole);
  const { covered, cells } = silhouette(whole, side);
  return covered.reduce((sum, v, cell) => sum + (v && own.covered[cell]), 0) / cells;
}

/** How many pieces the outline is in, cells that meet at a corner joined. */
export function silhouetteParts(m: SolidMesh, side: Side): number {
  const { covered, columns } = silhouette(m, side);
  const isLeft = covered.slice();
  let parts = 0;
  for (let start = 0; start < isLeft.length; start++) {
    if (!isLeft[start]) continue;
    parts++;
    isLeft[start] = 0;
    const reached = [start];
    // the outer cells are empty, so no neighbour runs over an edge
    for (let cell = reached.pop(); cell !== undefined; cell = reached.pop())
      for (const row of [-columns, 0, columns])
        for (const beside of [cell + row - 1, cell + row, cell + row + 1])
          if (isLeft[beside]) {
            isLeft[beside] = 0;
            reached.push(beside);
          }
  }
  return parts;
}

/** Decimetres: the highest corner a triangle uses. */
export const heightOf = (m: SolidMesh): number =>
  m.indices.reduce((most, v) => Math.max(most, m.zDm[v]), 0);
