// What V43 counts of the building mesh tiles: every tile `build` packs, decoded again, held to the
// artifact's rows. Nothing here comes from the packer (mesh-tile-pack.ts, mesh-weld.ts) but the type
// of a row, and only the format's own numbers are read by both: which pieces and lots a tile should
// hold is worked out from the artifact's own columns, so a fault in the packer cannot excuse
// itself.
import {
  GRID_EXTENT,
  MESH_TILE_MAX_Z,
  MESH_TILE_MIN_Z,
  MESH_VERTEX_BYTES,
  gridStepsPerUnit,
  type MeshTile,
  type MeshTileLot,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { tileUnitMetres } from '../../src/lib/data/mesh-grid';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { SOLIDS } from '../solids-config';
import { SOLIDS_ID } from '../lib/solids/artifact';
import { drawableTriangles, partTriangles, pieceRoundTrip } from '../lib/mesh-weld-check';
import type { ArtifactPieceRow } from './mesh-tiles';

type Tile = Pick<MeshTile, 'z' | 'x' | 'y'>;

/** Every zoom with tiles, the far ones last. */
const ZOOMS = [15, 14, 13, 12];
export const FAR_ZOOMS = ZOOMS.filter((z) => z < MESH_TILE_MIN_Z);

/** How far a decoded lot's centre may be from its boxes': the codec keeps two places. */
const CENTRE_UNITS = 0.01;

const nameOf = (p: ArtifactPieceRow): string => `${p.bid}|${p.parcelId ?? '~'}`;
const keyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;
const addressOf = ({ z, x, y }: Tile): string => `${z}/${x}/${y}`;

/** The tile holding the row's centre at a zoom. */
function tileOf(p: ArtifactPieceRow, z: number): Tile {
  const across = 2 ** (MESH_TILE_MAX_Z - z);
  return { z, x: Math.floor(p.tileX / across), y: Math.floor(p.tileY / across) };
}

/** Whether the artifact's columns say the row has something to draw. */
const isDue = (p: ArtifactPieceRow): boolean =>
  !p.replaced && p.fallback !== 'collapsed' && p.triangles > 0;

/** Whether the part is a towers' one: it stores normals and, unlike the house fronts', no walls. */
const isTowers = (part: MeshTilePart): boolean =>
  part.normals !== undefined && part.walls === undefined;

/** Whether a tile of the zoom draws the piece as a house's body and front in place of its mesh. */
const isHouseAt = (p: ArtifactPieceRow, z: number): boolean =>
  z === MESH_TILE_MAX_Z && p.house !== undefined;

const drawsNothing = (m: SolidMesh): boolean => drawableTriangles(m).triangles.length === 0;

/** Whether a tile of the zoom, 14 or 15, has something of the row to draw. */
const isDueAt = (p: ArtifactPieceRow, z: number): boolean =>
  isDue(p) &&
  (!isHouseAt(p, z) || !drawsNothing(p.house!.body) || p.house!.front.indices.length > 0);

/** Whether the row's boxes stand in its lot's row: something of it, or its tower, is drawn. */
const isInLotRow = (p: ArtifactPieceRow): boolean => p.modelled || p.replaced || isDue(p);

/** The lots with a tower or a building one stands in for: all that a far tile may name. */
export function towerLots(pieces: ArtifactPieceRow[]): Set<string> {
  const own = pieces.filter((p) => p.modelled || p.replaced);
  return new Set(own.flatMap((p) => p.parcelId ?? []));
}

/** The mesh in units of `steps` z15 grid steps, its ground floors gone first. */
function inUnits(m: SolidMesh, steps: number): SolidMesh {
  const { triangles, flat } = drawableTriangles(m);
  // a flat one stays: rounding may open it
  const kept = [...triangles, ...flat].flatMap((t) => [...m.indices.subarray(t, t + 3)]);
  const rounded = (of: Int32Array) => Int32Array.from(of, (v) => Math.round(v / steps));
  return { ...m, x: rounded(m.x), y: rounded(m.y), indices: Uint32Array.from(kept) };
}

/** West, north, east and south in grid steps, then lowest and highest in decimetres. */
type Bounds = [number, number, number, number, number, number];
const nowhere = (): Bounds => [Infinity, Infinity, -Infinity, -Infinity, Infinity, -Infinity];

function grow(b: Bounds, x: number, y: number, z: number): void {
  b[0] = Math.min(b[0], x);
  b[1] = Math.min(b[1], y);
  b[2] = Math.max(b[2], x);
  b[3] = Math.max(b[3], y);
  b[4] = Math.min(b[4], z);
  b[5] = Math.max(b[5], z);
}

/** Of the triangles `drawn` leaves to draw, where `m`, whose corners it numbers alike, has them. */
function drawnBounds(m: SolidMesh, drawn: SolidMesh = m): Bounds {
  const bounds = nowhere();
  for (const t of drawableTriangles(drawn).triangles)
    for (let c = t; c < t + 3; c++) {
      const v = drawn.indices[c];
      grow(bounds, m.x[v], m.y[v], m.zDm[v]);
    }
  return bounds;
}

function decodedBounds(part: MeshTilePart, piece: MeshTilePiece, tile: MeshTile): Bounds {
  const view = new DataView(part.vertices.buffer, part.vertices.byteOffset, part.vertices.length);
  const steps = gridStepsPerUnit(tile.z);
  const bounds = nowhere();
  for (let v = piece.firstVertex; v < piece.firstVertex + piece.vertexCount; v++) {
    const at = v * MESH_VERTEX_BYTES;
    const x = (view.getInt16(at, true) + tile.x * tile.extent) * steps;
    const y = (view.getInt16(at + 2, true) + tile.y * tile.extent) * steps;
    grow(bounds, x, y, view.getUint16(at + 4, true));
  }
  return bounds;
}

/**
 * Null when a far tile's piece stands where the artifact's mesh does, half a unit of the tile
 * either way, and is as low and as high. Judged by the triangles that `rounded`, the mesh on the
 * tile's grid, still draws: where a tower passes a lot line by less than the grid, that lot's piece
 * loses its slivers and may be left far lower (`checkFarTiles` holds the whole tower's height).
 */
function placeProblem(
  near: SolidMesh,
  rounded: SolidMesh,
  part: MeshTilePart,
  piece: MeshTilePiece,
  tile: MeshTile
): string | null {
  const [want, got] = [drawnBounds(near, rounded), decodedBounds(part, piece, tile)];
  const slack = gridStepsPerUnit(tile.z) / 2;
  const isSame = want.every((v, k) => (k < 4 ? Math.abs(v - got[k]) <= slack : v === got[k]));
  return isSame ? null : `stands at ${got.join()} and not at ${want.join()}`;
}

/** What `checkTilePieces` found in one decoded tile. */
export interface TilePiecesCheck {
  /** Pieces held to the artifact: the tile's own and any it lacks. */
  pieces: number;
  /** Pieces whose decoded triangles are not the artifact's, or missing, or not the artifact's. */
  mismatched: number;
  /**
   * Lot rows whose parcel, height, height source, boxes or centre, or a piece's ground, are not
   * their buildings'.
   */
  rowsDiffer: number;
  normalDiffers: number;
  /** Triangles of the towers' parts whose stored normals are not the artifact's. */
  normalsDiffer: number;
  /** One line a mismatched piece or lot row, naming it. */
  problems: string[];
}

/** Whether the lot's row, seen from the tile, is that of these buildings. */
function isRowOf(lot: MeshTileLot, rows: ArtifactPieceRow[], tile: MeshTile): boolean {
  if (!rows.length) return false;
  const boxes = rows.flatMap((p) => p.boxes);
  const steps = gridStepsPerUnit(tile.z);
  const centre = (at: (b: ArtifactPieceRow['boxes'][number]) => number, corner: number) =>
    boxes.reduce((sum, b) => sum + at(b), 0) / boxes.length / steps - corner * tile.extent;
  return (
    lot.parcelId === rows[0].parcelId &&
    lot.heightM === boxes.reduce((most, b) => Math.max(most, b.heightM), 0) &&
    lot.hs === (rows.find((p) => p.hs !== null)?.hs ?? null) &&
    lot.boxes.length === boxes.length &&
    lot.boxes.every(([h, base], k) => h === boxes[k].heightM && base === boxes[k].baseM) &&
    (boxes.length === 0 ||
      (Math.abs(lot.cx - centre((b) => b.cx, tile.x)) <= CENTRE_UNITS &&
        Math.abs(lot.cy - centre((b) => b.cy, tile.y)) <= CENTRE_UNITS))
  );
}

/** The rows by their lot's key, in artifact order. */
function byLot(rows: ArtifactPieceRow[]): Map<string, ArtifactPieceRow[]> {
  const lots = new Map<string, ArtifactPieceRow[]>();
  for (const p of rows) {
    const own = lots.get(keyOf(p));
    if (own) own.push(p);
    else lots.set(keyOf(p), [p]);
  }
  return lots;
}

/**
 * Holds every lot row and every piece of a decoded tile to `pieces`, the artifact's rows. A
 * decoded lot's pieces, in table order, are its key's rows in artifact order, each held by
 * `pieceRoundTrip`: at z14 and z15 to the artifact's mesh, at z12 and z13 to that mesh rounded to
 * the zoom's grid here, and to its place and height unrounded. A row the tile lacks, a decoded
 * piece with no row and a lot whose piece count differs are each counted as mismatched. A piece
 * the far grid leaves nothing of is `checkFarTiles`' to judge. A lot with no piece in a far tile is
 * there for its old polygons, with the whole lot's row. A house with a front is held at z15 to its
 * body; the fronts' parts are `FrontChecks`' to judge (front-tile-checks.ts), all but their lot
 * rows.
 */
export function checkTilePieces(tile: MeshTile, pieces: ArtifactPieceRow[]): TilePiecesCheck {
  const { z } = tile;
  const origin: [number, number] = [tile.x * tile.extent, tile.y * tile.extent];
  const unitMetres = tileUnitMetres(z, tile.y, tile.extent);
  const out: TilePiecesCheck = {
    pieces: 0,
    mismatched: 0,
    rowsDiffer: 0,
    normalDiffers: 0,
    normalsDiffer: 0,
    problems: []
  };
  const rowDiffers = (lot: MeshTileLot, what: string): void => {
    out.rowsDiffer++;
    out.problems.push(`${addressOf(tile)} lot ${lot.key}: its ${what} is not its buildings'`);
  };
  const mismatch = (name: string, why: string): void => {
    out.mismatched++;
    out.problems.push(`${SOLIDS_ID} piece ${name}: ${why}`);
  };
  const lacks = (p: ArtifactPieceRow): void => {
    out.pieces++;
    mismatch(nameOf(p), 'not in its tile');
  };
  const far = z < MESH_TILE_MIN_Z ? towerLots(pieces) : null;
  const own = far ? pieces.filter((p) => p.parcelId !== null && far.has(p.parcelId)) : pieces;
  const inTile = own.filter((p) => addressOf(tileOf(p, z)) === addressOf(tile));

  const buildings = byLot(inTile.filter(isInLotRow));
  const whole = far ? byLot(own.filter(isInLotRow)) : null;
  for (const lot of tile.parts.flatMap((p) => p.lots)) {
    const rows = buildings.get(lot.key) ?? whole?.get(lot.key) ?? [];
    if (!isRowOf(lot, rows, tile)) rowDiffers(lot, 'row');
  }

  for (const ofTowers of [false, true]) {
    const due = new Map<string, { row: ArtifactPieceRow; source: SolidMesh }[]>();
    for (const row of inTile) {
      if (row.modelled !== ofTowers || !isDue(row)) continue;
      const near = isHouseAt(row, z) ? row.house!.body : row.mesh;
      const source = far ? inUnits(row.mesh, gridStepsPerUnit(z)) : near;
      if (drawsNothing(source)) {
        if (!far && !isHouseAt(row, z)) lacks(row);
        continue;
      }
      const lot = due.get(keyOf(row));
      if (lot) lot.push({ row, source });
      else due.set(keyOf(row), [{ row, source }]);
    }
    const seen = new Set<string>();
    for (const part of tile.parts.filter((p) => !p.walls && isTowers(p) === ofTowers)) {
      const grouped = partTriangles(part);
      for (const lot of part.lots) {
        const rows = seen.has(lot.key) ? [] : (due.get(lot.key) ?? []);
        seen.add(lot.key);
        lot.pieces.forEach((piece, at) => {
          out.pieces++;
          if (!rows[at]) {
            mismatch(`${lot.key}#${at}`, 'triangles differ: no artifact piece for it');
            return;
          }
          const { row, source } = rows[at];
          // the packer welds a near piece at its z15 tile's metres a step, at z14 too
          const wallUnitMetres = far
            ? unitMetres
            : tileUnitMetres(MESH_TILE_MAX_Z, row.tileY, GRID_EXTENT);
          const r = pieceRoundTrip(source, part, piece, origin, unitMetres, {
            wallUnitMetres,
            grouped
          });
          out.normalDiffers += r.normalDiffers;
          out.normalsDiffer += r.normalsDiffer;
          const problem = r.problem ?? (far && placeProblem(row.mesh, source, part, piece, tile));
          if (problem) mismatch(nameOf(row), problem);
        });
        for (const { row } of rows.slice(lot.pieces.length)) lacks(row);
        const isGroundOff = lot.pieces.some(({ groundM, groundMinM }, at) => {
          const row = rows[at]?.row;
          if (!row) return false;
          const levelM = isHouseAt(row, z) ? row.house!.levelM : null;
          return groundM !== (levelM ?? row.groundM) || groundMinM !== (row.groundMinM ?? levelM);
        });
        if (isGroundOff) rowDiffers(lot, 'ground');
      }
    }
    for (const [key, rows] of due) if (!seen.has(key)) for (const { row } of rows) lacks(row);
  }
  return out;
}

/**
 * A line for each piece with something to draw near whose z15 or z14 tile is not among `tiles`, the
 * decoded ones that should hold `pieces`: `checkTilePieces` sees only the tiles there are.
 */
export function piecesWithoutTile(tiles: MeshTile[], pieces: ArtifactPieceRow[]): string[] {
  const made = new Set(tiles.map(addressOf));
  return [MESH_TILE_MAX_Z, MESH_TILE_MIN_Z].flatMap((z) =>
    pieces
      .filter((p) => isDueAt(p, z))
      .filter((p) => !made.has(addressOf(tileOf(p, z))))
      .map((p) => `${SOLIDS_ID} piece ${nameOf(p)}: no z${z} tile for it`)
  );
}

type Point = [number, number];

/** A shape on no lot, as the buildings tiles are given it or draw it. */
export interface OldBox {
  heightM: number;
  baseM: number;
  /** In z15 grid steps. */
  rings: Point[][];
}

/** How far a tile may move a polygon's corner, rounding and simplifying it, in its own units. */
const CORNER_UNITS = 2;
/** Units across a buildings tile. */
const BUILDINGS_EXTENT = 4096;

/** Units along the largest square a tile draws in place of shapes too small to keep. */
const SQUARE_UNITS = 8;

/** The middle of a level square of at most `side` and half its width, or null for another shape. */
function smallSquare(rings: Point[][], side: number): { middle: Point; half: number } | null {
  const corners = new Set(rings.flat().map(String));
  const box = nowhere();
  for (const [x, y] of rings.flat()) grow(box, x, y, 0);
  const [west, north, east, south] = box;
  const isSquare =
    corners.size === 4 &&
    [west, east].every((x) => [north, south].every((y) => corners.has(`${x},${y}`))) &&
    east - west === south - north;
  if (!isSquare || east - west > side) return null;
  return { middle: [(west + east) / 2, (north + south) / 2], half: (east - west) / 2 };
}

/** How far a point is outside the rings (even-odd), 0 inside. */
function distanceOutside([x, y]: Point, rings: Point[][]): number {
  let isInside = false;
  let nearest = Infinity;
  for (const ring of rings)
    ring.forEach(([x1, y1], k) => {
      const [x0, y0] = ring[(k || ring.length) - 1];
      const [dx, dy] = [x1 - x0, y1 - y0];
      if (y0 > y !== y1 > y && x < x0 + (dx * (y - y0)) / dy) isInside = !isInside;
      const along = ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1);
      const t = Math.min(1, Math.max(0, along));
      nearest = Math.min(nearest, Math.hypot(x - x0 - t * dx, y - y0 - t * dy));
    });
  return isInside ? 0 : nearest;
}

