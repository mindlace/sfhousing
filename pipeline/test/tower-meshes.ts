// Measures of a hand-made tower's meshes that only the towers tests take; the others are in
// lib/towers/surface.ts.
import type { SolidMesh } from '../../src/lib/solids/piece.js';
import type { LocalFit } from '../lib/solids/fitted.js';
import type { Point2, ShapeSolid } from '../lib/towers/shape.js';
import type { LocalMesh } from '../lib/towers/solids.js';
import {
  cross,
  dot,
  LEAST_ALONG,
  minus,
  placedTriangles,
  surfaceOf,
  trianglesOf
} from '../lib/towers/surface.js';

/** The area of each group's triangles, by the group's number. */
export function areaByGroup(m: LocalMesh): number[] {
  const areas = Array.from({ length: Math.max(...m.groups) + 1 }, () => 0);
  trianglesOf(m).forEach(([a, b, c], t) => {
    areas[m.groups[t]] += Math.hypot(...cross(minus(b, a), minus(c, a))) / 2;
  });
  return areas;
}

/** Whether each triangle is level: a cap or a ledge, not a wall. */
export function levelTriangles(m: LocalMesh): boolean[] {
  return trianglesOf(m).map(([a, b, c]) => a[2] === b[2] && b[2] === c[2]);
}

/**
 * The rounded piece's triangles whose corners face away from the surface they were rounded from:
 * none of its triangles within a corner's reach of their middle faces their way. `widthM` is a
 * triangle's height over its longest side.
 */
export function turnedTriangles(
  piece: SolidMesh,
  whole: LocalFit,
  unit: number
): { widthM: number; areaM2: number; at: [number, number, number] }[] {
  const { facing, under } = surfaceOf(whole, unit);
  return placedTriangles(piece, whole, unit)
    .filter(
      ({ middle, normal }) => !under(middle).some((s) => dot(facing[s], normal) > LEAST_ALONG)
    )
    .map(({ height, area, middle }) => ({ widthM: height, areaM2: area, at: middle }));
}

/** Six-sided drums 0.6 m across that stand apart in rows of 16, each a curved wall of its own. */
export const drums = (count: number): ShapeSolid[] =>
  Array.from({ length: count }, (_, i): ShapeSolid => {
    const [x, y] = [0.8 * (i % 16) - 6, 0.8 * Math.floor(i / 16) - 6];
    const outline = Array.from({ length: 6 }, (_, k): Point2 => {
      const turn = (k * Math.PI) / 3;
      return [x + 0.3 * Math.cos(turn), y + 0.3 * Math.sin(turn)];
    });
    return { name: `drum ${i}`, levels: [{ z: 0, outline }, { z: 5 }], curved: true };
  });
