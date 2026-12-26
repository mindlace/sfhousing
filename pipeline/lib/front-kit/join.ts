// Joins a house's fronts to today's shape of it with manifold-3d: the front metre is cut off, the
// kit's parts put in its place, and the whole shared out by lot and rounded to the z15 grid. What
// was today's shape stays an ordinary mesh, the body; what is the kit's is the front, whose faces
// hold their windows. The two are closed together, not each alone.
import {
  FRONT_FOOT_DM,
  FRONT_KIND,
  readWall,
  WALL_BYTES,
  writeWall
} from '../../../src/lib/data/front-faces.js';
import type { FrontFace } from '../../../src/lib/data/front-faces.js';
import {
  solidEdgeUse,
  solidTriangles,
  uncutWallGradient,
  type SolidMesh
} from '../../../src/lib/solids/piece.js';
import {
  area,
  difference,
  inflate,
  polygons,
  region,
  ringArea,
  union
} from '../../../src/lib/solids/rings.js';
import type { Pt, Ring } from '../../../src/lib/solids/rings.js';
import { WALL_LIGHT_FLOOR } from '../../../src/lib/solids/wall-light.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import type { StreetSide } from '../fronts/sides.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { storedNormal } from '../solids/fitted.js';
import { REPAIR_WALL_NORMAL_Z as WALL_NORMAL_Z } from '../solids/repair.js';
import { loadLibrary } from '../towers/join.js';
import { bodyAt, type BodyAtSide } from './body.js';
import type { Front } from './parts.js';
import {
  fittedFrame,
  frontRegions,
  inNeighbours,
  overlap,
  planOf,
  sideFrame,
  stepMetresAt,
  type SideFrame
} from './pavement.js';
import { faceLine, lookOf, prism, type FaceLine, type KitSolid } from './solid.js';

/** Why a house keeps today's shape, in the order of the checks; `failed` is a thrown error. */
export const FRONT_FALLBACKS = [
  'narrow',
  'low',
  'bent',
  'neighbour',
  'bare',
  'triangles',
  'open',
  'cut',
  'failed'
] as const;
export type FrontFallback = (typeof FRONT_FALLBACKS)[number];
export interface NoFront {
  fallback: FrontFallback;
  why: string;
  /** The side at fault, where it is one side's. */
  side?: StreetSide;
}

/** An error after which the library cannot be trusted: it stops the run. */
export const isTrap = (error: unknown): boolean =>
  error instanceof WebAssembly.RuntimeError ||
  // a stack that overflows inside the library, which V8 tells from other range errors by its words
  (error instanceof RangeError && /call stack/i.test(error.message));

/**
 * As `SolidMesh`, on the z15 grid, but z is signed, with `FRONT_FOOT_DM` for the foot, and each
 * vertex has a face and its distance along it. No two faces share a vertex.
 */
export interface FrontMesh {
  x: Int32Array;
  y: Int32Array;
  zDm: Int16Array;
  normals: Int8Array;
  gradient: Uint8Array;
  indices: Uint32Array;
  alongCm: Uint16Array;
  faceOf: Uint32Array;
  faces: FrontFace[];
}
export interface PieceWithFront {
  body: SolidMesh;
  front: FrontMesh;
}
export interface BuiltFront {
  /** By `pieceKey`. */
  pieces: Map<string, PieceWithFront>;
  /** How many of them could not be tidied: that would have moved a corner out of the shape. */
  untidied: number;
}
/** A piece in `BuiltFront.pieces`: its lot, '' for the piece on no lot. */
export const pieceKey = (p: Pick<ArtifactPiece, 'parcelId'>): string => p.parcelId ?? '';

/**
 * The house with its fronts, or why it keeps today's shape. The main side's front comes first: a
 * corner's front ends behind it.
 *
 * @param i.pieces the body it is to stand on: today's shape, or the clean one
 * @param i.today today's shape where that is not the body: the triangles added are counted from it,
 *   and the front's ground outside it
 * @param i.low ground before the front line that the body gives up, EPSG:7131
 * @param i.lots each lot's rings on the grid, read even-odd
 * @param i.neighbours the outlines of the buildings around it, EPSG:7131
 * @param i.otherLots the lots around it that are not its own, each its rings, EPSG:7131
 */
export type FrontBuilder = (i: {
  pieces: ArtifactPiece[];
  today?: ArtifactPiece[];
  low?: Ring[];
  fronts: { front: Front; side: StreetSide }[];
  lots: ReadonlyMap<string, Ring[]>;
  neighbours: Ring[];
  otherLots: Ring[][];
}) => BuiltFront | NoFront;

type Library = Awaited<ReturnType<typeof loadLibrary>>;
type Manifold = InstanceType<Library['Manifold']>;
type V3 = readonly [number, number, number];

const { footM } = FRONT_KIT;
const FULL_GRADIENT = 255;
/** The upward part of a normal from which a triangle counts as flat: within 30 degrees. */
const FLAT_NORMAL_Z = 0.87;
/** Below the foot and above every roof, for what cuts right through. */
const [UNDER_M, OVER_M] = [-footM - 1, 1000];

