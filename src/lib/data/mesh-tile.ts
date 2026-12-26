/**
 * The mesh tile codec (format version 5): the pipeline encodes, the page's worker decodes. The
 * integer grid both sides share is in `mesh-grid.ts`, re-exported here. Relative imports only; the
 * pipeline runs this under tsx.
 */

import { WALL_BYTES, WALL_FACE_FIELDS } from './front-faces';
import { GRID_EXTENT } from './mesh-grid';

export { DEFAULT_HEIGHT_M, GRID_EXTENT, GRID_SIZE, gridTileOf, lngLatToGrid } from './mesh-grid';

export const MESH_TILE_VERSION = 5;
/**
 * Bytes per decoded vertex, as the GPU reads it: int16 x, y; uint16 z (dm); uint16 part-local lot;
 * bytes 8 to 10 the ground; uint8 gradient. The tile stores neither the vertex, which the decoder
 * builds, nor the ground: those bytes are zero in a tile and as decoded, and the page's worker
 * writes the ground into them. In a part with `walls` z is int16.
 */
export const MESH_VERTEX_BYTES = 12;
/** The most vertices a part's indices address as 16-bit (the largest index is count - 1). */
export const MAX_PART_VERTICES = 65_536;
/**
 * Below this |n.z| a face is a wall and its lighting takes the vertical gradient. In a part with
 * `normals` the tile shader goes by those. In any other it derives each normal from the face's
 * corners, whose decimetre z and whole-unit x, y leave a wall's n.z a little off 0; no roof the
 * solids make is that steep.
 */
export const WALL_NORMAL_Z = 0.1;
/** The coarsest zoom with tiles: z12 and z13 hold only the lots with a hand-made tower. */
export const MESH_FAR_MIN_Z = 12;
/** The coarsest zoom whose tiles hold every building. */
export const MESH_TILE_MIN_Z = 14;
export const MESH_TILE_MAX_Z = 15;
/**
 * The furthest a piece may reach past its tile's 0..extent box, in z15 grid steps: a piece is never
 * cut at a tile edge but stored whole in the tile holding its centre. A z14 tile's coordinates are
 * grid steps too (extent 16384), so the bound is the same number there; in MapLibre's 8192 units a
 * tile it is 2048 at z15 and 1024 at z14. The build counts pieces past it (V43); the map widens its
 * fog cull and asks for neighbouring tiles by it.
 */
export const MESH_TILE_OVERHANG = 2048;
/** The most lots a mesh part holds: its vertices address them by a uint16 part-local index. */
export const MAX_LOTS_PER_PART = 65_535;

const MAGIC = [0x53, 0x46, 0x4d, 0x54]; // SFMT
const HEADER_BYTES = 20;
/** Nine uint32 (`partHeaderFields`); a front part has three more. */
const PART_HEADER_BYTES = 36;
const FRONT_HEADER_BYTES = 48;
/** A part's kind, the ninth field of its header. */
const PART_KIND = { ordinary: 0, normals: 1, front: 2 } as const;
type PartKind = (typeof PART_KIND)[keyof typeof PART_KIND];

export class MeshTileError extends Error {
  constructor(message: string) {
    super(`mesh tile: ${message}`);
    this.name = 'MeshTileError';
  }
}

export interface MeshTilePiece {
  firstVertex: number;
  vertexCount: number;
  groundM: number | null;
  groundMinM: number | null;
}

export interface MeshTileLot {
  key: string;
  parcelId: string | null;
  cx: number;
  cy: number;
  heightM: number;
  hs: number | null;
  boxes: [number, number][];
  pieces: MeshTilePiece[];
}

/** Signed bytes a vertex in `MeshTilePart.normals`. */
const NORMAL_BYTES = 4;

export interface MeshTilePart {
  vertices: Uint8Array;
  indices: Uint16Array | Uint32Array;
  lots: MeshTileLot[];
  /**
   * Only of a part of hand-made towers, at every zoom, and of a front part: x east, y south, z up
   * and a 0 for each vertex, 127 to the unit.
   */
  normals?: Int8Array;
  /**
   * Only of a front part, with `normals`, at z15: WALL_BYTES a vertex (`front-faces.ts`). Its
   * vertices' z is int16 decimetres, below 0 under the building's base, or `FRONT_FOOT_DM`. A face
   * is a run of vertices with the same normal and the same wall but for the distance along it;
   * every triangle's corners are in one face.
   */
  walls?: Uint8Array;
}

