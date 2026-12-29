// The ground that a shape stands on at one height, as rings, and its place in the city.
import { solidMeshes, stagesOf } from '../lib/towers/solids.js';
import {
  rectOutline,
  type Point2,
  type Shape,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape.js';
import { trianglesOf } from '../lib/towers/surface.js';

/** x0, y0, x1, y1. */
export type Bounds = [number, number, number, number];

/** A point of the file's frame in EPSG:7131: `toFrame` the other way. */
export function toCity({ origin, angle }: ShapeFile['frame'], [x, y]: Point2): Point2 {
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  return [origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos];
}

/** Anticlockwise round the points; empty of points on one line. */
function hullOf(points: Point2[]): Point2[] {
  const sorted = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (of: Point2[]): Point2[] => {
    const chain: Point2[] = [];
    for (const c of of) {
      for (let a = chain.at(-2), b = chain.at(-1); a && b; a = chain.at(-2), b = chain.at(-1)) {
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(c);
    }
    return chain.slice(0, -1);
  };
  const hull = [...half(sorted), ...half(sorted.toReversed())];
  return hull.length > 2 ? hull : [];
}

/** A bar's cut at the height: it has no hollow, so the points where its edges pass there tell all. */
function barAt(bar: ShapeSolid, z: number): Point2[][] {
  const crossed: Point2[] = [];
  for (const triangle of trianglesOf(solidMeshes({ solids: [bar] })[0].mesh))
    for (const [k, a] of triangle.entries()) {
      const b = triangle[(k + 1) % 3];
      if (a[2] > z === b[2] > z) continue;
      const share = (z - a[2]) / (b[2] - a[2]);
      crossed.push([a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1])]);
    }
  const hull = hullOf(crossed);
  return hull.length ? [hull] : [];
}

/** A solid's outlines at the height, anticlockwise, and its holes there, clockwise. */
export function solidAt(solid: ShapeSolid, z: number): Point2[][] {
  if ('box' in solid) {
    const [x0, y0, z0, x1, y1, z1] = solid.box;
    return z0 <= z && z < z1 ? [rectOutline([x0, y0, x1, y1])] : [];
  }
  if ('bar' in solid) return barAt(solid, z);
  const stages = stagesOf(solid.levels);
  const above = stages.findIndex((stage, i) => i > 0 && stages[i - 1].z <= z && z < stage.z);
  if (above < 0) return [];
  const [low, high] = [stages[above - 1], stages[above]];
  if (low.rings === high.rings) return low.rings;
  const share = (z - low.z) / (high.z - low.z);
  return low.rings.map((ring, r) =>
    ring.map(([x, y], c): Point2 => {
      const [toX, toY] = high.rings[r][c];
      return [x + share * (toX - x), y + share * (toY - y)];
    })
  );
}

/** The shape at the height in its file's frame. The rings of solids that overlap do too: read non-zero. */
export const planAt = ({ solids }: Shape, z: number): Point2[][] =>
  solids.flatMap((solid) => solidAt(solid, z));

/** Null of no ring. */
export function boundsOfRings(rings: readonly Point2[][]): Bounds | null {
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings)
    for (const [x, y] of ring) {
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
    }
  return bounds[0] < bounds[2] ? bounds : null;
}

export const overlap = (a: Bounds, b: Bounds): boolean =>
  a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
