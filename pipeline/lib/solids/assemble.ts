// The render-piece rows to the `building-solids` artifact's rows: each building's boxes on each
// lot snapped to the z15 grid and meshed into one closed piece, checked, and drawn as that lot's
// plain prisms with the reason when a check fails; and one audit row a building.
import { booleanOpD, ClipType, FillRule } from 'clipper2-ts';
import {
  DEFAULT_HEIGHT_M,
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../../src/lib/data/mesh-grid';
import {
  decimetres,
  groundFloorTriangles,
  oriented,
  pieceSolid,
  prismsSolid,
  solidEdgeUse,
  solidTriangles,
  type GridBox,
  type SolidMesh
} from '../../../src/lib/solids/piece';
import { ringArea, ringOps, type Ring, type RingOps } from '../../../src/lib/solids/rings';
import { GRID_UNITS, MeshWeldError } from '../../../src/lib/solids/union-mesh';
import { SOLIDS } from '../../solids-config.js';
import type { RoofFitReason } from '../roofs/fit-solid';
import type { ModelFallback } from '../towers/pieces';
import type { Cutter, FrontsUnion } from './cut';
import { localFit, snapFit, type FitRow, type LocalFit } from './fitted';
import { distanceToEdges, insideLot } from './lot';
import { fillSmallHoles, solidStructure, withAddedTriangles } from './repair';
import { simplifyPiece, type SimplifiedPiece } from './simplify';

type Pt = [number, number];

/** One render box of one building on one lot (or on none), as the SQL through 50_clip.sql gives it. */
export interface RenderPieceRow {
  bid: string;
  k: number;
  src: string;
  parcelId: string | null;
  baseM: number | null;
  heightM: number | null;
  hs: number | null;
  groundM: number | null;
  groundMinM: number | null;
  /** Polygons (outer, then holes) in lng/lat. */
  polygons: Pt[][][];
}

/** Why a piece is not its mesher's solid; `collapsed`: every box snapped shut, so no mesh at all. */
export const PIECE_FALLBACKS = [
  'mesher',
  'open',
  'coverage',
  'outside',
  'triangles',
  'collapsed'
] as const;
export type PieceFallback = (typeof PIECE_FALLBACKS)[number];

/**
 * Why a piece of a fitted building draws stage 1's mesh: its fit failed a piece check (`open`,
 * `coverage`, `outside`, `triangles`), or the fit could not be cut to the piece, or snapped inside
 * out or flat (`cut`).
 */
export const FIT_PIECE_FALLBACKS = ['open', 'coverage', 'outside', 'triangles', 'cut'] as const;
export type FitPieceFallback = (typeof FIT_PIECE_FALLBACKS)[number];

/**
 * How a piece's mesh was made: from its boxes (`prisms`, `parts`), from its roof fit, or from its
 * building's shape file (`modelled`, lib/towers).
 */
export type PieceMethod = 'prisms' | 'parts' | 'fitted' | 'modelled';

export interface PieceBox {
  k: number;
  heightM: number;
  baseM: number;
  /** The box polygon's bbox centre in grid steps, floored. */
  cx: number;
  cy: number;
}

export interface ArtifactPiece {
  parcelId: string | null;
  bid: string;
  ordinal: number;
  method: PieceMethod;
  /** Stage 1's fallback when the mesh drawn is stage 1's; null when it passed or the fit drawn. */
  fallback: PieceFallback | null;
  /** A piece of a fitted building that draws stage 1's mesh: why. */
  fitFallback: FitPieceFallback | null;
  hs: number | null;
  groundM: number | null;
  groundMinM: number | null;
  boxes: PieceBox[];
  centreX: number;
  centreY: number;
  tileX: number;
  tileY: number;
  openEdges: number;
  outsideVertices: number;
  prismTriangles: number;
  /** The prisms' triangles less their ground floors: what today's extrusion draws. */
  prismTrianglesNoGround: number;
  /** Stage 1's mesh triangles, also for a piece drawn from its fit. */
  stage1Triangles: number;
  /** A drawn model stands in for its building: the mesh is empty, and that is no fault. */
  replaced: boolean;
  /** What is drawn; of a modelled piece, the plain shape. */
  mesh: SolidMesh;
  /** A modelled piece's detailed shape, for near; null for every other piece. */
  detailed: SolidMesh | null;
}

/** What became of a building's shape file. */
export interface BuildingModel {
  /** What is drawn near; `today` when the file is not drawn at all. */
  near: 'today' | 'plain' | 'detailed';
  /** Why the file, or its detailed shape alone, is not drawn. */
  reason: ModelFallback | null;
  /** The furthest it passes the footprint, metres; null when it is not drawn, as `overlaps` is. */
  pastM: number | null;
  /** The neighbours it stands in. */
  overlaps: { bid: string; areaM2: number }[] | null;
  /** The whole plain shape on the grid, not cut by lot; null when it is not drawn. */
  mesh: SolidMesh | null;
}

export interface ArtifactBuilding {
  bid: string;
  /** `fitted` when one of its pieces was offered its accepted roof fit. */
  method: PieceMethod;
  /** Why the roofs step did not accept a fit for it; null when it did or it was no candidate. */
  fitReason: RoofFitReason | null;
  /** Null for a building with no shape file. */
  model: Omit<BuildingModel, 'mesh'> | null;
  pieces: number;
  piecesFallback: number;
  triangles: number;
  pieceTriangles: number;
  prismTriangles: number;
  mesh: SolidMesh;
}

export type Mesher = (boxes: readonly GridBox[]) => SolidMesh;

const TILE_Z = 15;
const gridOps = ringOps(GRID_UNITS.precision);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Parcel ids in order, no lot last. */
const compareParcel = (a: string | null, b: string | null): number =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : compareText(a, b);

const samePoint = (a: Pt, b: Pt): boolean => a[0] === b[0] && a[1] === b[1];

/** B a fold-back: A, B, C on one line and B → C running back over A → B. */
function foldsBack(a: Pt, b: Pt, c: Pt): boolean {
  const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
  return ux * vy - uy * vx === 0 && ux * vx + uy * vy < 0;
}

/**
 * A ring of grid steps with its consecutive repeats and fold-backs (zero-width spikes) taken off,
 * over and over and around the closing edge, and the count of fold-backs taken. A spike has no
 * area, so the ring's signed area is unchanged; clipper's union can run without end on one.
 */
function cleanRingCounting(ring: readonly Pt[]): { ring: Pt[]; foldBacks: number } {
  const out: Pt[] = [];
  let foldBacks = 0;
  const settleEnd = (): void => {
    for (;;) {
      const n = out.length;
      if (n >= 2 && samePoint(out[n - 2], out[n - 1])) out.pop();
      else if (n >= 3 && foldsBack(out[n - 3], out[n - 2], out[n - 1])) {
        out.splice(n - 2, 1);
        foldBacks++;
      } else return;
    }
  };
  for (const p of ring) {
    out.push(p);
    settleEnd();
  }
  // around the closing edge: the last corner, then the first, until neither changes
  for (;;) {
    const n = out.length;
    if (n >= 2 && samePoint(out[0], out[n - 1])) out.pop();
    else if (n >= 3 && foldsBack(out[n - 2], out[n - 1], out[0])) {
      out.pop();
      foldBacks++;
    } else if (n >= 3 && foldsBack(out[n - 1], out[0], out[1])) {
      out.shift();
      foldBacks++;
    } else break;
  }
  return { ring: out, foldBacks };
}

/** `cleanRingCounting`'s ring. */
export const cleanRing = (ring: readonly Pt[]): Pt[] => cleanRingCounting(ring).ring;

/**
 * A ring on the grid: corners rounded, consecutive repeats (the closing one too) dropped; a ring
 * left with three corners or more is then cleaned (`cleanRingCounting`), `cleaned` when a
 * fold-back was taken off. One left with fewer is dropped by the caller either way, its corners
 * kept for the box's centre as they were.
 */
function snapRing(ring: Pt[]): { ring: Pt[]; cleaned: boolean } {
  const out: Pt[] = [];
  for (const [lng, lat] of ring) {
    const [gx, gy] = lngLatToGrid(lng, lat);
    const p: Pt = [Math.round(gx), Math.round(gy)];
    const last = out[out.length - 1];
    if (!last || !samePoint(last, p)) out.push(p);
  }
  while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
  if (out.length < 3) return { ring: out, cleaned: false };
  const { ring: cleaned, foldBacks } = cleanRingCounting(out);
  return { ring: cleaned, cleaned: foldBacks > 0 };
}

/** The sign of cross(b − a, c − a), from differences: exact for the corners of one building. */
const turn = (a: Pt, b: Pt, c: Pt): number =>
  Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));

