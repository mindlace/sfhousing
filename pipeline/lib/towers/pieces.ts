// A hand-made tower as the pieces the map draws: its mesh set down on the z15 grid, checked, cut
// into one closed piece a lot and rounded. Pure but for `modelLngLat` and `ringsOnGrid`, which ask
// DuckDB for the projection the lots went through.
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../../src/lib/data/mesh-grid.js';
import { solidEdgeUse, uncutWallGradient, type SolidMesh } from '../../../src/lib/solids/piece.js';
import { ringArea, ringOps, type Ring } from '../../../src/lib/solids/rings.js';
import { TOWERS } from '../../solids-config.js';
import type { Duck } from '../duck.js';
import { signedVolume6 } from '../solids/assemble.js';
import type { Cutter } from '../solids/cut.js';
import {
  drawnMesh,
  gridFrame,
  metresCross,
  roundCorners,
  storedNormal,
  wallFaces,
  type DrawnTriangle,
  type LocalFit,
  type RoundedCorners,
  type WallFace
} from '../solids/fitted.js';
import { REPAIR_WALL_NORMAL_Z as WALL_NORMAL_Z } from '../solids/repair.js';
import { pastFootprint, triangleLimit } from './check.js';
import { openEdgeCount } from './join.js';
import { drawnVersions } from './scores.js';
import type { Point2, ShapeFile } from './shape.js';
import type { LocalMesh } from './solids.js';

/** Why a model is not drawn, in the order its checks run. */
export const MODEL_FALLBACKS = [
  'score',
  'triangles',
  'past',
  'support',
  'open',
  'cut',
  'sum'
] as const;
export type ModelFallback = (typeof MODEL_FALLBACKS)[number];

const WALL = 0;
const ROOF = 1;
const GROUND = 2;
/** The first curved wall's surface; the others follow it. */
const CURVED = 3;
const MOST_SURFACES = 256;

/** Clipper at a thousandth of a grid step. */
const ops = ringOps(3);

const dot = (a: readonly number[], b: readonly number[]): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The model in the grid frame (x east, y south, zDm). Surfaces 0 wall, 1 roof, 2 ground, 3 and up a curved wall. */
export function modelFit(m: LocalMesh, lngLat: Float64Array): LocalFit {
  const { positions, indices, groups } = m;
  const surfaces = Uint8Array.from(groups, (group, t) => {
    if (group) {
      const surface = CURVED - 1 + group;
      if (surface >= MOST_SURFACES)
        throw new Error(`more curved walls than ${MOST_SURFACES - CURVED}, the most a mesh keeps`);
      return surface;
    }
    const [a, b, c] = indices.subarray(3 * t, 3 * t + 3);
    const side = (to: number) => [0, 1, 2].map((k) => positions[3 * to + k] - positions[3 * a + k]);
    const [u, w] = [side(b), side(c)];
    const up = u[0] * w[1] - u[1] * w[0];
    const across = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2]);
    return up > across ? ROOF : -up > across ? GROUND : WALL;
  });
  const zDm = Float64Array.from({ length: positions.length / 3 }, (_, v) =>
    settled(positions[3 * v + 2] * 10)
  );
  return { ...gridFrame(lngLat), zDm, indices, surfaces };
}

/** Without a sum's last digits, so that a level at half a decimetre rounds one way throughout. */
const settled = (v: number): number => Math.round(v * 1e6) / 1e6;

/** Points of EPSG:7131 as lng, lat pairs, asked for in one query. */
async function lngLatOf(db: Duck, points: readonly Point2[]): Promise<Float64Array> {
  if (!points.length) return new Float64Array();
  const list = (k: 0 | 1) => `[${points.map((p) => p[k]).join()}]::DOUBLE[]`;
  const places = await db.all<{ lng: number; lat: number }>(`
    SELECT ST_X(p) AS lng, ST_Y(p) AS lat FROM (
      SELECT i, ST_Transform(ST_Point(x, y), 'EPSG:7131', 'EPSG:4326', always_xy := true) AS p
      FROM (SELECT unnest(${list(0)}) AS x, unnest(${list(1)}) AS y,
                   unnest(range(${points.length})) AS i)
    ) ORDER BY i`);
  return Float64Array.from(places.flatMap(({ lng, lat }) => [lng, lat]));
}

/** lng, lat a vertex: the frame turned and moved into EPSG:7131, then ST_Transform in DuckDB. */
export function modelLngLat(
  db: Duck,
  m: LocalMesh,
  { origin, angle }: ShapeFile['frame']
): Promise<Float64Array> {
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const points = Array.from({ length: m.positions.length / 3 }, (_, v): Point2 => {
    const [x, y] = [m.positions[3 * v], m.positions[3 * v + 1]];
    return [origin[0] + x * cos - y * sin, origin[1] + x * sin + y * cos];
  });
  return lngLatOf(db, points);
}

