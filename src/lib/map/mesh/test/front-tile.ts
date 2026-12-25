// Test only: one hand-made house with a carved front, as the mesh tiles hold it. At zoom 15 a body
// and a front part; at zoom 14 the plain box it was carved from.
import {
  FRONT_FLAG,
  FRONT_FOOT_DM,
  FRONT_KIND,
  WALL_BYTES,
  writeWall,
  type FrontFace
} from '$lib/data/front-faces';
import { tileUnitMetres } from '$lib/data/mesh-grid';
import {
  MESH_VERTEX_BYTES,
  decodeMeshTile,
  encodeMeshTile,
  type MeshTilePart
} from '$lib/data/mesh-tile';
import { offset } from '../../test/hill-grid';
import type { TileRef } from '../types';
import { featureIn, meshTileOf, ringInTile } from './ground-vertices';

export const HOUSE = 'house';
/** The middle of its front line. It looks south, over the pavement. */
export const HOUSE_AT: [number, number] = [-122.4179679, 37.7601348];
export const HOUSE_WIDTH_M = 7.6;
export const HOUSE_TOP_M = 9.4;
const HOUSE_DEPTH_M = 12;
/** Behind the front line: the main wall, the doors in it, and the body, clear of both. */
const SETBACK_M = 0.75;
const DOOR_M = 1;
const BODY_M = 1.25;
/** Where the upper floors begin, and the bay with them. */
export const UPPER_M = 3.2;
/** How far the bay and the stair stand over the pavement. */
export const BAY_OUT_M = 0.25;
export const STAIR_OUT_M = 0.5;
const DOOR_SILL_M = 1;

export interface HouseOptions {
  /**
   * The pavement's height above the building's base: the stair and the garage door go down to it.
   */
  pavementM?: number;
  groundM?: number;
  groundMinM?: number;
  /** Every face of kind plain: the same shape with nothing drawn on it. */
  plain?: boolean;
  /** Laid over every face that is not plain. */
  face?: Partial<FrontFace>;
}

/** Metres: along the front from its west end, out from the front line, up from the base. */
type Place = [along: number, out: number, up: number];
/** For `up`: at the foot. */
const FOOT = Number.NEGATIVE_INFINITY;

/** A place of the house as a lng/lat. */
export const housePlace = (along: number, out: number): [number, number] =>
  offset(along - HOUSE_WIDTH_M / 2, -out, HOUSE_AT);

interface Quad {
  corners: [Place, Place, Place, Place];
  /** Turned so that it faces this way: along, out, up. */
  facing: Place;
  face: Partial<FrontFace>;
}

const PLAIN: FrontFace = {
  kind: FRONT_KIND.plain,
  lengthCm: 0,
  topCm: 0,
  zeroCm: 0,
  columns: 0,
  floorCm: 0,
  windowCm: 0,
  tone: 0,
  flags: 0,
  rakeLeftCm: 0,
  rakeRightCm: 0
};
const { cornice } = FRONT_FLAG;
const OUTWARD: Place = [0, 1, 0];
const UPWARD: Place = [0, 0, 1];

/** An upright quad between two places on the plan, its corners from the first's low one round. */
function upright(
  [a0, o0]: [number, number],
  [a1, o1]: [number, number],
  low: number,
  high: number,
  facing: Place,
  face: Partial<FrontFace> = {}
): Quad {
  return {
    corners: [
      [a0, o0, low],
      [a1, o1, low],
      [a1, o1, high],
      [a0, o0, high]
    ],
    facing,
    face
  };
}

