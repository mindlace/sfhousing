import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { Compression, TileType, zxyToTileId } from 'pmtiles';
import { canonicalJson } from './lock.js';

/** One tile; `data` is the tile's bytes, already in the archive's tileCompression. */
export interface PmtilesTile {
  z: number;
  x: number;
  y: number;
  data: Uint8Array;
}

export interface PmtilesOptions {
  metadata: Record<string, unknown>;
  /** west, south, east, north in degrees. */
  bounds: [number, number, number, number];
  /** longitude, latitude, zoom. */
  center: [number, number, number];
  /** Default Unknown. */
  tileType?: TileType;
  /** What the tiles' bytes are already compressed with; default Gzip. */
  tileCompression?: Compression;
}

const HEADER_BYTES = 127;
/** The first 16,384 bytes of an archive hold the header and the root directory. */
const ROOT_DIRECTORY_LIMIT = 16384 - HEADER_BYTES;

function varint(out: number[], value: number): void {
  let v = value;
  while (v >= 0x80) {
    out.push((v % 0x80) | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
}

function e7(degrees: number): number {
  return Math.round(degrees * 1e7);
}

/**
 * Writes a PMTiles v3 archive of prebuilt tiles: header, gzip root directory, gzip metadata,
 * then the tiles in tile id order. Byte-deterministic whatever the input order.
 */
export function writePmtiles(
  file: string,
  tiles: PmtilesTile[],
  o: PmtilesOptions
): { bytes: number } {
  if (tiles.length === 0) throw new Error('pmtiles: no tiles');
  const named = (t: PmtilesTile) => `${t.z}/${t.x}/${t.y}`;
  const keyed = tiles.map((t) => {
    if (t.data.length === 0) throw new Error(`pmtiles: empty tile ${named(t)}`);
    return { tile: t, id: zxyToTileId(t.z, t.x, t.y) };
  });
  keyed.sort((p, q) => p.id - q.id);
  for (let i = 1; i < keyed.length; i++) {
    if (keyed[i].id === keyed[i - 1].id) {
      throw new Error(`pmtiles: duplicate tile ${named(keyed[i].tile)}`);
    }
  }

  const dir: number[] = [];
  varint(dir, keyed.length);
  let last = 0;
  for (const k of keyed) {
    varint(dir, k.id - last);
    last = k.id;
  }
  for (let i = 0; i < keyed.length; i++) varint(dir, 1);
  for (const k of keyed) varint(dir, k.tile.data.length);
  // Tiles are contiguous in tile id order: 0 means "right after the previous tile".
  for (let i = 0; i < keyed.length; i++) varint(dir, i === 0 ? 1 : 0);
  const root = gzipSync(Uint8Array.from(dir), { level: 9 });
  if (root.length > ROOT_DIRECTORY_LIMIT) {
    throw new Error(
      `pmtiles: root directory is ${root.length} bytes compressed, over ${ROOT_DIRECTORY_LIMIT}`
    );
  }
  const metadata = gzipSync(Buffer.from(canonicalJson(o.metadata), 'utf8'), { level: 9 });

  let tileBytes = 0;
  for (const k of keyed) tileBytes += k.tile.data.length;
  const zooms = keyed.map((k) => k.tile.z);
  const rootOffset = HEADER_BYTES;
  const metadataOffset = rootOffset + root.length;
  const tileOffset = metadataOffset + metadata.length;

  const header = Buffer.alloc(HEADER_BYTES);
  header.write('PMTiles', 0, 'latin1');
  header.writeUInt8(3, 7);
  const u64 = (offset: number, v: number) => header.writeBigUInt64LE(BigInt(v), offset);
  u64(8, rootOffset);
  u64(16, root.length);
  u64(24, metadataOffset);
  u64(32, metadata.length);
  u64(40, tileOffset); // no leaf directories: empty, at the end of the metadata
  u64(48, 0);
  u64(56, tileOffset);
  u64(64, tileBytes);
  u64(72, keyed.length);
  u64(80, keyed.length);
  u64(88, keyed.length);
  header.writeUInt8(1, 96); // clustered
  header.writeUInt8(Compression.Gzip, 97);
  header.writeUInt8(o.tileCompression ?? Compression.Gzip, 98);
  header.writeUInt8(o.tileType ?? TileType.Unknown, 99);
  header.writeUInt8(Math.min(...zooms), 100);
  header.writeUInt8(Math.max(...zooms), 101);
  header.writeInt32LE(e7(o.bounds[0]), 102);
  header.writeInt32LE(e7(o.bounds[1]), 106);
  header.writeInt32LE(e7(o.bounds[2]), 110);
  header.writeInt32LE(e7(o.bounds[3]), 114);
  header.writeUInt8(o.center[2], 118);
  header.writeInt32LE(e7(o.center[0]), 119);
  header.writeInt32LE(e7(o.center[1]), 123);

  const body = Buffer.concat([header, root, metadata, ...keyed.map((k) => k.tile.data)]);
  fs.writeFileSync(file, body);
  return { bytes: body.length };
}
