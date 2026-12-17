import { cleanSolids, columnsToSolids } from '../geom/clean';
import type { Pt, Ring } from '../geom/frame';
import { storiesOf } from '../geom/grid';
import { STORY_M, type Column } from '../geom/massing';
import {
  area,
  boundsNear,
  boundsOf,
  difference,
  inflate,
  intersect,
  polygons,
  region,
  ringArea,
  union,
  type Bounds
} from '../geom/rings';
import { rngFor } from '../lib/rng';
import type { Lot, RealBuilding } from '../population/types';
import { cornerSideOf, extentsOf, floorWanted, nearestLibrary, settleFloors } from './shared';
import type { Strategy, StrategyInput } from './types';

/**
 * Growth from 15 m pieces of real buildings, the trial's `grow` (massing-learned.html) in
 * vectors: squares cut from the library buildings nearest the lot, laid from the street inward
 * by the trial's score until the floor wanted is reached. The baseline for growth from parts.
 */

/** The trial's piece: 5 cells of 3 m, cut at every cell. */
export const PIECE_M = 15;
export const PIECE_STEP_M = 3;
const CELLS = PIECE_M / PIECE_STEP_M;
/** The trial's spots: every 3 cells. */
const SPOT_STEP_M = 9;
/** Library buildings the pieces come from, and draws at each spot. */
const NEAREST = 18;
const DRAWS = 900;
/** Spots are ordered by the distance to a street, in bands of this, of the trial's cell. */
const ORDER_BAND_M = 9;
/** The trial read a spot's distance at its second cell's middle, kept half a cell in the lot. */
const ORDER_IN_M = 4.5;
const ORDER_EDGE_M = 1.5;
/** Along the front, then this much of the depth. */
const ORDER_DEPTH_SHARE = 0.5;
/** The trial's score: outside the source; street, side and height disagreement. */
const OUTSIDE_COST = 1.2;
const STREET_WEIGHT = 0.5;
const SIDE_WEIGHT = 0.3;
const DISTANCE_SCALE_M = 10;
const SIDE_CAP_M = 25;
const HEIGHT_WEIGHT = 1.6;
const HEIGHT_CAP = 1.5;
const HEIGHT_SCALE_MIN = 2;
const HEIGHT_SCALE_SHARE = 0.3;
/** The trial's 99 for a lot with no side of a kind. */
const NO_EDGE_M = 99;
/** Roofs within the larger of one story and 13% of the roof above become it. */
const ROOF_MERGE_SHARE = 0.13;
/** The trial's tidy: pieces under this join the neighbour they share most edge with. */
const SMALL_PIECE_M2 = 45;
/** Shared edges are found through an inflate of this. */
const TOUCH_M = 0.05;
/** Pieces under this are clipper's crumbs, not ground. */
const CRUMB_M2 = 0.01;
/** A spot whose ground in the lot reaches within this of each side of its square is whole. */
const WHOLE_M = 1e-6;

/** A square cut from a library building, in the square's own metres. */
export interface Piece {
  buildingId: string;
  /** The square's low corner in its building's lot frame. */
  at: Pt;
  /** The building's columns clipped to the square, moved so the square starts at (0, 0). */
  columns: Column[];
  /** From the square's middle to the nearest street side of its lot. */
  toStreetM: number;
  /** From the square's middle to the nearest other side. */
  toSideM: number;
  /** The share of the square in its lot. */
  insideShare: number;
  /** Whole stories over the square's ground in its lot, open ground as none. */
  stories: number;
  /** Its building's tallest, in whole stories. */
  topStories: number;
}

interface Edges {
  street: [Pt, Pt][];
  side: [Pt, Pt][];
}

function edgesOf(lot: Lot): Edges {
  const edges: Edges = { street: [], side: [] };
  const count = lot.outer.length;
  for (let i = 0; i < count; i++) {
    const edge: [Pt, Pt] = [lot.outer[i], lot.outer[(i + 1) % count]];
    (lot.streetSides[i] ? edges.street : edges.side).push(edge);
  }
  return edges;
}

