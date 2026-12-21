// Roof-fit rows and the render pieces under them for the fitted-piece tests: a decoded fit as the
// row `solids` reads from fits.parquet, one square render piece and its lot matching gable()'s
// footprint, the mini's courtyard building on its holed lot, readers of a snapped mesh's roof
// normals and gradients, and measures of a fit not yet rounded.
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../src/lib/data/mesh-grid';
import type { GridBox, SolidMesh } from '../../src/lib/solids/piece';
import type { RenderPieceRow } from '../lib/solids/assemble';
import type { FitRow, LocalFit } from '../lib/solids/fitted';
import { triangulateFaces, type DecodedFit } from '../lib/roofs/fit-solid';
import { gable, lngLatOf, moved, ORIGIN, turned } from './fit-faces';

type Pt = [number, number];

/** The fit as the row `solids` reads: its faces triangulated, as `roofs` writes them. */
export function fitRowOf(bid: string, f: DecodedFit): FitRow {
  const m = triangulateFaces(f.faces);
  return { bid, lngLat: m.lngLat, zM: m.zM, indices: m.indices, surfaces: m.surfaces };
}

/**
 * A whole 5 x 8 m gable, built as gable({ w: 5 }) rather than cut from gable(): the same solid as
 * gable()'s western half cut at x = 5 m and closed, since its ridge runs along x.
 */
export const halfGable = (): DecodedFit => gable({ w: 5 });

/**
 * One render piece of `w` x `d` metres from `origin` (metres east and north of gable()'s corner),
 * 9 m tall, on a lot of its own (`<bid>@<east>,<north>`): gable()'s footprint at the defaults.
 */
export function squareRows(
  bid: string,
  w: number,
  d: number,
  origin: [number, number] = [0, 0]
): RenderPieceRow[] {
  // the footprint as gable() places it, moved as fit-faces moves a fit
  const ground = moved(gable({ w, d }), origin[0], origin[1]).faces[0];
  return [
    {
      bid,
      k: 0,
      src: 'lidar',
      parcelId: `${bid}@${origin[0]},${origin[1]}`,
      baseM: 0,
      heightM: 9,
      hs: null,
      groundM: 20,
      groundMinM: 20,
      polygons: [ground.lngLat]
    }
  ];
}

/**
 * A `front` render row of `row`'s building on its lot: a strip `w` x `d` metres from gable()'s
 * corner (along its south face at the defaults), from `baseM` to `heightM`.
 */
export function frontRow(
  row: RenderPieceRow,
  w = 10,
  d = 0.4,
  baseM = 6,
  heightM = 7.5
): RenderPieceRow {
  const ring = [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
    [0, 0]
  ].map((p) => lngLatOf(p));
  return { ...row, k: row.k + 1, src: 'front', baseM, heightM, polygons: [[ring]] };
}

/** Each row's lot: its own polygons on the grid, unrounded, as the step's lot read gives them. */
export function lotOver(rows: readonly RenderPieceRow[]): Map<string, Pt[][][]> {
  const lots = new Map<string, Pt[][][]>();
  for (const row of rows) {
    if (row.parcelId === null) continue;
    const grid = row.polygons.map((polygon) =>
      polygon.map((ring) => ring.map(([lng, lat]) => lngLatToGrid(lng, lat)))
    );
    lots.set(row.parcelId, [...(lots.get(row.parcelId) ?? []), ...grid]);
  }
  return lots;
}

/** cross(b − a, c − a) of triangle `t` (its first index) in the tile frame's integers. */
function crossOf(m: SolidMesh, t: number): [number, number, number] {
  const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
  const u = [m.x[b] - m.x[a], m.y[b] - m.y[a], m.zDm[b] - m.zDm[a]];
  const w = [m.x[c] - m.x[a], m.y[c] - m.y[a], m.zDm[c] - m.zDm[a]];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

/**
 * The stored normal's z of every roof triangle: a triangle that is not vertical (its corners span
 * a plan area) and not on the ground (a corner above z 0).
 */
export function roofNormalsZ(m: SolidMesh): number[] {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    if (crossOf(m, t)[2] === 0) continue;
    if (m.zDm[a] === 0 && m.zDm[b] === 0 && m.zDm[c] === 0) continue;
    out.push(m.normals[3 * a + 2]);
  }
  return out;
}

