// A roofer solid, decoded into the footprint's frame (sfh_lidar.roofjson), as a triangle mesh, and
// the ladder that accepts it: repaired, then simplified, then measured against the height raster.
// No generic decimation: triangles come down only by merging coplanar faces, a refit at a lower
// complexity factor or roofer's LoD 1.3.
import {
  REPAIR_WALL_NORMAL_Z,
  earcutInPlane,
  fillSmallHoles,
  openLoops,
  type HoleFillLimits,
  type StructuralMesh
} from '../solids/repair.js';
import type { RoofErrorResult } from './roof-error.js';

export type Surface = 'wall' | 'roof' | 'ground';

/** A face of the solid: rings in EPSG:7131 metres and metres over ground, and the same in lng/lat. */
export interface FitFace {
  surface: Surface;
  rings: [number, number, number][][];
  lngLat: [number, number][][];
}

/** One line of sfh_lidar.roofjson. */
export interface DecodedFit {
  mode: 'standard' | 'lod11_fallback' | 'skip';
  forceLod11: boolean;
  pointcloudUnusable: boolean;
  rmseM: number | null;
  planes: number;
  faces: FitFace[];
}

/**
 * A fit as triangles. Each triangle is wound so cross(b - a, c - a) in (x east, y north, z up)
 * points out of the solid.
 */
export interface FitMesh {
  /** x, y per vertex, EPSG:7131 metres. */
  xy7131: Float64Array;
  /** lng, lat per vertex. */
  lngLat: Float64Array;
  /** Metres over the building's ground. */
  zM: Float32Array;
  indices: Uint32Array;
  /** Per triangle: 0 wall, 1 roof, 2 ground. */
  surfaces: Uint8Array;
}

const SURFACE_CODE: Record<Surface, number> = { wall: 0, roof: 1, ground: 2 };

type Vec = [number, number, number];

const sub = (a: readonly number[], b: readonly number[]): Vec => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2]
];
const cross = (u: readonly number[], w: readonly number[]): Vec => [
  u[1] * w[2] - u[2] * w[1],
  u[2] * w[0] - u[0] * w[2],
  u[0] * w[1] - u[1] * w[0]
];
const dot = (u: readonly number[], w: readonly number[]): number =>
  u[0] * w[0] + u[1] * w[1] + u[2] * w[2];

