// What V47 counts of the house fronts in the zoom 15 mesh tiles: every tile `build` packs, decoded
// again, held to the artifact's rows, the ground and the neighbours' buildings. Nothing here comes
// from the packer (mesh-tiles.ts) but the type of a row, and nothing from the front kit but its
// limits, so that a fault in either cannot excuse itself. The body of a house is an ordinary piece:
// mesh-tile-checks.ts holds it to the artifact.
import {
  FRONT_FOOT_DM,
  FRONT_KIND,
  readWall,
  WALL_BYTES,
  WALL_FACE_FIELDS,
  writeWall
} from '../../src/lib/data/front-faces';
import { groundAt, type GroundGrid } from '../../src/lib/data/ground-codec';
import { GRID_EXTENT, lngLatToGrid, tileUnitMetres } from '../../src/lib/data/mesh-grid';
import {
  MESH_TILE_MAX_Z,
  MESH_VERTEX_BYTES,
  type MeshTile,
  type MeshTilePart,
  type MeshTilePiece
} from '../../src/lib/data/mesh-tile';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import {
  area,
  difference,
  inflate,
  region,
  union,
  type Pt,
  type Ring
} from '../../src/lib/solids/rings';
import { FRONT_KIT } from '../front-kit-config';
import type { ArtifactPieceRow } from './mesh-tiles';

/** What `FrontChecks` finds; V47 fails on any. */
export interface FrontFaults {
  /** Pieces whose body and front together do not close. */
  open: number;
  /**
   * Doors, garages and stairs off the ground of the pavement before them, as drawn or as recorded,
   * and those drawn with no place recorded for them.
   */
  offPavement: number;
  /** Houses whose front stands in a neighbour's building. */
  inNeighbour: number;
  /** Houses with a tall part of their front away from their body: a wall with no house behind it. */
  bare: number;
  /** Houses whose front adds too many triangles. */
  overLimit: number;
  /**
   * Pieces whose decoded front, or its level, is not the artifact's, or is missing, or has no row.
   */
  mismatched: number;
  /** Pieces with a mesh whose lot no part of their tile holds. */
  lotsMissing: number;
}

/** What `FrontChecks` saw and what it saw left out. */
export interface FrontTally {
  /** Houses with a front among the rows; V47 fails when the artifact has more, or fewer. */
  houses: number;
  /** The fronts in the tiles, a piece each, and their triangles. */
  pieces: number;
  triangles: number;
  /** Triangles with no area, which no tile draws: the artifact's fronts' and bodies'. */
  frontsFlat: number;
  bodiesFlat: number;
  /** Bodies of which a tile draws nothing: the front takes the whole piece, or leaves a flap. */
  bodiesEmptied: number;
}

/** How far a door's, a garage's or a stair's foot may be off the pavement at its place. */
const PAVEMENT_M = 0.3;
/** Two garages of a front are further apart than this, with the door between them. */
const APART_M = 1;
const GRID_SIZE = 2 ** MESH_TILE_MAX_Z * GRID_EXTENT;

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

/**
 * A triangle by its corners in turn from the least: its winding counts, where it starts does not.
 */
function cycleKey(corners: Corner[]): string {
  const keys = corners.map((c) => c.join());
  const least = keys.indexOf([...keys].sort()[0]);
  return [0, 1, 2].map((k) => keys[(least + k) % 3]).join('|');
}

/** Which way a triangle faces: east, south and up; all 0 for one with no area. */
function facingOf([a, b, c]: Corner[]): number[] {
  const [east1, south1, up1] = [0, 1, 2].map((k) => b[k] - a[k]);
  const [east2, south2, up2] = [0, 1, 2].map((k) => c[k] - a[k]);
  return [south1 * up2 - up1 * south2, up1 * east2 - east1 * up2, east1 * south2 - south1 * east2];
}
const isFlat = (corners: Corner[]): boolean => facingOf(corners).every((way) => way === 0);

/** Whether a tile draws it: it has an area and is no floor at the foot, which nothing sees. */
const isDrawn = (corners: Corner[], footDm = FRONT_FOOT_DM): boolean =>
  !isFlat(corners) && !(facingOf(corners)[2] < 0 && corners.every(([, , up]) => up === footDm));

