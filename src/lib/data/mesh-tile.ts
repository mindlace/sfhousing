/**
 * The mesh tile codec (format version 3): the pipeline encodes, the page's worker decodes. The
 * integer grid both sides share is in `mesh-grid.ts`, re-exported here. Relative imports only; the
 * pipeline runs this under tsx.
 */

import { GRID_EXTENT } from './mesh-grid';

export { DEFAULT_HEIGHT_M, GRID_EXTENT, GRID_SIZE, gridTileOf, lngLatToGrid } from './mesh-grid';

export const MESH_TILE_VERSION = 3;
/**
 * Bytes per decoded vertex, as the GPU reads it: int16 x, y; uint16 z (dm); uint16 part-local lot;
 * bytes 8 to 10 the ground; uint8 gradient. The tile stores neither the vertex, which the decoder
 * builds, nor the ground: those bytes are zero in a tile and as decoded, and the page's worker
 * writes the ground into them.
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
const PART_HEADER_BYTES = 36;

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

/** Which of a hand-made tower's two shapes a part holds. */
export type TowerKind = 'plain' | 'detailed';
/** The part header's kind numbers, by place. */
const PART_KINDS: readonly (TowerKind | undefined)[] = [undefined, 'plain', 'detailed'];
/** Signed bytes a vertex in `MeshTilePart.normals`. */
const NORMAL_BYTES = 4;

