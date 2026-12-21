// Roof-fit rows and the render pieces under them for the fitted-piece tests: a decoded fit as the
// row `solids` reads from fits.parquet, one square render piece and its lot matching gable()'s
// footprint, and readers of a snapped mesh's roof normals and gradients.
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../src/lib/data/mesh-grid';
import type { SolidMesh } from '../../src/lib/solids/piece';
import type { RenderPieceRow } from '../lib/solids/assemble';
import type { FitRow, LocalFit } from '../lib/solids/fitted';
import { triangulateFaces, type DecodedFit } from '../lib/roofs/fit-solid';
import { gable, moved, ORIGIN } from './fit-faces';

type Pt = [number, number];

/** The fit as the row `solids` reads: its faces triangulated, as `roofs` writes them. */
export function fitRowOf(bid: string, f: DecodedFit): FitRow {
  const m = triangulateFaces(f.faces);
  return { bid, lngLat: m.lngLat, zM: m.zM, indices: m.indices, surfaces: m.surfaces };
}

/** gable() cut at x = 5 m and closed: its western half, a 5 x 8 m gable. */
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