/** Metres a grid step spans at the mesh's bbox centre. */
function meshUnitMetres(m: SolidMesh): number {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = 0; v < m.x.length; v++) {
    minX = Math.min(minX, m.x[v]);
    maxX = Math.max(maxX, m.x[v]);
    minY = Math.min(minY, m.y[v]);
    maxY = Math.max(maxY, m.y[v]);
  }
  const [, tileY] = gridTileOf((minX + maxX) / 2, (minY + maxY) / 2, 15);
  return tileUnitMetres(15, tileY, GRID_EXTENT);
}

/** How far a point may lie from the triangle it is read on, in metres: about a grid step. */
const NEAR_M = 0.15;

/**
 * The gradient at x, y metres east and north of the mesh's least corner (its west and south
 * extremes) and `zDm`, on a wall (stored normal's z under half of 127) or a roof (over half):
 * interpolated over the nearest such triangle. Throws when none lies within a grid step.
 */
export function gradientAt(m: SolidMesh, x: number, y: number, zDm: number, wall: boolean): number {
  let minX = Infinity;
  let maxY = -Infinity;
  for (let v = 0; v < m.x.length; v++) {
    minX = Math.min(minX, m.x[v]);
    maxY = Math.max(maxY, m.y[v]);
  }
  const unit = meshUnitMetres(m);
  // metres east, metres north, metres up from the least corner
  const at = (v: number): [number, number, number] => [
    (m.x[v] - minX) * unit,
    (maxY - m.y[v]) * unit,
    m.zDm[v] / 10
  ];
  const p: [number, number, number] = [x, y, zDm / 10];
  let best = { distance: Infinity, gradient: NaN };
  for (let t = 0; t < m.indices.length; t += 3) {
    const ids = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
    if (Math.abs(m.normals[3 * ids[0] + 2]) < 64 !== wall) continue;
    const [a, b, c] = ids.map(at);
    const weights = barycentric(p, a, b, c);
    if (!weights) continue;
    const q = [0, 1, 2].map((k) => weights[0] * a[k] + weights[1] * b[k] + weights[2] * c[k]);
    const distance = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
    if (distance < best.distance) {
      const g = ids.reduce((sum, v, k) => sum + weights[k] * m.gradient[v], 0);
      best = { distance, gradient: Math.round(g) };
    }
  }
  if (best.distance > NEAR_M)
    throw new Error(`no ${wall ? 'wall' : 'roof'} within ${NEAR_M} m of (${x}, ${y}, ${zDm} dm)`);
  return best.gradient;
}

type V = readonly number[];

/** The point's barycentric weights on the triangle's plane, clamped into the triangle. */
function barycentric(p: V, a: V, b: V, c: V): [number, number, number] | null {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const r = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const dot = (s: V, t: V) => s[0] * t[0] + s[1] * t[1] + s[2] * t[2];
  const [uu, uw, ww, ru, rw] = [dot(u, u), dot(u, w), dot(w, w), dot(r, u), dot(r, w)];
  const det = uu * ww - uw * uw;
  if (det === 0) return null;
  let s = (ww * ru - uw * rw) / det;
  let t = (uu * rw - uw * ru) / det;
  s = Math.max(0, s);
  t = Math.max(0, t);
  const sum = s + t;
  if (sum > 1) [s, t] = [s / sum, t / sum];
  return [1 - s - t, s, t];
}

/**
 * A 20-step box, 6 m tall, on the grid as a fit not yet rounded: its south edge from (0, 0.55) to
 * (20, 0.45) steps north, its top bent out 0.001 of a step at M (9.6, 0.501). The top's needle
 * A M B rounds to (0, 1), (10, 1), (20, 0): M lands north of A B, so the needle folds over and its
 * rounded corners face down.
 */