const fallbackOf = (fallback: FrontFallback, why: string): NoFront => ({ fallback, why });

const crossOf = (a: V3, b: V3, c: V3): V3 => {
  const [u, w] = [b, c].map((p) => [p[0] - a[0], p[1] - a[1], p[2] - a[2]]);
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
};

/** How far a normal points up or down, 0 to 1. */
const slopeOf = (normal: readonly number[]): number =>
  Math.abs(normal[2]) / (Math.hypot(...normal) || 1);

/** Whether a side can hold a front at all: long enough, high enough and straight. */
export function sideFallback(side: StreetSide, body: BodyAtSide, groundM: number): NoFront | null {
  const { narrowUnderM, lowUnderM, bentOverM, mostOpenShare } = FRONT_KIT.join;
  // a side of the least length can come a rounding short of it
  if (side.lengthM < narrowUnderM - 1e-6)
    return fallbackOf('narrow', `the front is ${side.lengthM.toFixed(2)} m wide`);
  if (body.roofM === null) return fallbackOf('low', 'no roof behind the front line');
  const pavementM = side.pavementM[side.pavementM.length >> 1] - groundM;
  if (body.roofM - pavementM < lowUnderM)
    return fallbackOf(
      'low',
      `the roof edge is ${(body.roofM - pavementM).toFixed(1)} m over the pavement`
    );
  if (side.strayM > bentOverM + 1e-6)
    return fallbackOf('bent', `the walls stray ${side.strayM.toFixed(2)} m from the front line`);
  const openShare = body.openShare();
  if (openShare > mostOpenShare)
    return fallbackOf(
      'bent',
      `no wall of the house stands within ${bentOverM} m behind the front line over ` +
        `${Math.round(100 * openShare)}% of the front, more than ${100 * mostOpenShare}%`
    );
  return null;
}

/** The base of a house, absolute metres: its ground, or the pavement where none was measured. */
export const baseOf = (pieces: readonly ArtifactPiece[], main: StreetSide): number =>
  pieces.find((p) => p.groundM !== null)?.groundM ?? main.pavementM[main.pavementM.length >> 1];

/** What the triangles of one input solid are, by the face id the library keeps for them. */
interface Source {
  /** Its outward normal in the joined shape; null to take the triangle's own. */
  normalOf(face: number): V3 | null;
  /** A kit face's look and line. Null for what is no part of a front. */
  kit: { look: FrontFace; line: FaceLine | null; frame: SideFrame; topM: number }[] | null;
  /** The stored light and normal of today's shape. */
  today: { lightAt(face: number, zM: number): number; normalOf(face: number): number[] } | null;
}

/** The place about which a house is joined, whole grid steps, and the metres of a step there. */
interface Local {
  x0: number;
  y0: number;
  stepM: number;
}

/** A face as the codec gives it back; throws for one it cannot hold. */
function storedFace(face: FrontFace): FrontFace {
  const view = new DataView(new ArrayBuffer(WALL_BYTES));
  writeWall(view, 0, 0, face);
  return readWall(view, 0).face;
}

/** The kit's solid in the house's local metres, its faces kept. `isCut` for a space cut away. */
function kitSource(s: KitSolid, frame: SideFrame, l: Local, isCut: boolean, topM: number) {
  const positions = new Float64Array(s.positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y] = frame.toGrid(s.positions[i], s.positions[i + 1]);
    positions[i] = (x - l.x0) * l.stepM;
    positions[i + 1] = (y - l.y0) * l.stepM;
    positions[i + 2] = s.positions[i + 2];
  }
  const at = (v: number): V3 => [positions[3 * v], positions[3 * v + 1], positions[3 * v + 2]];
  const normals = s.faces.map((): [number, number, number] => [0, 0, 0]);
  s.faceOf.forEach((face, t) => {
    const cross = crossOf(at(s.indices[3 * t]), at(s.indices[3 * t + 1]), at(s.indices[3 * t + 2]));
    cross.forEach((c, k) => (normals[face][k] += isCut ? -c : c));
  });
  const source: Source = {
    normalOf: (face) => normals[face],
    kit: s.faces.map((look, face) => ({
      look: storedFace(look),
      line: faceLine(s, face, isCut),
      frame,
      topM
    })),
    today: null
  };
  return { positions, indices: s.indices, faceIds: Uint32Array.from(s.faceOf), source };
}

/** Union-find over triangle numbers: the least of a group names it. */
class Groups {
  private readonly parent: Uint32Array;
  constructor(count: number) {
    this.parent = Uint32Array.from({ length: count }, (_, i) => i);
  }
  of(i: number): number {
    while (this.parent[i] !== i) i = this.parent[i] = this.parent[this.parent[i]];
    return i;
  }
  join(a: number, b: number): void {
    const [p, q] = [this.of(a), this.of(b)];
    this.parent[Math.max(p, q)] = Math.min(p, q);
  }
}

