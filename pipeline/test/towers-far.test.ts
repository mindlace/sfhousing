// Every hand-made tower's plain shape on the coarser grids of the z13 and z12 tiles.
import { beforeAll, describe, expect, it } from 'vitest';
import { GRID_EXTENT, gridTileOf, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { gridStepsPerUnit } from '../../src/lib/data/mesh-tile';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { openDuck } from '../lib/duck';
import { signedVolume6 } from '../lib/solids/assemble';
import { shapeMesh } from '../lib/towers/join';
import { modelFit, modelLngLat, snapModel } from '../lib/towers/pieces';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { solidMeshes, type LocalMesh } from '../lib/towers/solids';

type Side = 'north' | 'east';
const SIDES = ['north', 'east'] as const;
/** Each far zoom and the z15 grid steps in one of its tile's units. */
const FAR = [13, 12].map((zoom): [zoom: number, steps: number] => [zoom, gridStepsPerUnit(zoom)]);
const SUTRO = '2724003';
const FILES = [...readShapeFiles(TOWERS_DIR).values()];

/** Metres: the side of a silhouette's cells. */
const CELL_M = 0.25;

/**
 * The mesh with x and y on every `steps`th grid line, its triangles of no area gone. `keepFlat`
 * keeps those that still have three corners, all on one line: such a triangle covers nothing, but
 * the triangles beside it meet along it, so without it an edge count finds three edges unpaired.
 */
function rounded(m: SolidMesh, steps: number, keepFlat = false): SolidMesh {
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
function silhouetteShare(far: SolidMesh, whole: SolidMesh, side: Side): number {
  const own = silhouette(far, side, whole);
  const { covered, cells } = silhouette(whole, side);
  return covered.reduce((sum, v, cell) => sum + (v && own.covered[cell]), 0) / cells;
}

/** How many pieces the outline is in, cells that meet at a corner joined. */
function silhouetteParts(m: SolidMesh, side: Side): number {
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
const heightOf = (m: SolidMesh): number =>
  m.indices.reduce((most, v) => Math.max(most, m.zDm[v]), 0);

/** Each file's plain shape on the z15 grid, by its first lot. */
const near = new Map<string, SolidMesh>();
/** Sutro's bars, each alone on the z15 grid. */
const bars = new Map<string, SolidMesh>();
beforeAll(async () => {
  const db = await openDuck();
  try {
    const onGrid = async (mesh: LocalMesh, { frame }: ShapeFile) =>
      snapModel(modelFit(mesh, await modelLngLat(db, mesh, frame)));
    for (const file of FILES)
      near.set(file.lots[0], await onGrid(await shapeMesh(file, 'plain'), file));
    const sutro = FILES.find((f) => f.lots[0] === SUTRO)!;
    const solids = sutro.plain.solids.filter((solid) => 'bar' in solid);
    for (const { name, mesh } of solidMeshes({ solids })) bars.set(name, await onGrid(mesh, sutro));
  } finally {
    db.close();
  }
}, 60_000);

describe('on the far grids', () => {
  it.each(FAR)('Sutro stands at z%i', (_, steps) => {
    const sutro = near.get(SUTRO)!;
    const far = rounded(sutro, steps);
    // this proves only that the z15 shape is closed: moving the corners of a closed mesh keeps it
    // closed, whatever they move to. The volume, the outline and the bars below judge the far grid
    expect(solidEdgeUse(rounded(sutro, steps, true)).open).toBe(0);
    expect(signedVolume6(far) / signedVolume6(sutro)).toBeCloseTo(1, 1);
    for (const side of SIDES) {
      expect(silhouetteShare(far, sutro, side)).toBeGreaterThan(0.9);
      expect(silhouetteParts(far, side)).toBe(silhouetteParts(sutro, side));
    }
  });

  // the whole tower's outline stays in one part when a brace breaks: its halves hang on the legs
  it.each(FAR)("none of Sutro's bars breaks at z%i", (_, steps) => {
    expect(bars.size).toBe(49);
    for (const bar of bars.values())
      for (const side of SIDES) {
        const far = rounded(bar, steps);
        expect(silhouetteParts(far, side)).toBe(1);
        expect(silhouetteShare(far, bar, side)).toBeGreaterThan(0.5);
      }
  });

  it.each(FILES.map((f) => f.lots[0]))(
    '%s keeps its height and nine tenths of its outline at z12 and z13',
    (lot) => {
      const whole = near.get(lot)!;
      for (const [, steps] of FAR) {
        const far = rounded(whole, steps);
        expect(heightOf(far)).toBe(heightOf(whole));
        for (const side of SIDES) expect(silhouetteShare(far, whole, side)).toBeGreaterThan(0.9);
      }
    }
  );
});