export interface MeshTile {
  z: number;
  x: number;
  y: number;
  extent: number;
  parts: MeshTilePart[];
}

/** A tile's units a side: z15 grid steps at z14 and z15, coarser below (`gridStepsPerUnit`). */
export function meshTileExtent(z: number): number {
  if (!Number.isInteger(z) || z < MESH_FAR_MIN_Z || z > MESH_TILE_MAX_Z) {
    throw new MeshTileError(`no tiles at zoom ${z}`);
  }
  return z === MESH_TILE_MAX_Z ? GRID_EXTENT : GRID_EXTENT * 2;
}

/** The z15 grid steps in one unit of a tile at zoom `z`. */
export function gridStepsPerUnit(z: number): number {
  return (GRID_EXTENT * 2 ** (MESH_TILE_MAX_Z - z)) / meshTileExtent(z);
}

const isUint = (n: number, max: number): boolean => Number.isInteger(n) && n >= 0 && n <= max;
/** Bytes an index takes: 2 while the largest index (count - 1) fits uint16, else 4. */
const indexWidth = (vertexCount: number): number => (vertexCount <= MAX_PART_VERTICES ? 2 : 4);
const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * A vertex coordinate for the int16 slot. The tile holds vertices as bytes, so the builder
 * packs each coordinate through this: outside int16 is an error naming the lot, never a wrap.
 */
export function int16Coordinate(lotKey: string, value: number): number {
  const whole = Math.round(value);
  if (!Number.isFinite(whole) || whole < -32768 || whole > 32767) {
    throw new MeshTileError(`vertex coordinate ${value} of lot ${lotKey} is outside int16`);
  }
  return whole;
}

/** The sections of a part, in the order the tile holds them; one a part does not have is empty. */
export const MESH_TILE_SECTIONS = [
  'lots',
  'x',
  'y',
  'z',
  'gradient',
  'normals',
  'faces',
  'along',
  'indices'
] as const;
export type MeshTileSection = (typeof MESH_TILE_SECTIONS)[number];

/** A part's header: its counts and the byte length of each section. */
interface PartHeader {
  lotCount: number;
  vertexCount: number;
  indexCount: number;
  kind: PartKind;
  /** The faces of a front part; 0 in any other. */
  faceCount: number;
  lengths: Record<MeshTileSection, number>;
}

/** At most 5 bytes: 35 bits, room for the zig-zag of any uint32 index's delta. */
const MAX_VARINT_BYTES = 5;

const zigzag = (delta: number): number => (delta >= 0 ? 2 * delta : -2 * delta - 1);
const unzigzag = (n: number): number => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

/** Appends varints to a buffer sized for the worst case; `bytes()` is what was written. */
class VarintWriter {
  private readonly out: Uint8Array;
  private at = 0;
  private previous = 0;
  constructor(count: number) {
    this.out = new Uint8Array(count * MAX_VARINT_BYTES);
  }
  /** Writes the zig-zag delta of `value` from the value written before it (the first from 0). */
  delta(value: number): void {
    let n = zigzag(value - this.previous);
    this.previous = value;
    while (n >= 0x80) {
      this.out[this.at++] = (n % 0x80) | 0x80;
      n = Math.floor(n / 0x80);
    }
    this.out[this.at++] = n;
  }
  /** Makes the next value's difference from 0, as the first's is. */
  restart(): void {
    this.previous = 0;
  }
  bytes(): Uint8Array {
    return this.out.subarray(0, this.at);
  }
}

/**
 * Reads `count` zig-zag delta varints of a section from byte `at`, the first a difference from 0,
 * handing each value to `take`; returns the byte after the last.
 */