function segmentDistance(p: Pt, [a, b]: [Pt, Pt]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared > 0
      ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared))
      : 0;
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}

const nearestOf = (p: Pt, edges: [Pt, Pt][]): number =>
  edges.length ? Math.min(...edges.map((e) => segmentDistance(p, e))) : NO_EDGE_M;

const square = (x: number, y: number, size: number): Ring => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size]
];

const moved = (rings: Ring[], dx: number, dy: number): Ring[] =>
  rings.map((ring) => ring.map(([x, y]): Pt => [x + dx, y + dy]));

const inside = (b: Bounds, x: number, y: number, size: number): boolean =>
  b.minX >= x && b.minY >= y && b.maxX <= x + size && b.maxY <= y + size;

/** Origins from 0 every `step` up to two steps short of the length, as the trial's cells. */
function originsOf(length: number, step: number): number[] {
  const out: number[] = [];
  const last = Math.max(0, length - 2 * step);
  for (let k = 0; k * step <= last + 1e-9; k++) out.push(k * step);
  return out;
}

/** One side of a ring cut away by Sutherland-Hodgman: what lies where `keep` holds. */
function clipSide(ring: Ring, keep: (p: Pt) => boolean, cross: (a: Pt, b: Pt) => Pt): Ring {
  const out: Ring = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (keep(a)) out.push(a);
    if (keep(a) !== keep(b)) out.push(cross(a, b));
  }
  return out;
}

const atX =
  (x: number) =>
  (a: Pt, b: Pt): Pt => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
const atY =
  (y: number) =>
  (a: Pt, b: Pt): Pt => [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]), y];

/**
 * The signed area of rings within an axis-aligned box, by clipping each ring to the box
 * (Sutherland-Hodgman). Exact for any simple ring, convex or not: the edges the clip runs along
 * the box's sides cancel. Outers add, holes take away. For scoring only; a piece's outline is cut
 * by `intersect`.
 */
export function areaInBox(rings: Ring[], b: Bounds): number {
  let total = 0;
  for (const ring of rings) {
    let r = clipSide(ring, (p) => p[0] >= b.minX, atX(b.minX));
    if (r.length) r = clipSide(r, (p) => p[0] <= b.maxX, atX(b.maxX));
    if (r.length) r = clipSide(r, (p) => p[1] >= b.minY, atY(b.minY));
    if (r.length) r = clipSide(r, (p) => p[1] <= b.maxY, atY(b.maxY));
    if (r.length >= 3) total += ringArea(r);
  }
  return total;
}

interface Shape {
  rings: Ring[];
  bounds: Bounds;
  areaM2: number;
}

const shapeOf = (rings: Ring[]): Shape => ({ rings, bounds: boundsOf(rings), areaM2: area(rings) });

/** A shape's area in a box: none when apart, the whole when inside, else clipped. */
function areaOfIn(shape: Shape, box: Bounds): number {
  const b = shape.bounds;
  if (!boundsNear(b, box, 0)) return 0;
  if (b.minX >= box.minX && b.minY >= box.minY && b.maxX <= box.maxX && b.maxY <= box.maxY)
    return shape.areaM2;
  return areaInBox(shape.rings, box);
}

/** The cells' box in a square: cell `k` is column k % 5, row k / 5, from its low corner. */
const cellBox = (x: number, y: number, k: number): Bounds => {
  const a = k % CELLS;
  const b = Math.floor(k / CELLS);
  return {
    minX: x + a * PIECE_STEP_M,
    minY: y + b * PIECE_STEP_M,
    maxX: x + (a + 1) * PIECE_STEP_M,
    maxY: y + (b + 1) * PIECE_STEP_M
  };
};

/** A building's lot frame in `stepM` cells from its low corner: ground in the lot, floor over it. */
interface CellTable {
  across: number;
  inLotM2: Float64Array;
  floorM2: Float64Array;
}

/** What a piece reads its cells and distances from. */
interface PieceSource {
  table: CellTable;
  /** Cells across the piece. */
  per: number;
  /** The piece's first cell in the table. */
  column: number;
  row: number;
  edges: Edges;
}