/** Several sets of rings of EPSG:7131, as `siteOf` gives a footprint, in grid steps. */
export async function ringsOnGrid(db: Duck, sets: readonly Ring[][]): Promise<Ring[][]> {
  const lngLat = await lngLatOf(db, sets.flat(2));
  let at = 0;
  return sets.map((rings) =>
    rings.map((ring) =>
      ring.map((): Point2 => {
        at += 2;
        return lngLatToGrid(lngLat[at - 2], lngLat[at - 1]);
      })
    )
  );
}

/**
 * Points along the rings, no further apart than `spacing`. The first and the last on an edge stand
 * half of it from the edge's ends, so that two lots' points mirror each other at a shared corner.
 */
function outlinePoints(rings: readonly Ring[], spacing: number): Point2[] {
  return rings.flatMap((ring) =>
    ring.flatMap(([x, y], i) => {
      const [toX, toY] = ring[(i + 1) % ring.length];
      const length = Math.hypot(toX - x, toY - y);
      if (length === 0) return []; // a ring may repeat its first corner to close
      const gaps = Math.max(0, Math.ceil(length / spacing - 1));
      return Array.from({ length: gaps + 1 }, (_, k): Point2 => {
        const along = gaps ? spacing / 2 + (k * (length - spacing)) / gaps : length / 2;
        return [x + ((toX - x) * along) / length, y + ((toY - y) * along) / length];
      });
    })
  );
}

/** The part of a convex ring that is as near `own` as `other`, or nearer. */
function nearerPart(ring: Ring, own: Point2, other: Point2): Ring {
  const [dx, dy] = [other[0] - own[0], other[1] - own[1]];
  if (dx === 0 && dy === 0) return ring;
  const middle = (dx * (own[0] + other[0]) + dy * (own[1] + other[1])) / 2;
  const past = ring.map(([x, y]) => dx * x + dy * y - middle);
  if (past.every((p) => p <= 0)) return ring;
  return ring.flatMap((corner, i) => {
    const j = (i + 1) % ring.length;
    const out: Ring = past[i] <= 0 ? [corner] : [];
    if (past[i] * past[j] < 0) {
      const share = past[i] / (past[i] - past[j]);
      out.push([
        corner[0] + share * (ring[j][0] - corner[0]),
        corner[1] + share * (ring[j][1] - corner[1])
      ]);
    }
    return out;
  });
}

/**
 * Each lot's outline grown over what no lot holds, nearest lot first, until the plan is covered.
 * The nearest is told from points `stepUnits` apart along the outlines, so past the end of the line
 * between two lots the cut runs on straight between them. Lots keep their order where they overlap:
 * the first holds the ground. Growing them in turn by whole steps would not do: the first lot's
 * ground then widens over the second's by a step for each step out.
 */
export function lotRegions(
  lots: ReadonlyMap<string, Ring[]>,
  plan: Ring[],
  stepUnits: number
): Map<string, Ring[]> {
  const regions = new Map<string, Ring[]>();
  const held: Ring[] = [];
  for (const [lot, rings] of lots) {
    const own = ops.difference(ops.region(rings), held);
    regions.set(lot, own);
    held.push(...own);
  }
  const free = ops.difference(ops.region(plan), held);
  if (!free.length) return regions;

  // round what is free, with a step to spare, so that no cut runs along one of the model's walls
  const corners = free.flat();
  const reach = (k: 0 | 1, most: (...v: number[]) => number, spare: number) =>
    corners.reduce((v, corner) => most(v, corner[k]), corners[0][k]) + spare;
  const [x0, y0] = [reach(0, Math.min, -stepUnits), reach(1, Math.min, -stepUnits)];
  const [x1, y1] = [reach(0, Math.max, stepUnits), reach(1, Math.max, stepUnits)];
  const around: Ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; // prettier-ignore

  const points = [...lots].map(([lot, rings]) => ({ lot, at: outlinePoints(rings, stepUnits) }));
  for (const { lot, at } of points) {
    const others = points.filter((p) => p.lot !== lot).flatMap((p) => p.at);
    const cells = at.flatMap((own) => {
      let cell = around;
      for (const other of others) {
        cell = nearerPart(cell, own, other);
        if (cell.length < 3) return [];
      }
      return [cell];
    });
    if (!cells.length) continue;
    const grown = ops.difference(ops.union(cells), held);
    regions.set(lot, ops.union(regions.get(lot)!, grown));
    held.push(...grown);
  }
  return regions;
}

