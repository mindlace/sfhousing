// What `towers check` finds in a shape before it is scored: faults that stop it being drawn, and
// notes on what is likely a slip.
import { inflate, pointInRing, region } from '../../../src/lib/solids/rings.js';
import { solidMeshes, stagesOf, type LocalMesh } from './solids.js';
import type { Point2, Point3, Shape, ShapeSolid } from './shape.js';

/** Triangles a shape may have once it is cleaned; Sutro Tower's lattice is held to its own. */
const TRIANGLE_LIMITS = { plain: 1500, detailed: 25_000 } as const;
const PLAIN_LIMIT_OF: Readonly<Record<string, number>> = { '2724003': 1346 };
/** A solid thinner than this is a sliver, not a part of a building. */
const LEAST_THICKNESS_M = 0.3;
/** Thin solids `check` names; the rest are counted. */
const THIN_NAMED = 8;

/** The most triangles a version of the building on these lots may have. */
export function triangleLimit(lots: readonly string[], version: 'plain' | 'detailed'): number {
  return (version === 'plain' && PLAIN_LIMIT_OF[lots[0]]) || TRIANGLE_LIMITS[version];
}

export interface Findings {
  faults: string[];
  notes: string[];
}

/** How far a point lies outside the ground of the rings (even-odd); below 0 inside it. */
function distancePast(rings: readonly Point2[][], point: Point2): number {
  let inside = false;
  let nearest = Infinity;
  for (const ring of rings) {
    if (pointInRing(point, ring)) inside = !inside;
    ring.forEach(([x, y], i) => {
      const [nextX, nextY] = ring[(i + 1) % ring.length];
      const [dx, dy] = [nextX - x, nextY - y];
      const share = ((point[0] - x) * dx + (point[1] - y) * dy) / (dx * dx + dy * dy || 1);
      const along = Math.max(0, Math.min(1, share));
      const away = Math.hypot(point[0] - x - along * dx, point[1] - y - along * dy);
      nearest = Math.min(nearest, away);
    });
  }
  return inside ? -nearest : nearest;
}

export interface PastFootprint {
  /** Corners more than 0.5 m past. */
  corners: number;
  /** At a corner or anywhere along an edge, to 1 cm. */
  furthestM: number;
  at: [x: number, y: number, z: number];
}

/** Metres by which an edge's furthest point may be missed. */
const PAST_TOLERANCE_M = 0.01;

/**
 * How far the mesh passes the footprint, both in the file's frame. A wall across a notch or a court
 * is furthest out between its corners, so the edges are followed too: halved until no part can hold
 * a point further out than the furthest found, as a point's distance changes by no more than the
 * point moves.
 */
export function pastFootprint(mesh: LocalMesh, footprint: readonly Point2[][]): PastFootprint {
  const out: PastFootprint = { corners: 0, furthestM: 0, at: [0, 0, 0] };
  for (let v = 0; v < mesh.positions.length; v += 3) {
    const [x, y, z] = mesh.positions.subarray(v, v + 3);
    const past = distancePast(footprint, [x, y]);
    if (past > 0.5) out.corners++;
    if (past > out.furthestM) [out.furthestM, out.at] = [past, [x, y, z]];
  }
  const { indices } = mesh;
  const seen = new Set<string>();
  for (let edge = 0; edge < indices.length; edge++) {
    const next = edge % 3 === 2 ? edge - 2 : edge + 1;
    const ends = [indices[edge], indices[next]].map((v): Point3 => {
      const [x, y, z] = mesh.positions.subarray(3 * v, 3 * v + 3);
      return [x, y, z];
    });
    // the same line in plan at another height is as far out
    const key = ends.map(([x, y]) => `${x},${y}`).sort();
    if (key[0] === key[1] || seen.has(key.join(' '))) continue;
    seen.add(key.join(' '));
    const pastAt = ([x, y]: Point3) => distancePast(footprint, [x, y]);
    const parts = [{ from: ends[0], to: ends[1], a: pastAt(ends[0]), b: pastAt(ends[1]) }];
    for (let part = parts.pop(); part; part = parts.pop()) {
      const { from, to, a, b } = part;
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if ((a + b + length) / 2 <= out.furthestM + PAST_TOLERANCE_M) continue;
      const middle = from.map((v, k) => (v + to[k]) / 2) as Point3;
      const past = pastAt(middle);
      if (past > out.furthestM) [out.furthestM, out.at] = [past, middle];
      parts.push({ from, to: middle, a, b: past }, { from: middle, to, a: past, b });
    }
  }
  return out;
}

/** Whether a level's ground vanishes when its edges move in by just under half that. */
const thinRings = (rings: Point2[][]): boolean =>
  inflate(region(rings), 0.001 - LEAST_THICKNESS_M / 2).length === 0;

/** Whether the solid is thin all over: in height, or in plan at every level it has. */
function isThin(solid: ShapeSolid): boolean {
  if ('bar' in solid) return solid.bar.width < LEAST_THICKNESS_M;
  if ('box' in solid) {
    const [x0, y0, z0, x1, y1, z1] = solid.box;
    // to a hundredth of a millimetre: 0.3 m is not thin for how it is stored
    return Math.min(x1 - x0, y1 - y0, z1 - z0) < LEAST_THICKNESS_M - 1e-5;
  }
  const stages = stagesOf(solid.levels);
  const height = stages[stages.length - 1].z - stages[0].z;
  return height < LEAST_THICKNESS_M - 1e-5 || stages.every(({ rings }) => thinRings(rings));
}

/** How many corners later the upper outline should start, for each slope that twists. */
function twists(solid: ShapeSolid): string[] {
  if (!('levels' in solid)) return [];
  const stages = stagesOf(solid.levels);
  return stages.slice(1).flatMap((above, i) => {
    const below = stages[i];
    if (above.z === below.z || above.rings === below.rings) return [];
    return below.rings.flatMap((lower, r) => {
      const upper = above.rings[r];
      const moved = lower.map((_, start) =>
        lower.reduce((sum, [x, y], k) => {
          const [upX, upY] = upper[(k + start) % upper.length];
          return sum + Math.hypot(upX - x, upY - y);
        }, 0)
      );
      const best = moved.indexOf(Math.min(...moved));
      return best === 0 || moved[best] > moved[0] - 1e-6
        ? []
        : [
            `${solid.name}, z ${below.z} to ${above.z}: twisted, start the upper outline ${best} corner(s) later`
          ];
    });
  });
}

/** Faults and notes of the solids one by one; a shape without a fault has a mesh for each. */
export function solidFindings(shape: Shape): Findings {
  const faults: string[] = [];
  const thin: string[] = [];
  for (const solid of shape.solids) {
    faults.push(...twists(solid));
    if (isThin(solid)) thin.push(solid.name);
    try {
      solidMeshes({ solids: [solid] });
    } catch (error) {
      faults.push(error instanceof Error ? error.message : String(error));
    }
  }
  const named = thin.slice(0, THIN_NAMED).join(', ');
  const more = thin.length > THIN_NAMED ? ` and ${thin.length - THIN_NAMED} more` : '';
  const notes = [`${thin.length} solid(s) thinner than ${LEAST_THICKNESS_M} m: ${named}${more}`];
  return { faults, notes: thin.length ? notes : [] };
}