const placesOf = ({ x, y, zDm, indices }: Omit<Front, 'faces'> | SolidMesh): Corner[][] =>
  Array.from({ length: indices.length / 3 }, (_, t) =>
    [...indices.subarray(3 * t, 3 * t + 3)].map((v): Corner => [x[v], y[v], zDm[v]])
  );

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

/** A door, a garage door or the treads of a flight of stairs, as a tile draws it. */
interface DrawnFace {
  kind: number;
  /** What it stands on and its top, absolute metres. */
  levelM: number;
  topM: number;
  /** Its middle on the z15 grid, and the unit way along it, left to right seen from the street. */
  middle: Pt;
  along: Pt;
}

const OPENINGS: ReadonlySet<number> = new Set([
  FRONT_KIND.door,
  FRONT_KIND.garage,
  FRONT_KIND.steps
]);
const KIND_AT = WALL_FACE_FIELDS.find((f) => f.name === 'kind')!.at;

/** The doors, garages and stairs of a decoded front, from every vertex of them; so each repeats. */
function facesOf({ part, piece, triangles, cornerAt }: DecodedFront, stepM: number): DrawnFace[] {
  const { walls } = part;
  const view = new DataView(walls!.buffer, walls!.byteOffset, walls!.length);
  return [...new Set(triangles.flat())]
    .filter((v) => OPENINGS.has(walls![v * WALL_BYTES + KIND_AT]))
    .map((v): DrawnFace => {
      const { alongCm, face } = readWall(view, v * WALL_BYTES);
      const [x, y, , , east, south] = cornerAt(v);
      const wide = Math.hypot(east, south) || 1;
      const along: Pt = [south / wide, -east / wide];
      const toMiddle = (face.lengthCm / 2 - alongCm) / 100 / stepM;
      const levelM = piece.groundM! + face.zeroCm / 100;
      return {
        kind: face.kind,
        levelM,
        topM: levelM + face.topCm / 100,
        middle: [x + along[0] * toMiddle, y + along[1] * toMiddle],
        along
      };
    });
}

const isOff = (oneM: number, otherM: number): boolean => Math.abs(oneM - otherM) > PAVEMENT_M;

/**
 * The pavement before a garage's own middle: on the line the recorded place is on, along the front.
 */
function placeBefore({ middle, along }: DrawnFace, [lng, lat]: Pt): Pt {
  const [x, y] = lngLatToGrid(lng, lat);
  const past = (middle[0] - x) * along[0] + (middle[1] - y) * along[1];
  const degrees = (360 * past) / GRID_SIZE;
  return [lng + along[0] * degrees, lat - along[1] * degrees * Math.cos((lat * Math.PI) / 180)];
}

/**
 * How many of a house's doors, garages and flights of stairs are off the pavement. The recorded
 * places are held to the ground; then the drawn faces, as the tiles have them: a flight's foot and
 * a door with no flight to the ground at the door's place, a door over a flight to its head, and
 * every garage to the ground before its own middle. One drawn with no place recorded counts too. On
 * a plot that rises from the sidewalk a flight's foot may stand in the ground: its block runs on
 * down, so nothing hangs.
 */
function countOff({ door, garage }: House, drawn: DrawnFace[], grid: GroundGrid, stepM: number) {
  const pavementM = (at: Pt): number => groundAt(grid, ...at);
  const recorded = [door, garage].filter((p) => p && isOff(pavementM(p.lngLat), p.zeroM)).length;

  const levelsOf = (kind: number): DrawnFace[] => [
    ...new Map(
      drawn.filter((f) => f.kind === kind).map((f) => [`${f.levelM}/${f.topM}`, f])
    ).values()
  ];
  const flights = levelsOf(FRONT_KIND.steps);
  const doorM = door && pavementM(door.lngLat);
  const isDoorOff = ({ levelM }: DrawnFace): boolean =>
    doorM === null ||
    (flights.length ? flights.map((f) => f.topM) : [doorM]).every((m) => isOff(levelM, m));
  const steps = flights.filter((f) => doorM === null || isOff(f.levelM, doorM));

  const garages: DrawnFace[] = [];
  for (const f of drawn.filter(({ kind }) => kind === FRONT_KIND.garage)) {
    const isSame = (g: DrawnFace): boolean =>
      g.levelM === f.levelM &&
      Math.hypot(g.middle[0] - f.middle[0], g.middle[1] - f.middle[1]) * stepM < APART_M;
    if (!garages.some(isSame)) garages.push(f);
  }
  const isGarageOff = (f: DrawnFace): boolean =>
    !garage || isOff(f.levelM, pavementM(placeBefore(f, garage.lngLat)));

  const doors = levelsOf(FRONT_KIND.door).filter(isDoorOff);
  return recorded + steps.length + doors.length + garages.filter(isGarageOff).length;
}