/** A triangle of a rounded model: corners by place, outward with y south. */
interface RoundedTriangle {
  corners: [number, number, number];
  surface: number;
  /** The triangle of the model it stands for, or the one beside that it was swapped into. */
  of: number;
  /** The way the unrounded triangle it stands for faces, not of unit length. */
  facing: number[];
  /** Between the ground and the ring over it (`liftFeet`). */
  isFoot?: true;
}

/** A triangle to draw, and the triangle of the model it stands for. */
type ModelTriangle = DrawnTriangle & { of: number };

/**
 * Metres a swap may move the surface: how far rounding can carry a corner across an edge, both
 * rounded by half a step each way and half a decimetre.
 */
const MOST_FOLD_M = 0.2;

/** Twice the square metres a swap must turn back, so that swapping comes to an end. */
const LEAST_TURNED_BACK = 1e-9;

/** The rounded triangles with each corner's place, and the triangle on each edge's other side. */
class RoundedSurface {
  private readonly byEdge = new Map<string, Set<number>>();
  private readonly crossOf: (a: number, b: number, c: number) => number[];

  constructor(
    readonly triangles: (RoundedTriangle | null)[],
    private readonly at: RoundedCorners
  ) {
    this.crossOf = metresCross(at, at.unit);
    triangles.forEach((_, t) => this.file(t));
  }

  private edges(t: number): string[] {
    const { corners } = this.triangles[t]!;
    return corners.map((from, k) => `${from},${corners[(k + 1) % 3]}`);
  }

  private file(t: number): void {
    for (const edge of this.edges(t)) {
      const held = this.byEdge.get(edge);
      if (held) held.add(t);
      else this.byEdge.set(edge, new Set([t]));
    }
  }

  private put(t: number, triangle: RoundedTriangle | null): void {
    for (const edge of this.edges(t)) this.byEdge.get(edge)!.delete(t);
    const isWhole = triangle && new Set(triangle.corners).size === 3;
    this.triangles[t] = isWhole ? triangle : null;
    if (isWhole) this.file(t);
  }

  cross(t: RoundedTriangle): number[] {
    return this.crossOf(...t.corners);
  }

  /** Whether its corners are on one line, told in whole steps. */
  isFlat({ corners: [a, b, c] }: RoundedTriangle): boolean {
    const { x, y, zDm } = this.at;
    const [ux, uy, uz] = [x[b] - x[a], y[b] - y[a], zDm[b] - zDm[a]];
    const [wx, wy, wz] = [x[c] - x[a], y[c] - y[a], zDm[c] - zDm[a]];
    return uy * wz === uz * wy && uz * wx === ux * wz && ux * wy === uy * wx;
  }

  /** Metres from corner k to the next. */
  lengthOf({ corners }: RoundedTriangle, k: number): number {
    const { x, y, zDm, unit } = this.at;
    const [from, to] = [corners[k], corners[(k + 1) % 3]];
    const across = Math.hypot(x[to] - x[from], y[to] - y[from]);
    return Math.hypot(across * unit, (zDm[to] - zDm[from]) / 10);
  }

  /** Whether the corner off the edge from corner k stands beside it, near enough to have crossed. */
  isFoldOver(t: RoundedTriangle, k: number): boolean {
    const length = this.lengthOf(t, k);
    // the edges at the two ends: neither angle there is over a right one
    const [next, last] = [this.lengthOf(t, (k + 1) % 3), this.lengthOf(t, (k + 2) % 3)];
    const isBeside = Math.abs(next ** 2 - last ** 2) < length ** 2;
    return isBeside && Math.hypot(...this.cross(t)) / length <= MOST_FOLD_M;
  }

  /**
   * The triangles after the edge from corner k is swapped for the one between the two corners off
   * it: the triangle's own corner now stands on its neighbour's edge, and both belong to the
   * neighbour's face. Null when nothing meets the edge.
   */
  swapped(
    t: number,
    k: number
  ): { beside: number; now: [RoundedTriangle, RoundedTriangle] } | null {
    const { corners } = this.triangles[t]!;
    const [from, to, own] = [corners[k], corners[(k + 1) % 3], corners[(k + 2) % 3]];
    const beside = [...(this.byEdge.get(`${to},${from}`) ?? [])].find((other) => other !== t);
    if (beside === undefined) return null;
    const { corners: theirs, ...face } = this.triangles[beside]!;
    const off = theirs[(theirs.indexOf(from) + 1) % 3];
    return {
      beside,
      now: [
        { corners: [from, off, own], ...face },
        { corners: [off, to, own], ...face }
      ]
    };
  }

  swap(t: number, { beside, now }: NonNullable<ReturnType<RoundedSurface['swapped']>>): void {
    this.put(t, now[0]);
    this.put(beside, now[1]);
  }
}

const isWall = (surface: number): boolean => surface === WALL || surface >= CURVED;