function readDeltaRun(
  bytes: Uint8Array,
  at: number,
  count: number,
  where: string,
  take: (i: number, value: number) => void
): number {
  let value = 0;
  for (let i = 0; i < count; i++) {
    let n = 0;
    let scale = 1;
    for (let k = 0; ; k++) {
      if (k === MAX_VARINT_BYTES) throw new MeshTileError(`bad varint in ${where}`);
      if (at === bytes.length) throw new MeshTileError(`${where} is truncated`);
      const b = bytes[at++];
      n += (b & 0x7f) * scale;
      if (b < 0x80) break;
      scale *= 0x80;
    }
    value += unzigzag(n);
    take(i, value);
  }
  return at;
}

/** Throws unless a section read up to byte `at` ends there. */
function checkSectionEnd(bytes: Uint8Array, at: number, where: string): void {
  if (at !== bytes.length) {
    const left = bytes.length - at;
    throw new MeshTileError(`${where} has ${left} byte${left === 1 ? '' : 's'} left over`);
  }
}

/** Reads a section that is one run of `count` zig-zag delta varints and nothing more. */
function readDeltas(
  bytes: Uint8Array,
  count: number,
  where: string,
  take: (i: number, value: number) => void
): void {
  checkSectionEnd(bytes, readDeltaRun(bytes, 0, count, where, take), where);
}

/**
 * Throws unless the pieces, in table order, cover a part's vertices from 0 without a gap or an
 * overlap; calls `each` with every piece's lot index and range.
 */
function checkPieces(
  lots: MeshTileLot[],
  vertexCount: number,
  part: number,
  each?: (lotIndex: number, first: number, end: number) => void
): void {
  let next = 0;
  lots.forEach((l, lotIndex) => {
    for (const piece of l.pieces) {
      if (piece.firstVertex !== next || next + piece.vertexCount > vertexCount) {
        throw new MeshTileError(
          `pieces of part ${part} do not cover its ${vertexCount} vertices from 0 without a gap ` +
            `(lot ${l.key})`
        );
      }
      each?.(lotIndex, next, next + piece.vertexCount);
      next += piece.vertexCount;
    }
  });
  if (next !== vertexCount) {
    throw new MeshTileError(
      `pieces of part ${part} cover ${next} of its ${vertexCount} vertices, not all`
    );
  }
}

/** One part's sections, encoded. */
interface EncodedPart {
  header: PartHeader;
  sections: Record<MeshTileSection, Uint8Array>;
}

/** Throws unless there are four bytes of normals a vertex, the fourth 0. */
function checkNormals(normals: Int8Array, vertexCount: number, p: number): void {
  if (normals.length !== vertexCount * NORMAL_BYTES) {
    throw new MeshTileError(
      `part ${p} has ${normals.length} bytes of normals for ${vertexCount} vertices`
    );
  }
  for (let v = 0; v < vertexCount; v++) {
    if (normals[v * NORMAL_BYTES + 3] !== 0) {
      throw new MeshTileError(`vertex ${v} of part ${p} has a normal's fourth byte not zero`);
    }
  }
}

/** A tower part's normals as the tile holds them: all x, then all y, then all z. */
function encodeNormals(normals: Int8Array, vertexCount: number): Uint8Array {
  const out = new Uint8Array(3 * vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    for (let axis = 0; axis < 3; axis++) {
      out[axis * vertexCount + v] = normals[v * NORMAL_BYTES + axis];
    }
  }
  return out;
}

/**
 * The columns of the faces section, in order: the face's vertex count, its normal's x, y and z and
 * the wall fields its vertices share.
 */
const FACE_COLUMNS = 1 + 3 + WALL_FACE_FIELDS.length;

/** A wall field as it is stored, neither scaled nor shifted, so a front's bytes pass unchanged. */
function storedField(view: DataView, at: number, type: 'uint8' | 'uint16' | 'int16'): number {
  if (type === 'uint8') return view.getUint8(at);
  return type === 'uint16' ? view.getUint16(at, true) : view.getInt16(at, true);
}

/** Throws unless the corners of every triangle are in one face. */
function checkFaceTriangles(
  indices: Uint16Array | Uint32Array,
  faceOfVertex: Uint32Array,
  p: number
): void {
  if (indices.length % 3 !== 0) {
    throw new MeshTileError(`the ${indices.length} indices of part ${p} are not whole triangles`);
  }
  for (let i = 0; i < indices.length; i += 3) {
    const face = faceOfVertex[indices[i]];
    if (faceOfVertex[indices[i + 1]] !== face || faceOfVertex[indices[i + 2]] !== face) {
      throw new MeshTileError(`triangle ${i / 3} of part ${p} joins two faces`);
    }
  }
}

