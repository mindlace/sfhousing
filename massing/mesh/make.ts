import earcut from 'earcut';
import { triangulateD, TriangulateResult } from 'clipper2-ts';
import { fromFrame, toFrame, type Ring } from '../geom/frame';
import { area, difference, inflate, polygons, region, union } from '../geom/rings';
import type { Prism } from '../layout/build';
import type { Lot } from '../population/types';
import type { ModelMesh } from './types';

/** Heights closer than this are one level. */
const LEVEL_M = 1e-4;
/** Ground under this is clipper's crumb, not a face. */
const CRUMB_M2 = 0.01;
/** Positions are millimetres; a vertex this near an edge's line, between its ends, splits it. */
const ON_EDGE_M = 0.01;
/** Corners at one height this close in plan are one corner (the prisms' own rounding). */
const SNAP_M = 0.005;
const MAX_INDEX_16 = 65536;

type Vec = [number, number, number];
interface Triangle {
  at: [Vec, Vec, Vec];
  normal: Vec;
}

const mm = (v: number): number => Math.round(v * 1000) / 1000;
const keyOf = (p: Vec): string => `${p[0]},${p[1]},${p[2]}`;

interface Slab {
  bottomM: number;
  topM: number;
  ground: Ring[];
}

/** Clipper's slits and spurs under this wide are not ground: closed, then opened by half of it. */
const TIDY_M = 0.01;
const tidy = (ground: Ring[]): Ring[] =>
  inflate(inflate(inflate(inflate(ground, TIDY_M), -TIDY_M), -TIDY_M), TIDY_M);

/** The same ground, to a tenth of a square metre either way. */
const sameGround = (a: Ring[], b: Ring[]): boolean =>
  area(difference(a, b)) + area(difference(b, a)) < 0.1;

/**
 * The solid as slabs: between each two heights where a prism starts or stops, the ground of every
 * prism standing across it. Neighbouring slabs on the same ground are one.
 */
function slabsOf(prisms: readonly Prism[]): Slab[] {
  const live = prisms.filter((p) => p.topM - p.bottomM > LEVEL_M && area(p.rings) > CRUMB_M2);
  const heights = live.flatMap((p) => [p.bottomM, p.topM]).sort((a, b) => a - b);
  const levels = heights.filter((h, i) => i === 0 || h - heights[i - 1] > LEVEL_M);
  const raw: Slab[] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const bottomM = levels[k];
    const topM = levels[k + 1];
    const across = live.filter((p) => p.bottomM <= bottomM + LEVEL_M && p.topM >= topM - LEVEL_M);
    const ground = across.length ? tidy(union(...across.map((p) => region(p.rings)))) : [];
    raw.push({ bottomM, topM, ground });
  }
  const slabs: Slab[] = [];
  for (const slab of raw) {
    const last = slabs[slabs.length - 1];
    if (last && sameGround(last.ground, slab.ground)) last.topM = slab.topM;
    else slabs.push(slab);
  }
  return slabs.filter((s) => area(s.ground) > CRUMB_M2);
}

/** A polygon (outer, then holes) as triangles of its own points, each counter-clockwise. */
function triangulate(polygon: Ring[]): [number, number][][] {
  const solved = triangulateD(
    polygon.map((ring) => ring.map(([x, y]) => ({ x, y }))),
    3
  );
  const found: [number, number][][] =
    solved.result === TriangulateResult.success
      ? solved.solution.map((t) => t.map((p) => [p.x, p.y] as [number, number]))
      : earcutTriangles(polygon);
  return found
    .filter((t) => t.length === 3)
    .map((t) => (cross2(t[0], t[1], t[2]) < 0 ? [t[0], t[2], t[1]] : t))
    .filter((t) => Math.abs(cross2(t[0], t[1], t[2])) > 1e-9);
}

const cross2 = (a: number[], b: number[], c: number[]): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** When clipper's triangulation gives up: earcut on the same rings. */
function earcutTriangles(polygon: Ring[]): [number, number][][] {
  const flat: number[] = [];
  const holes: number[] = [];
  polygon.forEach((ring, k) => {
    if (k > 0) holes.push(flat.length / 2);
    for (const [x, y] of ring) flat.push(x, y);
  });
  const index = earcut(flat, holes);
  const out: [number, number][][] = [];
  for (let t = 0; t < index.length; t += 3)
    out.push([0, 1, 2].map((c) => [flat[index[t + c] * 2], flat[index[t + c] * 2 + 1]]));
  return out;
}

