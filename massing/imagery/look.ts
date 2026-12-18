import { basename } from 'node:path';
import { openDuck } from '../../pipeline/lib/duck';
import type { Pt, Ring } from '../geom/frame';
import { CannotRun } from '../lib/cannot-run';

export interface TileOutline {
  name: string;
  bytes: number | null;
  ring7131: Ring;
}

export interface Coverage {
  covered: number;
  of: number;
  share: number;
  tiles: { name: string; bytes: number | null; lots: number }[];
}

/** 1 when the point is inside, 0 on the boundary, -1 outside (exact for these integer-free inputs
 * to within the cross product's rounding). */
function side(ring: Ring, p: Pt): -1 | 0 | 1 {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const onLine =
      cross === 0 &&
      p[0] >= Math.min(a[0], b[0]) &&
      p[0] <= Math.max(a[0], b[0]) &&
      p[1] >= Math.min(a[1], b[1]) &&
      p[1] <= Math.max(a[1], b[1]);
    if (onLine) return 0;
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      inside = !inside;
  }
  return inside ? 1 : -1;
}

function turn(a: Pt, b: Pt, c: Pt): number {
  return Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
}

/** Two segments cross at a point interior to both. */
function cross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  return turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
}

/** The tile holds the whole outline, every corner strictly inside and no side crossing the tile's. */
function holds(tile: Ring, lot: Ring): boolean {
  for (const p of lot) if (side(tile, p) !== 1) return false;
  for (let i = 0; i < lot.length; i++) {
    const a = lot[i];
    const b = lot[(i + 1) % lot.length];
    for (let j = 0; j < tile.length; j++) {
      if (cross(a, b, tile[j], tile[(j + 1) % tile.length])) return false;
    }
  }
  return true;
}

/**
 * A lot is covered when one tile holds its whole outline; a lot on a tile's edge or cut by it is
 * not. A lot held by two tiles counts once and counts for both tiles. Only tiles that hold at
 * least one lot are listed, by name.
 */
export function coverage(lots: { id: string; outer7131: Ring }[], tiles: TileOutline[]): Coverage {
  const perTile = new Map<number, number>();
  let covered = 0;
  for (const lot of lots) {
    let held = false;
    tiles.forEach((tile, index) => {
      if (!holds(tile.ring7131, lot.outer7131)) return;
      held = true;
      perTile.set(index, (perTile.get(index) ?? 0) + 1);
    });
    if (held) covered++;
  }
  const listed = [...perTile.entries()]
    .map(([index, count]) => ({
      name: tiles[index].name,
      bytes: tiles[index].bytes,
      lots: count
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    covered,
    of: lots.length,
    share: lots.length === 0 ? 0 : covered / lots.length,
    tiles: listed
  };
}

const NAME_COLUMNS = ['url', 'name', 'location', 'filename', 'file_name', 'tile', 'tilename'];
const SIZE_COLUMNS = ['size_bytes', 'bytes', 'filesize', 'file_size', 'size'];

function pick(row: Record<string, unknown>, candidates: string[]): unknown {
  const lower = new Map(Object.keys(row).map((k) => [k.toLowerCase(), k]));
  for (const c of candidates) {
    const key = lower.get(c);
    if (key !== undefined && row[key] !== null && row[key] !== undefined) return row[key];
  }
  return undefined;
}

function sqlString(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/**
 * The tile outlines of an index (a shapefile, a zipped shapefile, a GeoPackage or GeoJSON), in
 * EPSG:7131. A tile is named by its URL's file name (else a name column) and its size is the
 * size column when the index has one, else null. Read with DuckDB's spatial extension.
 */
export async function readTileIndex(file: string): Promise<TileOutline[]> {
  const source = file.toLowerCase().endsWith('.zip') ? `/vsizip/${file}` : file;
  const db = await openDuck();
  try {
    let authority: { auth_name?: string; auth_code?: string } | undefined;
    try {
      const meta = await db.all<{
        layers: { geometry_fields: { crs: { auth_name?: string; auth_code?: string } | null }[] }[];
      }>(`SELECT layers FROM ST_Read_Meta(${sqlString(source)})`);
      authority = meta[0]?.layers[0]?.geometry_fields[0]?.crs ?? undefined;
    } catch (e) {
      throw new CannotRun(`${file}: cannot read as a tile index (${(e as Error).message})`);
    }
    if (!authority?.auth_name || !authority.auth_code)
      throw new CannotRun(`${file}: the tile index names no coordinate system`);
    const from = `${authority.auth_name}:${authority.auth_code}`;
    const rows = await db.all<Record<string, unknown>>(
      `SELECT * EXCLUDE (geom), ST_AsGeoJSON(ST_Transform(geom, ${sqlString(from)}, 'EPSG:7131', always_xy := true)) AS tile_geojson ` +
        `FROM ST_Read(${sqlString(source)})`
    );
    const tiles: TileOutline[] = [];
    for (const { tile_geojson, ...row } of rows) {
      const geometry = JSON.parse(String(tile_geojson)) as {
        type: string;
        coordinates: number[][][] | number[][][][];
      };
      const polygons =
        geometry.type === 'Polygon'
          ? [geometry.coordinates as number[][][]]
          : geometry.type === 'MultiPolygon'
            ? (geometry.coordinates as number[][][][])
            : [];
      const rawName = pick(row, NAME_COLUMNS);
      if (rawName === undefined || String(rawName).trim() === '')
        throw new CannotRun(
          `${file}: a tile has no name (looked for ${NAME_COLUMNS.join(', ')}); ` +
            `columns found: ${Object.keys(row).join(', ') || 'none'}`
        );
      const rawSize = pick(row, SIZE_COLUMNS);
      const size =
        typeof rawSize === 'number'
          ? rawSize
          : String(rawSize ?? '').trim() === ''
            ? NaN
            : Number(rawSize);
      for (const polygon of polygons) {
        const outer = polygon[0].slice(0, -1).map((p): Pt => [p[0], p[1]]);
        tiles.push({
          name: basename(String(rawName)),
          bytes: Number.isFinite(size) ? size : null,
          ring7131: outer
        });
      }
    }
    if (tiles.length > 0 && tiles.every((t) => t.bytes === null)) {
      console.error(
        `${file}: no tile has a size (looked for ${SIZE_COLUMNS.join(', ')}); ` +
          `columns found: ${Object.keys(rows[0])
            .filter((k) => k !== 'tile_geojson')
            .join(', ')}`
      );
    }
    return tiles;
  } finally {
    db.close();
  }
}

/** Sizes from a side file: a tile name and its bytes per line; blank lines and `#` lines skipped. */
export function parseSizes(text: string): Map<string, number> {
  const sizes = new Map<string, number>();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length !== 2 || !/^\d+$/.test(parts[1]))
      throw new CannotRun(`sizes file: not a tile name and a whole number of bytes: ${trimmed}`);
    sizes.set(parts[0], Number(parts[1]));
  }
  return sizes;
}

/** The tiles with the size the side file gives their name; a tile it does not name keeps its own. */
export function withSizes(tiles: TileOutline[], sizes: Map<string, number>): TileOutline[] {
  return tiles.map((tile) => ({ ...tile, bytes: sizes.get(tile.name) ?? tile.bytes }));
}
