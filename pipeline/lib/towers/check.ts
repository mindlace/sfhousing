// What `scripts/assay try` finds in a shape before it is measured: faults that stop it being drawn,
// and notes on what is likely a slip.
import {
  area,
  difference,
  inflate,
  pointInRing,
  polygons,
  region,
  ringArea,
  union
} from '../../../src/lib/solids/rings.js';
import { everySolid } from './items/place.js';
import { solidMeshes, stagesOf, type LocalMesh, type NamedMesh } from './solids.js';
import type { Point2, Point3, Shape, ShapeSolid } from './shape.js';
import { openEdges, volume, type Corner } from './surface.js';

/** A solid thinner than this is a sliver, not a part of a building. */
const LEAST_THICKNESS_M = 0.3;
/**
 * Cubic metres a solid holds over, and a cut takes away and leaves at least. Protects against a sliver,
 * which adds nothing but seams.
 */
export const LEAST_VOLUME_M3 = 0.01;
/** Thin solids `check` names; the rest are counted. */
const THIN_NAMED = 8;

/** Faults of one kind given in full, and solids named at one; the rest are counted. */
export const NAMED = 4;

/** A line that says what is wrong, or how many more there are like the line before it. */
export interface Fault {
  line: string;
  /** How many faults the line stands for. */
  count: number;
}

export const oneFault = (line: string): Fault => ({ line, count: 1 });

export const countOf = (faults: readonly Fault[]): number =>
  faults.reduce((sum, { count }) => sum + count, 0);

/** The first few of one kind, and how many more there are; `line` is asked for those few alone. */
export function fewOf<T>(
  items: readonly T[],
  line: (item: T) => string,
  rest = (more: number): string => `${more} more like the last`
): Fault[] {
  const faults = items.slice(0, NAMED).map((item) => oneFault(line(item)));
  const more = items.length - NAMED;
  return more > 0 ? [...faults, { line: rest(more), count: more }] : faults;
}

/** A place in the file's frame, to 1 cm. */
export function placeOf(at: Corner): string {
  const [x, y, z] = at.map((v) => v.toFixed(2));
  return `x ${x}, y ${y}, z ${z}`;
}

export interface Findings {
  faults: Fault[];
  notes: string[];
}