/** Every face of the slabs: top and bottom where the ground differs, a wall along each edge. */
function trianglesOf(slabs: Slab[]): Triangle[] {
  const out: Triangle[] = [];
  const flatFaces = (ground: Ring[], z: number, up: boolean): void => {
    if (area(ground) <= CRUMB_M2) return;
    for (const polygon of polygons(ground))
      for (const t of triangulate(polygon)) {
        const [a, b, c] = t;
        const at: [Vec, Vec, Vec] = up
          ? [
              [mm(a[0]), mm(a[1]), z],
              [mm(b[0]), mm(b[1]), z],
              [mm(c[0]), mm(c[1]), z]
            ]
          : [
              [mm(a[0]), mm(a[1]), z],
              [mm(c[0]), mm(c[1]), z],
              [mm(b[0]), mm(b[1]), z]
            ];
        out.push({ at, normal: [0, 0, up ? 1 : -1] });
      }
  };
  slabs.forEach((slab, k) => {
    const below =
      k > 0 && Math.abs(slabs[k - 1].topM - slab.bottomM) < LEVEL_M ? slabs[k - 1] : null;
    const above =
      k + 1 < slabs.length && Math.abs(slabs[k + 1].bottomM - slab.topM) < LEVEL_M
        ? slabs[k + 1]
        : null;
    flatFaces(above ? difference(slab.ground, above.ground) : slab.ground, slab.topM, true);
    flatFaces(below ? difference(slab.ground, below.ground) : slab.ground, slab.bottomM, false);
    // clipper's outers run counter-clockwise and its holes clockwise: the solid is on the left
    for (const ring of slab.ground)
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[(i + 1) % ring.length];
        const length = Math.hypot(bx - ax, by - ay);
        if (length < 1e-6) continue;
        const normal: Vec = [(by - ay) / length, -(bx - ax) / length, 0];
        const a0: Vec = [mm(ax), mm(ay), slab.bottomM];
        const b0: Vec = [mm(bx), mm(by), slab.bottomM];
        const a1: Vec = [mm(ax), mm(ay), slab.topM];
        const b1: Vec = [mm(bx), mm(by), slab.topM];
        out.push({ at: [a0, b0, b1], normal }, { at: [a0, b1, a1], normal });
      }
  });
  return out;
}

/** A triangle with no area: a corner on the line through the other two (or two corners one). */
function flat(t: Triangle): boolean {
  const [a, b, c] = t.at;
  const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const cross = Math.hypot(
    e1[1] * e2[2] - e1[2] * e2[1],
    e1[2] * e2[0] - e1[0] * e2[2],
    e1[0] * e2[1] - e1[1] * e2[0]
  );
  return cross < 1e-6;
}

/** Corners within `SNAP_M` of an earlier one at the same height move to it; collapsed triangles go. */
function snap(triangles: Triangle[]): Triangle[] {
  const cells = new Map<string, Vec[]>();
  const cell = (v: number): number => Math.floor(v / (2 * SNAP_M));
  const moved = new Map<string, Vec>();
  const place = (p: Vec): Vec => {
    const known = moved.get(keyOf(p));
    if (known) return known;
    for (let cx = cell(p[0]) - 1; cx <= cell(p[0]) + 1; cx++)
      for (let cy = cell(p[1]) - 1; cy <= cell(p[1]) + 1; cy++)
        for (const q of cells.get(`${cx},${cy}`) ?? [])
          if (Math.abs(q[2] - p[2]) < LEVEL_M && Math.hypot(q[0] - p[0], q[1] - p[1]) <= SNAP_M) {
            moved.set(keyOf(p), q);
            return q;
          }
    const home = `${cell(p[0])},${cell(p[1])}`;
    const list = cells.get(home);
    if (list) list.push(p);
    else cells.set(home, [p]);
    moved.set(keyOf(p), p);
    return p;
  };
  return triangles
    .map((t) => ({ ...t, at: t.at.map(place) as [Vec, Vec, Vec] }))
    .filter((t) => new Set(t.at.map(keyOf)).size === 3);
}

/**
 * Faces meet along whole edges: a corner another face has on the middle of an edge splits the
 * triangle there, so the surface has no gaps where a wall of one slab meets the faces of the next.
 */