/** A front part's faces and distances along the wall, and the face each vertex is in. */
function encodeFaces(
  walls: Uint8Array,
  normals: Int8Array,
  vertexCount: number,
  p: number
): { faceCount: number; faces: Uint8Array; along: Uint8Array; faceOfVertex: Uint32Array } {
  if (walls.length !== vertexCount * WALL_BYTES) {
    throw new MeshTileError(
      `part ${p} has ${walls.length} bytes of walls for ${vertexCount} vertices`
    );
  }
  const view = new DataView(walls.buffer, walls.byteOffset, walls.length);
  const sameFace = (v: number, w: number): boolean => {
    for (let axis = 0; axis < 3; axis++) {
      if (normals[v * NORMAL_BYTES + axis] !== normals[w * NORMAL_BYTES + axis]) return false;
    }
    // bytes 0 and 1 are the distance along, each vertex's own
    for (let b = 2; b < WALL_BYTES; b++) {
      if (walls[v * WALL_BYTES + b] !== walls[w * WALL_BYTES + b]) return false;
    }
    return true;
  };
  const starts: number[] = [];
  const faceOfVertex = new Uint32Array(vertexCount);
  const along = new VarintWriter(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    if (v === 0 || !sameFace(v, v - 1)) starts.push(v);
    faceOfVertex[v] = starts.length - 1;
    along.delta(view.getUint16(v * WALL_BYTES, true));
  }
  const faces = new VarintWriter(starts.length * FACE_COLUMNS);
  const column = (valueOf: (start: number, face: number) => number): void => {
    faces.restart();
    starts.forEach((start, face) => faces.delta(valueOf(start, face)));
  };
  column((start, face) => (starts[face + 1] ?? vertexCount) - start);
  for (let axis = 0; axis < 3; axis++) column((start) => normals[start * NORMAL_BYTES + axis]);
  for (const f of WALL_FACE_FIELDS) {
    column((start) => storedField(view, start * WALL_BYTES + f.at, f.type));
  }
  return { faceCount: starts.length, faces: faces.bytes(), along: along.bytes(), faceOfVertex };
}

/** The kind of a part from what it carries; throws where a tile cannot hold it. */
function kindOf(part: MeshTilePart, p: number, z: number): PartKind {
  if (!part.walls) return part.normals ? PART_KIND.normals : PART_KIND.ordinary;
  if (!part.normals) throw new MeshTileError(`part ${p} has walls but no normals`);
  checkFrontZoom(p, z);
  return PART_KIND.front;
}

function checkFrontZoom(p: number, z: number): void {
  if (z !== MESH_TILE_MAX_Z) {
    throw new MeshTileError(
      `part ${p} is a front part at zoom ${z}: only z${MESH_TILE_MAX_Z} has them`
    );
  }
}