const isAsHigh = (a: OldBox, b: OldBox): boolean =>
  Math.abs(a.heightM - b.heightM) < 0.01 && Math.abs(a.baseM - b.baseM) < 0.01;

/** Whether a shape is an old box or holds all of it, to within a step of the grid. */
const coversBox = (shape: OldBox, box: OldBox): boolean =>
  isAsHigh(shape, box) && box.rings.flat().every((p) => distanceOutside(p, shape.rings) <= 1);

/**
 * A line, naming the building, for each shape with no parcel id in the z12 and z13 buildings tiles
 * or in their input that is what is `old` there: the part on no lot of a tower or of a building one
 * stands in for. A reader leaves the old boxes out by lot, so this one would be drawn with the
 * tower.
 *
 * `given` is every shape on no lot of the input, where an old box is told by its height, base and
 * exact outline. That finds each one, also where a tile drops it.
 *
 * A polygon of a tile carries no building's id. It may be the building's when it has its height and
 * base and every corner on its outline, or as near as the tile moves one; or when it is the small
 * square tippecanoe draws in place of a tiny shape, and reaches it. Another building's strip that
 * runs on from the old box as high as it can look the same, so a polygon that may as well be
 * another shape of the input is not named. One that covers an old box, as high and from the same
 * base, explains nothing: it may be that box under other text.
 */
