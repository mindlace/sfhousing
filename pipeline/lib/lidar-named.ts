// The LiDAR for work whose results are kept (kept.ts): it reads only the tiles that its object names
// by their sha256, so that the key of a result says what was read. Not in lib/lidar: that folder is
// in the code of the locked roofs, which read no tile this way.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BOXES } from '../boxes-config.js';
import type { Bbox7131 } from '../geom.js';
import { LidarMosaic } from './lidar/mosaic.js';
import { decodeLidarTile, tilesForBbox, type LidarTile } from './lidar/tile.js';

export type NamedTile = [tile: string, sha256: string];

export interface NamedLidar {
  /** The tiles a window of this box can touch, those that exist, sorted. */
  touched(box: Bbox7131): NamedTile[];
  /**
   * Reads those tiles and no other: throws on a tile that exists and is not named, or is named
   * with another sha256 than its file's or its bytes'. Decoded tiles are shared between calls, 16
   * at a time.
   */
  only(tiles: readonly NamedTile[]): LidarMosaic;
}

const MAX_TILES = 16;

function readTile(path: string, sha256: string): LidarTile {
  const bytes = readFileSync(path);
  // The check of the raw files passes over one whose size and time are as they were.
  const is = createHash('sha256').update(bytes).digest('hex');
  if (is !== sha256)
    throw new Error(
      `${path} has the sha256 ${is}, not ${sha256}: delete it, then npm run pipeline -- fetch --restore --lidar`
    );
  const t = decodeLidarTile(new Uint8Array(bytes));
  const has = [t.sizeM, t.res, t.groundRes, t.hagCm.length, t.veg.length, t.groundCm.length];
  const { tileSizeM, rasterResM, groundResM } = BOXES;
  const cells = (tileSizeM / rasterResM) ** 2;
  const want = [tileSizeM, rasterResM, groundResM, cells, cells, (tileSizeM / groundResM) ** 2];
  if (has.join() !== want.join())
    throw new Error(`${path}: sizes ${has.join('/')} differ from boxes-config ${want.join('/')}`);
  return t;
}

/** `files`: each tile's file by its name, `91_61`. */
export function namedLidar(
  files: ReadonlyMap<string, { path: string; sha256: string }>
): NamedLidar {
  const decoded = new Map<string, LidarTile>();
  const tileOf = (tile: string, path: string, sha256: string): LidarTile => {
    const t = decoded.get(tile) ?? readTile(path, sha256);
    // the last used is the last to go
    decoded.delete(tile);
    decoded.set(tile, t);
    if (decoded.size > MAX_TILES) decoded.delete(decoded.keys().next().value as string);
    return t;
  };
  return {
    touched(box) {
      // A window grows its box to whole cells and reads the ground 1 m past them.
      const pad = BOXES.rasterResM + BOXES.groundResM;
      return tilesForBbox({
        x0: box.x0 - pad,
        y0: box.y0 - pad,
        x1: box.x1 + pad,
        y1: box.y1 + pad
      }).flatMap(([tx, ty]): NamedTile[] => {
        const file = files.get(`${tx}_${ty}`);
        return file ? [[`${tx}_${ty}`, file.sha256]] : [];
      });
    },
    only(tiles) {
      const named = new Map(tiles);
      return new LidarMosaic((tx, ty) => {
        const tile = `${tx}_${ty}`;
        const file = files.get(tile);
        const sha256 = named.get(tile);
        if (file === undefined && sha256 === undefined) return null;
        if (sha256 === undefined) throw new Error(`tile ${tile} is not named`);
        if (file?.sha256 !== sha256)
          throw new Error(`tile ${tile} is named with the sha256 ${sha256}, not the file's`);
        return tileOf(tile, file.path, sha256);
      }, MAX_TILES);
    }
  };
}