function encodePart(
  part: MeshTilePart,
  p: number,
  tileZ: number,
  encoder: TextEncoder
): EncodedPart {
  const kind = kindOf(part, p, tileZ);
  if (part.vertices.length % MESH_VERTEX_BYTES !== 0) {
    throw new MeshTileError('vertex bytes are not a whole number of vertices');
  }
  if (part.lots.length > MAX_LOTS_PER_PART) {
    throw new MeshTileError(`a part holds ${part.lots.length} lots`);
  }
  const vertexCount = part.vertices.length / MESH_VERTEX_BYTES;
  const width = indexWidth(vertexCount);
  if (part.indices.BYTES_PER_ELEMENT !== width) {
    throw new MeshTileError(
      `indices are ${part.indices.BYTES_PER_ELEMENT * 8}-bit but ${vertexCount} vertices need ${width * 8}-bit`
    );
  }
  if (part.normals) checkNormals(part.normals, vertexCount, p);
  const front =
    part.walls && part.normals ? encodeFaces(part.walls, part.normals, vertexCount, p) : null;
  const view = new DataView(part.vertices.buffer, part.vertices.byteOffset, part.vertices.length);
  const x = new VarintWriter(vertexCount);
  const y = new VarintWriter(vertexCount);
  const z = new VarintWriter(vertexCount);
  const gradient = new Uint8Array(vertexCount);
  checkPieces(part.lots, vertexCount, p, (lotIndex, first, end) => {
    for (let v = first; v < end; v++) {
      const at = v * MESH_VERTEX_BYTES;
      const lotOfVertex = view.getUint16(at + 6, true);
      if (lotOfVertex !== lotIndex) {
        throw new MeshTileError(
          `vertex ${v} of part ${p} is on lot ${lotOfVertex}, its piece on lot ${lotIndex}`
        );
      }
      for (let b = 8; b <= 10; b++) {
        if (part.vertices[at + b] !== 0) {
          throw new MeshTileError(`vertex ${v} of part ${p} has reserved byte ${b} not zero`);
        }
      }
      x.delta(view.getInt16(at, true));
      y.delta(view.getInt16(at + 2, true));
      z.delta(front ? view.getInt16(at + 4, true) : view.getUint16(at + 4, true));
      gradient[v] = part.vertices[at + 11];
    }
  });
  const indices = new VarintWriter(part.indices.length);
  for (let i = 0; i < part.indices.length; i++) {
    const index = part.indices[i];
    if (index >= vertexCount) {
      throw new MeshTileError(`index ${index} of part ${p} is past its ${vertexCount} vertices`);
    }
    indices.delta(index);
  }
  if (front) checkFaceTriangles(part.indices, front.faceOfVertex, p);
  const lots = encoder.encode(
    JSON.stringify(
      part.lots.map((l) => [
        l.key,
        l.parcelId,
        round2(l.cx),
        round2(l.cy),
        l.heightM,
        l.hs,
        l.boxes,
        l.pieces.map((q) => [q.firstVertex, q.vertexCount, q.groundM, q.groundMinM])
      ])
    )
  );
  const none = new Uint8Array();
  const sections: Record<MeshTileSection, Uint8Array> = {
    lots,
    x: x.bytes(),
    y: y.bytes(),
    z: z.bytes(),
    gradient,
    // a front's normals are its faces'
    normals: part.normals && !front ? encodeNormals(part.normals, vertexCount) : none,
    faces: front?.faces ?? none,
    along: front?.along ?? none,
    indices: indices.bytes()
  };
  return {
    header: {
      lotCount: part.lots.length,
      vertexCount,
      indexCount: part.indices.length,
      kind,
      faceCount: front?.faceCount ?? 0,
      lengths: Object.fromEntries(
        MESH_TILE_SECTIONS.map((name) => [name, sections[name].length])
      ) as Record<MeshTileSection, number>
    },
    sections
  };
}

/**
 * The header's per-part uint32 fields, in order; the last three only of a front part. The
 * gradient's length is the vertex count and the normals' three times that in a part of kind
 * `normals`, none in any other.
 */
const partHeaderFields = (h: PartHeader): number[] => [
  h.lotCount,
  h.vertexCount,
  h.indexCount,
  h.lengths.lots,
  h.lengths.x,
  h.lengths.y,
  h.lengths.z,
  h.lengths.indices,
  h.kind,
  ...(h.kind === PART_KIND.front ? [h.faceCount, h.lengths.faces, h.lengths.along] : [])
];

