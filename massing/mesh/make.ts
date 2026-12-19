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
/**
 * The one tolerance of a mesh: corners at one height this close are one corner, a corner this close
 * to an edge lies on it and `openEdges` welds at it.
 */
export const MESH_TOLERANCE_M = 0.005;
/** Distances compare against the tolerance with this much float slack. */
const reachOf = (toleranceM: number): number => toleranceM + 1e-9;
const MAX_INDEX_16 = 65536;

type Vec = [number, number, number];
interface Triangle {
  at: [Vec, Vec, Vec];
  normal: Vec;
  /** Whether edge i (corner i to corner i + 1) is on the face's edge, not inside it. */
  boundary: [boolean, boolean, boolean];
  /** The corners of this triangle's ancestors in the weld: never split points, so no loop. */
  lineage?: Set<string>;
}

const mm = (v: number): number => Math.round(v * 1000) / 1000;
const keyOf = (p: Vec): string => `${p[0]},${p[1]},${p[2]}`;
const undirected = (a: Vec, b: Vec): string => {
  const [x, y] = [keyOf(a), keyOf(b)];
  return x < y ? `${x}|${y}` : `${y}|${x}`;
};

interface Slab {
  bottomM: number;
  topM: number;
  ground: Ring[];
}

/** Gaps and spurs under 2 cm are not ground: the ground is closed by 1 cm, then opened by it. */
const TIDY_M = 0.01;
const tidy = (ground: Ring[]): Ring[] =>
  inflate(inflate(inflate(inflate(ground, TIDY_M), -TIDY_M), -TIDY_M), TIDY_M);

/**
 * Corners on a 5 mm grid: where two prisms' edges are meant to run together but differ by a hair,
 * they differ by none or by at least 5 mm, never by less than the tolerance.
 */
const gridded = (rings: Ring[], gridM: number): Ring[] =>
  rings.map((ring) =>
    ring.map(([x, y]) => [Math.round(x / gridM) * gridM, Math.round(y / gridM) * gridM])
  );

/** The same ground, to a tenth of a square metre either way. */
const sameGround = (a: Ring[], b: Ring[]): boolean =>
  area(difference(a, b)) + area(difference(b, a)) < 0.1;

/**
 * The solid as slabs: between each two heights where a prism starts or stops, the ground of every
 * prism standing across it. Neighbouring slabs on the same ground are one.
 */