/**
 * Whether two edges of the ring that share no corner cross, each passing strictly through the
 * other, in whole-number arithmetic. Rings that only touch (a corner on a corner or on an edge) do
 * not cross.
 */
export function ringCrossesItself(ring: readonly Pt[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const [ax0, ax1] = a[0] < b[0] ? [a[0], b[0]] : [b[0], a[0]];
    const [ay0, ay1] = a[1] < b[1] ? [a[1], b[1]] : [b[1], a[1]];
    // edge j shares a corner with edge i when j is i - 1, i or i + 1 (around the ring)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = ring[j];
      const d = ring[(j + 1) % n];
      if (Math.max(c[0], d[0]) < ax0 || Math.min(c[0], d[0]) > ax1) continue;
      if (Math.max(c[1], d[1]) < ay0 || Math.min(c[1], d[1]) > ay1) continue;
      if (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) return true;
    }
  }
  return false;
}

/**
 * The repair's clipper precision: hundredths of a step, where a crossing lies on both its edges.
 * At whole steps clipper truncates a crossing up to a step and a half off them.
 */
const REPAIR_PRECISION = 2;

/**
 * Rings to their even-odd region. Clipper directly: `RingOps.region` drops a ring of no signed
 * area going in, and a bow-tie of two equal lobes has none.
 */
const evenOddRegion = (rings: Ring[]): Ring[] =>
  booleanOpD(
    ClipType.Union,
    rings.map((ring) => ring.map(([x, y]) => ({ x, y }))),
    [],
    FillRule.EvenOdd,
    REPAIR_PRECISION
  )
    .filter((path) => path.length >= 3)
    .map((path) => path.map((p): Pt => [p.x, p.y]));

/** How `polygonsOfTree` names a hole it cannot place. */
const NO_POLYGON_HOLDS = 'no polygon holds the hole';

const repairOps: Pick<RingOps, 'region' | 'polygons'> = {
  region: evenOddRegion,
  polygons: ringOps(REPAIR_PRECISION).polygons
};

/** A ring's corners rounded to whole steps, repeats and fold-backs taken off as `snapRing` does. */
function onWholeSteps(ring: Ring): Pt[] {
  const out: Pt[] = [];
  for (const [x, y] of ring) {
    const p: Pt = [Math.round(x), Math.round(y)];
    const last = out[out.length - 1];
    if (!last || !samePoint(last, p)) out.push(p);
  }
  while (out.length > 1 && samePoint(out[0], out[out.length - 1])) out.pop();
  return out.length < 3 ? out : cleanRingCounting(out).ring;
}

