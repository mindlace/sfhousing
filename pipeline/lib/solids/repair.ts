// Small holes in a mesh found and filled: the open edges chained into loops, and a loop of few
// edges and little area closed with earcut in its own plane. The solids ladder fills a rung's mesh
// with it before the piece falls back to its prisms; the roof fits share it.
import earcut from 'earcut';
import type { SolidMesh } from '../../../src/lib/solids/piece';

/** A triangle list with the metres each axis's unit spans, so lengths and areas are in metres. */
export interface StructuralMesh {
  /** x, y, z per vertex. */
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Metres per unit on each axis. */
  scale: readonly [number, number, number];
}

/** The largest hole `fillSmallHoles` closes: its edges and its area in its Newell plane. */
export interface HoleFillLimits {
  maxEdges: number;
  maxAreaM2: number;
}

type Vec = [number, number, number];

/**
 * The tile shader's wall threshold (`WALL_NORMAL_Z`, src/lib/data/mesh-tile.ts), kept here so the
 * codec stays out of the solids code hash; a test holds the two equal.
 */
export const REPAIR_WALL_NORMAL_Z = 0.1;
/** Normals are stored scaled by this, as `SolidMesh` holds them. */
const NORMAL_SCALE = 127;
/** A flat face's gradient: the shader never reads it. */
const FULL_GRADIENT = 255;

/**
 * Each vertex's welded corner: the first vertex index at its position, as `solidEdgeUse` welds
 * corners by position.
 */
function weldedCorners(m: StructuralMesh): Int32Array {
  const count = m.positions.length / 3;
  const first = new Map<string, number>();
  const out = new Int32Array(count);
  for (let v = 0; v < count; v++) {
    const key = `${m.positions[3 * v]},${m.positions[3 * v + 1]},${m.positions[3 * v + 2]}`;
    const known = first.get(key);
    if (known === undefined) first.set(key, v);
    out[v] = known ?? v;
  }
  return out;
}

/**
 * The mesh's holes: its open edges (an edge with more triangles running one way along it than the
 * other, corners welded by position) chained end to start into loops, each loop its welded vertex
 * indices in the direction the mesh's own triangles run along them. An edge used one way twice and
 * the other way not at all is in its loops twice. A chain that cannot come back to its start (a
 * corner with more open edges leaving than arriving) is left out.
 */
export function openLoops(m: StructuralMesh): number[][] {
  const corner = weldedCorners(m);
  // net uses of each undirected edge, counted along (low → high)
  const net = new Map<string, number>();
  const ends = new Map<string, [number, number]>();
  for (let t = 0; t + 2 < m.indices.length; t += 3)
    for (let c = 0; c < 3; c++) {
      const a = corner[m.indices[t + c]];
      const b = corner[m.indices[t + ((c + 1) % 3)]];
      if (a === b) continue;
      const [low, high] = a < b ? [a, b] : [b, a];
      const key = `${low},${high}`;
      ends.set(key, [low, high]);
      net.set(key, (net.get(key) ?? 0) + (a < b ? 1 : -1));
    }
  // the open half-edges, as the existing triangles run them, in first-met order
  const leaving = new Map<number, number[]>();
  let open = 0;
  for (const [key, n] of net) {
    if (n === 0) continue;
    const [low, high] = ends.get(key)!;
    const [from, to] = n > 0 ? [low, high] : [high, low];
    for (let k = 0; k < Math.abs(n); k++) {
      const list = leaving.get(from);
      if (list) list.push(to);
      else leaving.set(from, [to]);
      open++;
    }
  }
  const loops: number[][] = [];
  for (const start of [...leaving.keys()]) {
    while ((leaving.get(start)?.length ?? 0) > 0) {
      const loop = [start];
      let at = leaving.get(start)!.shift()!;
      let closed = true;
      while (at !== start) {
        loop.push(at);
        const next = leaving.get(at);
        if (!next || next.length === 0 || loop.length > open) {
          closed = false;
          break;
        }
        at = next.shift()!;
      }
      if (closed) loops.push(loop);
    }
  }
  return loops;
}

/** The corners in metres from the first, so global coordinates lose no precision. */
function cornersInMetres(m: StructuralMesh, loop: readonly number[]): Vec[] {
  const [ox, oy, oz] = [0, 1, 2].map((axis) => m.positions[3 * loop[0] + axis]);
  return loop.map((v): Vec => [
    (m.positions[3 * v] - ox) * m.scale[0],
    (m.positions[3 * v + 1] - oy) * m.scale[1],
    (m.positions[3 * v + 2] - oz) * m.scale[2]
  ]);
}

