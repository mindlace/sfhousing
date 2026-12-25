// What V45 counts of the house fronts in the zoom 15 mesh tiles: every tile `build` packs, decoded
// again, held to the artifact's rows, the ground and the neighbours' buildings. Nothing here comes
// from the packer (mesh-tiles.ts) but the type of a row, and nothing from the front kit but its
// limits, so that a fault in either cannot excuse itself. The body of a house is an ordinary piece:
// mesh-tile-checks.ts holds it to the artifact.
import {
  FRONT_FOOT_DM,
  FRONT_KIND,
  readWall,
  WALL_BYTES,
  writeWall
} from '../../src/lib/data/front-faces';
import { groundAt, type GroundGrid } from '../../src/lib/data/ground-codec';
import { GRID_EXTENT, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import {
  MESH_TILE_MAX_Z,
  MESH_VERTEX_BYTES,
  type MeshTile,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import { area, difference, inflate, region, union, type Ring } from '../../src/lib/solids/rings';
import { FRONT_KIT } from '../front-kit-config';
import type { ArtifactPieceRow } from './mesh-tiles';

/** What `checkFronts` found in a tile; V45 fails on any. */
export interface FrontCheck {
  /** Pieces whose body and front together do not close. */
  open: number;
  /** Doors, garages and stairs whose foot is off the ground of the pavement before them. */
  offPavement: number;
  /** Houses whose front stands in a neighbour's building. */
  inNeighbour: number;
  /** Houses whose front adds too many triangles. */
  overLimit: number;
  /** Pieces whose decoded front, or its level, is not the artifact's, or is missing, or has no row. */
  mismatched: number;
  /** Pieces with a mesh whose lot no part of the tile holds. */
  lotsMissing: number;
}

/** How far a door's, a garage's or a stair's foot may be off the pavement at its place. */
const PAVEMENT_M = 0.3;

/**
 * How far inside a neighbour's outline a front counts as in its building, in grid steps. The builder
 * measures the front before it is put on the grid, which moves a corner by up to half a step each
 * way: along a party wall that alone is a sliver of tenths of a square metre a finger wide.
 */
const ROUNDING_STEPS = 1;

type House = NonNullable<ArtifactPieceRow['house']>;
type Front = House['front'];
type HouseRow = ArtifactPieceRow & { house: House };

const isHouse = (p: ArtifactPieceRow): p is HouseRow => p.house !== undefined;
const keyOf = (p: ArtifactPieceRow): string => p.parcelId ?? `~${p.bid}/${p.ordinal}`;
const hasMesh = (p: ArtifactPieceRow): boolean =>
  !p.replaced && p.fallback !== 'collapsed' && p.triangles > 0;

function groupBy<T>(all: readonly T[], keyOf: (one: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const one of all) {
    const own = groups.get(keyOf(one));
    if (own) own.push(one);
    else groups.set(keyOf(one), [one]);
  }
  return groups;
}

/** A corner's numbers: its place and height, then the rest of what the tile holds of it. */
type Corner = number[];

/** A triangle by its corners in turn from the least: its winding counts, where it starts does not. */
function cycleKey(corners: Corner[]): string {
  const keys = corners.map((c) => c.join());
  const least = keys.indexOf([...keys].sort()[0]);
  return [0, 1, 2].map((k) => keys[(least + k) % 3]).join('|');
}

/** Whether a tile draws it: it has an area and is no floor at the foot, which nothing sees. */
function isDrawn([a, b, c]: Corner[]): boolean {
  const [east1, south1, up1] = [0, 1, 2].map((k) => b[k] - a[k]);
  const [east2, south2, up2] = [0, 1, 2].map((k) => c[k] - a[k]);
  const facing = east1 * south2 - south1 * east2;
  if (facing < 0 && [a, b, c].every((corner) => corner[2] === FRONT_FOOT_DM)) return false;
  return facing !== 0 || south1 * up2 !== up1 * south2 || up1 * east2 !== east1 * up2;
}

/** The artifact's front as a tile must hold it: each drawn triangle, and how often. */
function expectedOf(m: Front): Map<string, number> {
  const wall = new DataView(new ArrayBuffer(WALL_BYTES));
  const cornerAt = (v: number): Corner => {
    writeWall(wall, 0, m.alongCm[v], m.faces[m.faceOf[v]]);
    const [normal, bytes] = [m.normals.subarray(3 * v, 3 * v + 3), new Uint8Array(wall.buffer)];
    return [m.x[v], m.y[v], m.zDm[v], m.gradient[v], ...normal, ...bytes];
  };
  const count = new Map<string, number>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const corners = [...m.indices.subarray(t, t + 3)].map(cornerAt);
    if (!isDrawn(corners)) continue;
    const key = cycleKey(corners);
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  return count;
}

/** Whether any triangle of a body has an area: a strip the front took can be left as a flat flap. */
const hasArea = ({ x, y, zDm, indices }: SolidMesh): boolean =>
  Array.from({ length: indices.length / 3 }, (_, t) =>
    [...indices.subarray(3 * t, 3 * t + 3)].map((v): Corner => [x[v], y[v], zDm[v]])
  ).some(isDrawn);

/** One front as the tile holds it, on the z15 grid. */
interface DecodedFront {
  part: MeshTilePart;
  piece: MeshTilePiece;
  /** Its triangles' vertices in the part, three each. */
  triangles: number[][];
  cornerAt(v: number): Corner;
}

function decodedFronts(tile: MeshTile): { key: string; fronts: DecodedFront[] }[] {
  const [west, north] = [tile.x * tile.extent, tile.y * tile.extent];
  return tile.parts.flatMap((part) => {
    const { vertices, normals, walls, indices, lots } = part;
    if (!walls || !normals) return [];
    const view = new DataView(vertices.buffer, vertices.byteOffset, vertices.length);
    const cornerAt = (v: number): Corner => {
      const at = v * MESH_VERTEX_BYTES;
      return [
        view.getInt16(at, true) + west,
        view.getInt16(at + 2, true) + north,
        view.getInt16(at + 4, true),
        vertices[at + 11],
        ...normals.subarray(4 * v, 4 * v + 3),
        ...walls.subarray(v * WALL_BYTES, (v + 1) * WALL_BYTES)
      ];
    };
    const pieceOf: DecodedFront[] = [];
    const held = lots.map(({ key, pieces }) => {
      const fronts = pieces.map((piece): DecodedFront => {
        const front: DecodedFront = { part, piece, triangles: [], cornerAt };
        for (let v = 0; v < piece.vertexCount; v++) pieceOf[piece.firstVertex + v] = front;
        return front;
      });
      return { key, fronts };
    });
    // a triangle that reaches into another piece goes to both, and is in neither's artifact
    for (let i = 0; i < indices.length; i += 3) {
      const corners = [...indices.subarray(i, i + 3)];
      for (const front of new Set(corners.map((v) => pieceOf[v]))) front.triangles.push(corners);
    }
    return held;
  });
}

/** Whether the decoded front is the row's: the same triangles in every number, on its level. */
function isRowsFront({ piece, triangles, cornerAt }: DecodedFront, row: HouseRow): boolean {
  const { front, levelM } = row.house;
  if (piece.groundM !== levelM || piece.groundMinM !== (row.groundMinM ?? levelM)) return false;
  const left = expectedOf(front);
  for (const corners of triangles) {
    const key = cycleKey(corners.map(cornerAt));
    const count = left.get(key);
    if (!count) return false;
    if (count === 1) left.delete(key);
    else left.set(key, count - 1);
  }
  return left.size === 0;
}

/** Body and front as one mesh, the body's foot told from a height of 0 as the front's is. */
function wholeOf({ body, front }: House): SolidMesh {
  // heights are only compared, so the foot's mark and those below the base may wrap round
  const heights = [...Array.from(body.zDm, (z) => (z === 0 ? FRONT_FOOT_DM : z)), ...front.zDm];
  return {
    x: Int32Array.from([...body.x, ...front.x]),
    y: Int32Array.from([...body.y, ...front.y]),
    zDm: Uint16Array.from(heights),
    normals: new Int8Array(),
    gradient: new Uint8Array(),
    indices: Uint32Array.from([...body.indices, ...front.indices.map((v) => v + body.x.length)])
  };
}

/** The ground under what faces up of some triangles, about a place on the grid. */
function planOf(triangles: Corner[][], [x0, y0]: Corner): Ring[] {
  const up = triangles
    .filter(([a, b, c]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0)
    .map((corners) => corners.map(([x, y]): [number, number] => [x - x0, y - y0]));
  return up.length ? union(...up.map((ring) => region([ring]))) : [];
}

const trianglesOf = (m: Pick<SolidMesh, 'x' | 'y' | 'indices'>): Corner[][] =>
  Array.from({ length: m.indices.length / 3 }, (_, t) =>
    [...m.indices.subarray(3 * t, 3 * t + 3)].map((v) => [m.x[v], m.y[v]])
  );

/**
 * The flights of stairs in a decoded front whose foot is off the ground of the pavement before the
 * door, which is where their level is read. On a plot that rises from the sidewalk the foot itself
 * may stand in the ground: its block runs on down, so nothing hangs.
 */
function stairsOff({ part, piece, triangles }: DecodedFront, pavementM: number): number {
  const walls = new DataView(part.walls!.buffer, part.walls!.byteOffset, part.walls!.length);
  const faces = [...new Set(triangles.flat())].map((v) => readWall(walls, v * WALL_BYTES).face);
  const feet = faces.filter((f) => f.kind === FRONT_KIND.steps).map((f) => f.zeroCm);
  return [...new Set(feet)].filter(
    (zeroCm) => Math.abs(piece.groundM! + zeroCm / 100 - pavementM) > PAVEMENT_M
  ).length;
}

/**
 * Holds the fronts of a decoded z15 tile to `pieces`, the artifact's rows, of which the tile holds
 * those with their centre in it. A house with pieces in two tiles is judged once, in the tile of its
 * first, by all of its rows among `pieces`, so one across a z14 tile's edge is judged in part when
 * `build` passes the rows of one z14 tile. A piece on no lot of which the front leaves nothing with an
 * area is not missing.
 *
 * @param neighbours the outer rings of the buildings around each house, by the house's own id, on the
 *   z15 grid
 */
export function checkFronts(
  tile: MeshTile,
  pieces: ArtifactPieceRow[],
  grid: GroundGrid,
  neighbours: ReadonlyMap<string, Ring[]>
): FrontCheck {
  const { join } = FRONT_KIT;
  const out: FrontCheck = {
    open: 0,
    offPavement: 0,
    inNeighbour: 0,
    overLimit: 0,
    mismatched: 0,
    lotsMissing: 0
  };
  const isInTile = (p: ArtifactPieceRow): boolean => p.tileX === tile.x && p.tileY === tile.y;
  const own = pieces.filter(isInTile);

  const held = new Set(tile.parts.flatMap((part) => part.lots.map((lot) => lot.key)));
  const isTaken = (p: ArtifactPieceRow): boolean =>
    p.parcelId === null && isHouse(p) && !hasArea(p.house.body) && !expectedOf(p.house.front).size;
  out.lotsMissing = own.filter((p) => hasMesh(p) && !held.has(keyOf(p)) && !isTaken(p)).length;

  const houses = own.filter(isHouse);
  const due = groupBy(
    houses.filter((p) => expectedOf(p.house.front).size > 0),
    keyOf
  );
  for (const { key, fronts } of decodedFronts(tile)) {
    const rows = due.get(key) ?? [];
    due.delete(key);
    out.mismatched += Math.max(0, rows.length - fronts.length);
    fronts.forEach((front, k) => {
      if (!rows[k] || !isRowsFront(front, rows[k])) out.mismatched++;
      const door = rows[k]?.house.door;
      if (door) out.offPavement += stairsOff(front, groundAt(grid, ...door.lngLat));
    });
  }
  for (const rows of due.values()) out.mismatched += rows.length;

  for (const p of houses) if (solidEdgeUse(wholeOf(p.house)).open > 0) out.open++;

  const stepM = tileUnitMetres(MESH_TILE_MAX_Z, tile.y, GRID_EXTENT);
  const whole = groupBy(pieces.filter(isHouse), (p) => p.bid);
  for (const [bid, rows] of whole) {
    if (!isInTile(rows[0])) continue;
    const { door, garage } = rows[0].house;
    for (const place of [door, garage])
      if (place && Math.abs(groundAt(grid, ...place.lngLat) - place.zeroM) > PAVEMENT_M)
        out.offPavement++;

    const count = (of: (p: HouseRow) => number): number => rows.reduce((sum, p) => sum + of(p), 0);
    const now = count(({ house }) => house.body.indices.length + house.front.indices.length);
    if ((now - count((p) => p.mesh.indices.length)) / 3 > join.mostTriangles) out.overLimit++;

    const about = [rows[0].centreX, rows[0].centreY];
    const plan = planOf(
      rows.flatMap((p) => trianglesOf(p.house.front)),
      about
    );
    const theirs = (neighbours.get(bid) ?? []).map((ring) =>
      region([ring.map(([x, y]): [number, number] => [x - about[0], y - about[1]])])
    );
    if (!plan.length || !theirs.length) continue;
    const ours = planOf(
      rows.flatMap((p) => trianglesOf(p.mesh)),
      about
    );
    const outside = difference(plan, ours);
    const clear = difference(outside, inflate(union(...theirs), -ROUNDING_STEPS));
    if ((area(outside) - area(clear)) * stepM ** 2 > join.inNeighbourM2) out.inNeighbour++;
  }
  return out;
}