const piecesByBuilding = new WeakMap<RealBuilding, Map<string, readonly Piece[]>>();
const sourceOf = new WeakMap<Piece, PieceSource>();

/**
 * Every `sizeM` square of a building's lot frame whose low corner is on a `stepM` lattice from
 * its lot's low corner up to two steps short of the far side (the trial's every cell to
 * `nx − 2`), the squares running past the lot. Each holds the building's columns clipped to it
 * (`intersect`) in the square's own metres and its numbers: from its middle to the nearest
 * street side and other side of the lot's outer ring, the share in the lot, its mean whole
 * stories over that share, and the building's tallest. The lot frame's `stepM` cells (ground in
 * the lot, whole-story floor over it, by `areaInBox`) are worked out once per building and each
 * piece reads its own; its columns are cut when first read, since only the pieces laid are. The
 * building is not changed.
 */
export function piecesOf(b: RealBuilding, sizeM: number, stepM: number): Piece[] {
  const per = Math.round(sizeM / stepM);
  if (Math.abs(per * stepM - sizeM) > 1e-9)
    throw new Error(`piecesOf: ${sizeM} m is not a whole number of ${stepM} m cells`);
  const key = `${sizeM}:${stepM}`;
  let byKey = piecesByBuilding.get(b);
  const known = byKey?.get(key);
  if (known) return known as Piece[];
  const e = extentsOf(b.lot);
  const edges = edgesOf(b.lot);
  const columns = b.massing.columns.map((c) => ({
    ...shapeOf(c.rings),
    topM: c.topM,
    stories: storiesOf(c.topM)
  }));
  const topStories = Math.max(0, ...columns.map((c) => c.stories));
  const xs = originsOf(e.width, stepM);
  const ys = originsOf(e.depth, stepM);
  const across = xs.length + per - 1;
  const down = ys.length + per - 1;
  const table: CellTable = {
    across,
    inLotM2: new Float64Array(across * down),
    floorM2: new Float64Array(across * down)
  };
  const box = (i: number, j: number): Bounds => ({
    minX: e.minX + i * stepM,
    minY: e.minY + j * stepM,
    maxX: e.minX + (i + 1) * stepM,
    maxY: e.minY + (j + 1) * stepM
  });
  const lot = shapeOf(b.lot.rings);
  for (let j = 0; j < down; j++)
    for (let i = 0; i < across; i++) table.inLotM2[j * across + i] = areaOfIn(lot, box(i, j));
  for (const c of columns) {
    if (c.stories <= 0) continue;
    const i0 = Math.max(0, Math.floor((c.bounds.minX - e.minX) / stepM));
    const i1 = Math.min(across - 1, Math.floor((c.bounds.maxX - e.minX) / stepM));
    const j0 = Math.max(0, Math.floor((c.bounds.minY - e.minY) / stepM));
    const j1 = Math.min(down - 1, Math.floor((c.bounds.maxY - e.minY) / stepM));
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++)
        table.floorM2[j * across + i] += areaOfIn(c, box(i, j)) * c.stories;
  }
  const sizeArea = sizeM * sizeM;
  const out: Piece[] = [];
  ys.forEach((dy, row) =>
    xs.forEach((dx, column) => {
      const x = e.minX + dx;
      const y = e.minY + dy;
      let ground = 0;
      let floor = 0;
      for (let j = row; j < row + per; j++)
        for (let i = column; i < column + per; i++) {
          ground += table.inLotM2[j * across + i];
          floor += table.floorM2[j * across + i];
        }
      const square: Bounds = { minX: x, minY: y, maxX: x + sizeM, maxY: y + sizeM };
      const touching = columns.filter((c) => boundsNear(c.bounds, square, 0));
      let cut: Column[] | null = null;
      const middle: Pt = [x + sizeM / 2, y + sizeM / 2];
      const piece: Piece = Object.freeze({
        buildingId: b.id,
        at: [x, y] as Pt,
        get columns(): Column[] {
          cut ??= cutColumns(touching, x, y, sizeM);
          return cut;
        },
        toStreetM: nearestOf(middle, edges.street),
        toSideM: nearestOf(middle, edges.side),
        insideShare: ground / sizeArea,
        stories: ground > 0 ? floor / ground : 0,
        topStories
      });
      sourceOf.set(piece, { table, per, column, row, edges });
      out.push(piece);
    })
  );
  Object.freeze(out);
  if (!byKey) piecesByBuilding.set(b, (byKey = new Map()));
  byKey.set(key, out);
  return out;
}