/**
 * Metres a wall may meet the ground out of place without a ring over its foot (`liftFeet`): less
 * than the half grid step that rounding moves a corner.
 */
const MOST_OUT_M = 0.05;

/**
 * Metres under a model's base that the page draws its foot: 10 under the lowest ground
 * (`WALL_FOOT_M`, src/lib/map/ground/stand.ts), which is up to 5 lower than the base.
 */
const FOOT_DEPTH_M = 15;

/** The least height the tiles hold over the ground, in decimetres. */
const RING_DM = 1;

/** Metres out per metre up, of a triangle that faces this way. */
const leanOf = ([x, y, z]: readonly number[]): number => Math.abs(z) / Math.hypot(x, y);

/**
 * The triangles with a ring of corners a decimetre over every foot of a leaning face. The page
 * draws a corner at 0 straight under its place, 10 m and more below the lowest ground, so that no
 * wall ends above it. A leaning wall that ran from there to its top in one triangle would turn on
 * its top corner, and meet the ground as much as its whole lean out of place. With the ring only
 * the strip under it is moved.
 *
 * Each ring corner is straight over its foot, so the strip is upright on every grid the tiles are
 * rounded to. Taken along the wall instead, it could round a step to the side, and the page would
 * see a slope there and leave its foot at the ground. A strip has its wall's normal and face.
 *
 * Every triangle at a lifted foot is lifted, upright ones too, so the surface stays closed.
 */
function liftFeet(
  triangles: readonly RoundedTriangle[],
  zDm: ArrayLike<number>,
  leans: (t: RoundedTriangle) => boolean,
  over: (foot: number) => number
): RoundedTriangle[] {
  const topOf = ({ corners }: RoundedTriangle) => Math.max(...corners.map((v) => zDm[v]));
  const lifted = new Map<number, number>();
  for (const t of triangles) {
    if (topOf(t) <= RING_DM || !leans(t)) continue;
    for (const v of t.corners) if (zDm[v] === 0 && !lifted.has(v)) lifted.set(v, over(v));
  }
  if (!lifted.size) return [...triangles];
  return triangles
    .flatMap((t): RoundedTriangle[] => {
      if (topOf(t) === 0) return [t]; // a floor
      const up = t.corners.map((v) => lifted.get(v) ?? v) as [number, number, number];
      const strips = t.corners.flatMap((from, k): RoundedTriangle[] => {
        const next = (k + 1) % 3;
        const to = t.corners[next];
        if (zDm[from] !== 0 || zDm[to] !== 0) return [];
        return [
          { ...t, corners: [from, to, up[next]], isFoot: true },
          { ...t, corners: [from, up[next], up[k]], isFoot: true }
        ];
      });
      return [{ ...t, corners: up }, ...strips];
    })
    .filter(({ corners }) => new Set(corners).size === 3);
}

/**
 * snapFit's rounding, with blended normals on curved walls and one normal a face elsewhere.
 *
 * The normals are the unrounded faces', where `snapFit` takes the rounded triangle's. On a wall
 * 0.4 m wide a corner's half step turns that by 10 degrees and more, and it can lay a band narrower
 * than a step down level, so a tower's walls would show stripes.
 *
 * A thin triangle can be flattened by the grid or turned over. Neither is drawn: its long edge is
 * swapped with the triangle beside it, which takes in its corner. That moves no corner and leaves
 * every edge paired. A flat triangle always goes so. A turned one goes where the swap leaves less
 * area turned; the rest keep their place, lit as the face they belong to.
 *
 * `leans` tells the triangles whose feet are lifted (`liftFeet`); without it none is.
 */
