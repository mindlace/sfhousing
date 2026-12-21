import earcut from 'earcut';
import { triangulateD, TriangulateResult } from 'clipper2-ts';
import { ringOps, type Ring, type RingOps } from './rings';

/**
 * The slab mesher: prisms to the closed surface of their union, cut into height slabs. Every
 * length, area and grid it uses is read from a `SolidUnits`, so the same code meshes the massing
 * judge's lot-frame metres (`METRE_UNITS`) and the pipeline's integer grid (`GRID_UNITS`).
 * Relative imports only: the pipeline runs this under tsx.
 */

/** A plan extruded from `bottomM` to `topM` (in the units' heights). */
export interface SolidPrism {
  rings: Ring[];
  bottomM: number;
  topM: number;
}

/** The constants of one mesh, in the units its prisms are given in. */
export interface SolidUnits {
  /** Clipper's precision (decimal places) and the rounding of every flat corner. */
  precision: number;
  /** Heights closer than this are one level. */
  level: number;
  /** Ground under this area is clipper's crumb, not a face. */
  crumb: number;
  /**
   * The one tolerance of a mesh: corners at one height this close are one corner, a corner this
   * close to an edge lies on it and the weld splits at it.
   */
  tolerance: number;
  /** A retry's ground is closed by this, then opened by it; 0 skips the tidying. */
  tidy: number;
  /** Two slabs whose grounds differ by less than this area are one. */
  sameGround: number;
  /** The tolerance multiples a mesh with a gap is made again on, after the exact first pass. */
  retrySteps: readonly number[];
  /** The weld's search grid cell. */
  weldCell: number;
  /**
   * Decimal places every corner is rounded to once the mesh is closed at `precision`; null leaves
   * the corners where the mesh made them. Rounding moves corners by identity, so a shared edge
   * stays shared, and a triangle it collapses goes.
   */
  snapDecimals: number | null;
  /**
   * Whether a wall edge that recurs in consecutive slabs is drawn as one quad up the whole run,
   * not one a slab: a wall is then cut only where its own outline changes.
   */
  mergeWallRuns: boolean;
  /**
   * A slab corner this close to the line through its neighbours, between them, is dropped before
   * the walls and faces are made (the union keeps such pass-through corners); 0 keeps every corner.
   */
  collinearTolerance: number;
  /**
   * A mesh left open is made again keeping flat faces down to this area, and that one kept when it
   * has fewer gaps: the underside of a box hanging a fraction of a step over the one below can be
   * under `crumb` while its walls are made. Null makes no such pass.
   */
  openRetryFaceCrumb: number | null;
}

/** Lot-frame metres, the massing judge's: millimetre corners, a 5 mm tolerance. */
export const METRE_UNITS: SolidUnits = {
  precision: 3,
  level: 1e-4,
  crumb: 0.01,
  tolerance: 0.005,
  tidy: 0.01,
  sameGround: 0.1,
  retrySteps: [1, 2, 4, 8, 16],
  weldCell: 2,
  snapDecimals: null,
  mergeWallRuns: false,
  collinearTolerance: 0,
  openRetryFaceCrumb: null
};

/**
 * Whole grid steps across, decimetres up. The mesh is made at hundredths of a step, where the
 * points clipper adds (two edges crossing off the lattice) lie on both edges to the tolerance, and
 * only the closed mesh is put on whole steps: made on whole steps, clipper truncates each crossing
 * up to a step off its edges, and the slabs' walls and faces round their crossings apart. The
 * tolerance, tidy and retries are the metres' own at that scale (5, then 10 hundredths), the
 * retries stopping at 8 times the tolerance, under half a step. Walls run whole up the slabs
 * where their outline does not change, and corners on a straight edge go (a millionth of a step).
 * A mesh still open is made again keeping every flat face, however small.
 */
export const GRID_UNITS: SolidUnits = {
  precision: 2,
  level: 0.5,
  crumb: 1,
  tolerance: 0.05,
  tidy: 0.1,
  sameGround: 1,
  retrySteps: [1, 2, 4, 8],
  weldCell: 16,
  snapDecimals: 0,
  mergeWallRuns: true,
  collinearTolerance: 1e-6,
  openRetryFaceCrumb: 0
};