export function foldedNeedle(): LocalFit {
  // x east, n north in steps, z in decimetres
  const corners: [number, number, number][] = [
    [0, 0.55, 0], // A0
    [20, 0.45, 0], // B0
    [20, 20, 0], // C0
    [0, 20, 0], // D0
    [0, 0.55, 60], // A
    [20, 0.45, 60], // B
    [20, 20, 60], // C
    [0, 20, 60], // D
    [9.6, 0.501, 60] // M
  ];
  const [A0, B0, C0, D0, A, B, C, D, M] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  // wound outward in (x east, y north, z up), as roofer's fits are
  const triangles = [
    [A0, D0, C0, A0, C0, B0], // ground
    [A, M, B, A, B, C, A, C, D], // roof, A M B the needle
    [A0, B0, B, A0, B, M, A0, M, A], // south wall
    [B0, C0, C, B0, C, B], // east wall
    [C0, D0, D, C0, D, C], // north wall
    [D0, A0, A, D0, A, D] // west wall
  ];
  const surfaces = [2, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const [x0, y0] = lngLatToGrid(ORIGIN[0], ORIGIN[1]).map(Math.floor);
  return {
    x0,
    y0,
    x: Float64Array.from(corners.map((c) => c[0])),
    // y south: north turned round
    y: Float64Array.from(corners.map((c) => -c[1])),
    zDm: Float64Array.from(corners.map((c) => c[2])),
    indices: Uint32Array.from(triangles.flat()),
    surfaces: Uint8Array.from(surfaces)
  };
}

/**
 * A 20 x 20 step, 6 m box on the grid as a fit not yet rounded, its south edge's top bent 0.3 of a
 * step out at its middle corner M: the top's triangle A M B rounds to three distinct corners on
 * one line, a sliver of no area that the south wall's triangles share edges with.
 */
export function slivered(): LocalFit {
  // x east, n north in steps, z in decimetres
  const corners: [number, number, number][] = [
    [0, 0, 0], // A0
    [20, 0, 0], // B0
    [20, 20, 0], // C0
    [0, 20, 0], // D0
    [0, 0, 60], // A
    [20, 0, 60], // B
    [20, 20, 60], // C
    [0, 20, 60], // D
    [10, -0.3, 60] // M
  ];
  const [A0, B0, C0, D0, A, B, C, D, M] = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  // wound outward in (x east, y north, z up), as roofer's fits are
  const triangles = [
    [A0, D0, C0, A0, C0, B0], // ground
    [A, M, B, A, B, C, A, C, D], // roof, A M B the sliver
    [A0, B0, B, A0, B, M, A0, M, A], // south wall
    [B0, C0, C, B0, C, B], // east wall
    [C0, D0, D, C0, D, C], // north wall
    [D0, A0, A, D0, A, D] // west wall
  ];
  const surfaces = [2, 2, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const [x0, y0] = lngLatToGrid(ORIGIN[0], ORIGIN[1]).map(Math.floor);
  return {
    x0,
    y0,
    x: Float64Array.from(corners.map((c) => c[0])),
    // y south: north turned round
    y: Float64Array.from(corners.map((c) => -c[1])),
    zDm: Float64Array.from(corners.map((c) => c[2])),
    indices: Uint32Array.from(triangles.flat()),
    surfaces: Uint8Array.from(surfaces)
  };
}

/**
 * The mini's b06 and lot 6 as render pieces of building `bc` (`courtyardFit`'s footprint): on lot
 * `L6` (x[50, 60] y[0, 30] round a hole x[53, 57] y[10, 20]) the building outside the lot's hole,
 * and on no lot the ring between the lot's hole and the courtyard x[54, 56] y[12, 18]; 9 m tall.
 */
export function courtyardRows(): RenderPieceRow[] {
  const rect = (x0: number, y0: number, x1: number, y1: number): Pt[] =>
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
      [x0, y0]
    ].map((p) => lngLatOf(p));
  const row = (k: number, parcelId: string | null, polygon: Pt[][]): RenderPieceRow => ({
    bid: 'bc',
    k,
    src: 'lidar',
    parcelId,
    baseM: 0,
    heightM: 9,
    hs: null,
    groundM: 20,
    groundMinM: 20,
    polygons: [polygon]
  });
  return [
    row(0, 'L6', [rect(51, 5, 59, 25), rect(53, 10, 57, 20)]),
    row(1, null, [rect(53, 10, 57, 20), rect(54, 12, 56, 18)])
  ];
}

/**
 * Building `b`, flatBox(10, 8, ·)'s footprint turned `degrees` (as `rotated` turns its fit), on two
 * lots split by a line from (`southM`, 0) to (`northM`, 8) metres before turning: lot `A` the strip
 * west of it from `westM` metres outside the west wall, lot `B` the rest; 9 m tall.
 */
export function slantedStripRows(
  degrees: number,
  westM: number,
  southM: number,
  northM: number
): RenderPieceRow[] {
  const row = (k: number, parcelId: string, corners: Pt[]): RenderPieceRow => ({
    bid: 'b',
    k,
    src: 'lidar',
    parcelId,
    baseM: 0,
    heightM: 9,
    hs: null,
    groundM: 20,
    groundMinM: 20,
    polygons: [[[...corners, corners[0]].map((p) => lngLatOf(turned(degrees)(p)))]]
  });
  return [
    row(0, 'A', [
      [-westM, 0],
      [southM, 0],
      [northM, 8],
      [-westM, 8]
    ]),
    row(1, 'B', [
      [southM, 0],
      [10, 0],
      [10, 8],
      [northM, 8]
    ])
  ];
}

/** A rectangle in grid steps in a fit's frame, counter-clockwise by the shoelace: a region. */
export const regionOf = (x0: number, y0: number, x1: number, y1: number): Pt[][] => [
  [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1]
  ]
];