/**
 * A polygon (outer, then holes) as simple polygons on the grid: when a ring crosses itself
 * (`ringCrossesItself`, as rounding to whole steps can make a sliver's ring do), the polygon's
 * even-odd region as polygons, made at hundredths of a step in a frame at its least corner, then
 * rounded to whole steps and cleaned as a snapped ring is; a ring left with under three corners or
 * no area goes, and a polygon whose outer goes. Otherwise the polygon itself, the polygon library
 * not called. None when nothing is left, when a rounded ring crosses itself again, or when the
 * region has a hole no polygon holds.
 */
export function repairCrossedPolygon(
  polygon: Pt[][],
  ops: Pick<RingOps, 'region' | 'polygons'> = repairOps
): Pt[][][] {
  if (!polygon.some(ringCrossesItself)) return [polygon];
  let [x0, y0] = [Infinity, Infinity];
  for (const ring of polygon)
    for (const [x, y] of ring) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
    }
  const local = polygon.map((ring) => ring.map(([x, y]): Pt => [x - x0, y - y0]));
  let placed: Ring[][];
  try {
    placed = ops.polygons(ops.region(local));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(NO_POLYGON_HOLDS)) return [];
    throw error;
  }
  const out: Pt[][][] = [];
  for (const rings of placed) {
    const snapped = rings.map(onWholeSteps);
    const kept = snapped.filter((ring) => ring.length >= 3 && ringArea(ring) !== 0);
    if (kept.length === 0 || kept[0] !== snapped[0]) continue;
    if (kept.some(ringCrossesItself)) return [];
    out.push(kept.map((ring) => ring.map(([x, y]): Pt => [x + x0, y + y0])));
  }
  return out;
}

type Bbox = [number, number, number, number];

/** The area of a ring's even-odd region in square steps: a crossed ring's lobes all count. */
const regionArea = (ring: Pt[]): number =>
  Math.abs(evenOddRegion([ring]).reduce((sum, r) => sum + ringArea(r), 0));

/**
 * The hole area the repair added, in square steps: the repaired polygons' hole area less the hole
 * area the polygon went in with (each input hole by its even-odd region), floored at 0. A
 * courtyard the repair re-cut with other corners adds only what its area grew by. Rounded to
 * hundredths: a crossing's corners are not on whole steps.
 */
function addedHoleArea(input: Pt[][], polygons: Pt[][][]): number {
  const before = input.slice(1).reduce((sum, hole) => sum + regionArea(hole), 0);
  const after = polygons
    .flatMap((p) => p.slice(1))
    .reduce((sum, hole) => sum + Math.abs(ringArea(hole)), 0);
  return Math.max(0, Math.round((after - before) * 100) / 100);
}

/**
 * A row on the grid: its box for the lot table, its meshable polygons (collapsed ones gone, a
 * polygon with a crossed ring repaired into simple ones) and the bbox of its snapped corners
 * (Infinity with none), how many of its rings were cleaned of a fold-back and how many crossed
 * themselves; the crossed polygons the repair kept as they were, and the largest added hole of
 * each repaired polygon whose repair added hole area (`addedHoleArea`).
 */
function snapRow(row: RenderPieceRow): {
  box: PieceBox;
  grid: GridBox[];
  bbox: Bbox;
  cleaned: number;
  repaired: number;
  crossedKept: number;
  holes: number[];
} {
  const baseM = row.baseM ?? 0;
  const heightM = row.heightM ?? DEFAULT_HEIGHT_M;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const grid: GridBox[] = [];
  let cleaned = 0;
  let repaired = 0;
  let crossedKept = 0;
  const holes: number[] = [];
  for (const polygon of row.polygons) {
    const snapped = polygon.map(snapRing);
    cleaned += snapped.filter((s) => s.cleaned).length;
    const rings = snapped.map((s) => s.ring);
    for (const ring of rings)
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    const meshable = (ring: Pt[]): boolean => ring.length >= 3 && ringArea(ring) !== 0;
    const crossed = rings.filter((ring) => ring.length >= 3 && ringCrossesItself(ring));
    if (crossed.length > 0) {
      // a crossed ring goes to its repair whatever its signed area: a bow-tie's lobes cancel
      const toRepair = rings.filter((ring) => meshable(ring) || crossed.includes(ring));
      const simple = toRepair[0] === rings[0] ? repairCrossedPolygon(toRepair) : [];
      // a repair with nothing left (a sliver under a step across), or a lobe it cannot place,
      // keeps the polygon as it was
      if (simple.length > 0) {
        repaired += crossed.length;
        const added = addedHoleArea(toRepair, simple);
        if (added > 0) holes.push(added);
        for (const s of simple) grid.push({ rings: s, baseM, heightM });
        continue;
      }
      crossedKept++;
    }
    const kept = rings.filter(meshable);
    if (kept.length > 0 && kept[0] === rings[0]) grid.push({ rings: kept, baseM, heightM });
  }
  const box: PieceBox = {
    k: row.k,
    heightM,
    baseM,
    cx: minX === Infinity ? 0 : Math.floor((minX + maxX) / 2),
    cy: minY === Infinity ? 0 : Math.floor((minY + maxY) / 2)
  };
  return { box, grid, bbox: [minX, minY, maxX, maxY], cleaned, repaired, crossedKept, holes };
}

/** A box `pieceSolid` draws: its top above its base in the layer's decimetres. */
const hasHeight = (b: GridBox): boolean => decimetres(b.heightM) > decimetres(b.baseM);