function roundModel(
  f: LocalFit,
  leans?: (t: RoundedTriangle) => boolean
): { at: RoundedCorners; triangles: ModelTriangle[] } {
  const { unit, ...rounded } = roundCorners(f);
  const [x, y, zDm] = [[...rounded.x], [...rounded.y], [...rounded.zDm]];
  // corners in one place are one corner
  const places = new Map<string, number>();
  const placeAt = (v: number, atZDm: number, isNew: () => number): number => {
    const key = `${x[v]},${y[v]},${atZDm}`;
    const place = places.get(key) ?? isNew();
    places.set(key, place);
    return place;
  };
  const placeOf = Array.from(rounded.x, (_, v) => placeAt(v, zDm[v], () => v));
  const unroundedCross = metresCross(f, unit);
  const triangles: RoundedTriangle[] = [];
  for (let t = 0; t < f.indices.length; t += 3) {
    const own = [f.indices[t], f.indices[t + 2], f.indices[t + 1]] as const;
    const corners = own.map((v) => placeOf[v]) as [number, number, number];
    if (new Set(corners).size < 3) continue;
    const [of, facing] = [t / 3, unroundedCross(...own)];
    triangles.push({ corners, surface: f.surfaces[of], of, facing });
  }
  const standing = leans
    ? liftFeet(triangles, zDm, leans, (foot) =>
        placeAt(foot, RING_DM, () => {
          y.push(y[foot]);
          zDm.push(RING_DM);
          return x.push(x[foot]) - 1;
        })
      )
    : triangles;
  const [xs, ys, zs] = [x, y, zDm].map((of) => Int32Array.from(of));
  const at: RoundedCorners = { x: xs, y: ys, zDm: zs, unit };
  const surface = new RoundedSurface(standing, at);
  dropFlat(surface);
  unfold(surface);

  const kept = surface.triangles.filter((t) => t !== null);
  // a curved wall's normal at a corner: its faces' round that corner, each by its area
  const blended = new Map<string, number[]>();
  const cornerOf = (t: RoundedTriangle, k: number) => `${t.surface},${t.corners[k]}`;
  kept.forEach((t) => {
    if (t.surface < CURVED) return;
    const share = Math.hypot(...surface.cross(t)) / (Math.hypot(...t.facing) || 1);
    for (let k = 0; k < 3; k++) {
      const sum = blended.get(cornerOf(t, k)) ?? [0, 0, 0];
      blended.set(
        cornerOf(t, k),
        sum.map((v, axis) => v + share * t.facing[axis])
      );
    }
  });
  return {
    at,
    triangles: kept.map((t) => {
      const isCurved = t.surface >= CURVED;
      const normalAt = (k: number) =>
        storedNormal(isCurved ? blended.get(cornerOf(t, k))! : t.facing);
      const normals: DrawnTriangle['normals'] = [normalAt(0), normalAt(1), normalAt(2)];
      return {
        corners: t.corners,
        normals,
        // a strip is upright, but under a slope the shader takes for a roof it is lit as one
        isWall: isWall(t.surface) && (!t.isFoot || normals.some(isLevel)),
        of: t.of
      };
    })
  };
}

/** Whether the shader takes a stored normal for a wall's. */
const isLevel = (n: readonly number[]): boolean =>
  Math.abs(n[2]) < WALL_NORMAL_Z * Math.hypot(...n);

/** A face of a whole model's walls, as the light runs up it. */
interface LitFace extends WallFace {
  /** It curves over into a roof: `topM` is where the shader first lets its gradient go. */
  curvesOver?: boolean;
}

/**
 * Each triangle's face on the whole model, null where it is no wall. Every lot's piece is lit by
 * these, so that a wall keeps its light across a lot line.
 *
 * On a curved wall's top the blended normals pass WALL_NORMAL_Z inside a triangle, and the shader
 * drops the gradient there, in the middle of a smooth surface. Such a face ends at the lowest corner
 * of any such triangle. A flat face that leans past the line has one normal, and ends at an edge:
 * it does not count, or a face that leans from the ground up would leave its neighbours no fade.
 */
export function modelFaces(f: LocalFit): (LitFace | null)[] {
  const { at, triangles } = roundModel(f);
  // the model's own triangles, for a cut can keep one that rounding drops here, and those drawn,
  // for a swap can bring two walls edge to edge
  const faces: (LitFace | null)[] = wallFaces(at, [
    ...Array.from(f.surfaces, (surface, t) => ({
      corners: [f.indices[3 * t], f.indices[3 * t + 1], f.indices[3 * t + 2]] as const,
      isWall: isWall(surface)
    })),
    ...triangles
  ]);
  for (const { corners, normals, of } of triangles) {
    const face = faces[of];
    const levels = normals.map(isLevel);
    if (!face || levels.every((level) => level === levels[0])) continue;
    face.topM = Math.min(face.topM, ...corners.map((v) => at.zDm[v] / 10));
    face.curvesOver = true;
  }
  return faces;
}

/**
 * The model as the map draws it (`roundModel`), or its piece on a lot, with `whole` the faces of
 * the model it was cut from (`modelFaces`). A wall the cut itself made is on none of them, and is
 * lit as the tallest. A tower's wall is cut into many rows, so its gradient is `uncutWallGradient`.
 */