function sourceFor(piece: Piece, cells = 0): PieceSource {
  const source = sourceOf.get(piece);
  if (!source) throw new Error('a piece not cut by piecesOf');
  if (cells && source.per !== cells)
    throw new Error(`a piece of ${source.per} cells across, not ${cells}`);
  return source;
}

/** A 15 m piece's 25 cells, row by row from its low corner: ground in its lot, floor over it. */
export function cellsOf(piece: Piece): { inLotM2: number[]; floorM2: number[] } {
  const { table, column, row } = sourceFor(piece, CELLS);
  const inLotM2: number[] = [];
  const floorM2: number[] = [];
  for (let k = 0; k < CELLS * CELLS; k++) {
    const at = (row + Math.floor(k / CELLS)) * table.across + column + (k % CELLS);
    inLotM2.push(table.inLotM2[at]);
    floorM2.push(table.floorM2[at]);
  }
  return { inLotM2, floorM2 };
}

/** From the middle of a part of a piece's square (in the square's metres) to its lot's sides. */
export function distancesIn(piece: Piece, part: Bounds): { toStreetM: number; toSideM: number } {
  const { edges } = sourceFor(piece);
  const middle: Pt = [
    piece.at[0] + (part.minX + part.maxX) / 2,
    piece.at[1] + (part.minY + part.maxY) / 2
  ];
  return { toStreetM: nearestOf(middle, edges.street), toSideM: nearestOf(middle, edges.side) };
}

/** Columns clipped to the square at (x, y), moved so the square starts at (0, 0). */
function cutColumns(
  columns: { rings: Ring[]; topM: number; bounds: Bounds }[],
  x: number,
  y: number,
  sizeM: number
): Column[] {
  const box = square(x, y, sizeM);
  const cut: Column[] = [];
  for (const c of columns) {
    const shapes = inside(c.bounds, x, y, sizeM)
      ? polygons(c.rings)
      : polygons(intersect(c.rings, [box]));
    for (const rings of shapes)
      if (area(rings) >= CRUMB_M2) cut.push({ rings: moved(rings, -x, -y), topM: c.topM });
  }
  return cut;
}

/**
 * Close roofs become one, the trial's way: from the tallest down, a roof more than the larger of
 * one story and 13% of the current roof under it starts a new roof; any other takes the current
 * one. Each count of stories to the roof it takes.
 */
export function mergeRoofs(stories: number[]): Map<number, number> {
  const levels = [...new Set(stories.filter((s) => s > 0))].sort((a, b) => b - a);
  const out = new Map<number, number>();
  let current: number | null = null;
  for (const level of levels) {
    if (current === null || current - level > Math.max(1, current * ROOF_MERGE_SHARE))
      current = level;
    out.set(level, current);
  }
  return out;
}

interface Spot {
  x: number;
  y: number;
  band: number;
  along: number;
}

/**
 * The spots: every 9 m of the lot's frame from its low corner, ordered by the band of 9 m of
 * distance to a street (read 4.5 m into the square, kept 1.5 m inside the lot's box, as the
 * trial read its cell), then along the front from the corner side (from the left on a mid-block
 * lot) plus half the depth, then by depth and across.
 */
function spotsOf(lot: Lot, edges: Edges): Spot[] {
  const e = extentsOf(lot);
  const maxX = e.minX + e.width;
  const maxY = e.minY + e.depth;
  const fromRight = cornerSideOf(lot) === 'right';
  const spots: Spot[] = [];
  for (let y = e.minY; y < maxY; y += SPOT_STEP_M)
    for (let x = e.minX; x < maxX; x += SPOT_STEP_M) {
      const read: Pt = [
        Math.min(x + ORDER_IN_M, maxX - ORDER_EDGE_M),
        Math.min(y + ORDER_IN_M, maxY - ORDER_EDGE_M)
      ];
      spots.push({
        x,
        y,
        band: Math.floor(nearestOf(read, edges.street) / ORDER_BAND_M),
        along: (fromRight ? maxX - x : x - e.minX) + ORDER_DEPTH_SHARE * (y - e.minY)
      });
    }
  return spots.sort((a, b) => a.band - b.band || a.along - b.along || a.y - b.y || a.x - b.x);
}