/** The Newell normal of a ring (twice its area along its normal, in its winding). */
function newell(ring: readonly (readonly number[])[]): Vec {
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

const keyOf = (p: readonly number[]): string => `${p[0]},${p[1]},${p[2]}`;

/**
 * The faces as one mesh, vertices shared by position, each face earcut in its own plane
 * (`earcutInPlane`) and every triangle wound along the face's outward (Newell) normal.
 */
export function triangulateFaces(faces: FitFace[]): FitMesh {
  const at = new Map<string, number>();
  const xy: number[] = [];
  const lngLat: number[] = [];
  const z: number[] = [];
  const indices: number[] = [];
  const surfaces: number[] = [];
  const vertex = (p: readonly number[], ll: readonly number[]): number => {
    const key = keyOf(p);
    let v = at.get(key);
    if (v === undefined) {
      v = z.length;
      at.set(key, v);
      xy.push(p[0], p[1]);
      lngLat.push(ll[0], ll[1]);
      z.push(p[2]);
    }
    return v;
  };
  for (const face of faces) {
    const corners = face.rings.flat();
    if (corners.length < 3) continue;
    const holeStarts: number[] = [];
    let n = 0;
    face.rings.forEach((ring, r) => {
      if (r > 0) holeStarts.push(n);
      n += ring.length;
    });
    const origin = corners[0];
    const local = corners.map((p) => sub(p, origin));
    const lngLats = face.lngLat.flat();
    const ids = corners.map((p, i) => vertex(p, lngLats[i]));
    const normal = newell(local.slice(0, face.rings[0].length));
    const tri = earcutInPlane(local, holeStarts);
    for (let t = 0; t < tri.length; t += 3) {
      const [a, b, c] = [tri[t], tri[t + 1], tri[t + 2]];
      const facing = dot(cross(sub(local[b], local[a]), sub(local[c], local[a])), normal);
      if (facing >= 0) indices.push(ids[a], ids[b], ids[c]);
      else indices.push(ids[a], ids[c], ids[b]);
      surfaces.push(SURFACE_CODE[face.surface]);
    }
  }
  return {
    xy7131: Float64Array.from(xy),
    lngLat: Float64Array.from(lngLat),
    zM: Float32Array.from(z),
    indices: Uint32Array.from(indices),
    surfaces: Uint8Array.from(surfaces)
  };
}

/** The mesh as `openLoops` and `fillSmallHoles` read it: metres on every axis. */
export function fitStructure(m: FitMesh): StructuralMesh {
  const count = m.zM.length;
  const positions = new Float64Array(3 * count);
  for (let v = 0; v < count; v++) {
    positions[3 * v] = m.xy7131[2 * v];
    positions[3 * v + 1] = m.xy7131[2 * v + 1];
    positions[3 * v + 2] = m.zM[v];
  }
  return { positions, indices: m.indices, scale: [1, 1, 1] };
}

const corner = (m: FitMesh, v: number): Vec => [m.xy7131[2 * v], m.xy7131[2 * v + 1], m.zM[v]];

/** The surface a triangle's normal gives it: wall by the tile shader's test, else roof or ground. */
function surfaceOfNormal(n: Vec): number {
  const length = Math.hypot(...n);
  if (length === 0 || Math.abs(n[2]) < REPAIR_WALL_NORMAL_Z * length) return SURFACE_CODE.wall;
  return n[2] > 0 ? SURFACE_CODE.roof : SURFACE_CODE.ground;
}

/** The mesh with `fillSmallHoles`' patches appended, each surfaced by its normal. */
export function fillFit(m: FitMesh, limits: HoleFillLimits): { mesh: FitMesh; filled: number } {
  const { added, filled } = fillSmallHoles(fitStructure(m), limits);
  if (added.length === 0) return { mesh: m, filled };
  const indices = new Uint32Array(m.indices.length + added.length);
  indices.set(m.indices);
  indices.set(added, m.indices.length);
  const surfaces = new Uint8Array(m.surfaces.length + added.length / 3);
  surfaces.set(m.surfaces);
  for (let t = 0; t < added.length; t += 3) {
    const [a, b, c] = [added[t], added[t + 1], added[t + 2]].map((v) => corner(m, v));
    surfaces[m.surfaces.length + t / 3] = surfaceOfNormal(cross(sub(b, a), sub(c, a)));
  }
  return { mesh: { ...m, indices, surfaces }, filled };
}

/** Union-find over face indices. */
function groupsOf(count: number, joins: [number, number][]): number[] {
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const [a, b] of joins) {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  return parent.map((_, i) => find(i));
}

/** A group's faces as one face: their edges with every shared pair cancelled, chained into rings. */
function mergedFace(group: FitFace[], unit: Vec): FitFace | null {
  const point = new Map<string, [number, number, number]>();
  const lngLat = new Map<string, [number, number]>();
  const edges = new Map<string, number>();
  for (const face of group)
    face.rings.forEach((ring, r) =>
      ring.forEach((p, i) => {
        const a = keyOf(p);
        const b = keyOf(ring[(i + 1) % ring.length]);
        point.set(a, p);
        lngLat.set(a, face.lngLat[r][i]);
        const back = `${b}|${a}`;
        if ((edges.get(back) ?? 0) > 0) edges.set(back, edges.get(back)! - 1);
        else edges.set(`${a}|${b}`, (edges.get(`${a}|${b}`) ?? 0) + 1);
      })
    );
  const leaving = new Map<string, string[]>();
  for (const [edge, n] of edges) {
    if (n === 0) continue;
    if (n > 1) return null;
    const [a, b] = edge.split('|');
    if (leaving.has(a)) return null; // a corner the boundary passes twice: keep the faces
    leaving.set(a, [b]);
  }
  const loops: string[][] = [];
  const seen = new Set<string>();
  for (const start of leaving.keys()) {
    if (seen.has(start)) continue;
    const loop: string[] = [];
    let at = start;
    while (!seen.has(at)) {
      seen.add(at);
      loop.push(at);
      const next = leaving.get(at);
      if (!next) return null;
      at = next[0];
    }
    if (at !== start) return null;
    loops.push(loop);
  }
  const ring = (keys: string[]): [number, number, number][] => keys.map((k) => point.get(k)!);
  const outer = loops.filter((l) => dot(newell(ring(l)), unit) > 0);
  if (outer.length !== 1) return null;
  const ordered = [outer[0], ...loops.filter((l) => l !== outer[0])].map((keys) => {
    const least = keys.reduce(
      (best, k, i) => (lessPoint(point.get(k)!, point.get(keys[best])!) ? i : best),
      0
    );
    return [...keys.slice(least), ...keys.slice(0, least)];
  });
  return {
    surface: group[0].surface,
    rings: ordered.map(ring),
    lngLat: ordered.map((keys) => keys.map((k) => lngLat.get(k)!))
  };
}

const lessPoint = (a: readonly number[], b: readonly number[]): boolean =>
  a[0] < b[0] || (a[0] === b[0] && (a[1] < b[1] || (a[1] === b[1] && a[2] < b[2])));

/**
 * Edge-adjacent faces of one surface on one plane (normals within `angleDeg`, every corner within
 * `distanceM` of the first face's plane) joined into one face. The merged face keeps every corner
 * of its boundary, collinear ones too, so an edge another face splits keeps its split and no
 * T-junction opens. A group whose boundary does not chain into one outer ring and its holes is
 * left as it was. Faces keep their order; a merged face takes its first face's place.
 */
export function mergeCoplanar(faces: FitFace[], angleDeg: number, distanceM: number): FitFace[] {
  if (faces.length === 0) return [];
  const origin = faces[0].rings[0][0];
  const units = faces.map((f): Vec => {
    const n = newell(f.rings[0].map((p) => sub(p, origin)));
    const length = Math.hypot(...n);
    return length > 0 ? [n[0] / length, n[1] / length, n[2] / length] : [0, 0, 0];
  });
  const offsets = faces.map((f, i) => dot(units[i], sub(f.rings[0][0], origin)));
  const onPlane = (plane: number, f: FitFace): boolean =>
    f.rings.every((r) =>
      r.every((p) => Math.abs(dot(units[plane], sub(p, origin)) - offsets[plane]) <= distanceM)
    );
  const cosLimit = Math.cos((angleDeg * Math.PI) / 180);
  const byEdge = new Map<string, number[]>();
  faces.forEach((f, i) =>
    f.rings.forEach((ring) =>
      ring.forEach((p, k) => {
        const [a, b] = [keyOf(p), keyOf(ring[(k + 1) % ring.length])];
        const key = a < b ? `${a}|${b}` : `${b}|${a}`;
        const list = byEdge.get(key);
        if (list) list.push(i);
        else byEdge.set(key, [i]);
      })
    )
  );
  const joins: [number, number][] = [];
  for (const list of byEdge.values())
    for (let p = 0; p < list.length; p++)
      for (let q = p + 1; q < list.length; q++) {
        const [i, j] = [list[p], list[q]];
        if (i === j || faces[i].surface !== faces[j].surface) continue;
        if (dot(units[i], units[j]) < cosLimit) continue;
        if (onPlane(i, faces[j]) && onPlane(j, faces[i])) joins.push([i, j]);
      }
  const group = groupsOf(faces.length, joins);
  const out: FitFace[] = [];
  for (let i = 0; i < faces.length; i++) {
    if (group[i] !== i) continue;
    const members = faces.map((_, k) => k).filter((k) => group[k] === i);
    if (members.length === 1) {
      out.push(faces[i]);
      continue;
    }
    const merged = members.every((k) => onPlane(i, faces[k]))
      ? mergedFace(
          members.map((k) => faces[k]),
          units[i]
        )
      : null;
    if (merged) out.push(merged);
    else for (const k of members) out.push(faces[k]);
  }
  return out;
}

/** The distance from (x, y) to the nearest edge of the polygons. */
function distanceToEdges(x: number, y: number, polygons: [number, number][][][]): number {
  let best = Infinity;
  for (const poly of polygons)
    for (const ring of poly)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [ax, ay] = ring[j];
        const [bx, by] = ring[i];
        const [dx, dy] = [bx - ax, by - ay];
        const length2 = dx * dx + dy * dy;
        const t =
          length2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length2)) : 0;
        best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
      }
  return best;
}