/**
 * The one tolerance of a mesh in metres: corners at one height this close are one corner, a corner
 * this close to an edge lies on it and `openEdges` welds at it.
 */
export const MESH_TOLERANCE_M = METRE_UNITS.tolerance;
/** Distances compare against the tolerance with this much float slack. */
const reachOf = (toleranceM: number): number => toleranceM + 1e-9;
const MAX_INDEX_16 = 65536;

type Vec = [number, number, number];
/** A wall's slab bottom and top; NaN, NaN on a flat face. */
type SlabRange = [number, number];
const FLAT: SlabRange = [NaN, NaN];
interface Triangle {
  at: [Vec, Vec, Vec];
  normal: Vec;
  /** Whether edge i (corner i to corner i + 1) is on the face's edge, not inside it. */
  boundary: [boolean, boolean, boolean];
  /** The slab a wall triangle stands across; `FLAT` on a top or bottom. */
  range: SlabRange;
  /** The corners of this triangle's ancestors in the weld: never split points, so no loop. */
  lineage?: Set<string>;
}

/** What every step of one mesh reads: the units and the ring operations at their precision. */
interface Context {
  units: SolidUnits;
  ops: RingOps;
  /** A flat corner rounded to the units' precision. */
  round: (v: number) => number;
  /** A flat face of no more than this area is not made: `crumb`, or a retry's own. */
  faceCrumb: number;
}

const contextOf = (units: SolidUnits, faceCrumb: number = units.crumb): Context => {
  const scale = 10 ** units.precision;
  return {
    units,
    ops: ringOps(units.precision),
    round: (v) => Math.round(v * scale) / scale,
    faceCrumb
  };
};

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

/** Gaps and spurs under twice `tidy` are not ground: the ground is closed by it, then opened. */
const tidyGround = ({ ops, units }: Context, ground: Ring[]): Ring[] =>
  units.tidy > 0
    ? ops.inflate(
        ops.inflate(ops.inflate(ops.inflate(ground, units.tidy), -units.tidy), -units.tidy),
        units.tidy
      )
    : ground;

/**
 * Corners on a grid of the tolerance: where two prisms' edges are meant to run together but differ
 * by a hair, they differ by none or by at least the tolerance, never by less.
 */
const gridded = (rings: Ring[], gridM: number): Ring[] =>
  rings.map((ring) =>
    ring.map(([x, y]) => [Math.round(x / gridM) * gridM, Math.round(y / gridM) * gridM])
  );

/** The same ground, to `sameGround` either way. */
const sameGround = ({ ops, units }: Context, a: Ring[], b: Ring[]): boolean =>
  ops.area(ops.difference(a, b)) + ops.area(ops.difference(b, a)) < units.sameGround;

/**
 * The solid as slabs: between each two heights where a prism starts or stops, the ground of every
 * prism standing across it. Neighbouring slabs on the same ground are one.
 */
function slabsOf(
  context: Context,
  prisms: readonly SolidPrism[],
  toleranceM: number,
  exact: boolean
): Slab[] {
  const { ops, units } = context;
  const live = prisms.filter(
    (p) => p.topM - p.bottomM > units.level && ops.area(p.rings) > units.crumb
  );
  const heights = live.flatMap((p) => [p.bottomM, p.topM]).sort((a, b) => a - b);
  const levels = heights.filter((h, i) => i === 0 || h - heights[i - 1] > units.level);
  const raw: Slab[] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const bottomM = levels[k];
    const topM = levels[k + 1];
    const across = live.filter(
      (p) => p.bottomM <= bottomM + units.level && p.topM >= topM - units.level
    );
    const ground = across.length
      ? exact
        ? ops.union(...across.map((p) => ops.region(p.rings)))
        : tidyGround(
            context,
            ops.union(...across.map((p) => ops.region(gridded(p.rings, toleranceM))))
          )
      : [];
    raw.push({ bottomM, topM, ground });
  }
  const slabs: Slab[] = [];
  for (const slab of raw) {
    const last = slabs[slabs.length - 1];
    if (last && sameGround(context, last.ground, slab.ground)) last.topM = slab.topM;
    else slabs.push(slab);
  }
  const kept = slabs.filter((s) => ops.area(s.ground) > units.crumb);
  return units.collinearTolerance > 0
    ? kept.map((s) => ({
        ...s,
        ground: s.ground.map((ring) => withoutPassThroughs(ring, units.collinearTolerance))
      }))
    : kept;
}