/** The Newell normal of a ring: twice its area along the plane's normal, in its winding. */
function newell(ring: readonly (readonly [number, number, number])[]): Vec {
  const n: Vec = [0, 0, 0];
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay, az] = ring[i];
    const [bx, by, bz] = ring[(i + 1) % ring.length];
    n[0] += (ay - by) * (az + bz);
    n[1] += (az - bz) * (ax + bx);
    n[2] += (ax - bx) * (ay + by);
  }
  return n;
}

const cross = (u: readonly number[], w: readonly number[]): Vec => [
  u[1] * w[2] - u[2] * w[1],
  u[2] * w[0] - u[0] * w[2],
  u[0] * w[1] - u[1] * w[0]
];
const dot = (u: readonly number[], w: readonly number[]): number =>
  u[0] * w[0] + u[1] * w[1] + u[2] * w[2];

/**
 * Two axes spanning the plane of `normal`, wound so u × v points along it: a ring that runs
 * counter-clockwise in (u, v) has its Newell normal along `normal`.
 */
function planeAxes(normal: Vec): [Vec, Vec] {
  const length = Math.hypot(...normal);
  const n: Vec =
    length > 0 ? [normal[0] / length, normal[1] / length, normal[2] / length] : [0, 0, 1];
  // the world axis least along the normal
  const abs = n.map(Math.abs);
  const axis: Vec =
    abs[0] <= abs[1] && abs[0] <= abs[2] ? [1, 0, 0] : abs[1] <= abs[2] ? [0, 1, 0] : [0, 0, 1];
  const raw = cross(axis, n);
  const ul = Math.hypot(...raw);
  const u: Vec = [raw[0] / ul, raw[1] / ul, raw[2] / ul];
  return [u, cross(n, u)];
}

/** The corners on the two axes of the outer ring's Newell plane. */
function inPlane(
  corners: readonly (readonly [number, number, number])[],
  outerEnd: number
): number[] {
  const [u, v] = planeAxes(newell(corners.slice(0, outerEnd)));
  return corners.flatMap((p) => [dot(p, u), dot(p, v)]);
}

/**
 * Earcut on the two axes of the corners' Newell plane (the outer ring's: corners before the first
 * of `holeStarts`); corners in metres. Earcut's triangles, as corner indices, in its winding.
 */
export function earcutInPlane(
  corners: readonly (readonly [number, number, number])[],
  holeStarts: readonly number[]
): number[] {
  const flat = inPlane(corners, holeStarts.length ? holeStarts[0] : corners.length);
  return earcut(flat, holeStarts.length ? [...holeStarts] : null, 2);
}

/** The sign of the turn a → b → c in the plane. */
const turn = (p: number[], a: number, b: number, c: number): number =>
  Math.sign(
    (p[2 * b] - p[2 * a]) * (p[2 * c + 1] - p[2 * a + 1]) -
      (p[2 * b + 1] - p[2 * a + 1]) * (p[2 * c] - p[2 * a])
  );

/** Whether two edges of the ring that share no corner pass strictly through each other. */
function crossesItself(flat: number[]): boolean {
  const n = flat.length / 2;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [a, b, c, d] = [i, (i + 1) % n, j, (j + 1) % n];
      if (
        turn(flat, a, b, c) * turn(flat, a, b, d) < 0 &&
        turn(flat, c, d, a) * turn(flat, c, d, b) < 0
      )
        return true;
    }
  return false;
}

/** A loop under this area in square metres has none: its corners are on one line. */
const NO_AREA_M2 = 1e-6;

/** A loop's area in its Newell plane, in square metres. */
export const loopAreaM2 = (m: StructuralMesh, loop: readonly number[]): number =>
  Math.hypot(...newell(cornersInMetres(m, loop))) / 2;

/**
 * The patches that close the mesh's small holes (`openLoops`): a loop of at most `maxEdges` edges
 * whose area in its Newell plane, in metres, is at most `maxAreaM2` and that does not cross itself
 * there is earcut in that plane, each triangle wound against the loop's direction so the patch
 * faces out, as triangles over `m`'s vertex indices (`added`). A loop of no area (under
 * `NO_AREA_M2`: corners on one line, a seam), which earcut gives no triangle, is fanned from its
 * first corner instead, each triangle against the loop's order. Any other loop, a loop with area
 * that earcut does not cover whole among them, is `refused`.
 */