interface Laid {
  rings: Ring[];
  stories: number;
  bounds: Bounds;
}

/** A spot's square, cell by cell (row by row from its low corner), and its distances. */
export interface SpotReading {
  /** Ground in the lot. */
  inLotM2: number[];
  /** Ground already laid, open or built. */
  laidM2: number[];
  /** Whole-story floor already laid. */
  laidFloorM2: number[];
  /** The box of the square's ground in the lot, in the square's metres. */
  part: Bounds;
  /** The part is the whole square. */
  whole: boolean;
  /** From the part's middle to the lot's nearest street side and other side. */
  toStreetM: number;
  toSideM: number;
}

/**
 * The trial's score of a piece at a spot, cell by cell over the spot's cells in the lot, each
 * weighted by its ground there: 1.2 for the share of that ground the piece's cell has outside
 * its own lot (its ground in its lot taken to cover the spot's as far as it reaches); over
 * the rest, half the street-distance disagreement and 0.3 of the side-distance one (each in
 * 10 m, at most 1, the side read to 25 m; the piece's distances read at the middle of the same
 * part of its square); and where the cell is laid, 1.6 times the disagreement of the piece's
 * stories with those laid (in the larger of 2 and 0.3 of its building's tallest, at most 1.5).
 * Over the spot's ground in the lot; lower is better.
 */
export function scorePiece(piece: Piece, spot: SpotReading): number {
  const { table, column, row } = sourceFor(piece, CELLS);
  const distances = spot.whole ? piece : distancesIn(piece, spot.part);
  const street = Math.min(1, Math.abs(distances.toStreetM - spot.toStreetM) / DISTANCE_SCALE_M);
  const side = Math.min(
    1,
    Math.abs(Math.min(distances.toSideM, SIDE_CAP_M) - Math.min(spot.toSideM, SIDE_CAP_M)) /
      DISTANCE_SCALE_M
  );
  const placed = STREET_WEIGHT * street + SIDE_WEIGHT * side;
  const scale = Math.max(HEIGHT_SCALE_MIN, piece.topStories * HEIGHT_SCALE_SHARE);
  let cost = 0;
  let ground = 0;
  for (let k = 0; k < CELLS * CELLS; k++) {
    const inLot = spot.inLotM2[k];
    if (!inLot) continue;
    ground += inLot;
    const at = (row + Math.floor(k / CELLS)) * table.across + column + (k % CELLS);
    const pieceGround = table.inLotM2[at];
    // the piece's ground taken to cover the spot's in the cell as far as it reaches: cells cut
    // by a lot's side are cut from the same side on lots in the same frame
    const inside = Math.min(1, pieceGround / inLot);
    cost += inLot * ((1 - inside) * OUTSIDE_COST + inside * placed);
    const laid = spot.laidM2[k];
    if (laid > 0 && pieceGround > 0) {
      const disagree =
        Math.abs(spot.laidFloorM2[k] / laid - table.floorM2[at] / pieceGround) / scale;
      cost += laid * inside * HEIGHT_WEIGHT * Math.min(HEIGHT_CAP, disagree);
    }
  }
  return ground > 0 ? cost / ground : Infinity;
}

/**
 * A spot read cell by cell: the square's ground in the lot, what of it is laid and the floor
 * laid; the box of its ground in the lot and the distances from that box's middle. Null when
 * the square holds no ground in the lot or none left to lay.
 */