/** What a z15 tile and the artifact have of a house so far. */
interface HouseSeen {
  rows: HouseRow[];
  drawn: DrawnFace[];
}

/**
 * Holds the fronts in the decoded z15 tiles to the artifact's rows, the ground and the neighbours'
 * buildings. What a piece shows is counted as its tile comes; what belongs to a whole house once,
 * by `judge`, on all of its rows and faces whatever tiles they are in.
 *
 * @param o.around the outer rings of the buildings around each house, by the house's own id, on the
 *   z15 grid
 */
export class FrontChecks {
  readonly faults: FrontFaults = {
    open: 0,
    offPavement: 0,
    inNeighbour: 0,
    overLimit: 0,
    bare: 0,
    mismatched: 0,
    lotsMissing: 0
  };
  readonly tally: FrontTally = {
    houses: 0,
    pieces: 0,
    triangles: 0,
    frontsFlat: 0,
    bodiesFlat: 0,
    bodiesEmptied: 0
  };
  private readonly houses = new Map<string, HouseSeen>();

  constructor(
    private readonly o: {
      ground: GroundGrid;
      around(house: readonly ArtifactPieceRow[]): ReadonlyMap<string, Ring[]>;
    }
  ) {}

  /** Each row of the artifact once, with every z15 tile that has any of them. */
  add(tiles: readonly MeshTile[], rows: readonly ArtifactPieceRow[]): void {
    const own = groupBy(rows, (p) => `${p.tileX}/${p.tileY}`);
    const drawn = new Map(tiles.map((tile) => [`${tile.x}/${tile.y}`, tile]));
    for (const at of new Set([...own.keys(), ...drawn.keys()]))
      this.addTile(drawn.get(at) ?? null, own.get(at) ?? []);
  }

  /** Counts the houses seen so far, or those of them `isWhole` picks, and forgets them. */
  judge(isWhole: (bid: string) => boolean = () => true): void {
    for (const [bid, seen] of this.houses) {
      if (!isWhole(bid)) continue;
      this.judgeHouse(bid, seen);
      this.houses.delete(bid);
    }
  }

  private addTile(tile: MeshTile | null, own: ArtifactPieceRow[]): void {
    const { faults, tally } = this;
    const houses = own.filter(isHouse);
    for (const p of houses) {
      const seen = this.houses.get(p.bid) ?? { rows: [], drawn: [] };
      seen.rows.push(p);
      this.houses.set(p.bid, seen);

      const { body, front } = p.house;
      if (solidEdgeUse(wholeOf(p.house)).open > 0) faults.open++;
      const bodyPlaces = placesOf(body);
      tally.frontsFlat += placesOf(front).filter(isFlat).length;
      tally.bodiesFlat += bodyPlaces.filter(isFlat).length;
      if (!bodyPlaces.some((corners) => isDrawn(corners, 0))) tally.bodiesEmptied++;
    }

    const held = new Set(tile?.parts.flatMap((part) => part.lots.map((lot) => lot.key)));
    // a strip on no lot of which the front leaves nothing, or a flap with no area
    const isTaken = (p: ArtifactPieceRow): boolean =>
      p.parcelId === null &&
      isHouse(p) &&
      placesOf(p.house.body).every(isFlat) &&
      !expectedOf(p.house.front).size;
    faults.lotsMissing += own.filter(
      (p) => hasMesh(p) && !held.has(keyOf(p)) && !isTaken(p)
    ).length;

    const due = groupBy(
      houses.filter((p) => expectedOf(p.house.front).size > 0),
      keyOf
    );
    for (const { key, fronts } of tile ? decodedFronts(tile) : []) {
      const rows = due.get(key) ?? [];
      due.delete(key);
      faults.mismatched += Math.max(0, rows.length - fronts.length);
      fronts.forEach((front, k) => {
        tally.pieces++;
        const row = rows.at(k);
        if (!row || !isRowsFront(front, row)) faults.mismatched++;
        if (row) this.houses.get(row.bid)!.drawn.push(...facesOf(front, stepMetres(row)));
      });
    }
    for (const rows of due.values()) faults.mismatched += rows.length;
    for (const { walls, indices } of tile?.parts ?? [])
      if (walls) tally.triangles += indices.length / 3;
  }