function slabsOf(prisms: readonly Prism[], toleranceM: number, exact: boolean): Slab[] {
  const live = prisms.filter((p) => p.topM - p.bottomM > LEVEL_M && area(p.rings) > CRUMB_M2);
  const heights = live.flatMap((p) => [p.bottomM, p.topM]).sort((a, b) => a - b);
  const levels = heights.filter((h, i) => i === 0 || h - heights[i - 1] > LEVEL_M);
  const raw: Slab[] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const bottomM = levels[k];
    const topM = levels[k + 1];
    const across = live.filter((p) => p.bottomM <= bottomM + LEVEL_M && p.topM >= topM - LEVEL_M);
    const ground = across.length
      ? exact
        ? union(...across.map((p) => region(p.rings)))
        : tidy(union(...across.map((p) => region(gridded(p.rings, toleranceM)))))
      : [];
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

/** Triangles of a polygon (outer, then holes), from its own points. */
export type Triangulator = (polygon: Ring[]) => [number, number][][];

const trianglesArea = (triangles: [number, number][][]): number =>
  triangles.reduce((sum, t) => sum + Math.abs(cross2(t[0], t[1], t[2])) / 2, 0);

/**
 * Clipper's triangulation; earcut's when clipper gives up or its triangles do not add up to the
 * polygon (they overlap or leave a gap: seen on slivers a few millimetres wide).
 */
const clipperTriangles: Triangulator = (polygon) => {
  const solved = triangulateD(
    polygon.map((ring) => ring.map(([x, y]) => ({ x, y }))),
    3
  );
  if (solved.result === TriangulateResult.success) {
    const found = solved.solution.map((t) => t.map((p) => [p.x, p.y] as [number, number]));
    const want = area(polygon);
    if (Math.abs(trianglesArea(found) - want) <= 1e-6 * Math.max(1, want)) return found;
  }
  return earcutTriangles(polygon);
};

/** The triangles counter-clockwise, with none that has no area. */
function triangulate(polygon: Ring[], triangulator: Triangulator): [number, number][][] {
  return triangulator(polygon)
    .filter((t) => t.length === 3)
    .map((t) => (cross2(t[0], t[1], t[2]) < 0 ? [t[0], t[2], t[1]] : t))
    .filter((t) => Math.abs(cross2(t[0], t[1], t[2])) > 1e-9);
}

const cross2 = (a: number[], b: number[], c: number[]): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

/** When clipper's triangulation gives up: earcut on the same rings. */
export function earcutTriangles(polygon: Ring[]): [number, number][][] {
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
function trianglesOf(slabs: Slab[], triangulator: Triangulator): Triangle[] {
  const out: Triangle[] = [];
  const flatFaces = (ground: Ring[], z: number, up: boolean): void => {
    if (area(ground) <= CRUMB_M2) return;
    for (const polygon of polygons(ground)) {
      const faces = triangulate(polygon, triangulator).map(([a, b, c]) => {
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
        return at;
      });
      // an edge two of the polygon's triangles share is inside the face: no neighbour to meet
      const uses = new Map<string, number>();
      for (const at of faces)
        for (let e = 0; e < 3; e++) {
          const key = undirected(at[e], at[(e + 1) % 3]);
          uses.set(key, (uses.get(key) ?? 0) + 1);
        }
      for (const at of faces)
        out.push({
          at,
          normal: [0, 0, up ? 1 : -1],
          boundary: [0, 1, 2].map((e) => uses.get(undirected(at[e], at[(e + 1) % 3])) === 1) as [
            boolean,
            boolean,
            boolean
          ]
        });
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
        // the diagonal is inside the wall
        out.push(
          { at: [a0, b0, b1], normal, boundary: [true, true, false] },
          { at: [a0, b1, a1], normal, boundary: [false, true, true] }
        );
      }
  });
  return out;
}

/** The least height of a triangle over any of its sides (m). */
function depthOf(a: Vec, b: Vec, c: Vec): number {
  const cross = (p: Vec, q: Vec, r: Vec): number =>
    Math.hypot(
      (q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1]),
      (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]),
      (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    );
  const longest = Math.max(
    Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]),
    Math.hypot(c[1] - b[1], c[0] - b[0], c[2] - b[2]),
    Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2])
  );
  return longest > 0 ? cross(a, b, c) / longest : 0;
}

/**
 * A triangle no deeper than the tolerance whose longest side is on the face's edge: its neighbour
 * across that side splits at its third corner, and the two short sides are the neighbours' own.
 */
function sliverOnEdge(t: Triangle, toleranceM: number): boolean {
  if (depthOf(...t.at) > reachOf(toleranceM)) return false;
  const lengths = [0, 1, 2].map((e) => {
    const a = t.at[e];
    const b = t.at[(e + 1) % 3];
    return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  });
  return t.boundary[lengths.indexOf(Math.max(...lengths))];
}

/**
 * Corners within the tolerance of an earlier one at the same height move to it; triangles left
 * with two corners one go.
 */