/** Even-odd: inside the outer ring and no hole. */
export function insidePolygons(x: number, y: number, polygons: [number, number][][][]): boolean {
  let inside = false;
  for (const poly of polygons)
    for (const ring of poly)
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
  return inside;
}

/** The vertices that stand outside the footprint by more than `toleranceM`. */
export function outsideFootprint(
  m: FitMesh,
  footprint: [number, number][][][],
  toleranceM: number
): number {
  let count = 0;
  for (let v = 0; v < m.zM.length; v++) {
    const [x, y] = [m.xy7131[2 * v], m.xy7131[2 * v + 1]];
    if (!insidePolygons(x, y, footprint) && distanceToEdges(x, y, footprint) > toleranceM) count++;
  }
  return count;
}

export type RoofFitRung = 'detailed' | 'filled' | 'fewer_planes' | 'simpler';

export const ROOF_FIT_REASONS = [
  'roofer_failed',
  'no_output',
  'skip',
  'lod11',
  'points_window',
  'height',
  'not_closed',
  'outside_footprint',
  'triangles',
  'roof_error',
  'worse_than_boxes'
] as const;
export type RoofFitReason = (typeof ROOF_FIT_REASONS)[number];

/**
 * A building's fits: roofer's LoD 2.2 (`detailed`), its LoD 2.2 at the lower complexity factor
 * (`fewerPlanes`: undefined while that pass has not run, null when it ran and gave nothing) and its
 * LoD 1.3 (`simpler`).
 */