/** Rings moved by (−x0, −y0), oriented as `pieceSolid` orients them. */
const localRings = (rings: Pt[][], x0: number, y0: number): Ring[] =>
  oriented(rings.map((ring) => ring.map(([x, y]): Pt => [x - x0, y - y0])));

/**
 * A piece's region for its cut: the union of its boxes with height in the fit's frame at (x0, y0),
 * outers counter-clockwise and holes clockwise; empty when no box has height.
 */
function cutRegion(grid: readonly GridBox[], x0: number, y0: number): Ring[] {
  const rings = grid.filter(hasHeight).flatMap((b) => localRings(b.rings, x0, y0));
  return rings.length ? gridOps.union(rings) : [];
}

/**
 * The area the mesh covers in plan: the union of its up-facing triangles (cross(b − a, c − a)
 * pointing up in the tile frame, which is a positive plan area); every point under a closed solid
 * has one above it.
 */
function meshPlanArea(m: SolidMesh, x0: number, y0: number): number {
  const triangles: Ring[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const tri: Ring = [0, 1, 2].map((c) => {
      const v = m.indices[t + c];
      return [m.x[v] - x0, m.y[v] - y0];
    });
    const area = ringArea(tri);
    if (area > 0) triangles.push(tri);
  }
  return triangles.length ? gridOps.area(gridOps.union(triangles)) : 0;
}

/** The area the boxes with height cover in plan. */
function boxesPlanArea(boxes: readonly GridBox[], x0: number, y0: number): number {
  const rings = boxes.filter(hasHeight).flatMap((b) => localRings(b.rings, x0, y0));
  return rings.length ? gridOps.area(gridOps.union(rings)) : 0;
}