export function encodeMeshTile(tile: MeshTile): Uint8Array {
  if (tile.parts.length > 255) throw new MeshTileError(`${tile.parts.length} parts, at most 255`);
  if (!isUint(tile.z, 255) || !isUint(tile.x, 0xffffffff) || !isUint(tile.y, 0xffffffff)) {
    throw new MeshTileError(`tile ${tile.z}/${tile.x}/${tile.y} does not fit the header`);
  }
  if (!isUint(tile.extent, 0xffffffff)) throw new MeshTileError(`extent ${tile.extent}`);
  const encoder = new TextEncoder();
  const parts = tile.parts.map((part, p) => encodePart(part, p, tile.z, encoder));
  let total = HEADER_BYTES;
  for (const { header } of parts) {
    for (const value of partHeaderFields(header)) {
      if (!isUint(value, 0xffffffff)) throw new MeshTileError(`header value ${value} does not fit`);
      total += 4;
    }
    for (const s of MESH_TILE_SECTIONS) total += header.lengths[s];
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint16(4, MESH_TILE_VERSION, true);
  view.setUint8(6, tile.z);
  view.setUint8(7, tile.parts.length);
  view.setUint32(8, tile.x, true);
  view.setUint32(12, tile.y, true);
  view.setUint32(16, tile.extent, true);
  let at = HEADER_BYTES;
  for (const { header } of parts) {
    for (const value of partHeaderFields(header)) {
      view.setUint32(at, value, true);
      at += 4;
    }
  }
  for (const { sections } of parts) {
    for (const s of MESH_TILE_SECTIONS) {
      out.set(sections[s], at);
      at += sections[s].length;
    }
  }
  return out;
}

/** The tile header and every part's header and sections, as views into `bytes`; nothing decoded. */
function readLayout(bytes: Uint8Array): {
  view: DataView;
  headers: PartHeader[];
  sections: Record<MeshTileSection, Uint8Array>[];
} {
  if (bytes.length < HEADER_BYTES) throw new MeshTileError('truncated header');
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) throw new MeshTileError('bad magic');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const version = view.getUint16(4, true);
  if (version !== MESH_TILE_VERSION) throw new MeshTileError(`unsupported version ${version}`);
  const partCount = view.getUint8(7);
  let at = HEADER_BYTES;
  const headers: PartHeader[] = [];
  for (let p = 0; p < partCount; p++) {
    if (at + PART_HEADER_BYTES > bytes.length) throw new MeshTileError('truncated part headers');
    const field = (k: number) => view.getUint32(at + 4 * k, true);
    const kind = field(8);
    if (kind !== PART_KIND.ordinary && kind !== PART_KIND.normals && kind !== PART_KIND.front) {
      throw new MeshTileError(`part ${p} is of an unknown kind ${kind}`);
    }
    const isFront = kind === PART_KIND.front;
    if (isFront) {
      checkFrontZoom(p, view.getUint8(6));
      if (at + FRONT_HEADER_BYTES > bytes.length) throw new MeshTileError('truncated part headers');
    }
    headers.push({
      lotCount: field(0),
      vertexCount: field(1),
      indexCount: field(2),
      kind,
      faceCount: isFront ? field(9) : 0,
      lengths: {
        lots: field(3),
        x: field(4),
        y: field(5),
        z: field(6),
        gradient: field(1),
        normals: kind === PART_KIND.normals ? 3 * field(1) : 0,
        faces: isFront ? field(10) : 0,
        along: isFront ? field(11) : 0,
        indices: field(7)
      }
    });
    at += isFront ? FRONT_HEADER_BYTES : PART_HEADER_BYTES;
  }
  const sections = headers.map((h, p) => {
    const part = {} as Record<MeshTileSection, Uint8Array>;
    for (const s of MESH_TILE_SECTIONS) {
      const length = h.lengths[s];
      if (at + length > bytes.length) throw new MeshTileError(`truncated part ${p}`);
      part[s] = bytes.subarray(at, at + length);
      at += length;
    }
    return part;
  });
  if (at !== bytes.length) {
    throw new MeshTileError(`${bytes.length - at} bytes after the last part`);
  }
  return { view, headers, sections };
}

/** Each part's raw section bytes, the headers checked and the sections not decoded. */
export function meshTileSections(bytes: Uint8Array): Record<MeshTileSection, Uint8Array[]> {
  const { sections } = readLayout(bytes);
  const out = {} as Record<MeshTileSection, Uint8Array[]>;
  for (const s of MESH_TILE_SECTIONS) out[s] = sections.map((part) => part[s]);
  return out;
}

/** Each coordinate section: its byte offset in the decoded vertex. z is int16 in a front only. */
const COORDINATES = [
  ['x', 0],
  ['y', 2],
  ['z', 4]
] as const;