export function snapModel(f: LocalFit, whole?: readonly (LitFace | null)[]): SolidMesh {
  const faces = whole ?? modelFaces(f);
  const faceOf = (of: number) => faces[f.cutFrom && whole ? f.cutFrom[of] : of];
  // a wall turned on its top corners is out at the ground by its lean from there down to the ground,
  // less what the depth of its foot spreads that over. The height is the whole model's face's, so
  // that the pieces on two lots agree. A roof or an underside is over 45 degrees from upright.
  const { at, triangles } = roundModel(f, ({ of, surface, facing }) => {
    const face = faceOf(of);
    if (!isWall(surface)) return true;
    if (!face) return false;
    const heightM = face.topM - face.bottomM;
    const share = FOOT_DEPTH_M / (heightM + FOOT_DEPTH_M);
    return leanOf(facing) * heightM * share > MOST_OUT_M;
  });
  const tallest = faces.reduce((most, face) => {
    const isTaller = face && (!most || face.topM - face.bottomM > most.topM - most.bottomM);
    return isTaller ? face : most;
  }, null);
  return drawnMesh(at, triangles, (t, zM) => {
    const { bottomM, topM, curvesOver } = faceOf(triangles[t].of) ?? tallest!;
    return uncutWallGradient(zM, bottomM, topM, curvesOver);
  });
}

/**
 * Takes away every triangle whose corners are on one line, the one with the longest edge first: the
 * triangle beside it is then parted at the corner on that edge, or is flat too and gets shorter.
 */
function dropFlat(surface: RoundedSurface): void {
  const longest = (t: RoundedTriangle) => {
    const lengths = [0, 1, 2].map((k) => surface.lengthOf(t, k));
    const length = Math.max(...lengths);
    return { length, k: lengths.indexOf(length) };
  };
  const flat = new Set<number>();
  surface.triangles.forEach((t, i) => t && surface.isFlat(t) && flat.add(i));
  while (flat.size) {
    let next = { t: -1, k: -1, length: -1 };
    for (const t of flat) {
      const { length, k } = longest(surface.triangles[t]!);
      if (length > next.length) next = { t, k, length };
    }
    flat.delete(next.t);
    const swap = surface.swapped(next.t, next.k);
    if (!swap) continue; // an open mesh: it stays, and draws nothing
    surface.swap(next.t, swap);
    for (const t of [next.t, swap.beside]) {
      const now = surface.triangles[t];
      if (now && surface.isFlat(now)) flat.add(t);
      else flat.delete(t);
    }
  }
}

/**
 * The swap that turns the most area back, or null when none does. One with a neighbour of the
 * triangle's own surface goes before any other; a curved wall gives and takes nothing, since its
 * normals are blended.
 */
export function swapToTake<T extends { surface: number; less: number }>(
  own: number,
  swaps: readonly T[]
): T | null {
  const best = (of: readonly T[]) =>
    of.reduce<T | null>((most, s) => (s.less > (most?.less ?? LEAST_TURNED_BACK) ? s : most), null);
  return (
    best(swaps.filter((s) => s.surface === own)) ??
    best(own < CURVED ? swaps.filter((s) => s.surface < CURVED) : [])
  );
}

/** Swaps edges while that leaves less of the surface facing away from the unrounded one. */
function unfold(surface: RoundedSurface): void {
  const turnedArea = (t: RoundedTriangle): number => {
    const cross = surface.cross(t);
    return dot(cross, t.facing) < 0 ? Math.hypot(...cross) : 0;
  };
  const open = surface.triangles.flatMap((t, i) => (t && turnedArea(t) > 0 ? [i] : []));
  for (let t = open.shift(); t !== undefined; t = open.shift()) {
    const triangle = surface.triangles[t];
    if (!triangle || turnedArea(triangle) === 0) continue;
    const swaps = [0, 1, 2].flatMap((k) => {
      const swap = surface.isFoldOver(triangle, k) ? surface.swapped(t, k) : null;
      if (!swap || swap.now.some((now) => surface.isFlat(now))) return [];
      const beside = surface.triangles[swap.beside]!;
      const before = turnedArea(triangle) + turnedArea(beside);
      const less = before - turnedArea(swap.now[0]) - turnedArea(swap.now[1]);
      return [{ swap, surface: beside.surface, less }];
    });
    const best = swapToTake(triangle.surface, swaps);
    if (!best) continue;
    surface.swap(t, best.swap);
    open.push(t, best.swap.beside);
  }
}

export interface ModelledBuilding {
  near: 'plain' | 'detailed';
  /** By lot, sorted. A lot the model misses, or reaches by less than the grid holds, is empty. */
  pieces: Map<string, { plain: SolidMesh; detailed: SolidMesh }>;
  /** Why the detailed shape is not drawn; null when it is, or when the file has none. */
  detailedFallback: ModelFallback | null;
  /** The furthest a drawn version passes the footprint. */
  pastFootprintM: number;
  /** The parts too thin for the grid, which are not drawn: no more than `sum` lets by. */
  leftOut: { lot: string; version: 'plain' | 'detailed'; volumeM3: number }[];
  /** The neighbours a drawn version stands in, the ones it replaces left out. */
  overlaps: { bid: string; areaM2: number }[];
}

/** Square metres of a neighbour under which an overlap is the two outlines' rounding. */
const LEAST_OVERLAP_M2 = 0.1;
/** Square metres of a lot under which a model does not reach it. */
const LEAST_PIECE_M2 = 0.01;