function readSpot(
  spot: Spot,
  lotRegion: Ring[],
  laid: Ring[],
  built: Laid[],
  edges: Edges
): { reading: SpotReading; inLot: Ring[]; fresh: Ring[] } | null {
  const inLot = intersect(lotRegion, [square(spot.x, spot.y, PIECE_M)]);
  if (area(inLot) < CRUMB_M2) return null;
  const fresh = laid.length ? difference(inLot, laid) : inLot;
  if (area(fresh) < CRUMB_M2) return null;
  const inLotShape = shapeOf(inLot);
  const laidShape = laid.length ? shapeOf(intersect(inLot, laid)) : null;
  const near = built.filter((b) => boundsNear(b.bounds, inLotShape.bounds, 0));
  const reading: SpotReading = {
    inLotM2: [],
    laidM2: [],
    laidFloorM2: [],
    part: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    whole: false,
    toStreetM: 0,
    toSideM: 0
  };
  for (let k = 0; k < CELLS * CELLS; k++) {
    const box = cellBox(spot.x, spot.y, k);
    reading.inLotM2.push(areaOfIn(inLotShape, box));
    reading.laidM2.push(laidShape ? areaOfIn(laidShape, box) : 0);
    let floor = 0;
    for (const b of near)
      if (boundsNear(b.bounds, box, 0)) floor += areaInBox(b.rings, box) * b.stories;
    reading.laidFloorM2.push(floor);
  }
  const b = inLotShape.bounds;
  reading.part = {
    minX: Math.max(0, b.minX - spot.x),
    minY: Math.max(0, b.minY - spot.y),
    maxX: Math.min(PIECE_M, b.maxX - spot.x),
    maxY: Math.min(PIECE_M, b.maxY - spot.y)
  };
  reading.whole =
    reading.part.minX < WHOLE_M &&
    reading.part.minY < WHOLE_M &&
    reading.part.maxX > PIECE_M - WHOLE_M &&
    reading.part.maxY > PIECE_M - WHOLE_M;
  const middle: Pt = [
    spot.x + (reading.part.minX + reading.part.maxX) / 2,
    spot.y + (reading.part.minY + reading.part.maxY) / 2
  ];
  reading.toStreetM = nearestOf(middle, edges.street);
  reading.toSideM = nearestOf(middle, edges.side);
  return { reading, inLot, fresh };
}

/**
 * Pieces laid spot by spot until the floor wanted is reached: at each spot the best of 900
 * seeded draws (`scorePiece`), its built columns over the ground of the square not yet laid.
 * Its open ground is laid too, as the trial laid it: the whole square's ground in the lot is
 * laid, so no later piece fills a court or yard an earlier one left open. Returns the built
 * ground, its stories and the buildings laid; null when the library gives no piece.
 */
export function layPieces(
  input: StrategyInput,
  floor: number
): { built: Laid[]; sources: string[] } | null {
  const { lot, homes, seed, library } = input;
  const all = nearestLibrary(library, lot, homes, NEAREST).flatMap((b) =>
    piecesOf(b, PIECE_M, PIECE_STEP_M)
  );
  if (!all.length) return null;
  const rng = rngFor('pieces-draw', lot.id, homes, seed);
  const lotRegion = region(lot.rings);
  const edges = edgesOf(lot);
  const built: Laid[] = [];
  const sources: string[] = [];
  let laid: Ring[] = [];
  let held = 0;
  for (const spot of spotsOf(lot, edges)) {
    if (held >= floor) break;
    const read = readSpot(spot, lotRegion, laid, built, edges);
    if (!read) continue;
    let best: Piece | null = null;
    let bestScore = Infinity;
    for (let draw = 0; draw < DRAWS; draw++) {
      const piece = all[Math.floor(rng() * all.length)];
      const score = scorePiece(piece, read.reading);
      if (score < bestScore) {
        best = piece;
        bestScore = score;
      }
    }
    if (!best) continue;
    for (const c of best.columns) {
      const stories = storiesOf(c.topM);
      if (stories <= 0) continue;
      for (const rings of polygons(intersect(moved(c.rings, spot.x, spot.y), read.fresh))) {
        const a = area(rings);
        if (a < CRUMB_M2) continue;
        built.push({ rings, stories, bounds: boundsOf(rings) });
        held += a * stories;
      }
    }
    if (!sources.includes(best.buildingId)) sources.push(best.buildingId);
    laid = union(laid, read.inLot);
  }
  return { built, sources };
}