export function decodeMeshTile(bytes: Uint8Array): MeshTile {
  const { view, headers, sections } = readLayout(bytes);
  const tile: MeshTile = {
    z: view.getUint8(6),
    x: view.getUint32(8, true),
    y: view.getUint32(12, true),
    extent: view.getUint32(16, true),
    parts: []
  };
  const decoder = new TextDecoder();
  headers.forEach((h, p) => {
    const part = sections[p];
    const { vertexCount, indexCount } = h;
    // the gradient section bounds the vertex count; an index varint takes at least a byte, so a
    // count past its section is refused before anything is allocated for it
    if (h.lengths.indices < indexCount) {
      throw new MeshTileError(`section indices of part ${p} is truncated`);
    }
    if (h.lotCount > MAX_LOTS_PER_PART) {
      throw new MeshTileError(`part ${p} holds ${h.lotCount} lots, at most ${MAX_LOTS_PER_PART}`);
    }
    const lots = readLots(part.lots, decoder);
    if (lots.length !== h.lotCount) {
      throw new MeshTileError(
        `lot table of part ${p} has ${lots.length} lots, its header ${h.lotCount}`
      );
    }
    const vertices = new Uint8Array(vertexCount * MESH_VERTEX_BYTES);
    const out = new DataView(vertices.buffer);
    const isFront = h.kind === PART_KIND.front;
    for (const [s, offset] of COORDINATES) {
      const where = `section ${s} of part ${p}`;
      const unsigned = s === 'z' && !isFront;
      const min = unsigned ? 0 : -32_768;
      const max = unsigned ? 65_535 : 32_767;
      readDeltas(part[s], vertexCount, where, (v, value) => {
        if (value < min || value > max) {
          throw new MeshTileError(
            `${s} ${value} in ${where} is outside ${unsigned ? 'uint16' : 'int16'}`
          );
        }
        // the range is checked above, and the two bytes are the same either way
        out.setInt16(v * MESH_VERTEX_BYTES + offset, value, true);
      });
    }
    for (let v = 0; v < vertexCount; v++) vertices[v * MESH_VERTEX_BYTES + 11] = part.gradient[v];
    checkPieces(lots, vertexCount, p, (lotIndex, first, end) => {
      for (let v = first; v < end; v++) out.setUint16(v * MESH_VERTEX_BYTES + 6, lotIndex, true);
    });
    const indices =
      indexWidth(vertexCount) === 2 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
    readDeltas(part.indices, indexCount, `section indices of part ${p}`, (i, value) => {
      if (value < 0) throw new MeshTileError(`index ${value} of part ${p} is negative`);
      if (value >= vertexCount) {
        throw new MeshTileError(`index ${value} of part ${p} is past its ${vertexCount} vertices`);
      }
      indices[i] = value;
    });
    if (isFront) {
      const { normals, walls, faceOfVertex } = decodeFaces(part, h, p);
      checkFaceTriangles(indices, faceOfVertex, p);
      tile.parts.push({ vertices, indices, lots, normals, walls });
    } else {
      const normals = h.kind === PART_KIND.normals ? decodeNormals(part.normals) : undefined;
      tile.parts.push({ vertices, indices, lots, ...(normals && { normals }) });
    }
  });
  return tile;
}

/** A tower part's normals, four bytes a vertex as `MeshTilePart` has them. */
function decodeNormals(section: Uint8Array): Int8Array {
  const vertexCount = section.length / 3;
  const normals = new Int8Array(vertexCount * NORMAL_BYTES);
  for (let v = 0; v < vertexCount; v++) {
    for (let axis = 0; axis < 3; axis++) {
      normals[v * NORMAL_BYTES + axis] = section[axis * vertexCount + v];
    }
  }
  return normals;
}