/**
 * Today's piece in local metres, its foot at the kit's. Triangles in one plane that share an edge
 * are one face, told in whole steps, so that the library lays out anew only what a cut goes
 * through.
 */
function todaySource(m: SolidMesh, l: Local) {
  const places = new Map<string, number>();
  const steps: V3[] = [];
  const welded = Uint32Array.from(m.x, (x, v) => {
    const key = `${x},${m.y[v]},${m.zDm[v]}`;
    const known = places.get(key);
    if (known !== undefined) return known;
    places.set(key, steps.length);
    const zDm = m.zDm[v] === 0 ? -10 * footM : m.zDm[v];
    return steps.push([x - l.x0, m.y[v] - l.y0, zDm]) - 1;
  });
  const indices = m.indices.map((v) => welded[v]);
  const count = indices.length / 3;
  const groups = new Groups(count);
  const crosses = Array.from({ length: count }, (_, t) =>
    crossOf(steps[indices[3 * t]], steps[indices[3 * t + 1]], steps[indices[3 * t + 2]])
  );
  const isOnePlane = (a: V3, b: V3): boolean =>
    a[1] * b[2] === a[2] * b[1] &&
    a[2] * b[0] === a[0] * b[2] &&
    a[0] * b[1] === a[1] * b[0] &&
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2] > 0;
  const owner = new Map<string, number>();
  for (let t = 0; t < count; t++)
    for (let k = 0; k < 3; k++) {
      const [a, b] = [indices[3 * t + k], indices[3 * t + ((k + 1) % 3)]];
      const other = owner.get(`${b},${a}`);
      if (other !== undefined && isOnePlane(crosses[other], crosses[t])) groups.join(other, t);
      owner.set(`${a},${b}`, t);
    }
  // each face's light by height: between today's corners it runs straight, as the card draws it
  const lights = new Map<number, Map<number, number>>();
  for (let i = 0; i < m.indices.length; i++) {
    const face = groups.of(Math.floor(i / 3));
    const own = lights.get(face) ?? new Map<number, number>();
    lights.set(face, own.set(m.zDm[m.indices[i]], m.gradient[m.indices[i]]));
  }
  const held = (g: number): number => Math.max(WALL_LIGHT_FLOOR * FULL_GRADIENT, g);
  const source: Source = {
    normalOf: () => null,
    kit: null,
    today: {
      normalOf: (face) => [
        ...m.normals.subarray(3 * m.indices[3 * face], 3 * m.indices[3 * face] + 3)
      ],
      lightAt(face, zM) {
        const own = lights.get(face)!;
        const zDm = Math.max(0, Math.round(zM * 10));
        const exact = own.get(zDm);
        if (exact !== undefined) return exact;
        const heights = [...own.keys()].sort((p, q) => p - q);
        const next = heights.findIndex((z) => z > zDm);
        if (next <= 0) return own.get(next < 0 ? heights.at(-1)! : heights[0])!;
        const [low, high] = [heights[next - 1], heights[next]];
        const [from, to] = [held(own.get(low)!), held(own.get(high)!)];
        return Math.round(from + ((to - from) * (zDm - low)) / (high - low));
      }
    }
  };
  return {
    positions: Float64Array.from(steps.flatMap(([x, y, z]) => [x * l.stepM, y * l.stepM, z / 10])),
    indices,
    faceIds: Uint32Array.from({ length: count }, (_, t) => groups.of(t)),
    source
  };
}

/** Collects vertices, one for each that differs, and the triangles between them. */
class MeshWriter {
  readonly rows: number[][] = [];
  readonly indices: number[] = [];
  private readonly known = new Map<string, number>();
  /** x, y, z, the normal's three, the light, and for a front the along and the face. */
  vertex(row: number[]): void {
    const key = row.join();
    const known = this.known.get(key) ?? this.rows.push(row) - 1;
    this.known.set(key, known);
    this.indices.push(known);
  }
  column(k: number): number[] {
    return this.rows.map((r) => r[k]);
  }
  shared() {
    return {
      x: Int32Array.from(this.column(0)),
      y: Int32Array.from(this.column(1)),
      normals: Int8Array.from(this.rows.flatMap((r) => r.slice(3, 6))),
      gradient: Uint8Array.from(this.column(6)),
      indices: Uint32Array.from(this.indices)
    };
  }
}

const EMPTY_FRONT = (): FrontMesh => ({
  x: new Int32Array(),
  y: new Int32Array(),
  zDm: new Int16Array(),
  normals: new Int8Array(),
  gradient: new Uint8Array(),
  indices: new Uint32Array(),
  alongCm: new Uint16Array(),
  faceOf: new Uint32Array(),
  faces: []
});