export function keptNoLotPieces(
  polygons: (OldBox & { address: string })[],
  old: (OldBox & { bid: string })[],
  given: OldBox[]
): string[] {
  const shapeOf = ({ heightM, baseM, rings }: OldBox): string =>
    [heightM.toFixed(2), baseM.toFixed(2), JSON.stringify(rings)].join(' ');
  const oldOf = new Map(old.map((o) => [shapeOf(o), o]));
  const others: OldBox[] = [];
  const inInput: string[] = [];
  for (const shape of given) {
    const own = oldOf.get(shapeOf(shape));
    if (own)
      inInput.push(`building ${own.bid}: its old box on no lot is in the buildings tiles' input`);
    else if (!old.some((o) => coversBox(shape, o))) others.push(shape);
  }
  const inTiles = polygons.flatMap(({ address, heightM, baseM, rings }) => {
    const across = 2 ** (MESH_TILE_MAX_Z - Number(address.split('/')[0])) * GRID_EXTENT;
    const unit = across / BUILDINGS_EXTENT;
    const square = smallSquare(rings, SQUARE_UNITS * unit);
    const isOn = (outline: Point[][]): boolean =>
      rings.flat().every((p) => distanceOutside(p, outline) <= CORNER_UNITS * unit) ||
      (square !== null && distanceOutside(square.middle, outline) <= square.half);
    const mayBe = (o: OldBox): boolean => isAsHigh(o, { heightM, baseM, rings }) && isOn(o.rings);
    const own = old.find(mayBe);
    return own && !others.some(mayBe)
      ? [`building ${own.bid}: its old box on no lot is in the buildings tile ${address}`]
      : [];
  });
  return [...inInput, ...inTiles];
}