/** How far a point lies outside the rings, a ring in another being a hole in it; below 0 inside. */
export function distancePast(rings: readonly Point2[][], point: Point2): number {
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

/** Every ring that lies in no other. */
function outermost(rings: readonly Point2[][]): Point2[][] {
  // by the middles of its edges, as a court may touch the outline at a corner
  const liesIn = (ring: Point2[], other: Point2[]): boolean => {
    const within = ring.filter(([x, y], i) => {
      const [nextX, nextY] = ring[(i + 1) % ring.length];
      return pointInRing([(x + nextX) / 2, (y + nextY) / 2], other);
    });
    return within.length > ring.length / 2;
  };
  return rings.filter((ring) => !rings.some((other) => other !== ring && liesIn(ring, other)));
}

/**
 * Metres by which parts are widened to be joined. Two that touch may meet in one corner alone, and
 * the map holds their corners to about a centimetre.
 */
const TOUCH_M = 0.01;

/**
 * The footprint's outlines with the courts they enclose filled. A court inside a building is mapped
 * as a hole, or lies between parts of the footprint that only touch, and what is built in one is not
 * past the building.
 */
export function filled(footprint: readonly Point2[][]): Point2[][] {
  const outlines = outermost(footprint);
  const joined = polygons(inflate(region(outlines), TOUCH_M));
  // the join rounds to 1 mm, so the outlines stay as they are where it closes no court
  if (!joined.some(([, ...courts]) => courts.length)) return outlines;
  const whole = outermost(joined.map(([outline]) => outline));
  return inflate(whole, -TOUCH_M);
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

/** How far the mesh passes the footprint, the courts it encloses counted as part of it (`filled`). */
export const pastFootprint = (mesh: LocalMesh, footprint: readonly Point2[][]): PastFootprint =>
  pastRings(mesh, filled(footprint));

/**
 * How far the mesh passes the rings, both in the file's frame, their holes left open. A wall across a
 * notch is furthest out between its corners, so the edges are followed too: halved until no part can
 * hold a point further out than the furthest found, as a point's distance changes by no more than the
 * point moves.
 */
export function pastRings(mesh: LocalMesh, rings: readonly Point2[][]): PastFootprint {
  const out: PastFootprint = { corners: 0, furthestM: 0, at: [0, 0, 0] };
  for (let v = 0; v < mesh.positions.length; v += 3) {
    const [x, y, z] = mesh.positions.subarray(v, v + 3);
    const past = distancePast(rings, [x, y]);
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
    const pastAt = ([x, y]: Point3) => distancePast(rings, [x, y]);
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

/** What a shape covers of one court. */
export interface RoofedCourt {
  areaM2: number;
  /** From the court's nearest wall, to 1 cm; square corners kept, as `inflate` keeps them. */
  furthestM: number;
  at: Point2;
}

/** Metres from a court's walls: a shape that stands no further into it has not roofed it. */
const COURT_WALL_M = 0.5;

/**
 * The courts the footprint encloses that the mesh covers, both in the file's frame. `pastFootprint`
 * counts a court as inside, so its limit holds no roof there; nor do the scores, which leave out
 * points under 4 m, nor the support, which looks at walls. A person has to say whether it is open.
 */
export function roofedCourts(mesh: LocalMesh, footprint: readonly Point2[][]): RoofedCourt[] {
  const courts = polygons(difference(region(filled(footprint)), region([...footprint])));
  if (!courts.length) return [];
  const { positions, indices } = mesh;
  const roofs: Point2[][] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const plan = [...indices.subarray(t, t + 3)].map((v): Point2 => {
      const [x, y] = positions.subarray(3 * v, 3 * v + 2);
      return [x, y];
    });
    // what faces up covers all that the mesh does
    if (ringArea(plan) > 0) roofs.push(plan);
  }
  const both = (one: Point2[][], other: Point2[][]) => difference(one, difference(one, other));
  return courts.flatMap((court) => {
    const [xs, ys] = [0, 1].map((k) => court[0].map((p) => p[k]));
    const over = roofs.filter(
      (plan) =>
        Math.max(...plan.map((p) => p[0])) > Math.min(...xs) &&
        Math.min(...plan.map((p) => p[0])) < Math.max(...xs) &&
        Math.max(...plan.map((p) => p[1])) > Math.min(...ys) &&
        Math.min(...plan.map((p) => p[1])) < Math.max(...ys)
    );
    if (!over.length) return [];
    const covered = both(court, union(over));
    const pastWalls = (metres: number) => both(covered, inflate(court, -metres));
    let deepest = pastWalls(COURT_WALL_M);
    if (!deepest.length) return [];
    let [near, far] = [COURT_WALL_M, Math.max(...xs) - Math.min(...xs)];
    while (far - near > PAST_TOLERANCE_M) {
      const middle = (near + far) / 2;
      const left = pastWalls(middle);
      if (left.length) [near, deepest] = [middle, left];
      else far = middle;
    }
    return [{ areaM2: area(covered), furthestM: near, at: deepest[0][0] }];
  });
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
  if ('faces' in solid) {
    const corners = solid.faces.flatMap(({ ring }) => ring);
    const extents = [0, 1, 2].map((k) => {
      const along = corners.map((corner) => corner[k]);
      return Math.max(...along) - Math.min(...along);
    });
    return Math.min(...extents) < LEAST_THICKNESS_M - 1e-5;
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

/** The middle of a mesh's corners. */
function middleOf({ positions }: LocalMesh): Corner {
  return [0, 1, 2].map((k) => {
    const along = positions.filter((_, i) => i % 3 === k);
    return along.reduce((sum, v) => sum + v, 0) / along.length;
  }) as Corner;
}

/** The solids that are open, then those that hold next to nothing. */
export function solidFaults(solids: readonly NamedMesh[]): Fault[] {
  const measured = solids.map(({ name, mesh }) => {
    const open = openEdges(mesh);
    return { name, mesh, open, held: open ? 0 : volume(mesh) };
  });
  return [
    ...fewOf(
      measured.filter((s) => s.open),
      ({ name, open }) => `${name}: ${open} open edges`
    ),
    ...fewOf(
      measured.filter((s) => !s.open && !(s.held > LEAST_VOLUME_M3)),
      ({ name, mesh, held }) =>
        `${name}: holds ${held.toFixed(4)} m3, not over ${LEAST_VOLUME_M3}, at ${placeOf(middleOf(mesh))}`
    )
  ];
}

/**
 * Faults and notes of the solids one by one, those that are cut away among them; a shape without a fault has a
 * mesh for each.
 */
export function solidFindings(shape: Shape): Findings {
  const faults: Fault[] = [];
  // nothing thin stands where a thin solid is cut away
  const thin = shape.solids.filter(isThin).map(({ name }) => name);
  const meshes: NamedMesh[] = [];
  for (const solid of everySolid(shape)) {
    faults.push(...twists(solid).map(oneFault));
    try {
      meshes.push(...solidMeshes({ solids: [solid] }));
    } catch (error) {
      faults.push(oneFault(error instanceof Error ? error.message : String(error)));
    }
  }
  faults.push(...solidFaults(meshes));
  const named = thin.slice(0, THIN_NAMED).join(', ');
  const more = thin.length > THIN_NAMED ? ` and ${thin.length - THIN_NAMED} more` : '';
  const notes = [`${thin.length} solid(s) thinner than ${LEAST_THICKNESS_M} m: ${named}${more}`];
  return { faults, notes: thin.length ? notes : [] };
}