function houseQuads(pavementM: number): Quad[] {
  const main = -SETBACK_M;
  const [top, upper, sill] = [HOUSE_TOP_M, UPPER_M, DOOR_SILL_M];
  const rows = { zeroCm: upper * 100, topCm: (top - upper) * 100, floorCm: 300, flags: cornice };
  const wall = { kind: FRONT_KIND.wall };
  const recess = { kind: FRONT_KIND.recess };
  const [door0, door1, garage0, garage1] = [0.8, 2.1, 4, 6.6];
  const [doorTop, garageTop] = [3, 2.3];
  const [bay0, bay1, bay2, bay3] = [3.4, 4.2, 6.4, 7.2];
  const [west, east]: Place[] = [
    [-1, 0, 0],
    [1, 0, 0]
  ];
  return [
    // the upper floors: a wall, a bay beside it, and the wall's end past the bay
    upright([0, main], [bay0, main], upper, top, OUTWARD, {
      ...wall,
      ...rows,
      columns: 1,
      windowCm: 120
    }),
    upright([bay3, main], [HOUSE_WIDTH_M, main], upper, top, OUTWARD, { ...wall, ...rows }),
    upright([bay0, main], [bay1, BAY_OUT_M], upper, top, [-1, 1, 0], {
      ...rows,
      kind: FRONT_KIND.bay,
      columns: 1,
      windowCm: 70
    }),
    upright([bay1, BAY_OUT_M], [bay2, BAY_OUT_M], upper, top, OUTWARD, {
      ...rows,
      kind: FRONT_KIND.bay,
      columns: 1,
      windowCm: 150
    }),
    upright([bay2, BAY_OUT_M], [bay3, main], upper, top, [1, 1, 0], {
      ...rows,
      kind: FRONT_KIND.bay,
      columns: 1,
      windowCm: 70
    }),
    {
      corners: [
        [bay0, main, top],
        [bay1, BAY_OUT_M, top],
        [bay2, BAY_OUT_M, top],
        [bay3, main, top]
      ],
      facing: UPWARD,
      face: {}
    },
    {
      corners: [
        [0, -BODY_M, top],
        [0, main, top],
        [HOUSE_WIDTH_M, main, top],
        [HOUSE_WIDTH_M, -BODY_M, top]
      ],
      facing: UPWARD,
      face: {}
    },
    upright([0, -BODY_M], [0, main], FOOT, top, west),
    upright([HOUSE_WIDTH_M, -BODY_M], [HOUSE_WIDTH_M, main], FOOT, top, east),
    // the ground floor's wall, round the door and the garage
    upright([0, main], [door0, main], FOOT, upper, OUTWARD, wall),
    upright([door1, main], [garage0, main], FOOT, upper, OUTWARD, wall),
    upright([garage1, main], [HOUSE_WIDTH_M, main], FOOT, upper, OUTWARD, wall),
    upright([door0, main], [door1, main], doorTop, upper, OUTWARD, wall),
    upright([garage0, main], [garage1, main], garageTop, upper, OUTWARD, wall),
    // the door, up its stair
    upright([door0, -DOOR_M], [door1, -DOOR_M], sill, doorTop, OUTWARD, {
      kind: FRONT_KIND.door,
      zeroCm: sill * 100,
      topCm: (doorTop - sill) * 100
    }),
    upright([door0, -DOOR_M], [door0, main], sill, doorTop, east, recess),
    upright([door1, -DOOR_M], [door1, main], sill, doorTop, west, recess),
    {
      corners: [
        [door0, -DOOR_M, sill],
        [door0, main, sill],
        [door1, main, sill],
        [door1, -DOOR_M, sill]
      ],
      facing: UPWARD,
      face: {}
    },
    {
      corners: [
        [door0, main, sill],
        [door0, STAIR_OUT_M, pavementM],
        [door1, STAIR_OUT_M, pavementM],
        [door1, main, sill]
      ],
      facing: UPWARD,
      face: { kind: FRONT_KIND.steps, zeroCm: pavementM * 100, topCm: (sill - pavementM) * 100 }
    },
    ...([door0, door1] as const).map((along): Quad => ({
      corners: [
        [along, main, FOOT],
        [along, STAIR_OUT_M, FOOT],
        [along, STAIR_OUT_M, pavementM],
        [along, main, sill]
      ],
      facing: along === door0 ? west : east,
      face: {}
    })),
    upright([door0, STAIR_OUT_M], [door1, STAIR_OUT_M], FOOT, pavementM, OUTWARD),
    // the garage door
    upright([garage0, -DOOR_M], [garage1, -DOOR_M], FOOT, garageTop, OUTWARD, {
      kind: FRONT_KIND.garage,
      zeroCm: pavementM * 100,
      topCm: (garageTop - pavementM) * 100
    }),
    upright([garage0, -DOOR_M], [garage0, main], FOOT, garageTop, east, recess),
    upright([garage1, -DOOR_M], [garage1, main], FOOT, garageTop, west, recess)
  ];
}