/**
 * How often a tower is not whole in the towers' parts of a zoom, from the decoded tiles of all four
 * zooms that have such parts and every tower's rows: the lots of a tile whose pieces there are not
 * as many as the artifact's columns give the lot, a piece the zoom's grid leaves nothing of left
 * out (`checkFarTiles` counts it as collapsed). Which piece is which is `checkTilePieces`' to say.
 */
export function towersNotWhole(tiles: MeshTile[], towers: ArtifactPieceRow[]): number {
  /** The towers' pieces by tile and lot: those the tiles hold less those the rows are due. */
  const surplus = new Map<string, number>();
  const add = (tile: Tile, key: string, pieces: number): void => {
    const at = `${addressOf(tile)} ${key}`;
    surplus.set(at, (surplus.get(at) ?? 0) + pieces);
  };
  for (const tile of tiles)
    for (const part of tile.parts.filter(isTowers))
      for (const lot of part.lots) add(tile, lot.key, lot.pieces.length);
  for (const p of towers.filter(isDue))
    for (const z of ZOOMS) {
      const isLeft = z >= MESH_TILE_MIN_Z || !drawsNothing(inUnits(p.mesh, gridStepsPerUnit(z)));
      if (isLeft) add(tileOf(p, z), keyOf(p), -1);
    }
  return [...surplus.values()].filter((pieces) => pieces !== 0).length;
}