/** The mesh's plan corners (distinct x, y) more than `insideSteps` outside the lot. */
function outsideCount(m: SolidMesh, lot: Pt[][][] | null): number {
  if (!lot) return 0;
  const seen = new Set<string>();
  let outside = 0;
  for (let v = 0; v < m.x.length; v++) {
    const key = `${m.x[v]},${m.y[v]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const p: Pt = [m.x[v], m.y[v]];
    if (!insideLot(p, lot) && distanceToEdges(p, lot) > SOLIDS.insideSteps) outside++;
  }
  return outside;
}

/**
 * The first check the piece's mesh fails, in order: `open` (an edge not closed), `coverage` (its
 * plan under `coverageMin` of the boxes' union), `outside` (a corner more than `insideSteps`
 * outside the lot; no lot, no check), `triangles` (over `pieceTriangleCap`); null when it passes.
 */
export function pieceCheck(
  mesh: SolidMesh,
  boxes: readonly GridBox[],
  lot: Pt[][][] | null
): PieceFallback | null {
  if (solidEdgeUse(mesh).open > 0) return 'open';
  let x0 = Infinity;
  let y0 = Infinity;
  for (const b of boxes)
    for (const ring of b.rings)
      for (const [x, y] of ring) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
      }
  if (x0 !== Infinity) {
    // in a frame at the boxes' corner: shoelace sums of global grid steps lose precision
    const need = boxesPlanArea(boxes, x0, y0) * SOLIDS.coverageMin;
    if (meshPlanArea(mesh, x0, y0) < need) return 'coverage';
  }
  if (outsideCount(mesh, lot) > 0) return 'outside';
  if (solidTriangles(mesh) > SOLIDS.pieceTriangleCap) return 'triangles';
  return null;
}

/**
 * Six times the mesh's signed volume in steps² × decimetres, from its first corner: positive for a
 * closed solid wound outward in the tile frame (cross(b − a, c − a) outward), negative when the
 * grid snap turned it inside out, 0 for one that snapped flat.
 */
export function signedVolume6(m: SolidMesh): number {
  if (m.x.length === 0) return 0;
  const [ox, oy, oz] = [m.x[0], m.y[0], m.zDm[0]];
  let sum = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => {
      const v = m.indices[t + k];
      return [m.x[v] - ox, m.y[v] - oy, m.zDm[v] - oz];
    });
    sum +=
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum;
}

/** The midpoint of the mesh's vertex bbox, floored; null for an empty mesh. */
function meshCentre(m: SolidMesh): Pt | null {
  if (m.x.length === 0) return null;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let v = 0; v < m.x.length; v++) {
    minX = Math.min(minX, m.x[v]);
    maxX = Math.max(maxX, m.x[v]);
    minY = Math.min(minY, m.y[v]);
    maxY = Math.max(maxY, m.y[v]);
  }
  return [Math.floor((minX + maxX) / 2), Math.floor((minY + maxY) / 2)];
}

const byK = (a: RenderPieceRow, b: RenderPieceRow): number => a.k - b.k;

const EMPTY_MESH = (): SolidMesh => ({
  x: new Int32Array(0),
  y: new Int32Array(0),
  zDm: new Uint16Array(0),
  normals: new Int8Array(0),
  gradient: new Uint8Array(0),
  indices: new Uint32Array(0)
});

/**
 * A piece whose every box snapped shut (or drew nothing): its boxes kept, no mesh, no triangles,
 * its centre and z15 tile those of its boxes' own snapped bbox (0 with no corner at all).
 */
function collapsedPiece(
  first: RenderPieceRow,
  parts: boolean,
  snapped: { box: PieceBox; bbox: Bbox }[]
): ArtifactPiece {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { bbox } of snapped) {
    minX = Math.min(minX, bbox[0]);
    minY = Math.min(minY, bbox[1]);
    maxX = Math.max(maxX, bbox[2]);
    maxY = Math.max(maxY, bbox[3]);
  }
  const centreX = minX === Infinity ? 0 : Math.floor((minX + maxX) / 2);
  const centreY = minY === Infinity ? 0 : Math.floor((minY + maxY) / 2);
  const [tileX, tileY] = gridTileOf(centreX, centreY, TILE_Z);
  return {
    parcelId: first.parcelId,
    bid: first.bid,
    ordinal: 0,
    method: parts ? 'parts' : 'prisms',
    fallback: 'collapsed',
    fitFallback: null,
    hs: first.hs,
    groundM: first.groundM,
    groundMinM: first.groundMinM,
    boxes: snapped.map((s) => s.box),
    centreX,
    centreY,
    tileX,
    tileY,
    openEdges: 0,
    outsideVertices: 0,
    prismTriangles: 0,
    prismTrianglesNoGround: 0,
    stage1Triangles: 0,
    replaced: false,
    mesh: EMPTY_MESH(),
    detailed: null
  };
}

/** Buildings with any `part` box. */
function partsBuildings(rows: readonly RenderPieceRow[]): Set<string> {
  return new Set(rows.filter((r) => r.src === 'part').map((r) => r.bid));
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** The fitted pieces' counts of one assembly (see `assemblePiecesCounting`). */
export interface FitCounts {
  fittedPieces: number;
  fittedBuildings: number;
  fitFellBack: number;
  fitFallbacks: Record<FitPieceFallback, number>;
}

/** The counts of the pieces as they are drawn: a replaced one is drawn from no fit. */
export function fitCounts(pieces: readonly ArtifactPiece[]): FitCounts {
  const fitted = pieces.filter((p) => p.method === 'fitted' && !p.replaced);
  const buildings = [...groupBy(fitted, (p) => p.bid).values()];
  const drawnFromFit = buildings.filter((own) => own.some((p) => p.fitFallback === null)).length;
  return {
    fittedPieces: fitted.filter((p) => p.fitFallback === null).length,
    fittedBuildings: drawnFromFit,
    fitFellBack: buildings.length - drawnFromFit,
    fitFallbacks: Object.fromEntries(
      FIT_PIECE_FALLBACKS.map((r) => [r, fitted.filter((p) => p.fitFallback === r).length])
    ) as Record<FitPieceFallback, number>
  };
}

/** The rung of the coverage ladder a piece kept its mesh at. */
export type Rung = 'full' | 'one' | 'none';

/** The ladder's steps after `simplifySteps`: 1, then 0, each only when below the step before. */
const ladderSteps = (simplifySteps: number): [Rung, number][] => [
  ['full', simplifySteps],
  ...(simplifySteps > 1 ? [['one', 1] as [Rung, number]] : []),
  ...(simplifySteps > 0 ? [['none', 0] as [Rung, number]] : [])
];

/**
 * The rung's mesh with its small holes filled (`fillSmallHoles` at `SOLIDS.holeFillMaxEdges` and
 * `holeFillMaxAreaM2`, in metres at `unitMetres` a step), when that passes every check; else null.
 */
function filledMesh(
  mesh: SolidMesh,
  grid: readonly GridBox[],
  lot: Pt[][][] | null,
  unitMetres: number
): SolidMesh | null {
  const fill = fillSmallHoles(solidStructure(mesh, unitMetres), {
    maxEdges: SOLIDS.holeFillMaxEdges,
    maxAreaM2: SOLIDS.holeFillMaxAreaM2
  });
  if (fill.filled === 0) return null;
  const filled = withAddedTriangles(mesh, fill.added, unitMetres);
  return pieceCheck(filled, grid, lot) === null ? filled : null;
}

/**
 * The piece's mesh from its boxes simplified at `simplifySteps`, checked (`pieceCheck`, coverage
 * against the boxes as they were). A rung's mesh that fails `open` is filled (`filledMesh`) and
 * checked again; a filled mesh that passes is kept with that rung (`holeFilled`), and one that
 * does not leaves the rung failing `open`. A mesh that fails coverage there is made again at 1
 * step, then from the boxes as they are; once on the ladder a rung failing any check goes on to
 * the next. The first mesh to pass is kept with its rung; when none does, the reason of the last
 * rung tried. A first rung failing another way than coverage is not retried. `simple` is the last
 * rung's simplification, the rings meshed, and `lastRung` the rung it was made at. `unitMetres`:
 * the metres a grid step spans where the piece stands, for the fill's limits.
 */
export function meshLadder(
  grid: readonly GridBox[],
  lot: Pt[][][] | null,
  mesher: Mesher,
  simplifySteps: number,
  unitMetres: number
): {
  mesh: SolidMesh | null;
  fallback: PieceFallback | null;
  rung: Rung | null;
  simple: SimplifiedPiece;
  lastRung: Rung;
  holeFilled: boolean;
} {
  let last: {
    mesh: SolidMesh | null;
    fallback: PieceFallback | null;
    simple: SimplifiedPiece;
    lastRung: Rung;
  };
  for (const [rung, steps] of ladderSteps(simplifySteps)) {
    const simple = simplifyPiece(grid, { steps, lot, insideSteps: SOLIDS.insideSteps });
    let mesh: SolidMesh | null = null;
    let fallback: PieceFallback | null = null;
    try {
      mesh = mesher(simple.boxes);
    } catch (error) {
      if (!(error instanceof MeshWeldError)) throw error;
      fallback = 'mesher';
    }
    if (mesh) fallback = pieceCheck(mesh, grid, lot);
    if (!fallback) return { mesh, fallback, rung, simple, lastRung: rung, holeFilled: false };
    const filled = mesh && fallback === 'open' ? filledMesh(mesh, grid, lot, unitMetres) : null;
    if (filled)
      return { mesh: filled, fallback: null, rung, simple, lastRung: rung, holeFilled: true };
    last = { mesh, fallback, simple, lastRung: rung };
    if (rung === 'full' && fallback !== 'coverage') break;
  }
  return { ...last!, rung: null, holeFilled: false };
}

/**
 * The metres a grid step spans at the centre of the boxes' bounding box: the z15 tile row's
 * (`tileUnitMetres`).
 */
export function boxesUnitMetres(grid: readonly GridBox[]): number {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of grid)
    for (const ring of b.rings)
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
  const [, tileY] = gridTileOf((minX + maxX) / 2, (minY + maxY) / 2, TILE_Z);
  return tileUnitMetres(TILE_Z, tileY, GRID_EXTENT);
}

/** The fallback reasons whose prisms are drawn from the full rung's simplified outlines. */
const SIMPLIFIED_FALLBACKS: ReadonlySet<PieceFallback> = new Set<PieceFallback>([
  'open',
  'triangles',
  'outside',
  'mesher'
]);

/** A ring of fewer than three corners or no area. */
const degenerate = (ring: Ring): boolean => ring.length < 3 || ringArea(ring) === 0;

/**
 * The boxes a fallback piece draws as prisms: each box's simplified rings, or the box as it was
 * when the simplification left it a degenerate ring or a different number of rings.
 */
export function fallbackOutlines(grid: readonly GridBox[], simple: readonly GridBox[]): GridBox[] {
  return grid.map((box, i) => {
    const rings = simple[i]?.rings;
    if (!rings || rings.length !== box.rings.length || rings.some(degenerate)) return box;
    return { ...box, rings };
  });
}

/**
 * A fallback piece's prisms. For `open`, `triangles`, `outside` or `mesher` at the full rung (the
 * ladder stops there for any reason but coverage), the prisms of the full rung's outlines, which
 * already passed the lot check chain by chain, so their walls are straight where the boxes' were a
 * staircase; for `coverage`, or after the ladder went down for coverage, the boxes' own prisms.
 * The simplified prisms cannot reach farther out of the lot than the boxes' own: every corner of a
 * simplified ring is a corner of one of the piece's boxes (`simplifyPiece` keeps a subset of each
 * chain's corners, and its noding adds only other rings' corners), and the outside count is taken
 * at corners (`outsideCount`).
 */
function fallbackPrisms(
  grid: readonly GridBox[],
  prisms: SolidMesh,
  ladder: { fallback: PieceFallback; simple: SimplifiedPiece; lastRung: Rung }
): { mesh: SolidMesh; simplified: boolean } {
  const own = { mesh: prisms, simplified: false };
  if (!SIMPLIFIED_FALLBACKS.has(ladder.fallback) || ladder.lastRung !== 'full') return own;
  // no ring lost a corner: the boxes' own prisms, byte for byte
  if (ladder.simple.ringsSimplified === 0) return own;
  const outlines = fallbackOutlines(grid, ladder.simple.boxes);
  if (outlines.every((box, i) => box === grid[i])) return own;
  return { mesh: prismsSolid(outlines), simplified: true };
}

/**
 * The boxes the ladder meshes for one piece's rows (one building on one lot): the rows in `k` order
 * on the grid, as `assemblePiecesCounting` makes them.
 */
export const pieceGrid = (rows: readonly RenderPieceRow[]): GridBox[] =>
  [...rows].sort(byK).flatMap((row) => snapRow(row).grid);

/** A repaired polygon whose repair added hole area: its building, lot and the area added in step². */
export interface HoledRepair {
  bid: string;
  parcelId: string | null;
  holeArea: number;
}

/**
 * One piece a (building, parcel id), ordinal 0, ordered by parcel id (no lot last), bid and
 * ordinal; `dropped` counts the pieces with nothing to draw because every box snapped shut (kept
 * as `collapsed` rows with no mesh), `lotMissing` the other pieces whose parcel id names no lot in
 * `lots` (drawn with no lot check), `ringsCleaned` the rings a fold-back was taken off,
 * `ringsRepaired` the rings that crossed themselves (`repairCrossedPolygon`), `crossedKept` the
 * crossed polygons the repair kept as they were, `repairedHoled` each repaired polygon whose
 * repair added hole area (`addedHoleArea`, its `holeArea`). The mesher is given the piece's
 * boxes simplified at `simplifySteps` (`simplifyPiece`); the checks' coverage is the boxes as they
 * were, and a fallback's prisms are `fallbackPrisms`' (`fallbackSimplified` counts the pieces drawn
 * from simplified outlines). `prismTriangles` stays the boxes' own prisms, today's drawing. `ringsSimplified`, `cornersBefore`, `cornersAfter` and `simplifyKept` (chains
 * left as they were) sum `simplifyPiece`'s counts over every piece with a box, from the last rung
 * meshed (`meshLadder`); `rungs` counts the pieces that kept a mesh at each rung, and
 * `holeFilled` those whose kept mesh had its small holes filled.
 *
 * `fits` holds the accepted roof fits by bid. A building with a fit and one render piece with a
 * box is `fitted`: its snapped fit (`snapFit`) is checked as any piece (`pieceCheck` against the
 * piece's own boxes and lot) and drawn when it passes; when it fails, the piece draws stage 1's
 * mesh and records the check in `fitFallback`. A building with a fit and several render pieces is
 * `fitted` in every piece when `cutter` is given (stage 1 without one): each piece's fit is the fit
 * cut to the union of its boxes (`cutRegion`), snapped and checked the same way. Before the snap,
 * whole or cut, the piece's `front` boxes are joined to its fit by `unionFronts` when it is given
 * (`createFrontsUnion`; left off without it, or when the library cannot join them); a piece with no
 * box to cut by, or whose cut is null, falls back with `cut`. A fitted piece, whole or cut, that
 * passes `pieceCheck` with a signed volume not above 0 (`signedVolume6`: the snap turned it inside
 * out or flat) also falls back with `cut`. Stage 1's mesh is made for every piece
 * (`stage1Triangles`).
 * `counts`: `fittedPieces` the pieces drawn from their fit, `fittedBuildings` the buildings with
 * one, `fitFellBack` the fitted buildings with none, `fitFallbacks` the fitted pieces by reason.
 */
export function assemblePiecesCounting(
  rows: RenderPieceRow[],
  lots: ReadonlyMap<string, Pt[][][]>,
  mesher: Mesher = pieceSolid,
  simplifySteps: number = SOLIDS.simplifySteps,
  fits: ReadonlyMap<string, FitRow> = new Map(),
  cutter?: Cutter,
  unionFronts?: FrontsUnion
): {
  pieces: ArtifactPiece[];
  dropped: number;
  lotMissing: number;
  ringsCleaned: number;
  ringsRepaired: number;
  crossedKept: number;
  repairedHoled: HoledRepair[];
  ringsSimplified: number;
  cornersBefore: number;
  cornersAfter: number;
  simplifyKept: number;
  rungs: Record<Rung, number>;
  fallbackSimplified: number;
  holeFilled: number;
  counts: FitCounts;
} {
  const parts = partsBuildings(rows);
  const groups = groupBy(rows, (r) => JSON.stringify([r.bid, r.parcelId]));
  const piecesOfBid = new Map<string, number>();
  for (const [first] of groups.values())
    piecesOfBid.set(first.bid, (piecesOfBid.get(first.bid) ?? 0) + 1);
  const pieces: ArtifactPiece[] = [];
  let dropped = 0;
  let lotMissing = 0;
  let ringsCleaned = 0;
  let ringsRepaired = 0;
  let crossedKept = 0;
  const repairedHoled: HoledRepair[] = [];
  let ringsSimplified = 0;
  let cornersBefore = 0;
  let cornersAfter = 0;
  let simplifyKept = 0;
  const rungs: Record<Rung, number> = { full: 0, one: 0, none: 0 };
  let fallbackSimplified = 0;
  let holeFilled = 0;
  // each fitted building's fit on the grid, made once for all its pieces
  const localFits = new Map<string, LocalFit>();
  const localFitOf = (row: FitRow): LocalFit => {
    let f = localFits.get(row.bid);
    if (!f) localFits.set(row.bid, (f = localFit(row)));
    return f;
  };
  for (const group of groups.values()) {
    const ordered = [...group].sort(byK);
    const first = ordered[0];
    const snapped = ordered.map(snapRow);
    ringsCleaned += snapped.reduce((sum, s) => sum + s.cleaned, 0);
    ringsRepaired += snapped.reduce((sum, s) => sum + s.repaired, 0);
    crossedKept += snapped.reduce((sum, s) => sum + s.crossedKept, 0);
    for (const s of snapped)
      for (const holeArea of s.holes)
        repairedHoled.push({ bid: first.bid, parcelId: first.parcelId, holeArea });
    const grid = snapped.flatMap((s) => s.grid);
    const lot = first.parcelId === null ? null : (lots.get(first.parcelId) ?? null);
    const prisms = prismsSolid(grid);
    let mesh: SolidMesh | null = null;
    let fallback: PieceFallback | null = null;
    if (grid.length > 0) {
      const ladder = meshLadder(grid, lot, mesher, simplifySteps, boxesUnitMetres(grid));
      if (ladder.holeFilled) holeFilled++;
      ringsSimplified += ladder.simple.ringsSimplified;
      cornersBefore += ladder.simple.cornersBefore;
      cornersAfter += ladder.simple.cornersAfter;
      simplifyKept += ladder.simple.chainsKept;
      if (ladder.rung) rungs[ladder.rung]++;
      mesh = ladder.mesh;
      fallback = ladder.fallback;
      if (fallback) {
        const drawn = fallbackPrisms(grid, prisms, { ...ladder, fallback });
        mesh = drawn.mesh;
        if (drawn.simplified) fallbackSimplified++;
      }
    }
    const stage1Triangles = mesh ? solidTriangles(mesh) : 0;
    const fit = fits.get(first.bid);
    const several = piecesOfBid.get(first.bid)! > 1;
    const fitted = fit !== undefined && (several ? cutter !== undefined : grid.length > 0);
    let fitFallback: FitPieceFallback | null = null;
    if (fitted) {
      const whole = localFitOf(fit);
      // stage 1's false-front strips stand on the fit too (a strip the library cannot join is left off)
      const fronts = ordered.flatMap((r, i) => (r.src === 'front' ? snapped[i].grid : []));
      const withFronts = (f: LocalFit): LocalFit =>
        (unionFronts && fronts.length ? unionFronts(f, fronts) : null) ?? f;
      let fitMesh: SolidMesh | null = null;
      if (several) {
        const region = cutRegion(grid, whole.x0, whole.y0);
        const cut = region.length ? cutter!(whole, region) : null;
        if (cut) fitMesh = snapFit(withFronts(cut));
        else fitFallback = 'cut';
      } else fitMesh = snapFit(withFronts(whole));
      // pieceCheck gives only open, coverage, outside or triangles: each a fit fallback too
      if (fitMesh) fitFallback = pieceCheck(fitMesh, grid, lot) as FitPieceFallback | null;
      // closed but turned inside out (or flat) by the snap: no solid to draw
      if (fitMesh && !fitFallback && signedVolume6(fitMesh) <= 0) fitFallback = 'cut';
      if (fitMesh && !fitFallback) {
        mesh = fitMesh;
        fallback = null;
      }
    }
    const method: PieceMethod = fitted ? 'fitted' : parts.has(first.bid) ? 'parts' : 'prisms';
    const centre = mesh ? meshCentre(mesh) : null;
    if (!mesh || !centre || solidTriangles(mesh) === 0) {
      // nothing to draw: kept as a row, so the artifact holds every render piece
      dropped++;
      pieces.push({ ...collapsedPiece(first, parts.has(first.bid), snapped), method, fitFallback });
      continue;
    }
    if (first.parcelId !== null && !lot) lotMissing++;
    const [tileX, tileY] = gridTileOf(centre[0], centre[1], TILE_Z);
    pieces.push({
      parcelId: first.parcelId,
      bid: first.bid,
      ordinal: 0,
      method,
      fallback,
      fitFallback,
      hs: first.hs,
      groundM: first.groundM,
      groundMinM: first.groundMinM,
      boxes: snapped.map((s) => s.box),
      centreX: centre[0],
      centreY: centre[1],
      tileX,
      tileY,
      // a piece that passed every check is closed and inside: measure only the prisms kept
      openEdges: fallback ? solidEdgeUse(mesh).open : 0,
      outsideVertices: fallback ? outsideCount(mesh, lot) : 0,
      prismTriangles: solidTriangles(prisms),
      prismTrianglesNoGround: solidTriangles(prisms) - groundFloorTriangles(prisms),
      stage1Triangles,
      replaced: false,
      mesh,
      detailed: null
    });
  }
  pieces.sort(
    (a, b) =>
      compareParcel(a.parcelId, b.parcelId) || compareText(a.bid, b.bid) || a.ordinal - b.ordinal
  );
  return {
    pieces,
    dropped,
    lotMissing,
    ringsCleaned,
    ringsRepaired,
    crossedKept,
    repairedHoled,
    ringsSimplified,
    cornersBefore,
    cornersAfter,
    simplifyKept,
    rungs,
    fallbackSimplified,
    holeFilled,
    counts: fitCounts(pieces)
  };
}

/** `assemblePiecesCounting` without the count. */
export function assemblePieces(
  rows: RenderPieceRow[],
  lots: ReadonlyMap<string, Pt[][][]>,
  mesher: Mesher = pieceSolid,
  simplifySteps: number = SOLIDS.simplifySteps
): ArtifactPiece[] {
  return assemblePiecesCounting(rows, lots, mesher, simplifySteps).pieces;
}

/**
 * One audit row a building, ordered by bid: its boxes on every lot meshed together with
 * `pieceSolid` (its prisms when the mesher throws `MeshWeldError`), and its pieces summed. A
 * building with a `fitted` piece is `fitted`, its audit mesh its snapped fit from `fits`;
 * `fitReason` is the roofs step's reason for refusing its fit, from `fitReasons`. A modelled
 * building's audit mesh is its whole plain shape, from `models`; a replaced one's is empty.
 */
export function assembleBuildings(
  rows: RenderPieceRow[],
  pieces: ArtifactPiece[],
  fits: ReadonlyMap<string, FitRow> = new Map(),
  fitReasons: ReadonlyMap<string, RoofFitReason> = new Map(),
  models: ReadonlyMap<string, BuildingModel> = new Map()
): ArtifactBuilding[] {
  const parts = partsBuildings(rows);
  const piecesOf = groupBy(pieces, (p) => p.bid);
  const out: ArtifactBuilding[] = [];
  const bids = [...groupBy(rows, (r) => r.bid).entries()].sort(([a], [b]) => compareText(a, b));
  for (const [bid, group] of bids) {
    const own = piecesOf.get(bid) ?? [];
    const fit = fits.get(bid);
    const fitted = fit !== undefined && own.some((p) => p.method === 'fitted');
    const model = models.get(bid) ?? null;
    const modelMesh = model?.mesh ?? null;
    let mesh: SolidMesh;
    if (own.some((p) => p.replaced)) mesh = own[0].mesh;
    else if (modelMesh) mesh = modelMesh;
    else if (fitted) mesh = snapFit(localFit(fit));
    else {
      const ordered = [...group].sort((a, b) => a.k - b.k || compareParcel(a.parcelId, b.parcelId));
      const grid = ordered.flatMap((r) => snapRow(r).grid);
      try {
        mesh = pieceSolid(grid);
      } catch (error) {
        if (!(error instanceof MeshWeldError)) throw error;
        mesh = prismsSolid(grid);
      }
    }
    out.push({
      bid,
      method: modelMesh ? 'modelled' : fitted ? 'fitted' : parts.has(bid) ? 'parts' : 'prisms',
      fitReason: fitReasons.get(bid) ?? null,
      model,
      pieces: own.length,
      piecesFallback: own.filter((p) => p.fallback !== null).length,
      triangles: solidTriangles(mesh),
      pieceTriangles: own.reduce((s, p) => s + solidTriangles(p.mesh), 0),
      prismTriangles: own.reduce((s, p) => s + p.prismTriangles, 0),
      mesh
    });
  }
  return out;
}