function weld(triangles: Triangle[]): Triangle[] {
  const CELL_M = 2;
  const points = new Map<string, Vec>();
  for (const t of triangles) for (const p of t.at) points.set(keyOf(p), p);
  const grid = new Map<string, Vec[]>();
  const cellOf = (v: number): number => Math.floor(v / CELL_M);
  for (const p of points.values()) {
    const cell = `${cellOf(p[0])},${cellOf(p[1])}`;
    const list = grid.get(cell);
    if (list) list.push(p);
    else grid.set(cell, [p]);
  }
  /** A corner strictly inside the edge a to b. */
  const inside = (a: Vec, b: Vec): Vec | null => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const lengthSq = dx * dx + dy * dy + dz * dz;
    const from = ON_EDGE_M;
    const x0 = cellOf(Math.min(a[0], b[0]) - from);
    const x1 = cellOf(Math.max(a[0], b[0]) + from);
    const y0 = cellOf(Math.min(a[1], b[1]) - from);
    const y1 = cellOf(Math.max(a[1], b[1]) + from);
    let best: Vec | null = null;
    let bestAlong = Infinity;
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++)
        for (const q of grid.get(`${cx},${cy}`) ?? []) {
          const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy + (q[2] - a[2]) * dz) / lengthSq;
          if (t * Math.sqrt(lengthSq) <= ON_EDGE_M || (1 - t) * Math.sqrt(lengthSq) <= ON_EDGE_M)
            continue;
          const off = Math.hypot(
            q[0] - (a[0] + t * dx),
            q[1] - (a[1] + t * dy),
            q[2] - (a[2] + t * dz)
          );
          if (off <= ON_EDGE_M && t < bestAlong) {
            best = q;
            bestAlong = t;
          }
        }
    return best;
  };
  const out: Triangle[] = [];
  const pending = [...triangles];
  while (pending.length) {
    const t = pending.pop() as Triangle;
    let split = false;
    for (let e = 0; e < 3 && !split; e++) {
      const a = t.at[e];
      const b = t.at[(e + 1) % 3];
      const c = t.at[(e + 2) % 3];
      const q = inside(a, b);
      if (!q) continue;
      pending.push({ at: [a, q, c], normal: t.normal }, { at: [q, b, c], normal: t.normal });
      split = true;
    }
    if (!split && !flat(t)) out.push(t);
  }
  return out;
}

/**
 * Prisms in lot-frame metres to one closed mesh: the plan cut into height slabs, so prisms that
 * touch or overlap share no face and only the surface of their union is made; flat normals; 16-bit
 * indices under 65,536 vertices.
 */
export function meshOfPrisms(prisms: readonly Prism[]): ModelMesh {
  const triangles = weld(snap(trianglesOf(slabsOf(prisms))));
  const vertices = new Map<string, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const index: number[] = [];
  for (const t of triangles)
    for (const p of t.at) {
      const key = `${keyOf(p)}|${keyOf(t.normal)}`;
      let at = vertices.get(key);
      if (at === undefined) {
        at = vertices.size;
        vertices.set(key, at);
        positions.push(...p);
        normals.push(...t.normal);
      }
      index.push(at);
    }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: vertices.size < MAX_INDEX_16 ? new Uint16Array(index) : new Uint32Array(index)
  };
}

/** The lot's frame turned into east and north about its label point, a rotation with no mirror. */
function mapped(
  mesh: ModelMesh,
  mapPoint: (x: number, y: number) => [number, number],
  mapDirection: (x: number, y: number) => [number, number]
): ModelMesh {
  const positions = new Float32Array(mesh.positions.length);
  const normals = new Float32Array(mesh.normals.length);
  for (let k = 0; k < positions.length; k += 3) {
    [positions[k], positions[k + 1]] = mapPoint(mesh.positions[k], mesh.positions[k + 1]);
    positions[k + 2] = mesh.positions[k + 2];
    [normals[k], normals[k + 1]] = mapDirection(mesh.normals[k], mesh.normals[k + 1]);
    normals[k + 2] = mesh.normals[k + 2];
  }
  return { positions, normals, indices: mesh.indices };
}

/**
 * Lot frame (metres from the lot's origin, along its front and into it) to model space: x east,
 * y north, z up, origin the lot's label point.
 */
export function toModelSpace(mesh: ModelMesh, lot: Lot): ModelMesh {
  const [labelX, labelY] = lot.label7131;
  const { u, v } = lot.frame;
  return mapped(
    mesh,
    (x, y) => {
      const [east, north] = fromFrame(lot.frame, [x, y]);
      return [east - labelX, north - labelY];
    },
    (x, y) => [x * u[0] + y * v[0], x * u[1] + y * v[1]]
  );
}

/** The inverse of `toModelSpace`. */
export function toLotFrame(mesh: ModelMesh, lot: Lot): ModelMesh {
  const [labelX, labelY] = lot.label7131;
  const { u, v } = lot.frame;
  return mapped(
    mesh,
    (x, y) => toFrame(lot.frame, [x + labelX, y + labelY]),
    (x, y) => [x * u[0] + y * u[1], x * v[0] + y * v[1]]
  );
}

export const triangleCount = (mesh: ModelMesh): number => mesh.indices.length / 3;