/** A corner of the fit in metres east, north and up of its frame's corner. */
const metresAt = (f: LocalFit, v: number, unitMetres: number): number[] => [
  f.x[v] * unitMetres,
  -f.y[v] * unitMetres,
  f.zDm[v] / 10
];

const minus = (a: number[], b: number[]): number[] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (u: number[], w: number[]): number[] => [
  u[1] * w[2] - u[2] * w[1],
  u[2] * w[0] - u[0] * w[2],
  u[0] * w[1] - u[1] * w[0]
];

/** The fit's volume in m³, `unitMetres` a step: its triangles wound outward (x east, y north). */
export function localVolumeM3(f: LocalFit, unitMetres: number): number {
  let sum = 0;
  for (let t = 0; t < f.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => metresAt(f, f.indices[t + k], unitMetres));
    const n = cross3(b, c);
    sum += a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
  }
  return sum / 6;
}

/** How near a corner's x must be to a grid line to lie on it, in steps. */
const ON_LINE_STEPS = 1e-6;

/** The area in m² of the fit's wall triangles with every corner at grid x `x` (the fit's frame). */
export function wallAreaOnLineM2(f: LocalFit, x: number, unitMetres: number): number {
  let sum = 0;
  for (let t = 0; t < f.indices.length; t += 3) {
    if (f.surfaces[t / 3] !== 0) continue;
    const ids = [f.indices[t], f.indices[t + 1], f.indices[t + 2]];
    if (ids.some((v) => Math.abs(f.x[v] - x) > ON_LINE_STEPS)) continue;
    const [a, b, c] = ids.map((v) => metresAt(f, v, unitMetres));
    sum += Math.hypot(...cross3(minus(b, a), minus(c, a))) / 2;
  }
  return sum;
}

/**
 * A false-front box `w` x `d` metres from (`x`, `y`) metres east and north of gable()'s corner,
 * from `baseM` to `heightM`, on the global grid as a render piece's front box snaps.
 */
export function frontBox(
  x: number,
  y: number,
  w: number,
  d: number,
  baseM: number,
  heightM: number
): GridBox {
  const at = (e: number, n: number): Pt => {
    const [gx, gy] = lngLatToGrid(...lngLatOf([e, n]));
    return [Math.round(gx), Math.round(gy)];
  };
  return {
    rings: [[at(x, y), at(x + w, y), at(x + w, y + d), at(x, y + d)]],
    baseM,
    heightM
  };
}

/** How near a corner must be to a face's extreme to lie on it, in steps. */
const ON_FACE_STEPS = 1;

/** The heights in decimetres of the fit's corners on its southern (or northern) extreme. */
export function zOnFace(f: LocalFit, side: 'south' | 'north'): number[] {
  const ys = Array.from(f.y);
  const edge = side === 'south' ? Math.max(...ys) : Math.min(...ys);
  return ys.flatMap((y, v) => (Math.abs(y - edge) <= ON_FACE_STEPS ? [f.zDm[v]] : []));
}