function snap(triangles: Triangle[], toleranceM: number): Triangle[] {
  const reach = reachOf(toleranceM);
  const cells = new Map<string, Vec[]>();
  const cell = (v: number): number => Math.floor(v / (2 * toleranceM));
  const moved = new Map<string, Vec>();
  const place = (p: Vec): Vec => {
    const known = moved.get(keyOf(p));
    if (known) return known;
    for (let cx = cell(p[0]) - 1; cx <= cell(p[0]) + 1; cx++)
      for (let cy = cell(p[1]) - 1; cy <= cell(p[1]) + 1; cy++)
        for (const q of cells.get(`${cx},${cy}`) ?? [])
          if (Math.abs(q[2] - p[2]) < LEVEL_M && Math.hypot(q[0] - p[0], q[1] - p[1]) <= reach) {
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
 * Two triangles on the same three corners facing opposite ways are a seam inside the solid (a
 * sliver of one slab's top meeting the sliver of the next one's underside): both go.
 */
function cancelSeams(triangles: Triangle[]): Triangle[] {
  const byCorners = new Map<string, Triangle[]>();
  for (const t of triangles) {
    const key = t.at.map(keyOf).sort().join('|');
    const list = byCorners.get(key);
    if (list) list.push(t);
    else byCorners.set(key, [t]);
  }
  const gone = new Set<Triangle>();
  for (const list of byCorners.values())
    for (const t of list)
      if (!gone.has(t)) {
        const other = list.find(
          (u) =>
            u !== t &&
            !gone.has(u) &&
            u.normal[0] * t.normal[0] + u.normal[1] * t.normal[1] + u.normal[2] * t.normal[2] < 0
        );
        if (other) {
          gone.add(t);
          gone.add(other);
        }
      }
  return triangles.filter((t) => !gone.has(t));
}

/** Thrown when welding keeps splitting past its bound: a bug in the mesh, never a quiet loop. */
export class MeshWeldError extends Error {
  constructor(splits: number) {
    super(`mesh weld split triangles ${splits} times without settling`);
    this.name = 'MeshWeldError';
  }
}

/** Splits one triangle takes in a weld before it is taken for a loop, per input triangle. */
const SPLITS_PER_TRIANGLE = 400;

/**
 * Faces meet along whole edges: a corner another face has on the middle of an edge splits the
 * triangle there, so the surface has no gaps where a wall of one slab meets the faces of the next.
 * Only the edges on the face's outline are split (not the diagonals a
 * triangulation adds), and never at a corner of the triangle or of one it came from, so a triangle
 * cannot come round to itself. A thin triangle on the outline whose third corner lies on that edge
 * is dropped, its neighbour having split there.
 */
function weld(triangles: Triangle[], maxSplits: number, toleranceM: number): Triangle[] {
  const reach = reachOf(toleranceM);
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
  /** The corners strictly inside the edge a to b, nearest a first. */
  const inside = (a: Vec, b: Vec): Vec[] => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const length = Math.hypot(dx, dy, dz);
    const found: { q: Vec; along: number }[] = [];
    const x0 = cellOf(Math.min(a[0], b[0]) - toleranceM);
    const x1 = cellOf(Math.max(a[0], b[0]) + toleranceM);
    const y0 = cellOf(Math.min(a[1], b[1]) - toleranceM);
    const y1 = cellOf(Math.max(a[1], b[1]) + toleranceM);
    for (let cx = x0; cx <= x1; cx++)
      for (let cy = y0; cy <= y1; cy++)
        for (const q of grid.get(`${cx},${cy}`) ?? []) {
          const along = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy + (q[2] - a[2]) * dz) / length;
          if (along <= reach || length - along <= reach) continue;
          const off = Math.hypot(
            q[0] - (a[0] + (along * dx) / length),
            q[1] - (a[1] + (along * dy) / length),
            q[2] - (a[2] + (along * dz) / length)
          );
          if (off <= reach) found.push({ q, along });
        }
    return found.sort((p, q) => p.along - q.along).map((f) => f.q);
  };
  const out: Triangle[] = [];
  const pending = triangles.filter((t) => !sliverOnEdge(t, toleranceM));
  const limit = Math.min(maxSplits, SPLITS_PER_TRIANGLE * Math.max(1, pending.length));
  let splits = 0;
  while (pending.length) {
    const t = pending.pop() as Triangle;
    let split = false;
    for (let e = 0; e < 3 && !split; e++) {
      const a = t.at[e];
      const b = t.at[(e + 1) % 3];
      const c = t.at[(e + 2) % 3];
      if (!t.boundary[e]) continue;
      const lineage = t.lineage ?? new Set(t.at.map(keyOf));
      for (const q of inside(a, b)) {
        if (lineage.has(keyOf(q))) continue;
        const next = new Set(lineage).add(keyOf(q));
        const first: Triangle = {
          at: [a, q, c],
          normal: t.normal,
          boundary: [true, false, t.boundary[(e + 2) % 3]],
          lineage: next
        };
        const second: Triangle = {
          at: [q, b, c],
          normal: t.normal,
          boundary: [true, t.boundary[(e + 1) % 3], false],
          lineage: next
        };
        if (++splits > limit) throw new MeshWeldError(splits);
        pending.push(first, second);
        split = true;
        break;
      }
    }
    if (!split) out.push(t);
  }
  return out;
}

/** The volume the triangles enclose (m3); the sign says which way they face. */
function volumeOf(triangles: Triangle[]): number {
  let volume = 0;
  for (const { at } of triangles) {
    const [a, b, c] = at;
    volume +=
      (a[0] * (b[1] * c[2] - b[2] * c[1]) +
        a[1] * (b[2] * c[0] - b[0] * c[2]) +
        a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6;
  }
  return volume;
}

/** How a mesh's edges are used, corners welded by position. */
export interface EdgeUse {
  /** Edges with more triangles running one way along them than the other: gaps. */
  open: number;
  /** Edges closed but used four times or more: two solids touching along a line or at a corner. */
  pinched: number;
}

function edgeUse(triangles: Triangle[]): EdgeUse {
  const uses = new Map<string, [number, number]>();
  for (const t of triangles)
    for (let c = 0; c < 3; c++) {
      const a = keyOf(t.at[c]);
      const b = keyOf(t.at[(c + 1) % 3]);
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
      const counts = uses.get(edge) ?? [0, 0];
      counts[a < b ? 0 : 1]++;
      uses.set(edge, counts);
    }
  const all = [...uses.values()];
  return {
    open: all.filter(([f, r]) => f !== r).length,
    pinched: all.filter(([f, r]) => f === r && f > 1).length
  };
}

/**
 * The first pass keeps every ring corner where it is (the judge reads the mesh back and its
 * measures turn on millimetres). A mesh with a gap or a pinch is made again on a grid of the
 * tolerance, then of 2, 4, 8 and 16 times it (8 cm): a hair's difference the first pass cannot tell from an edge
 * becomes none. A coarser mesh is kept only when it has fewer gaps (or as many and fewer
 * pinches) and its volume is within `RETRY_VOLUME_SHARE` of the first pass's; retrying stops
 * after three passes that gain nothing.
 */
const TOLERANCE_STEPS = [0, 1, 2, 4, 8, 16];
const RETRY_VOLUME_SHARE = 0.005;
const RETRIES_WITHOUT_GAIN = 3;

/**
 * Prisms in lot-frame metres to one closed mesh: the plan cut into height slabs, so prisms that
 * touch or overlap share no face and only the surface of their union is made; flat normals; 16-bit
 * indices under 65,536 vertices.
 */
export function meshOfPrisms(prisms: readonly Prism[]): ModelMesh {
  return meshOfPrismsUsing(prisms, {});
}

export interface MeshOptions {
  /** Triangulates a face's polygon (default: clipper's, earcut when it gives up). */
  triangulator?: Triangulator;
  /** Splits allowed in all before `MeshWeldError` (default: 400 a triangle). */
  maxSplits?: number;
}

/** `meshOfPrisms` and how its edges are used: `open` is 0 for a closed mesh. */
export function meshOfPrismsChecked(prisms: readonly Prism[]): { mesh: ModelMesh } & EdgeUse {
  let use: EdgeUse = { open: 0, pinched: 0 };
  const mesh = meshOfPrismsUsing(prisms, {}, (u) => (use = u));
  return { mesh, ...use };
}

/** `meshOfPrisms` with the triangulator and the weld's bound given. */
export function meshOfPrismsUsing(
  prisms: readonly Prism[],
  options: MeshOptions,
  onUse?: (use: EdgeUse) => void
): ModelMesh {
  const triangulator = options.triangulator ?? clipperTriangles;
  let best: { triangles: Triangle[]; use: EdgeUse } | null = null;
  let firstVolume = 0;
  let withoutGain = 0;
  let failure: unknown = null;
  for (const scale of TOLERANCE_STEPS) {
    const exact = scale === 0;
    const toleranceM = MESH_TOLERANCE_M * (exact ? 1 : scale);
    try {
      const triangles = cancelSeams(
        weld(
          cancelSeams(
            snap(trianglesOf(slabsOf(prisms, toleranceM, exact), triangulator), toleranceM)
          ),
          options.maxSplits ?? Infinity,
          toleranceM
        )
      );
      const use = edgeUse(triangles);
      const volume = volumeOf(triangles);
      if (!best) {
        best = { triangles, use };
        firstVolume = volume;
      } else if (
        (use.open < best.use.open ||
          (use.open === best.use.open && use.pinched < best.use.pinched)) &&
        Math.abs(volume - firstVolume) <= RETRY_VOLUME_SHARE * Math.abs(firstVolume)
      ) {
        best = { triangles, use };
        withoutGain = 0;
      } else withoutGain++;
      if ((best.use.open === 0 && best.use.pinched === 0) || withoutGain >= RETRIES_WITHOUT_GAIN)
        break;
    } catch (error) {
      if (!(error instanceof MeshWeldError)) throw error;
      failure = error;
      withoutGain++;
      if (withoutGain >= RETRIES_WITHOUT_GAIN && best) break;
    }
  }
  if (!best) throw failure;
  onUse?.(best.use);
  const triangles = best.triangles;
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