export function fillSmallHoles(
  m: StructuralMesh,
  limits: HoleFillLimits
): { added: Uint32Array; filled: number; refused: number } {
  const added: number[] = [];
  let filled = 0;
  let refused = 0;
  for (const loop of openLoops(m)) {
    const corners = cornersInMetres(m, loop);
    const normal = newell(corners);
    const areaM2 = loopAreaM2(m, loop);
    if (loop.length > limits.maxEdges || areaM2 > limits.maxAreaM2) {
      refused++;
      continue;
    }
    const flat = inPlane(corners, corners.length);
    if (crossesItself(flat)) {
      refused++;
      continue;
    }
    const triangles = earcut(flat, null, 2);
    if (triangles.length === 3 * (loop.length - 2)) {
      for (let t = 0; t < triangles.length; t += 3) {
        const [a, b, c] = [triangles[t], triangles[t + 1], triangles[t + 2]];
        const facing = dot(cross(sub(corners[b], corners[a]), sub(corners[c], corners[a])), normal);
        // the loop runs as the surface around the hole does; the patch runs the other way
        if (facing > 0) added.push(loop[a], loop[c], loop[b]);
        else added.push(loop[a], loop[b], loop[c]);
      }
    } else if (areaM2 < NO_AREA_M2) {
      // corners on one line, which earcut leaves out: a fan from the first corner, each triangle
      // against the loop's order, closes it with triangles of no area
      for (let i = 1; i + 1 < loop.length; i++) added.push(loop[0], loop[i + 1], loop[i]);
    } else {
      // earcut left out part of a loop with area (a spike folding back along an edge): a fan
      // there could overlap or face in
      refused++;
      continue;
    }
    filled++;
  }
  return { added: Uint32Array.from(added), filled, refused };
}

const sub = (a: readonly number[], b: readonly number[]): Vec => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2]
];

/** A solid as a structural mesh: x, y in grid steps of `unitMetres`, z in decimetres. */
export function solidStructure(m: SolidMesh, unitMetres: number): StructuralMesh {
  const count = m.x.length;
  const positions = new Float64Array(3 * count);
  for (let v = 0; v < count; v++) {
    positions[3 * v] = m.x[v];
    positions[3 * v + 1] = m.y[v];
    positions[3 * v + 2] = m.zDm[v];
  }
  return { positions, indices: m.indices, scale: [unitMetres, unitMetres, 0.1] };
}

/**
 * The solid with `added` (triangles over its vertex indices) appended, a new vertex for each added
 * corner: the triangle's normal in metres (x, y at `unitMetres` a step, z in decimetres over 10)
 * ×127, and gradient 255 unless the triangle is a wall as the tile shader classes one (|n.z| under
 * `REPAIR_WALL_NORMAL_Z` of the normal's length), when each corner keeps its own vertex's.
 */
export function withAddedTriangles(
  m: SolidMesh,
  added: Uint32Array,
  unitMetres: number
): SolidMesh {
  const base = m.x.length;
  const count = added.length;
  const x = new Int32Array(base + count);
  const y = new Int32Array(base + count);
  const zDm = new Uint16Array(base + count);
  const normals = new Int8Array(3 * (base + count));
  const gradient = new Uint8Array(base + count);
  x.set(m.x);
  y.set(m.y);
  zDm.set(m.zDm);
  normals.set(m.normals);
  gradient.set(m.gradient);
  for (let t = 0; t < count; t += 3) {
    const corners = [added[t], added[t + 1], added[t + 2]];
    const [a, b, c] = corners;
    const u = [
      (m.x[b] - m.x[a]) * unitMetres,
      (m.y[b] - m.y[a]) * unitMetres,
      (m.zDm[b] - m.zDm[a]) / 10
    ];
    const w = [
      (m.x[c] - m.x[a]) * unitMetres,
      (m.y[c] - m.y[a]) * unitMetres,
      (m.zDm[c] - m.zDm[a]) / 10
    ];
    const n = cross(u, w);
    const length = Math.hypot(...n);
    const wall = length > 0 && Math.abs(n[2]) < REPAIR_WALL_NORMAL_Z * length;
    const unit =
      length > 0 ? n.map((value) => Math.round((value / length) * NORMAL_SCALE) + 0) : [0, 0, 0];
    corners.forEach((v, k) => {
      const at = base + t + k;
      x[at] = m.x[v];
      y[at] = m.y[v];
      zDm[at] = m.zDm[v];
      normals.set(unit, 3 * at);
      gradient[at] = wall ? m.gradient[v] : FULL_GRADIENT;
    });
  }
  const indices = new Uint32Array(m.indices.length + count);
  indices.set(m.indices);
  for (let k = 0; k < count; k++) indices[m.indices.length + k] = base + k;
  return { x, y, zDm, normals, gradient, indices };
}