export interface FitCandidates {
  detailed: DecodedFit | null;
  fewerPlanes?: DecodedFit | null;
  simpler: DecodedFit | null;
}

export interface FitContext {
  /** The drawn footprint, EPSG:7131. */
  footprint: [number, number][][][];
  budget: number;
  heightRangeM: readonly [number, number];
  holeFill: HoleFillLimits;
  coplanar: { angleDeg: number; distanceM: number };
  insideToleranceM: number;
  roofError: (m: FitMesh) => RoofErrorResult;
  boxesError: RoofErrorResult;
  roofErrorMaxM: number;
  /** Over roofErrorMaxM, a fit still passes with this share of cells within 1 m, no worse than its boxes. */
  within1mShareMin: number;
  worseThanBoxesM: number;
}

/** Which clause of the roof-error test passed a fit: its RMSE, or its share within 1 m. */
export type RoofErrorClause = 'rmse' | 'within_1m';

export type FitVerdict =
  | {
      status: 'fitted';
      rung: RoofFitRung;
      mesh: FitMesh;
      error: RoofErrorResult;
      accepted: RoofErrorClause;
    }
  | {
      status: 'fallback';
      reason: RoofFitReason;
      needsFewerPlanes: boolean;
      /** The roof error that refused it (reasons roof_error and worse_than_boxes only). */
      error?: RoofErrorResult;
    };

type Checked =
  | { ok: true; mesh: FitMesh; filled: boolean; triangles: number }
  | { ok: false; reason: RoofFitReason };

/** A fit from closure on: merged, closed (filled if it must be), inside, at a height, counted. */
function checkFit(fit: DecodedFit, ctx: FitContext): Checked {
  if (fit.faces.length === 0) return { ok: false, reason: 'no_output' };
  let mesh = triangulateFaces(
    mergeCoplanar(fit.faces, ctx.coplanar.angleDeg, ctx.coplanar.distanceM)
  );
  let filled = false;
  if (openLoops(fitStructure(mesh)).length > 0) {
    const fill = fillFit(mesh, ctx.holeFill);
    if (openLoops(fitStructure(fill.mesh)).length > 0) return { ok: false, reason: 'not_closed' };
    mesh = fill.mesh;
    filled = fill.filled > 0;
  }
  if (outsideFootprint(mesh, ctx.footprint, ctx.insideToleranceM) > 0)
    return { ok: false, reason: 'outside_footprint' };
  let top = -Infinity;
  for (const z of mesh.zM) top = Math.max(top, z);
  if (!(top >= ctx.heightRangeM[0] && top <= ctx.heightRangeM[1]))
    return { ok: false, reason: 'height' };
  return { ok: true, mesh, filled, triangles: mesh.indices.length / 3 };
}