/** The quads as a front part of the zoom 15 tile, the house its one lot. */
function frontPart(t: TileRef, extent: number, quads: Quad[], o: HouseOptions): MeshTilePart {
  const count = quads.length * 4;
  const vertices = new Uint8Array(count * MESH_VERTEX_BYTES);
  const normals = new Int8Array(count * 4);
  const walls = new Uint8Array(count * WALL_BYTES);
  const [vertexView, wallView] = [new DataView(vertices.buffer), new DataView(walls.buffer)];
  const indices: number[] = [];
  const unitM = tileUnitMetres(t.z, t.y, extent);
  quads.forEach(({ corners, facing, face }, q) => {
    const isPlain = o.plain || face.kind === undefined;
    const [[a0, o0]] = corners;
    // a slope is measured across, as its treads run
    const alongM = corners.map(([a, out]) =>
      facing === UPWARD ? Math.abs(a - a0) : Math.hypot(a - a0, out - o0)
    );
    const held: FrontFace = {
      ...PLAIN,
      ...(!isPlain && { ...face, ...o.face }),
      lengthCm: Math.max(...alongM.map((m) => Math.round(m * 100)))
    };
    const places = ringInTile(
      corners.map(([a, out]) => housePlace(a, out)),
      t,
      extent
    );
    places.forEach(({ x, y }, c) => {
      const at = (4 * q + c) * MESH_VERTEX_BYTES;
      const up = corners[c][2];
      vertexView.setInt16(at, x, true);
      vertexView.setInt16(at + 2, y, true);
      vertexView.setInt16(at + 4, up === FOOT ? FRONT_FOOT_DM : Math.round(up * 10), true);
      vertexView.setUint8(at + 11, 255);
      writeWall(wallView, (4 * q + c) * WALL_BYTES, alongM[c] * 100, held);
    });
    // x east, y south, z up, in metres, from the rounded corners
    const at = corners.map(([, , up], c) => {
      const lowest = Math.min(...corners.flatMap(([, , z]) => (z === FOOT ? [] : [z])));
      return [places[c].x * unitM, places[c].y * unitM, up === FOOT ? lowest - 10 : up];
    });
    const [u, w] = [2, 3].map((c) => at[c].map((v, k) => v - at[0][k]));
    const cross = [0, 1, 2].map((k) => {
      const [i, j] = [(k + 1) % 3, (k + 2) % 3];
      return u[i] * w[j] - u[j] * w[i];
    });
    const outward = cross.reduce((sum, v, k) => sum + v * facing[k], 0) > 0;
    const size = Math.hypot(...cross) * (outward ? 1 : -1);
    for (let c = 0; c < 4; c++)
      normals.set(
        cross.map((v) => Math.round((v / size) * 127)),
        4 * (4 * q + c)
      );
    const order = outward ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    indices.push(...order.map((c) => 4 * q + c));
  });
  const { groundM = null, groundMinM = null } = o;
  const [middle] = ringInTile([HOUSE_AT], t, extent);
  return {
    vertices,
    indices: new Uint16Array(indices),
    lots: [
      {
        key: HOUSE,
        parcelId: HOUSE,
        cx: middle.x,
        cy: middle.y,
        heightM: HOUSE_TOP_M,
        hs: null,
        boxes: [[HOUSE_TOP_M, 0]],
        pieces: [{ firstVertex: 0, vertexCount: count, groundM, groundMinM }]
      }
    ],
    normals,
    walls
  };
}

/** The house's part of the tile at zoom 14 or 15 that holds it. */
export function houseTile(t: TileRef, o: HouseOptions = {}): Uint8Array<ArrayBuffer> {
  const extent = t.z === 15 ? 8192 : 16384;
  const boxTo = (out: number) =>
    meshTileOf(t, [
      featureIn(
        t,
        extent,
        HOUSE,
        [
          [
            housePlace(0, -HOUSE_DEPTH_M),
            housePlace(0, out),
            housePlace(HOUSE_WIDTH_M, out),
            housePlace(HOUSE_WIDTH_M, -HOUSE_DEPTH_M),
            housePlace(0, -HOUSE_DEPTH_M)
          ].reverse()
        ],
        { heightM: HOUSE_TOP_M, groundM: o.groundM ?? null, groundMinM: o.groundMinM ?? null }
      )
    ]);
  if (t.z !== 15) return boxTo(0);
  const body = decodeMeshTile(boxTo(-BODY_M));
  const front = frontPart(t, extent, houseQuads(o.pavementM ?? 0), o);
  return encodeMeshTile({ ...body, parts: [...body.parts, front] }).slice();
}