/** Body and front as one mesh, the body's foot told from a height of 0. */
export function wholeOf({ body, front }: PieceWithFront): SolidMesh {
  const joined = <T extends { set(a: ArrayLike<number>, at?: number): void }>(
    make: new (n: number) => T,
    a: ArrayLike<number>,
    b: ArrayLike<number>
  ): T => {
    const out = new make(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  const feet = Int32Array.from(body.zDm, (z) => (z === 0 ? FRONT_FOOT_DM : z));
  return {
    x: joined(Int32Array, body.x, front.x),
    y: joined(Int32Array, body.y, front.y),
    // only ever compared: signed, as a front's heights are
    zDm: joined(Int32Array, feet, front.zDm) as unknown as Uint16Array,
    normals: joined(Int8Array, body.normals, front.normals),
    gradient: joined(Uint8Array, body.gradient, front.gradient),
    indices: joined(
      Uint32Array,
      body.indices,
      front.indices.map((i) => i + body.x.length)
    )
  };
}

/** The joined shape on the grid, parted into body and front. */
function rounded(
  mesh: ReturnType<Manifold['getMesh64']>,
  sources: ReadonlyMap<number, Source>,
  l: Local,
  topM: number,
  /** Corners as low as this go to the foot: nothing that is seen stands there. */
  deepM: number
): PieceWithFront {
  const { numProp, vertProperties, triVerts, runIndex, runOriginalID, faceID } = mesh;
  const count = vertProperties.length / numProp;
  const metres: V3[] = [];
  const corners: V3[] = [];
  const isFoot: boolean[] = [];
  for (let v = 0; v < count; v++) {
    const [x, y, z] = vertProperties.subarray(v * numProp, v * numProp + 3);
    metres.push([x, y, z]);
    isFoot.push(z <= deepM);
    corners.push([
      l.x0 + Math.round(x / l.stepM),
      l.y0 + Math.round(y / l.stepM),
      isFoot[v] ? FRONT_FOOT_DM : Math.round(z * 10) + 0
    ]);
  }
  /** Where a corner is drawn, metres about the house. */
  const drawnAt = (v: number): V3 => {
    const [x, y, z] = corners[v];
    return [(x - l.x0) * l.stepM, (y - l.y0) * l.stepM, isFoot[v] ? -footM : z / 10];
  };
  const [body, front] = [new MeshWriter(), new MeshWriter()];
  const faces: FrontFace[] = [];
  const numbered = new Map<unknown, number>();
  const numberOf = (key: unknown, face: () => FrontFace): number => {
    const known = numbered.get(key) ?? faces.push(face()) - 1;
    numbered.set(key, known);
    return known;
  };
  for (let run = 0; run < runOriginalID.length; run++) {
    const source = sources.get(runOriginalID[run]);
    for (let t = runIndex[run] / 3; t < runIndex[run + 1] / 3; t++) {
      const own = [0, 1, 2].map((k) => triVerts[3 * t + k]);
      const [a, b, c] = own.map((v) => corners[v].join());
      if (a === b || b === c || a === c) continue;
      const held =
        source?.today?.normalOf(faceID[t]) ??
        source?.normalOf(faceID[t]) ??
        crossOf(metres[own[0]], metres[own[1]], metres[own[2]]);
      // tidying and rounding can lay a wall of a few centimetres flat in the roof beside it: it is
      // drawn as that roof, and is no part of a garage or a window any more
      const drawn = crossOf(drawnAt(own[0]), drawnAt(own[1]), drawnAt(own[2]));
      const isLaidFlat = slopeOf(held) < WALL_NORMAL_Z && slopeOf(drawn) > FLAT_NORMAL_Z;
      const today = isLaidFlat ? null : source?.today;
      const ofKit = source?.kit?.[faceID[t]];
      const kit = isLaidFlat ? null : ofKit;
      const normal = isLaidFlat ? [0, 0, 127] : today ? held : storedNormal(held as V3);
      const isWall = Math.abs(normal[2]) < WALL_NORMAL_Z * 127;
      const lightOf = (zM: number): number => {
        if (today) return today.lightAt(faceID[t], zM);
        const top = kit?.topM ?? topM;
        return isWall ? uncutWallGradient(Math.min(top, Math.max(0, zM)), 0, top) : FULL_GRADIENT;
      };
      // an ordinary mesh holds no height at or under the base but its foot
      const isBody = !ofKit && own.every((v) => isFoot[v] || corners[v][2] > 0);
      const face = isBody
        ? 0
        : kit
          ? numberOf(kit, () => kit.look)
          : numberOf('plain', () => ({ ...lookOf(), kind: FRONT_KIND.plain, lengthCm: 0 }));
      for (const v of own) {
        const [x, y, z] = corners[v];
        const light = lightOf(isFoot[v] ? 0 : z / 10);
        if (isBody) {
          body.vertex([x, y, isFoot[v] ? 0 : z, ...normal, light]);
          continue;
        }
        let along = 0;
        if (kit?.line) {
          const { from, right } = kit.line;
          const [u, w] = kit.frame.fromGrid(x, y);
          along = Math.max(0, (u - from[0]) * right[0] + (w - from[1]) * right[1]);
        }
        front.vertex([x, y, z, ...normal, light, Math.round(along * 100), face]);
      }
    }
  }
  return {
    body: { ...body.shared(), zDm: Uint16Array.from(body.column(2)) },
    front: {
      ...front.shared(),
      zDm: Int16Array.from(front.column(2)),
      alongCm: Uint16Array.from(front.column(7)),
      faceOf: Uint32Array.from(front.column(8)),
      faces
    }
  };
}

/** The other lots' ground in a side's (u, v), less what is drawn as the house's own too. */
function othersGround(
  frame: SideFrame,
  own: ReadonlyMap<string, Ring[]>,
  others: readonly Ring[][]
): Ring[] {
  if (!others.length) return [];
  const theirs = union(...others.map((lot) => region(lot.map((ring) => ring.map(frame.fromCity)))));
  const ours = [...own.values()].map((lot) =>
    region(lot.map((ring) => ring.map(([x, y]) => frame.fromGrid(x, y))))
  );
  return difference(theirs, union(...ours));
}

/**
 * The ground less each part of it that lies in a neighbour's building, over the least, or on
 * another lot. A part on another lot narrower than `leastLotM` stays: many houses pass their lot
 * line by a hand's breadth, and a slit would be left there.
 */
function clearOf(rings: Ring[], neighbours: readonly Ring[], onOthers: Ring[]): Ring[] {
  const { inNeighbourM2, leastLotM } = FRONT_KIT.join;
  const partsIn = (ground: Ring[]) =>
    ground.length ? polygons(overlap(rings, ground)).filter((p) => area(p) > inNeighbourM2) : [];
  const theirs = union(...neighbours.map((ring) => region([ring])));
  const taken = [
    ...partsIn(theirs),
    ...partsIn(onOthers).filter(([outer]) => {
      const us = outer.map(([u]) => u);
      return Math.max(...us) - Math.min(...us) >= leastLotM;
    })
  ];
  return taken.length ? difference(rings, union(...taken)) : rings;
}

/**
 * A region in another frame, turned or mirrored: its outers still wind to the left. It does not go
 * through clipper again, which can turn one with a notch of a few millimetres inside out.
 */
export function laidOut(rings: readonly Ring[], at: (p: Pt) => Pt): Ring[] {
  const moved = rings.map((ring) => ring.map(at));
  return area(moved) < 0 ? moved.map((ring) => ring.reverse()) : moved;
}

/**
 * The section of upright blocks on the ground. Throws where the library finds no ground in it: an
 * empty block can abort a later union, which would stop the run where a thrown error costs a house.
 */
export function sectionOf(wasm: Library, rings: Ring[]): InstanceType<Library['CrossSection']> {
  const section = new wasm.CrossSection(rings);
  if (!section.isEmpty()) return section;
  section.delete();
  throw new Error(`a block with no ground: ${JSON.stringify(rings)}`);
}

/** The ground under what faces up of some meshes on the grid, in steps about a place. */
function groundUnder(
  meshes: readonly Pick<SolidMesh, 'x' | 'y' | 'indices'>[],
  { x0, y0 }: Local
): Ring[] {
  const up = meshes.flatMap(({ x, y, indices }) =>
    Array.from({ length: indices.length / 3 }, (_, t) =>
      [0, 1, 2].map((k): Pt => {
        const v = indices[3 * t + k];
        return [x[v] - x0, y[v] - y0];
      })
    ).filter((ring) => ringArea(ring) > 0)
  );
  return up.length ? union(...up.map((ring) => region([ring]))) : [];
}

/** Triangles the house with its fronts has more than these pieces, today's, by piece. */
export function addedTriangles(
  built: Pick<BuiltFront, 'pieces'>,
  pieces: readonly ArtifactPiece[]
): Map<string, number> {
  return new Map(
    pieces.map((p) => {
      const { body, front } = built.pieces.get(pieceKey(p))!;
      const now = (body.indices.length + front.indices.length) / 3;
      return [pieceKey(p), now - solidTriangles(p.mesh)];
    })
  );
}

/**
 * The shape less the edges that hardly move it. On a wall that is all but flat the library can put
 * a corner far outside the shape, even kilometres: then null.
 */
function tidied(whole: Manifold): Manifold | null {
  const { simplifyM, gridStepM } = FRONT_KIT.join;
  const tidy = whole.simplify(simplifyM);
  const [was, is] = [whole.boundingBox(), tidy.boundingBox()];
  const isMoved = [0, 1, 2].some(
    (k) =>
      Math.abs(was.min[k] - is.min[k]) > gridStepM || Math.abs(was.max[k] - is.max[k]) > gridStepM
  );
  if (!isMoved) return tidy;
  tidy.delete();
  return null;
}

/**
 * The tall parts of the drawn fronts that no body is near, in steps about the house: each a
 * triangle that faces up. A house whose fronts leave nothing of its body has none.
 */
function bareOf(pieces: readonly PieceWithFront[], l: Local): Ring[] {
  const { tallM, mostM } = FRONT_KIT.join.bare;
  const planOfTriangle = (m: SolidMesh | FrontMesh, t: number): Ring =>
    [0, 1, 2].map((k): Pt => [m.x[m.indices[t + k]] - l.x0, m.y[m.indices[t + k]] - l.y0]);
  const trianglesOf = (m: SolidMesh | FrontMesh): number[] =>
    Array.from({ length: m.indices.length / 3 }, (_, t) => 3 * t);
  const bodies = pieces.flatMap(({ body }) =>
    trianglesOf(body)
      .map((t) => planOfTriangle(body, t))
      .filter((ring) => ringArea(ring) !== 0)
  );
  if (!bodies.length) return [];
  const isBare = (p: Pt): boolean => bodies.every((ring) => stepsTo(ring, p) * l.stepM > mostM);
  return pieces.flatMap(({ front }) =>
    trianglesOf(front).flatMap((t) => {
      const isStair = front.faces[front.faceOf[front.indices[t]]].kind === FRONT_KIND.steps;
      const lowDm = Math.min(...[0, 1, 2].map((k) => front.zDm[front.indices[t + k]]));
      const ring = planOfTriangle(front, t);
      if (isStair || lowDm < 10 * tallM || ringArea(ring) <= 0) return [];
      const centre: Pt = [0, 1].map((k) => (ring[0][k] + ring[1][k] + ring[2][k]) / 3) as Pt;
      return [...ring, centre].some(isBare) ? [ring] : [];
    })
  );
}

/** How far a place is from a triangle; 0 in it. */
function stepsTo(ring: Ring, [x, y]: Pt): number {
  const turns = ring.map(([ax, ay], k) => {
    const [bx, by] = ring[(k + 1) % 3];
    return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  });
  if (turns.every((turn) => turn >= 0) || turns.every((turn) => turn <= 0)) return 0;
  return Math.min(
    ...ring.map(([ax, ay], k) => {
      const [bx, by] = ring[(k + 1) % 3];
      const [dx, dy] = [bx - ax, by - ay];
      const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
      const share = Math.min(1, Math.max(0, along));
      return Math.hypot(x - ax - share * dx, y - ay - share * dy);
    })
  );
}

/**
 * Loads the library and gives the builder. Each piece of today's shape is cut and joined by itself,
 * so that what the front does not reach stays as it is; the front's parts are cut by the ground of
 * each lot (`frontRegions`). The library's own error gives `cut`, any other thrown one `failed`
 * with its message; only a trap in the library, after which it cannot be trusted, is thrown on.
 */
export async function createFrontBuilder(): Promise<FrontBuilder> {
  const wasm = await loadLibrary();
  const MOST_SOLIDS = 256;
  const firstId = wasm.Manifold.reserveIDs(MOST_SOLIDS);

  const build: FrontBuilder = ({ pieces, today, low, fronts, lots, neighbours, otherLots }) => {
    const frames = fronts.map(({ side }) => sideFrame(side));
    const meshes = pieces.map((p) => p.mesh);
    const bodies = frames.map((frame) => bodyAt(frame, meshes, low));
    const baseM = baseOf(pieces, fronts[0].side);
    for (const [k, { side }] of fronts.entries()) {
      const unfit = sideFallback(side, bodies[k], baseM);
      if (unfit) return { ...unfit, side };
    }
    const around = frames.map((frame) => neighbours.map((ring) => ring.map(frame.fromCity)));
    const plans = fronts.map(({ front }) => planOf(front.add));
    const shape = (today ?? pieces).map((p) => p.mesh);
    const ends = fronts.map(({ front }, k) => bodies[k].endsAt(-front.setbackM));
    // each front's frame moved to the ends of its body, unless that takes it into a neighbour
    const fitted: SideFrame[] = [];
    for (const [k, plan] of plans.entries()) {
      const frame = frames[k];
      const own = () => (today || low ? bodyAt(frame, shape).plan() : bodies[k].plan());
      const inTheirsM2 = (at: SideFrame): number => {
        const drawn = laidOut(plan, ([u, v]) => frame.fromGrid(...at.toGrid(u, v)));
        return area(inNeighbours(drawn, own, around[k]));
      };
      const places = [fittedFrame(frame, ends[k]), frame];
      const areasM2 = places.map(inTheirsM2);
      const free = areasM2.findIndex((m2) => m2 <= FRONT_KIT.join.inNeighbourM2);
      if (free < 0)
        return {
          ...fallbackOf(
            'neighbour',
            `${areasM2[1].toFixed(2)} m² of the ${fronts[k].side.role} front lies in ` +
              "a neighbour's building"
          ),
          side: fronts[k].side
        };
      fitted.push(places[free]);
    }
    for (const p of pieces) {
      const { open } = solidEdgeUse(p.mesh);
      if (open) return fallbackOf('open', `today's shape on ${where(p)} has ${open} open edges`);
    }

    const [x0, y0] = frames[0].toGrid(0, 0).map(Math.round);
    const l: Local = { x0, y0, stepM: stepMetresAt([x0, y0]) };
    const owned: { delete(): void }[] = [];
    const keep = <T extends { delete(): void }>(o: T): T => {
      owned.push(o);
      return o;
    };
    try {
      const sources = new Map<number, Source>();
      const solidFrom = (i: ReturnType<typeof kitSource>): Manifold => {
        if (sources.size === MOST_SOLIDS) throw new Error(`more than ${MOST_SOLIDS} solids`);
        const id = firstId + sources.size;
        sources.set(id, i.source);
        const solid = keep(
          new wasm.Manifold(
            new wasm.Mesh64({
              numProp: 3,
              vertProperties: i.positions,
              triVerts: i.indices,
              runIndex: Uint32Array.from([0, i.indices.length]),
              runOriginalID: Uint32Array.from([id]),
              faceID: i.faceIds
            })
          )
        );
        return solid;
      };
      // off the body: each front's metre and the spaces of its openings; a later front, a corner's,
      // also ends where an earlier one's do
      const off: Manifold[] = [];
      const add: Manifold[] = [];
      const topM = Math.max(...bodies.map((b) => b.roofM!));
      fronts.forEach(({ front }, k) => {
        const [frame, body] = [frames[k], bodies[k]];
        const { beforeM } = FRONT_KIT.join;
        const [from, to] = [
          Math.min(0, ends[k][0]) - body.pastLeftM,
          Math.max(frame.lengthM, ends[k][1]) + body.pastRightM
        ];
        const upright = (
          u0: number,
          u1: number,
          v0: number,
          v1: number,
          low: number,
          high: number
        ) =>
          prism(
            [{ at: [u0, v0] }, { at: [u0, v1] }, { at: [u1, v1] }, { at: [u1, v0] }],
            low,
            high
          );
        const metre = upright(from, to, -front.setbackM, beforeM, UNDER_M, OVER_M);
        // the walls' ends meet the body's sides, which rounding has moved: a step of a few
        // centimetres there would cost a dozen triangles
        const parts = front.add.map((s) =>
          solidFrom(kitSource(s, fitted[k], l, false, body.roofM!))
        );
        const joined = keep(wasm.Manifold.union(parts));
        add.push(off.length ? keep(joined.subtract(keep(wasm.Manifold.union(off)))) : joined);
        const cuts = front.cut.map((s) => solidFrom(kitSource(s, fitted[k], l, true, body.roofM!)));
        const slab = kitSource(metre, frame, l, true, body.roofM!);
        // the slab is no part of the front: where it leaves a face, that is the body's
        slab.source.kit = null;
        off.push(solidFrom(slab), ...cuts);
      });
      /** Upright blocks of ground given in local metres. */
      const block = (rings: Ring[], low: number, high: number): Manifold => {
        const section = keep(sectionOf(wasm, rings));
        return keep(keep(wasm.Manifold.extrude(section, high - low)).translate([0, 0, low]));
      };
      // last, so that it is taken off the body and not off a front
      if (low?.length) {
        const ground = laidOut(low, (p) => {
          const [x, y] = frames[0].toGrid(...frames[0].fromCity(p));
          return [(x - x0) * l.stepM, (y - y0) * l.stepM];
        });
        off.push(block(ground, UNDER_M, OVER_M));
      }
      const [allOff, allAdd] = [off, add].map((of) => keep(wasm.Manifold.union(of)));
      // what stands between a front and a wall further back is made part of the body first, so that
      // the openings cut into it as into the house
      const fills = fronts.flatMap(({ front }, k) => {
        const onOthers = othersGround(frames[k], lots, otherLots);
        return bodies[k]
          .fill(front.setbackM + FRONT_KIT.wall.inBodyM, today !== undefined)
          .flatMap(({ rings, topM: high }) => {
            const free = clearOf(rings, around[k], onOthers);
            const ground = laidOut(free, ([u, v]) => {
              const [x, y] = frames[k].toGrid(u, v);
              return [(x - x0) * l.stepM, (y - y0) * l.stepM];
            });
            return ground.length ? [block(ground, -footM, high)] : [];
          });
      });
      const allFill = fills.length ? keep(wasm.Manifold.union(fills)) : null;

      const inSteps = (ring: readonly Pt[], frame: SideFrame): Ring =>
        ring.map(([u, v]) => {
          const [x, y] = frame.toGrid(u, v);
          return [x - x0, y - y0];
        });
      const planInSteps = plans.map((plan, k) => plan.map((ring) => inSteps(ring, frames[k])));
      const metres = fronts.map(({ front: { setbackM: depthM } }, k) => {
        const { lengthM } = frames[k];
        const ring: Pt[] = [
          [0, -depthM],
          [lengthM, -depthM],
          [lengthM, 0],
          [0, 0]
        ];
        return { ring: inSteps(ring, frames[k]), depthM };
      });
      // no tile draws a piece that has no shape today, so its lot's share goes to the next lot
      const onLots = pieces.filter((p) => p.parcelId !== null && p.mesh.indices.length > 0);
      let regions: Map<string, Ring[]> | null = null;
      if (onLots.length > 1) {
        const missing = onLots.find((p) => !lots.has(p.parcelId!));
        if (missing) throw new Error(`no outline of lot ${missing.parcelId}`);
        const moved = onLots.map(({ parcelId }): [string, Ring[]] => [
          parcelId!,
          lots.get(parcelId!)!.map((ring) => ring.map(([x, y]): Pt => [x - x0, y - y0]))
        ]);
        regions = frontRegions(new Map(moved), planInSteps.flat(), metres, l.stepM);
      }
      /** The part of the fronts, or of what is behind them, that goes to a piece; null for none. */
      const shareOf = (p: ArtifactPiece, all: Manifold | null): Manifold | null => {
        if (!all) return null;
        if (p.parcelId === null)
          return onLots.length || p !== pieces.find((q) => q.mesh.indices.length) ? null : all;
        if (!regions) return p === onLots[0] ? all : null;
        const rings = (regions.get(p.parcelId) ?? []).map((ring) =>
          ring.map(([x, y]): Pt => [x * l.stepM, y * l.stepM])
        );
        if (!rings.length) return null;
        const share = keep(all.intersect(block(rings, UNDER_M, OVER_M)));
        return share.isEmpty() ? null : share;
      };

      // a stair may start on a pavement far under the base
      const lowestM = Math.min(...fronts.flatMap(({ side }) => side.pavementM)) - baseM;
      const deepM = Math.min(-FRONT_KIT.join.deepUnderM, lowestM - 1);
      let untidied = 0;
      const built = new Map<string, PieceWithFront>();
      for (const p of pieces) {
        const [share, fill] = [allAdd, allFill].map((all) => shareOf(p, all));
        if (p.mesh.indices.length === 0) {
          built.set(pieceKey(p), { body: p.mesh, front: EMPTY_FRONT() });
          continue;
        }
        let body = solidFrom(todaySource(p.mesh, l));
        // a piece drawn as its boxes is several solids in one another
        if (p.fallback) body = keep(wasm.Manifold.union(body.decompose().map(keep)));
        if (fill) body = keep(body.add(fill));
        const less = keep(body.subtract(allOff));
        const isApart = !share && !fill && Math.abs(less.volume() - body.volume()) < 1e-6;
        if (isApart) {
          built.set(pieceKey(p), { body: p.mesh, front: EMPTY_FRONT() });
          continue;
        }
        const whole = share ? keep(less.add(share)) : less;
        if (whole.status() !== 'NoError') return fallbackOf('cut', String(whole.status()));
        const tidy = tidied(whole);
        if (tidy) keep(tidy);
        else untidied++;
        const made = rounded((tidy ?? whole).getMesh64(), sources, l, topM, deepM);
        const { open } = solidEdgeUse(wholeOf(made));
        if (open) return fallbackOf('open', `the piece on ${where(p)} has ${open} open edges`);
        if (p.parcelId !== null && !made.body.indices.length && !made.front.indices.length)
          return fallbackOf('cut', `nothing is left on ${where(p)}`);
        built.set(pieceKey(p), made);
      }
      const bare = bareOf([...built.values()], l);
      if (bare.length) {
        const shares = planInSteps.map((plan) => area(overlap(bare, region(plan))));
        return {
          ...fallbackOf(
            'bare',
            `the front stands over ${FRONT_KIT.join.bare.mostM} m from the house`
          ),
          side: fronts[shares.indexOf(Math.max(...shares))].side
        };
      }
      const added = [...addedTriangles({ pieces: built }, today ?? pieces).values()].reduce(
        (s, n) => s + n,
        0
      );
      if (added > FRONT_KIT.join.mostTriangles)
        return fallbackOf('triangles', `the front adds ${added} triangles`);
      // once more as the grid has it: along a wall that neighbours' outlines overlap, rounding
      // alone can take the front over the limit
      const theirs = neighbours.map((ring) => inSteps(ring.map(frames[0].fromCity), frames[0]));
      const drawn = groundUnder(
        [...built.values()].map((made) => made.front),
        l
      );
      if (theirs.length && drawn.length) {
        const { inNeighbourM2, roundingSteps } = FRONT_KIT.join;
        const outside = difference(drawn, groundUnder(shape, l));
        const inside = inflate(union(...theirs.map((ring) => region([ring]))), -roundingSteps);
        const held = overlap(outside, inside);
        const areaM2 = area(held) * l.stepM ** 2;
        if (areaM2 > inNeighbourM2) {
          // the side with most of it on its own parts, as far as the grid moves them
          const shares = planInSteps.map((plan) =>
            area(overlap(held, inflate(region(plan), roundingSteps)))
          );
          return {
            ...fallbackOf(
              'neighbour',
              `${areaM2.toFixed(2)} m² of the drawn front lies in a neighbour's building`
            ),
            side: fronts[shares.indexOf(Math.max(...shares))].side
          };
        }
      }
      return { pieces: built, untidied };
    } finally {
      for (const o of owned.reverse()) o.delete();
    }
  };

  return (house) => {
    try {
      return build(house);
    } catch (error) {
      if (isTrap(error)) throw error;
      if (error instanceof wasm.ManifoldError) return fallbackOf('cut', error.message);
      return fallbackOf('failed', error instanceof Error ? error.message : String(error));
    }
  };
}

const where = (p: ArtifactPiece): string => (p.parcelId === null ? 'no lot' : `lot ${p.parcelId}`);