interface Patch {
  rings: Ring[];
  /** None for open ground. */
  stories: number;
  areaM2: number;
  bounds: Bounds;
}

const patchOf = (rings: Ring[], stories: number): Patch => ({
  rings,
  stories,
  areaM2: area(rings),
  bounds: boundsOf(rings)
});

/** The length of edge two patches share: the overlap of one's 0.05 m inflate over its width. */
function sharedEdgeM(grown: Ring[], grownBounds: Bounds, other: Patch): number {
  if (!boundsNear(grownBounds, other.bounds, 0)) return 0;
  return area(intersect(grown, other.rings)) / TOUCH_M;
}

/**
 * The trial's tidy, by pieces: the lot cut into patches of one height (each roof's connected
 * ground, and the open ground's), then, smallest first, each patch under 45 m² joins the patch it
 * shares the most edge with, taking its height: a small roof goes to its neighbour, a small open
 * patch is built over, a small built one left open. A patch touching none stays.
 */
export function joinSmall(built: Laid[], lot: Lot): Patch[] {
  const lotRegion = region(lot.rings);
  const byStories = new Map<number, Ring[][]>();
  for (const b of built) byStories.set(b.stories, [...(byStories.get(b.stories) ?? []), b.rings]);
  const patches: Patch[] = [];
  for (const [stories, shapes] of byStories)
    for (const rings of polygons(intersect(union(...shapes), lotRegion)))
      if (area(rings) >= CRUMB_M2) patches.push(patchOf(rings, stories));
  const ground = union(...patches.map((p) => p.rings));
  for (const rings of polygons(difference(lotRegion, ground)))
    if (area(rings) >= CRUMB_M2) patches.push(patchOf(rings, 0));
  const stuck = new Set<Patch>();
  for (;;) {
    let small: Patch | null = null;
    for (const p of patches)
      if (p.areaM2 < SMALL_PIECE_M2 && !stuck.has(p) && (!small || p.areaM2 < small.areaM2))
        small = p;
    if (!small) break;
    const grown = inflate(small.rings, TOUCH_M);
    const grownBounds = boundsOf(grown);
    let into: Patch | null = null;
    let longest = 0;
    for (const p of patches) {
      if (p === small) continue;
      const shared = sharedEdgeM(grown, grownBounds, p);
      if (shared > longest) {
        into = p;
        longest = shared;
      }
    }
    if (!into) {
      stuck.add(small);
      continue;
    }
    patches.splice(patches.indexOf(small), 1);
    patches.splice(patches.indexOf(into), 1, patchOf(union(into.rings, small.rings), into.stories));
  }
  return patches;
}

/**
 * Growth from 15 m pieces: squares of the 18 library buildings nearest the lot and homes, laid
 * from the street inward (`layPieces`) until the floor the homes take (`floorWanted`) is reached;
 * close roofs merged (`mergeRoofs`), small patches joined (`joinSmall`), whole floors added or
 * removed to the floor wanted with no peak (`settleFloors`), then `cleanSolids`. Its sources are
 * the buildings whose pieces were laid. Null when nothing is built.
 */
export const pieces: Strategy = {
  id: 'pieces',
  name: 'Growth from 15 m pieces',
  run(input) {
    const floor = floorWanted(input);
    const grown = layPieces(input, floor);
    if (!grown || !grown.built.length) return null;
    const roofs = mergeRoofs(grown.built.map((b) => b.stories));
    const merged = grown.built.map((b) => ({ ...b, stories: roofs.get(b.stories)! }));
    const columns: Column[] = joinSmall(merged, input.lot)
      .filter((p) => p.stories > 0)
      .map((p) => ({ rings: p.rings, topM: p.stories * STORY_M }));
    if (!columns.length) return null;
    const settled = settleFloors(columns, floor);
    const solids = cleanSolids(columnsToSolids({ columns: settled }), input.lot.rings);
    if (!solids.length) return null;
    return { solids, sources: grown.sources };
  }
};