/**
 * The fit ladder. Roofer's mode first (skip, lod11), then the detailed fit from closure (filled
 * holes give rung `filled`, an open one `not_closed`), inside the footprint, heights and triangles
 * after the coplanar merge. Over the budget: ask for the fewer-planes pass when it has not run,
 * else try it (from closure), then LoD 1.3, else `triangles`. Last, the roof error: it passes
 * with an RMSE at most `roofErrorMaxM` (clause `rmse`), or with at least `within1mShareMin` of its
 * cells within 1 m and an RMSE no worse than the boxes' (clause `within_1m`; worse than the boxes
 * is `worse_than_boxes`); else `roof_error` (as is an error no cell measured). Then an RMSE over
 * the boxes' by more than `worseThanBoxesM` is `worse_than_boxes`.
 */
export function acceptFit(c: FitCandidates, ctx: FitContext): FitVerdict {
  const fallback = (reason: RoofFitReason, needsFewerPlanes = false): FitVerdict => ({
    status: 'fallback',
    reason,
    needsFewerPlanes
  });
  const d = c.detailed;
  if (!d) return fallback('no_output');
  if (d.mode === 'skip') return fallback('skip');
  if (d.mode === 'lod11_fallback' || d.forceLod11) return fallback('lod11');
  const detailed = checkFit(d, ctx);
  if (!detailed.ok) return fallback(detailed.reason);
  let chosen: { mesh: FitMesh; rung: RoofFitRung };
  if (detailed.triangles <= ctx.budget)
    chosen = { mesh: detailed.mesh, rung: detailed.filled ? 'filled' : 'detailed' };
  else if (c.fewerPlanes === undefined) return fallback('triangles', true);
  else {
    const within = (f: DecodedFit | null | undefined): FitMesh | null => {
      if (!f) return null;
      const r = checkFit(f, ctx);
      return r.ok && r.triangles <= ctx.budget ? r.mesh : null;
    };
    const fewer = within(c.fewerPlanes);
    const simpler = fewer ? null : within(c.simpler);
    if (fewer) chosen = { mesh: fewer, rung: 'fewer_planes' };
    else if (simpler) chosen = { mesh: simpler, rung: 'simpler' };
    else return fallback('triangles');
  }
  const error = ctx.roofError(chosen.mesh);
  let accepted: RoofErrorClause;
  if (error.rmseM <= ctx.roofErrorMaxM) accepted = 'rmse';
  else if (Number.isFinite(error.rmseM) && error.within1mShare >= ctx.within1mShareMin) {
    // Close on most cells: it stands or falls by the boxes.
    if (!(error.rmseM <= ctx.boxesError.rmseM)) return { ...fallback('worse_than_boxes'), error };
    accepted = 'within_1m';
  } else return { ...fallback('roof_error'), error };
  if (error.rmseM > ctx.boxesError.rmseM + ctx.worseThanBoxesM)
    return { ...fallback('worse_than_boxes'), error };
  return { status: 'fitted', rung: chosen.rung, mesh: chosen.mesh, error, accepted };
}

/** A roofjson line as the bid and its DecodedFit. */
export function parseRoofjsonLine(line: string): { bid: string; fit: DecodedFit } {
  const j = JSON.parse(line) as {
    bid: string;
    mode: DecodedFit['mode'];
    force_lod11: boolean;
    pointcloud_unusable: boolean;
    rmse_m: number | null;
    planes: number;
    faces: {
      surface: Surface;
      rings: [number, number, number][][];
      lng_lat: [number, number][][];
    }[];
  };
  return {
    bid: j.bid,
    fit: {
      mode: j.mode,
      forceLod11: j.force_lod11,
      pointcloudUnusable: j.pointcloud_unusable,
      rmseM: j.rmse_m,
      planes: j.planes,
      faces: j.faces.map((f) => ({ surface: f.surface, rings: f.rings, lngLat: f.lng_lat }))
    }
  };
}