/** A tower's height near and on a far grid, in decimetres. */
export interface Tops {
  near: number;
  far: number;
}
export const NO_TOPS: Tops = { near: 0, far: 0 };

/** The heights of a tower whose pieces are looked at in turn. */
export const higherOf = (a: Tops, b: Tops): Tops => ({
  near: Math.max(a.near, b.near),
  far: Math.max(a.far, b.far)
});

/** Whether the grid cuts the tower short; one it leaves nothing of is counted by its pieces. */
export const isCutShort = ({ near, far }: Tops): boolean => far > 0 && far < near;

/** A tower's piece on the grid of zoom `z`: its heights, and whether nothing of it is left. */
export function onFarGrid(piece: SolidMesh, z: number): { tops: Tops; isLost: boolean } {
  const rounded = inUnits(piece, gridStepsPerUnit(z));
  const [near, far] = [piece, rounded].map((m) => Math.max(0, drawnBounds(m)[5]));
  return { tops: { near, far }, isLost: drawsNothing(rounded) };
}

/** What `checkFarTiles` found; V43 fails on any. */
export interface FarTilesCheck {
  /** Pieces of tower lots that a far tile lacks, or whose lot it does not name. */
  missing: number;
  /** Rows of lots with no tower. */
  extra: number;
  /** Tower pieces drawn at z15 with nothing left on the far grid, and towers it cuts short. */
  collapsed: number;
  /** Tower lots with a polygon in a buildings tile whose far tile does not name them. */
  unnamed: number;
}