/**
 * The ring without the corners that lie within `tolerance` of the line through their neighbours
 * and between them, taken off one at a time until none is left (never under three corners): the
 * same outline, so the same area.
 */
export function withoutPassThroughs(ring: Ring, tolerance: number): Ring {
  const out = ring.slice();
  let changed = true;
  while (changed && out.length > 3) {
    changed = false;
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const a = out[(i + out.length - 1) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      const length2 = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2;
      if (length2 === 0) continue;
      const off = Math.abs(cross2(a, c, b)) / Math.sqrt(length2);
      const along = ((b[0] - a[0]) * (c[0] - a[0]) + (b[1] - a[1]) * (c[1] - a[1])) / length2;
      if (off <= tolerance && along > 0 && along < 1) {
        out.splice(i, 1);
        i--;
        changed = true;
      }
    }
  }
  return out;
}

/** Triangles of a polygon (outer, then holes), from its own points. */
export type Triangulator = (polygon: Ring[]) => [number, number][][];

const trianglesArea = (triangles: [number, number][][]): number =>
  triangles.reduce((sum, t) => sum + Math.abs(cross2(t[0], t[1], t[2])) / 2, 0);

/**
 * Clipper's triangulation; earcut's when clipper gives up or its triangles do not add up to the
 * polygon (they overlap or leave a gap: seen on slivers a few millimetres wide).
 */