interface Cut {
  pieces: Map<string, SolidMesh>;
  leftOut: ModelledBuilding['leftOut'];
}
interface Fallback {
  fallback: ModelFallback;
  why: string;
}
const fallbackOf = (fallback: ModelFallback, why: string): Fallback => ({ fallback, why });
const isFallback = (v: object): v is Fallback => 'fallback' in v;

/** The fit in metres about (x0, y0); its y runs south, which no distance minds. */
const inMetres = (f: LocalFit, x0: number, y0: number, unit: number): LocalMesh => ({
  positions: Float64Array.from(
    Array.from(f.zDm, (z, v) => [
      (f.x[v] + f.x0 - x0) * unit,
      (f.y[v] + f.y0 - y0) * unit,
      z / 10
    ]).flat()
  ),
  indices: f.indices,
  groups: new Uint32Array(f.surfaces.length)
});

const moved = (rings: readonly Ring[], x0: number, y0: number, scale = 1): Ring[] =>
  rings.map((ring) => ring.map(([x, y]): Point2 => [(x - x0) * scale, (y - y0) * scale]));

/** Six times the fit's volume in steps² × decimetres, positive when it is wound outward. */
function volume6({ x, y, zDm, indices }: LocalFit): number {
  let sum = 0;
  for (let t = 0; t < indices.length; t += 3) {
    // wound with y north, so its corners' order is turned for y south
    const [a, b, c] = [indices[t], indices[t + 2], indices[t + 1]];
    sum +=
      x[a] * (y[b] * zDm[c] - zDm[b] * y[c]) +
      y[a] * (zDm[b] * x[c] - x[b] * zDm[c]) +
      zDm[a] * (x[b] * y[c] - y[b] * x[c]);
  }
  return sum;
}

/** The ground under the fit, about (x0, y0): its triangles that face up, together. */
function planOf(f: LocalFit, x0: number, y0: number): Ring[] {
  const up: Ring[] = [];
  for (let t = 0; t < f.indices.length; t += 3) {
    const triangle = [0, 2, 1].map((k): Point2 => {
      const v = f.indices[t + k];
      return [f.x[v] + f.x0 - x0, f.y[v] + f.y0 - y0];
    });
    if (ringArea(triangle) > 0) up.push(triangle);
  }
  return up.length ? ops.union(up) : [];
}

/** A piece that draws nothing. */
export const EMPTY_MESH: SolidMesh = {
  x: new Int32Array(),
  y: new Int32Array(),
  zDm: new Uint16Array(),
  normals: new Int8Array(),
  gradient: new Uint8Array(),
  indices: new Uint32Array()
};

/**
 * The building's model as a closed piece a lot, near and far, or why it is not drawn. The plain
 * version decides for the whole building; a detailed one that fails leaves the plain one near.
 * Throws when the file is not scored; whether its scores are in date is `staleScores`' question.
 */