export interface MeshTilePart {
  vertices: Uint8Array;
  indices: Uint16Array | Uint32Array;
  lots: MeshTileLot[];
  /** Absent: an ordinary part. Only z15 tiles hold towers' parts. */
  kind?: TowerKind;
  /** With `kind` only: x east, y south, z up and a 0 for each vertex, 127 to the unit. */
  normals?: Int8Array;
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

/** The sections of a part, in the order the tile holds them. */
export type MeshTileSection = 'lots' | 'x' | 'y' | 'z' | 'gradient' | 'normals' | 'indices';

/** A part's header: its counts and the byte length of each section. */
interface PartHeader {
  lotCount: number;
  vertexCount: number;
  indexCount: number;
  /** A place in `PART_KINDS`. */
  kind: number;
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
  bytes(): Uint8Array {
    return this.out.subarray(0, this.at);
  }
}

/**
 * Reads one section of zig-zag delta varints, `count` values, handing each to `take`; the section
 * must end exactly at its last value.
 */
function readDeltas(
  bytes: Uint8Array,
  count: number,
  where: string,
  take: (i: number, value: number) => void
): void {
  let at = 0;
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
  if (at !== bytes.length) {
    const left = bytes.length - at;
    throw new MeshTileError(`${where} has ${left} byte${left === 1 ? '' : 's'} left over`);
  }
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

/** Throws unless a tile at zoom `tileZ` may hold part `p`, which has a kind. */
function checkKindZoom(p: number, tileZ: number): void {
  if (tileZ !== MESH_TILE_MAX_Z) {
    throw new MeshTileError(`part ${p} has a kind at z${tileZ}, only z15 tiles hold them`);
  }
}

/** A part's kind number and its normals as the tile holds them: all x, then all y, then all z. */
function encodeNormals(
  { kind, normals }: MeshTilePart,
  vertexCount: number,
  p: number,
  tileZ: number
): { kind: number; normals: Uint8Array } {
  if (kind === undefined) {
    if (normals) throw new MeshTileError(`part ${p} has normals and no kind`);
    return { kind: 0, normals: new Uint8Array() };
  }
  const number = PART_KINDS.indexOf(kind);
  if (number < 0) throw new MeshTileError(`part ${p} has an unknown kind ${kind}`);
  checkKindZoom(p, tileZ);
  if (!normals) throw new MeshTileError(`part ${p} has a kind and no normals`);
  if (normals.length !== vertexCount * NORMAL_BYTES) {
    throw new MeshTileError(
      `part ${p} has ${normals.length} bytes of normals for ${vertexCount} vertices`
    );
  }
  const out = new Uint8Array(3 * vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    for (let axis = 0; axis < 3; axis++) {
      out[axis * vertexCount + v] = normals[v * NORMAL_BYTES + axis];
    }
    if (normals[v * NORMAL_BYTES + 3] !== 0) {
      throw new MeshTileError(`vertex ${v} of part ${p} has a normal's fourth byte not zero`);
    }
  }
  return { kind: number, normals: out };
}

function encodePart(
  part: MeshTilePart,
  p: number,
  tileZ: number,
  encoder: TextEncoder
): EncodedPart {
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
  const { kind, normals } = encodeNormals(part, vertexCount, p, tileZ);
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
      z.delta(view.getUint16(at + 4, true));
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
  const sections = {
    lots,
    x: x.bytes(),
    y: y.bytes(),
    z: z.bytes(),
    gradient,
    normals,
    indices: indices.bytes()
  };
  return {
    header: {
      lotCount: part.lots.length,
      vertexCount,
      indexCount: part.indices.length,
      kind,
      lengths: {
        lots: lots.length,
        x: sections.x.length,
        y: sections.y.length,
        z: sections.z.length,
        gradient: vertexCount,
        normals: normals.length,
        indices: sections.indices.length
      }
    },
    sections
  };
}

/**
 * The header's per-part uint32 fields, in order. The gradient's length is the vertex count, the
 * normals' three times that in a part with a kind.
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
  h.kind
];

const SECTION_ORDER: MeshTileSection[] = ['lots', 'x', 'y', 'z', 'gradient', 'normals', 'indices'];

export function encodeMeshTile(tile: MeshTile): Uint8Array {
  if (tile.parts.length > 255) throw new MeshTileError(`${tile.parts.length} parts, at most 255`);
  if (!isUint(tile.z, 255) || !isUint(tile.x, 0xffffffff) || !isUint(tile.y, 0xffffffff)) {
    throw new MeshTileError(`tile ${tile.z}/${tile.x}/${tile.y} does not fit the header`);
  }
  if (!isUint(tile.extent, 0xffffffff)) throw new MeshTileError(`extent ${tile.extent}`);
  const encoder = new TextEncoder();
  const parts = tile.parts.map((part, p) => encodePart(part, p, tile.z, encoder));
  let total = HEADER_BYTES + PART_HEADER_BYTES * parts.length;
  for (const { header } of parts) {
    for (const value of partHeaderFields(header)) {
      if (!isUint(value, 0xffffffff)) throw new MeshTileError(`header value ${value} does not fit`);
    }
    for (const s of SECTION_ORDER) total += header.lengths[s];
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
    for (const s of SECTION_ORDER) {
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
  if (at + PART_HEADER_BYTES * partCount > bytes.length) {
    throw new MeshTileError('truncated part headers');
  }
  const headers: PartHeader[] = [];
  for (let p = 0; p < partCount; p++) {
    const field = (k: number) => view.getUint32(at + 4 * k, true);
    const kind = field(8);
    if (kind >= PART_KINDS.length) throw new MeshTileError(`part ${p} has an unknown kind ${kind}`);
    if (kind) checkKindZoom(p, view.getUint8(6));
    headers.push({
      lotCount: field(0),
      vertexCount: field(1),
      indexCount: field(2),
      kind,
      lengths: {
        lots: field(3),
        x: field(4),
        y: field(5),
        z: field(6),
        gradient: field(1),
        normals: kind ? 3 * field(1) : 0,
        indices: field(7)
      }
    });
    at += PART_HEADER_BYTES;
  }
  const sections = headers.map((h, p) => {
    const part = {} as Record<MeshTileSection, Uint8Array>;
    for (const s of SECTION_ORDER) {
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
  for (const s of SECTION_ORDER) out[s] = sections.map((part) => part[s]);
  return out;
}

/** Each coordinate section: its byte offset in the decoded vertex and its range. */
const COORDINATES = [
  ['x', 0, -32768, 32767, 'int16'],
  ['y', 2, -32768, 32767, 'int16'],
  ['z', 4, 0, 65535, 'uint16']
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
    for (const [s, offset, min, max, name] of COORDINATES) {
      const where = `section ${s} of part ${p}`;
      readDeltas(part[s], vertexCount, where, (v, value) => {
        if (value < min || value > max) {
          throw new MeshTileError(`${s} ${value} in ${where} is outside ${name}`);
        }
        if (s === 'z') out.setUint16(v * MESH_VERTEX_BYTES + offset, value, true);
        else out.setInt16(v * MESH_VERTEX_BYTES + offset, value, true);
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
    const kind = PART_KINDS[h.kind];
    if (kind)
      tile.parts.push({ vertices, indices, lots, kind, normals: decodeNormals(part.normals) });
    else tile.parts.push({ vertices, indices, lots });
  });
  return tile;
}

/** The section's normals, four bytes a vertex as `MeshTilePart` has them. */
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