/**
 * Holds the decoded far tiles, both zooms together, to the artifact's rows: a reader draws them in
 * place of their lots' ordinary buildings, so each lot must be named in the tile of each of its
 * pieces, with every piece drawn near, and wherever `drawnLots`, the lots of each buildings tile by
 * its address, has it. A neighbour the coarser grid leaves nothing of is missing; a tower's piece
 * it leaves nothing of is `collapsed` instead, as is a tower whose highest triangles it loses.
 */
export function checkFarTiles(
  tiles: MeshTile[],
  pieces: ArtifactPieceRow[],
  drawnLots: ReadonlyMap<string, ReadonlySet<string>>
): FarTilesCheck {
  const out: FarTilesCheck = { missing: 0, extra: 0, collapsed: 0, unnamed: 0 };
  const lots = towerLots(pieces);
  /** The pieces each lot of each tile has, in its ordinary and its towers' parts together. */
  const held = new Map<string, number>();
  for (const tile of tiles)
    for (const lot of tile.parts.flatMap((p) => p.lots)) {
      const at = `${addressOf(tile)} ${lot.key}`;
      held.set(at, (held.get(at) ?? 0) + lot.pieces.length);
      if (!lots.has(lot.key)) out.extra++;
    }
  for (const z of FAR_ZOOMS) {
    const due = new Map<string, { rows: number; shapes: number }>();
    /** Each tower's height near and on this grid, over all its lots. */
    const heights = new Map<string, Tops>();
    for (const p of pieces) {
      if (p.parcelId === null || !lots.has(p.parcelId) || !isInLotRow(p)) continue;
      const at = `${addressOf(tileOf(p, z))} ${p.parcelId}`;
      const own = due.get(at) ?? { rows: 0, shapes: 0 };
      own.rows++;
      if (isDue(p)) {
        const kept = p.modelled ? onFarGrid(p.mesh, z) : null;
        if (kept?.isLost) out.collapsed++;
        else own.shapes++;
        if (kept) heights.set(p.bid, higherOf(heights.get(p.bid) ?? NO_TOPS, kept.tops));
      }
      due.set(at, own);
    }
    for (const tops of heights.values()) if (isCutShort(tops)) out.collapsed++;
    for (const [at, { rows, shapes }] of due) {
      const count = held.get(at);
      out.missing += count === undefined ? rows : Math.max(0, shapes - count);
    }
  }
  for (const [address, drawn] of drawnLots)
    for (const lot of drawn) if (lots.has(lot) && !held.has(`${address} ${lot}`)) out.unnamed++;
  return out;
}