  private judgeHouse(bid: string, { rows, drawn }: HouseSeen): void {
    const { faults, tally } = this;
    const { join } = FRONT_KIT;
    const stepM = stepMetres(rows[0]);
    tally.houses++;
    // the places are the same on every piece
    faults.offPavement += countOff(rows[0].house, drawn, this.o.ground, stepM);

    const count = (of: (p: HouseRow) => number): number => rows.reduce((sum, p) => sum + of(p), 0);
    const now = count(({ house }) => house.body.indices.length + house.front.indices.length);
    if ((now - count((p) => p.mesh.indices.length)) / 3 > join.mostTriangles) faults.overLimit++;

    if (isBare(rows, stepM)) faults.bare++;

    const about = [rows[0].centreX, rows[0].centreY];
    const plan = planOf(
      rows.flatMap((p) => placesOf(p.house.front)),
      about
    );
    const theirs = (this.o.around(rows).get(bid) ?? []).map((ring) =>
      region([ring.map(([x, y]): Pt => [x - about[0], y - about[1]])])
    );
    if (!plan.length || !theirs.length) return;
    const ours = planOf(
      rows.flatMap((p) => placesOf(p.mesh)),
      about
    );
    const outside = difference(plan, ours);
    const clear = difference(outside, inflate(union(...theirs), -FRONT_KIT.join.roundingSteps));
    if ((area(outside) - area(clear)) * stepM ** 2 > join.inNeighbourM2) faults.inNeighbour++;
  }
}

/** The distance from a place to the segment between two others. */
function toSegment([x, y]: Corner, [ax, ay]: Corner, [bx, by]: Corner): number {
  const [east, south] = [bx - ax, by - ay];
  const along = ((x - ax) * east + (y - ay) * south) / (east ** 2 + south ** 2 || 1);
  const at = Math.min(1, Math.max(0, along));
  return Math.hypot(x - ax - at * east, y - ay - at * south);
}
/** The same to a triangle on the ground; 0 over it. */
function toTriangle(p: Corner, [a, b, c]: Corner[]): number {
  const ways = [
    [a, b],
    [b, c],
    [c, a]
  ].map(([from, to]) => Math.sign(facingOf([from, to, p].map(([x, y]) => [x, y, 0]))[2]));
  if (!ways.includes(1) || !ways.includes(-1)) return 0;
  return Math.min(toSegment(p, a, b), toSegment(p, b, c), toSegment(p, c, a));
}

/**
 * Whether what stands tall of a house's front, its stairs apart, has a corner or a middle too far from
 * every triangle of its body. Not asked where the front took the whole body.
 */
function isBare(rows: readonly HouseRow[], stepM: number): boolean {
  const { tallM, mostM } = FRONT_KIT.join.bare;
  const body = rows.flatMap((p) => placesOf(p.house.body)).filter((t) => facingOf(t)[2] !== 0);
  if (!body.length) return false;
  const tall = rows.flatMap(({ house: { front } }) =>
    placesOf(front).filter(
      (corners, t) =>
        front.faces[front.faceOf[front.indices[3 * t]]].kind !== FRONT_KIND.steps &&
        corners.every(([, , up]) => up >= 10 * tallM) &&
        facingOf(corners)[2] > 0
    )
  );
  const centreOf = (corners: Corner[]): Corner => {
    const [x, y, up] = [0, 1, 2].map((k) => corners.reduce((sum, c) => sum + c[k] / 3, 0));
    return [x, y, up];
  };
  const places = tall.flatMap((corners) => [...corners, centreOf(corners)]);
  return places.some((p) => body.every((t) => toTriangle(p, t) * stepM > mostM));
}

const stepMetres = ({ tileY }: ArtifactPieceRow): number =>
  tileUnitMetres(MESH_TILE_MAX_Z, tileY, GRID_EXTENT);
