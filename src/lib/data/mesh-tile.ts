/**
 * The mesh tile codec and the integer grid both sides share: the pipeline encodes, the page's
 * worker decodes. Relative imports only; the pipeline runs this under tsx.
 */

export const MESH_TILE_VERSION = 1;
/** Bytes per tile vertex: int16 x, y; uint16 z (dm); uint16 part-local lot; int8×3 normal; uint8 gradient. */
export const MESH_VERTEX_BYTES = 12;
export const MESH_TILE_MIN_Z = 14;
export const MESH_TILE_MAX_Z = 15;
/** Tile extent at z15; z14 holds twice that. */
export const GRID_EXTENT = 8192;
/** The grid is the world in 2 ** 28 units a side: one z15 tile is GRID_EXTENT units. */
export const GRID_SIZE = 2 ** 28;
/** The height a building feature with none draws at, as fill-extrusion did. */
export const DEFAULT_HEIGHT_M = 6;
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
const PART_HEADER_BYTES = 20;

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

export interface MeshTilePart {
  vertices: Uint8Array;
  indices: Uint16Array | Uint32Array;
  lots: MeshTileLot[];
}

export interface MeshTile {
  z: number;
  x: number;
  y: number;
  extent: number;
  parts: MeshTilePart[];
}

export function meshTileExtent(z: number): number {
  if (z === 14) return GRID_EXTENT * 2;
  if (z === 15) return GRID_EXTENT;
  throw new MeshTileError(`no tiles at zoom ${z}`);
}

/** Spherical Mercator on the grid: floats, x east from -180, y south from the top. */
export function lngLatToGrid(lng: number, lat: number): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const gx = ((lng + 180) / 360) * GRID_SIZE;
  // The top edge lands a rounding error above zero at the Mercator limit; hold it at 0.
  const gy = Math.max(0, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * GRID_SIZE);
  return [gx, gy];
}

export function gridTileOf(gx: number, gy: number, z: number): [number, number] {
  const size = 2 ** (28 - z);
  return [Math.floor(gx / size), Math.floor(gy / size)];
}

const isUint = (n: number, max: number): boolean => Number.isInteger(n) && n >= 0 && n <= max;
/** Bytes an index takes: 2 while the largest index (count - 1) fits uint16, else 4. */
const indexWidth = (vertexCount: number): number => (vertexCount <= 65_536 ? 2 : 4);
const round2 = (value: number): number => Math.round(value * 100) / 100;
const pad4 = (n: number): number => (n + 3) & ~3;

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

export function encodeMeshTile(tile: MeshTile): Uint8Array {
  const encoder = new TextEncoder();
  const tables: Uint8Array[] = [];
  let total = HEADER_BYTES;
  if (tile.parts.length > 255) throw new MeshTileError(`${tile.parts.length} parts, at most 255`);
  if (!isUint(tile.z, 255) || !isUint(tile.x, 0xffffffff) || !isUint(tile.y, 0xffffffff)) {
    throw new MeshTileError(`tile ${tile.z}/${tile.x}/${tile.y} does not fit the header`);
  }
  if (!isUint(tile.extent, 0xffffffff)) throw new MeshTileError(`extent ${tile.extent}`);
  for (const part of tile.parts) {
    if (part.vertices.length % MESH_VERTEX_BYTES !== 0) {
      throw new MeshTileError('vertex bytes are not a whole number of vertices');
    }
    if (part.lots.length > MAX_LOTS_PER_PART) {
      throw new MeshTileError(`a part holds ${part.lots.length} lots`);
    }
    const table = encoder.encode(
      JSON.stringify(
        part.lots.map((l) => [
          l.key,
          l.parcelId,
          round2(l.cx),
          round2(l.cy),
          l.heightM,
          l.hs,
          l.boxes,
          l.pieces.map((p) => [p.firstVertex, p.vertexCount, p.groundM, p.groundMinM])
        ])
      )
    );
    tables.push(table);
    const width = indexWidth(part.vertices.length / MESH_VERTEX_BYTES);
    if (part.indices.BYTES_PER_ELEMENT !== width) {
      throw new MeshTileError(
        `indices are ${part.indices.BYTES_PER_ELEMENT * 8}-bit but ${part.vertices.length / MESH_VERTEX_BYTES} vertices need ${width * 8}-bit`
      );
    }
    total += PART_HEADER_BYTES + part.vertices.length + pad4(part.indices.length * width);
    total += pad4(table.length);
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
  tile.parts.forEach((part, p) => {
    const table = tables[p];
    const width = indexWidth(part.vertices.length / MESH_VERTEX_BYTES);
    view.setUint32(at, part.lots.length, true);
    view.setUint32(at + 4, part.vertices.length / MESH_VERTEX_BYTES, true);
    view.setUint32(at + 8, part.indices.length, true);
    view.setUint32(at + 12, table.length, true);
    view.setUint8(at + 16, width);
    at += PART_HEADER_BYTES;
    out.set(part.vertices, at);
    at += part.vertices.length;
    const indexBytes = new Uint8Array(
      part.indices.buffer,
      part.indices.byteOffset,
      part.indices.byteLength
    );
    out.set(indexBytes, at);
    at += pad4(indexBytes.length);
    out.set(table, at);
    at += pad4(table.length);
  });
  return out;
}

export function decodeMeshTile(bytes: Uint8Array): MeshTile {
  if (bytes.length < HEADER_BYTES) throw new MeshTileError('truncated header');
  for (let i = 0; i < 4; i++) {
    if (bytes[i] !== MAGIC[i]) throw new MeshTileError('bad magic');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const version = view.getUint16(4, true);
  if (version !== MESH_TILE_VERSION) throw new MeshTileError(`unsupported version ${version}`);
  const partCount = view.getUint8(7);
  const tile: MeshTile = {
    z: view.getUint8(6),
    x: view.getUint32(8, true),
    y: view.getUint32(12, true),
    extent: view.getUint32(16, true),
    parts: []
  };
  const decoder = new TextDecoder();
  let at = HEADER_BYTES;
  for (let p = 0; p < partCount; p++) {
    if (at + PART_HEADER_BYTES > bytes.length) throw new MeshTileError('truncated part header');
    const vertexCount = view.getUint32(at + 4, true);
    const indexCount = view.getUint32(at + 8, true);
    const tableBytes = view.getUint32(at + 12, true);
    const width = view.getUint8(at + 16);
    if (width !== 2 && width !== 4) throw new MeshTileError(`bad index width ${width}`);
    at += PART_HEADER_BYTES;
    const vertexLength = vertexCount * MESH_VERTEX_BYTES;
    const indexLength = indexCount * width;
    if (at + vertexLength + pad4(indexLength) + pad4(tableBytes) > bytes.length) {
      throw new MeshTileError('truncated part');
    }
    const vertices = bytes.slice(at, at + vertexLength);
    at += vertexLength;
    const indexSource = bytes.slice(at, at + indexLength).buffer;
    const indices = width === 4 ? new Uint32Array(indexSource) : new Uint16Array(indexSource);
    at += pad4(indexLength);
    const lots = readLots(bytes.subarray(at, at + tableBytes), decoder, vertexCount);
    at += pad4(tableBytes);
    tile.parts.push({ vertices, indices, lots });
  }
  return tile;
}

function readLots(table: Uint8Array, decoder: TextDecoder, vertexCount: number): MeshTileLot[] {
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
        if ((firstVertex as number) + (count as number) > vertexCount) {
          throw new MeshTileError(`piece of lot ${key} reaches past the part's vertices`);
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