/** A front part's normals and walls, written out for every vertex, and the face each is in. */
function decodeFaces(
  part: Record<MeshTileSection, Uint8Array>,
  { vertexCount, faceCount }: PartHeader,
  p: number
): { normals: Int8Array; walls: Uint8Array; faceOfVertex: Uint32Array } {
  const where = `section faces of part ${p}`;
  // a value takes at least a byte: refused before anything is allocated for the count
  if (part.faces.length < faceCount * FACE_COLUMNS) {
    throw new MeshTileError(`${where} is truncated`);
  }
  const uncovered = () =>
    new MeshTileError(`faces of part ${p} do not cover its ${vertexCount} vertices`);
  const normals = new Int8Array(vertexCount * NORMAL_BYTES);
  const walls = new Uint8Array(vertexCount * WALL_BYTES);
  const faceOfVertex = new Uint32Array(vertexCount);
  const view = new DataView(walls.buffer);
  // each face's first vertex, and the vertex count after the last
  const starts = new Uint32Array(faceCount + 1);
  let next = 0;
  let at = readDeltaRun(part.faces, 0, faceCount, where, (face, count) => {
    if (count < 1 || next + count > vertexCount) throw uncovered();
    faceOfVertex.fill(face, next, next + count);
    next += count;
    starts[face + 1] = next;
  });
  if (next !== vertexCount) throw uncovered();
  /** Reads the next column, whose values lie in min..max, handing `write` each vertex's. */
  const column = (
    name: string,
    min: number,
    max: number,
    write: (v: number, value: number) => void
  ): void => {
    at = readDeltaRun(part.faces, at, faceCount, where, (face, value) => {
      if (value < min || value > max) {
        throw new MeshTileError(`${name} ${value} in ${where} is outside ${min} to ${max}`);
      }
      for (let v = starts[face]; v < starts[face + 1]; v++) write(v, value);
    });
  };
  for (let axis = 0; axis < 3; axis++) {
    column('normal', -128, 127, (v, value) => {
      normals[v * NORMAL_BYTES + axis] = value;
    });
  }
  for (const { name, at: offset, type } of WALL_FACE_FIELDS) {
    if (type === 'uint8') {
      column(name, 0, 255, (v, value) => view.setUint8(v * WALL_BYTES + offset, value));
    } else if (type === 'uint16') {
      column(name, 0, 65_535, (v, value) => view.setUint16(v * WALL_BYTES + offset, value, true));
    } else {
      column(name, -32_768, 32_767, (v, value) =>
        view.setInt16(v * WALL_BYTES + offset, value, true)
      );
    }
  }
  checkSectionEnd(part.faces, at, where);
  const alongWhere = `section along of part ${p}`;
  readDeltas(part.along, vertexCount, alongWhere, (v, value) => {
    if (value < 0 || value > 65_535) {
      throw new MeshTileError(`${value} in ${alongWhere} is outside uint16`);
    }
    view.setUint16(v * WALL_BYTES, value, true);
  });
  return { normals, walls, faceOfVertex };
}

function readLots(table: Uint8Array, decoder: TextDecoder): MeshTileLot[] {
  const bad = (why: string) => new MeshTileError(`bad lot table: ${why}`);
  let rows: unknown;
  try {
    rows = JSON.parse(decoder.decode(table));
  } catch {
    throw bad('not JSON');
  }
  if (!Array.isArray(rows)) throw bad('not an array');
  const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
  return rows.map((r: unknown): MeshTileLot => {
    if (!Array.isArray(r) || r.length !== 8) throw bad('a lot is not an 8-field row');
    const [key, parcelId, cx, cy, heightM, hs, boxes, pieces] = r as unknown[];
    if (
      typeof key !== 'string' ||
      !(parcelId === null || typeof parcelId === 'string') ||
      !isNum(cx) ||
      !isNum(cy) ||
      !isNum(heightM) ||
      !isNumOrNull(hs) ||
      !Array.isArray(boxes) ||
      !boxes.every((b) => Array.isArray(b) && b.length === 2 && isNum(b[0]) && isNum(b[1])) ||
      !Array.isArray(pieces)
    ) {
      throw bad(`lot ${String(key)} has a wrong field`);
    }
    return {
      key,
      parcelId,
      cx,
      cy,
      heightM,
      hs,
      boxes: boxes as [number, number][],
      pieces: pieces.map((q: unknown) => {
        if (!Array.isArray(q) || q.length !== 4) throw bad(`lot ${key} has a bad piece`);
        const [firstVertex, count, groundM, groundMinM] = q as unknown[];
        if (
          !isUint(firstVertex as number, 0xffffffff) ||
          !isUint(count as number, 0xffffffff) ||
          !isNumOrNull(groundM) ||
          !isNumOrNull(groundMinM)
        ) {
          throw bad(`lot ${key} has a bad piece`);
        }
        return {
          firstVertex: firstVertex as number,
          vertexCount: count as number,
          groundM,
          groundMinM
        };
      })
    };
  });
}