const clipperTriangles =
  ({ ops, units }: Context): Triangulator =>
  (polygon) => {
    const solved = triangulateD(
      polygon.map((ring) => ring.map(([x, y]) => ({ x, y }))),
      units.precision
    );
    if (solved.result === TriangulateResult.success) {
      const found = solved.solution.map((t) => t.map((p) => [p.x, p.y] as [number, number]));
      const want = ops.area(polygon);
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

/**
 * Every face of the slabs: top and bottom where the ground differs, a wall along each edge. With
 * `mergeWallRuns` a wall edge (its rounded corners, one way round) that recurs in slabs one on
 * another is one wall from the first slab's bottom to the last one's top, its range that run.
 */
function trianglesOf(context: Context, slabs: Slab[], triangulator: Triangulator): Triangle[] {
  const { ops, units, round, faceCrumb } = context;
  const out: Triangle[] = [];
  const wall = (a: [number, number], b: [number, number], normal: Vec, range: SlabRange): void => {
    const a0: Vec = [a[0], a[1], range[0]];
    const b0: Vec = [b[0], b[1], range[0]];
    const a1: Vec = [a[0], a[1], range[1]];
    const b1: Vec = [b[0], b[1], range[1]];
    // the diagonal is inside the wall
    out.push(
      { at: [a0, b0, b1], normal, boundary: [true, true, false], range },
      { at: [a0, b1, a1], normal, boundary: [false, true, true], range }
    );
  };
  /** Each wall edge's runs, in the order the edges are first met. */
  const runs = new Map<
    string,
    { a: [number, number]; b: [number, number]; normal: Vec; ranges: SlabRange[] }
  >();
  const flatFaces = (ground: Ring[], z: number, up: boolean): void => {
    if (ops.area(ground) <= faceCrumb) return;
    for (const polygon of ops.polygons(ground)) {
      const faces = triangulate(polygon, triangulator).map(([a, b, c]) => {
        const at: [Vec, Vec, Vec] = up
          ? [
              [round(a[0]), round(a[1]), z],
              [round(b[0]), round(b[1]), z],
              [round(c[0]), round(c[1]), z]
            ]
          : [
              [round(a[0]), round(a[1]), z],
              [round(c[0]), round(c[1]), z],
              [round(b[0]), round(b[1]), z]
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
          ],
          range: FLAT
        });
    }
  };
  slabs.forEach((slab, k) => {
    const below =
      k > 0 && Math.abs(slabs[k - 1].topM - slab.bottomM) < units.level ? slabs[k - 1] : null;
    const above =
      k + 1 < slabs.length && Math.abs(slabs[k + 1].bottomM - slab.topM) < units.level
        ? slabs[k + 1]
        : null;
    flatFaces(above ? ops.difference(slab.ground, above.ground) : slab.ground, slab.topM, true);
    flatFaces(below ? ops.difference(slab.ground, below.ground) : slab.ground, slab.bottomM, false);
    const range: SlabRange = [slab.bottomM, slab.topM];
    // clipper's outers run counter-clockwise and its holes clockwise: the solid is on the left
    for (const ring of slab.ground)
      for (let i = 0; i < ring.length; i++) {
        const [ax, ay] = ring[i];
        const [bx, by] = ring[(i + 1) % ring.length];
        const length = Math.hypot(bx - ax, by - ay);
        if (length < 1e-6) continue;
        const normal: Vec = [(by - ay) / length, -(bx - ax) / length, 0];
        const a: [number, number] = [round(ax), round(ay)];
        const b: [number, number] = [round(bx), round(by)];
        if (!units.mergeWallRuns) {
          wall(a, b, normal, range);
          continue;
        }
        const key = `${a[0]},${a[1]},${b[0]},${b[1]}`;
        const run = runs.get(key);
        const last = run?.ranges[run.ranges.length - 1];
        if (last && Math.abs(last[1] - slab.bottomM) < units.level) last[1] = slab.topM;
        else if (run) run.ranges.push([slab.bottomM, slab.topM]);
        else runs.set(key, { a, b, normal, ranges: [[slab.bottomM, slab.topM]] });
      }
  });
  for (const run of runs.values())
    for (const range of run.ranges) wall(run.a, run.b, run.normal, range);
  return out;
}

/** The least height of a triangle over any of its sides. */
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
function snap({ units }: Context, triangles: Triangle[], toleranceM: number): Triangle[] {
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
          if (
            Math.abs(q[2] - p[2]) < units.level &&
            Math.hypot(q[0] - p[0], q[1] - p[1]) <= reach
          ) {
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
function weld(
  { units }: Context,
  triangles: Triangle[],
  maxSplits: number,
  toleranceM: number
): Triangle[] {
  const reach = reachOf(toleranceM);
  const CELL_M = units.weldCell;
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
          range: t.range,
          lineage: next
        };
        const second: Triangle = {
          at: [q, b, c],
          normal: t.normal,
          boundary: [true, t.boundary[(e + 1) % 3], false],
          range: t.range,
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

/**
 * Every corner rounded to `snapDecimals`, the same corner to the same point, so an edge two
 * triangles shared they still share. A triangle left with two corners one goes: its two other
 * edges run one each way between the same corners, so no edge opens. A triangle's normal is its
 * own again where it still has area (a wall turns with its rounded corners).
 */
function onLattice(triangles: Triangle[], { snapDecimals }: SolidUnits): Triangle[] {
  const scale = 10 ** (snapDecimals ?? 0);
  const onto = (p: Vec): Vec => p.map((v) => Math.round(v * scale) / scale) as Vec;
  const out: Triangle[] = [];
  for (const t of triangles) {
    const at = t.at.map(onto) as [Vec, Vec, Vec];
    if (new Set(at.map(keyOf)).size < 3) continue;
    out.push({ ...t, at, normal: normalOf(at) ?? t.normal });
  }
  return out;
}

/** The unit normal of a counter-clockwise triangle; null when it has no area. */
function normalOf([a, b, c]: [Vec, Vec, Vec]): Vec | null {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: Vec = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length = Math.hypot(...n);
  return length > 1e-12 ? [n[0] / length, n[1] / length, n[2] / length] : null;
}

/** The volume of the slabs: ground times height, whatever the mesh made of it. */
const slabVolume = ({ ops }: Context, slabs: Slab[]): number =>
  slabs.reduce((sum, slab) => sum + ops.area(slab.ground) * (slab.topM - slab.bottomM), 0);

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
 * measures turn on millimetres). A mesh with a gap is made again on a grid of the
 * tolerance times each of `retrySteps` (at metres 1, 2, 4, 8 and 16: 8 cm): a hair's difference
 * the first pass cannot tell from an edge becomes none. A coarser mesh is kept only when it has
 * fewer gaps and its volume is within `RETRY_VOLUME_SHARE` of the first pass's (the slabs', not
 * the mesh's: an open mesh's own volume depends on the origin); retrying stops after three passes
 * that gain nothing.
 */
const RETRY_VOLUME_SHARE = 0.005;
const RETRIES_WITHOUT_GAIN = 3;

/** A pass's triangles and how their edges are used. */
type Pass = { triangles: Triangle[]; use: EdgeUse };

/**
 * The best pass's triangles and how their edges are used. A mesh left open with its pass-through
 * corners dropped is made again keeping them (`collinearTolerance` 0), and that one kept when it
 * has fewer gaps: a corner where two rings touch can round off the straight edge it was on. A mesh
 * still open on the lattice is welded again there (`latticeWelded`); one still open after that is
 * made again keeping flat faces down to `openRetryFaceCrumb`, welded again on the lattice when
 * open, and kept when it has fewer gaps. A mesh closed before these last two steps is as it was.
 */
function bestPass(
  prisms: readonly SolidPrism[],
  units: SolidUnits,
  triangulatorGiven: Triangulator | undefined,
  maxSplits: number
): Pass {
  let best: Pass = bestPassAt(prisms, units, triangulatorGiven, maxSplits);
  const onLatticeWelded = (pass: Pass): Pass =>
    pass.use.open > 0 && units.snapDecimals !== null ? latticeWelded(units, pass, maxSplits) : pass;
  const retry = (again: SolidUnits, faceCrumb: number | undefined, weldAgain: boolean): void => {
    try {
      const made = bestPassAt(prisms, again, triangulatorGiven, maxSplits, faceCrumb);
      const pass = weldAgain ? onLatticeWelded(made) : made;
      if (pass.use.open < best.use.open) best = pass;
    } catch (error) {
      if (!(error instanceof MeshWeldError)) throw error;
    }
  };
  if (best.use.open > 0 && units.collinearTolerance > 0)
    retry({ ...units, collinearTolerance: 0 }, undefined, false);
  best = onLatticeWelded(best);
  if (best.use.open > 0 && units.openRetryFaceCrumb !== null)
    retry(units, units.openRetryFaceCrumb, true);
  return best;
}

/**
 * An open mesh on the lattice welded again there, every edge split at a corner within the
 * tolerance of it (`weld` with each edge taken for the face's): rounding moves a corner onto, or
 * to a hair from, an edge the face beyond does not split. Kept when it has fewer gaps.
 */
function latticeWelded(units: SolidUnits, best: Pass, maxSplits: number): Pass {
  const everyEdge: [boolean, boolean, boolean] = [true, true, true];
  try {
    const triangles = cancelSeams(
      weld(
        contextOf(units),
        best.triangles.map((t) => ({ ...t, boundary: everyEdge, lineage: undefined })),
        maxSplits,
        units.tolerance
      )
    );
    const use = edgeUse(triangles);
    return use.open < best.use.open ? { triangles, use } : best;
  } catch (error) {
    if (!(error instanceof MeshWeldError)) throw error;
    return best;
  }
}

/** `bestPass` at the units as they are, flat faces kept above `faceCrumb` (default `crumb`). */
function bestPassAt(
  prisms: readonly SolidPrism[],
  units: SolidUnits,
  triangulatorGiven: Triangulator | undefined,
  maxSplits: number,
  faceCrumb?: number
): { triangles: Triangle[]; use: EdgeUse } {
  const context = contextOf(units, faceCrumb);
  const triangulator = triangulatorGiven ?? clipperTriangles(context);
  let best: { triangles: Triangle[]; use: EdgeUse } | null = null;
  let firstVolume = 0;
  let withoutGain = 0;
  let failure: unknown = null;
  for (const scale of [0, ...units.retrySteps]) {
    const exact = scale === 0;
    const toleranceM = units.tolerance * (exact ? 1 : scale);
    try {
      const slabs = slabsOf(context, prisms, toleranceM, exact);
      let triangles = cancelSeams(
        weld(
          context,
          cancelSeams(snap(context, trianglesOf(context, slabs, triangulator), toleranceM)),
          maxSplits,
          toleranceM
        )
      );
      if (units.snapDecimals !== null) triangles = cancelSeams(onLattice(triangles, units));
      const use = edgeUse(triangles);
      // the slabs' volume, not the mesh's: an open mesh's volume depends on where the origin is
      const volume = slabVolume(context, slabs);
      if (!best) {
        best = { triangles, use };
        firstVolume = volume;
      } else if (
        use.open < best.use.open &&
        Math.abs(volume - firstVolume) <= RETRY_VOLUME_SHARE * Math.abs(firstVolume)
      ) {
        best = { triangles, use };
        withoutGain = 0;
      } else withoutGain++;
      // a pinch alone is no gap: the exact pass keeps its corners and reports it
      if (best.use.open === 0 || withoutGain >= RETRIES_WITHOUT_GAIN) break;
    } catch (error) {
      if (!(error instanceof MeshWeldError)) throw error;
      failure = error;
      withoutGain++;
      if (withoutGain >= RETRIES_WITHOUT_GAIN && best) break;
    }
  }
  if (!best) throw failure;
  return best;
}

/** The shape of the map's `ModelMesh`: a triangle list with one normal per vertex. */
export interface PrismMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
}

/**
 * Prisms in lot-frame metres to one closed mesh (generic so a caller's own prism literals, with
 * their extra fields, pass as they are): the plan cut into height slabs, so prisms that
 * touch or overlap share no face and only the surface of their union is made; flat normals; 16-bit
 * indices under 65,536 vertices.
 */
export function meshOfPrisms<P extends SolidPrism>(prisms: readonly P[]): PrismMesh {
  return meshOfPrismsUsing(prisms, {});
}

export interface MeshOptions {
  /** Triangulates a face's polygon (default: clipper's, earcut when it gives up). */
  triangulator?: Triangulator;
  /** Splits allowed in all before `MeshWeldError` (default: 400 a triangle). */
  maxSplits?: number;
  /** The units the prisms are in (default `METRE_UNITS`). */
  units?: SolidUnits;
}

/** `meshOfPrisms` and how its edges are used: `open` is 0 for a closed mesh. */
export function meshOfPrismsChecked<P extends SolidPrism>(
  prisms: readonly P[]
): { mesh: PrismMesh } & EdgeUse {
  let use: EdgeUse = { open: 0, pinched: 0 };
  const mesh = meshOfPrismsUsing(prisms, {}, (u) => (use = u));
  return { mesh, ...use };
}

/** `meshOfPrisms` with the triangulator, the weld's bound and the units given. */
export function meshOfPrismsUsing<P extends SolidPrism>(
  prisms: readonly P[],
  options: MeshOptions,
  onUse?: (use: EdgeUse) => void
): PrismMesh {
  const best = bestPass(
    prisms,
    options.units ?? METRE_UNITS,
    options.triangulator,
    options.maxSplits ?? Infinity
  );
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

/**
 * A union mesh whose walls know their slab: positions at full precision, flat normals, and for
 * each vertex the bottom and top of the slab its wall stands across (NaN, NaN on a top or bottom),
 * so a shader can grade a wall by its own storey band.
 */
export interface LevelledMesh {
  positions: Float64Array;
  normals: Float32Array;
  /** Two values a vertex: the wall's slab bottom and top, NaN on flat faces. */
  wallRange: Float64Array;
  indices: Uint32Array;
  /** Edges with more triangles one way than the other: 0 for a closed mesh. */
  open: number;
  /** Closed edges used four times or more. */
  pinched: number;
}

/**
 * Prisms to the closed surface of their union with each wall's slab, in the given units; vertices
 * shared by position, normal and wall range.
 */
export function unionMesh(prisms: readonly SolidPrism[], units: SolidUnits): LevelledMesh {
  const best = bestPass(prisms, units, undefined, Infinity);
  const vertices = new Map<string, number>();
  const positions: number[] = [];
  const normals: number[] = [];
  const wallRange: number[] = [];
  const index: number[] = [];
  for (const t of best.triangles)
    for (const p of t.at) {
      const key = `${keyOf(p)}|${keyOf(t.normal)}|${t.range[0]},${t.range[1]}`;
      let at = vertices.get(key);
      if (at === undefined) {
        at = vertices.size;
        vertices.set(key, at);
        positions.push(...p);
        normals.push(...t.normal);
        wallRange.push(...t.range);
      }
      index.push(at);
    }
  return {
    positions: new Float64Array(positions),
    normals: new Float32Array(normals),
    wallRange: new Float64Array(wallRange),
    indices: new Uint32Array(index),
    open: best.use.open,
    pinched: best.use.pinched
  };
}