/**
 * Adds a piece's dropped triangles to the counts: its zero-area triangles to
 * `mesh_tiles.triangles_degenerate`, and the piece to
 * `mesh_tiles.pieces.emptied` when the artifact gives it a mesh that has no triangle left to draw
 * (V43 fails on any: it would vanish from the map). A collapsed or replaced piece counts in
 * neither, nor does a tower's where its model has no part.
 */
export function countDropped(counts: Record<string, number>, p: ArtifactPieceRow): void {
  if (!isDue(p)) return;
  counts['mesh_tiles.triangles_degenerate'] += drawableTriangles(p.mesh).flat.length;
  if (drawsNothing(p.mesh)) counts['mesh_tiles.pieces.emptied']++;
}

/**
 * How far what is drawn of the piece (its ground floors left out), a house's front too, reaches
 * past the 0..extent box of the z15 tile holding its centre, in grid steps; 0 inside. The box of a
 * tile at a lower zoom holds its z15 tiles', so this bounds the piece's reach there too.
 */
export function pieceOverhang(p: ArtifactPieceRow): number {
  if (!isDue(p)) return 0;
  const [west, north] = [p.tileX * GRID_EXTENT, p.tileY * GRID_EXTENT];
  const b = drawnBounds(p.mesh);
  if (p.house)
    for (const { x, y } of [p.house.body, p.house.front])
      x.forEach((at, v) => grow(b, at, y[v], 0));
  return Math.max(
    0,
    west - b[0],
    north - b[1],
    b[2] - west - GRID_EXTENT,
    b[3] - north - GRID_EXTENT
  );
}

/**
 * Adds one piece to the counts of open pieces and pieces over the triangle cap: a piece that kept
 * its mesh to `solids.pieces.open` and `solids.pieces.over_cap` (V43 fails on either), a fallback
 * piece, whose prisms are today's drawing, to `solids.pieces.fallback_open` and
 * `solids.pieces.fallback_over_cap` (quoted, never a failure). The checks themselves are what send
 * a piece to its prisms, so its own prisms are not held to them.
 */
export function countPieceFlaws(
  counts: Record<string, number>,
  p: Pick<ArtifactPieceRow, 'fallback' | 'mesh'>
): void {
  const prefix = p.fallback === null ? 'solids.pieces.' : 'solids.pieces.fallback_';
  if (solidEdgeUse(p.mesh).open > 0) counts[`${prefix}open`]++;
  if (p.mesh.indices.length / 3 > SOLIDS.pieceTriangleCap) counts[`${prefix}over_cap`]++;
}

/**
 * Adds a tower's piece to `solids.modelled.open` when its mesh is open (V43 fails on
 * any). Judged as the artifact has it: rounding to a far grid flattens triangles, and dropping
 * those unpairs edges with no surface lost.
 */
export function countModelledFlaws(counts: Record<string, number>, p: ArtifactPieceRow): void {
  if (p.modelled && isDue(p) && solidEdgeUse(p.mesh).open > 0) counts['solids.modelled.open']++;
}