export function modelBuilding(i: {
  file: ShapeFile;
  /** The meshes of `shapeMesh`; `detailed` is not read when the file has no detailed shape. */
  plain: LocalFit;
  detailed: LocalFit;
  /** Every ring is in grid steps, read even-odd. The lots' order makes no difference. */
  lots: ReadonlyMap<string, Ring[]>;
  /** The ground of the buildings the file replaces is part of it. */
  footprint: Ring[];
  neighbours: { bid: string; rings: Ring[] }[];
  cutter: Cutter;
}): ModelledBuilding | Fallback {
  const { file, plain, detailed } = i;
  if (!i.lots.size) throw new Error(`${file.bid}: a model needs a lot to stand on`);
  const { x0, y0 } = plain;
  const unit = tileUnitMetres(15, gridTileOf(x0, y0, 15)[1], GRID_EXTENT);
  const footprint = moved(i.footprint, x0, y0, unit);

  const scored = drawnVersions(file);
  if (scored.far === 'today') return fallbackOf('score', scored.why);

  /** How far the version passes the footprint, or the first check it fails before it is cut. */
  const looked = (version: 'plain' | 'detailed', fit: LocalFit): { pastM: number } | Fallback => {
    const count = fit.surfaces.length;
    const most = triangleLimit(file.lots, version);
    if (count > most) return fallbackOf('triangles', `${count} triangles, ${most} at most`);
    const mesh = inMetres(fit, x0, y0, unit);
    const { furthestM } = pastFootprint(mesh, footprint);
    if (furthestM > TOWERS.pastFootprintM)
      return fallbackOf(
        'past',
        `${furthestM.toFixed(2)} m past the footprint, ${TOWERS.pastFootprintM} m at most`
      );
    // measured on both versions together, so it speaks for the building
    const support = file.accepted === undefined ? (file.scores?.pastSupportM ?? null) : null;
    if (support !== null && support > TOWERS.pastSupportM)
      return fallbackOf(
        'support',
        `its walls past the footprint are ${support} m from a point, ${TOWERS.pastSupportM} m at most`
      );
    const open = openEdgeCount(mesh);
    if (open) return fallbackOf('open', `${open} open edges`);
    return { pastM: furthestM };
  };

  const plainLook = looked('plain', plain);
  if (isFallback(plainLook)) return plainLook;
  let detailedLook: { pastM: number } | Fallback | null = null;
  if (file.detailed)
    detailedLook =
      scored.near === 'detailed' ? looked('detailed', detailed) : fallbackOf('score', scored.why);

  const plans = {
    plain: planOf(plain, x0, y0),
    detailed: detailedLook && !isFallback(detailedLook) ? planOf(detailed, x0, y0) : []
  };
  // sorted, since the first lot holds the ground where two overlap
  const lots = new Map(
    [...i.lots.keys()].sort().map((lot) => [lot, moved(i.lots.get(lot)!, x0, y0)])
  );
  const regions =
    lots.size > 1
      ? lotRegions(lots, ops.union(plans.plain, plans.detailed), TOWERS.regionStepM / unit)
      : null;

  /** The version's piece on each lot and what no piece holds, or why it cannot be cut. */
  const cut = (version: 'plain' | 'detailed', fit: LocalFit): Cut | Fallback => {
    const plan = plans[version];
    const pieces = new Map<string, SolidMesh>();
    const leftOut: ModelledBuilding['leftOut'] = [];
    const faces = modelFaces(fit);
    let sum = 0;
    for (const lot of lots.keys()) {
      let piece: LocalFit | null = fit;
      if (regions) {
        const region = regions.get(lot)!;
        const reached = ops.area(plan) - ops.area(ops.difference(plan, region));
        piece = i.cutter(fit, moved(region, fit.x0 - x0, fit.y0 - y0));
        if (!piece && reached * unit ** 2 > LEAST_PIECE_M2)
          return fallbackOf('cut', `the part on lot ${lot} cannot be cut out`);
      }
      const mesh = piece ? snapModel(piece, faces) : EMPTY_MESH;
      const { open } = solidEdgeUse(mesh);
      if (open) return fallbackOf('open', `the piece on lot ${lot} has ${open} open edges`);
      // a part thinner than the grid can round to nothing: it is left out, and the sum misses it
      const hasInside = signedVolume6(mesh) > 0;
      if (piece && hasInside) sum += volume6(piece);
      else if (piece) leftOut.push({ lot, version, volumeM3: (volume6(piece) * unit ** 2) / 60 });
      pieces.set(lot, hasInside ? mesh : EMPTY_MESH);
    }
    const share = sum / volume6(fit) - 1;
    if (!(Math.abs(share) <= TOWERS.volumeShare))
      return fallbackOf('sum', `the pieces add up to ${(100 * share).toFixed(2)}% off the whole`);
    return { pieces, leftOut };
  };

  const plainCut = cut('plain', plain);
  if (isFallback(plainCut)) return plainCut;
  let detailedCut: Cut | null = null;
  if (detailedLook && !isFallback(detailedLook)) {
    const cutOut = cut('detailed', detailed);
    if (isFallback(cutOut)) detailedLook = cutOut;
    else detailedCut = cutOut;
  }
  const detailedPastM =
    detailedCut && detailedLook && !isFallback(detailedLook) ? detailedLook.pastM : 0;

  const plan = detailedCut ? ops.union(plans.plain, plans.detailed) : plans.plain;
  const replaced = new Set((file.replaces ?? []).map((r) => r.bid));
  const overlaps = i.neighbours
    .filter(({ bid }) => !replaced.has(bid))
    .map(({ bid, rings }) => {
      const beyond = ops.difference(plan, ops.region(moved(rings, x0, y0)));
      return { bid, areaM2: (ops.area(plan) - ops.area(beyond)) * unit ** 2 };
    })
    .filter(({ areaM2 }) => areaM2 >= LEAST_OVERLAP_M2);

  return {
    near: detailedCut ? 'detailed' : 'plain',
    pieces: new Map(
      [...plainCut.pieces].map(([lot, mesh]) => [
        lot,
        { plain: mesh, detailed: detailedCut?.pieces.get(lot) ?? mesh }
      ])
    ),
    detailedFallback: detailedLook && isFallback(detailedLook) ? detailedLook.fallback : null,
    leftOut: [...plainCut.leftOut, ...(detailedCut?.leftOut ?? [])],
    pastFootprintM: Math.max(plainLook.pastM, detailedPastM),
    overlaps
  };
}
