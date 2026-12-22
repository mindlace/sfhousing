// The ground grid as terrain.pmtiles: elevation tiles in the Terrarium encoding, lossless WebP,
// zoom 10 to 15, that MapLibre draws the ground from. Not in GROUND_CODE_PATHS: drawing tiles does
// not change the locked surface.
import { Compression, PMTiles, TileType } from 'pmtiles';
import sharp from 'sharp';
import type { GroundGrid } from '../../../src/lib/data/ground-codec.js';
import { NodeFileSource } from '../pmtiles-file.js';
import { writePmtiles, type PmtilesTile } from '../pmtiles-write.js';

const TILE_PIXELS = 256;
const MAX_ZOOM = 15;
const MIN_ZOOM = 10;
/** The Terrarium offset, 32768 m, in decimetres. */
const OFFSET_DM = 327680;

/** The next zoom out: 2 x 2 means, grown to whole 256 px tiles by holding the edge. */
export function halveGrid(g: GroundGrid): GroundGrid {
  const start = (at: number) => Math.floor(at / 2 / TILE_PIXELS) * TILE_PIXELS;
  const end = (at: number) => Math.ceil(at / 2 / TILE_PIXELS) * TILE_PIXELS;
  const [x0, y0] = [start(g.x0), start(g.y0)];
  const width = end(g.x0 + g.width) - x0;
  const height = end(g.y0 + g.height) - y0;
  const column = (x: number) => Math.min(Math.max(x - g.x0, 0), g.width - 1);
  const row = (y: number) => Math.min(Math.max(y - g.y0, 0), g.height - 1) * g.width;
  const dm = new Int16Array(width * height);
  for (let j = 0; j < height; j++) {
    const north = row(2 * (y0 + j));
    const south = row(2 * (y0 + j) + 1);
    for (let i = 0; i < width; i++) {
      const west = column(2 * (x0 + i));
      const east = column(2 * (x0 + i) + 1);
      const sum = g.dm[north + west] + g.dm[north + east] + g.dm[south + west] + g.dm[south + east];
      dm[j * width + i] = Math.round(sum / 4);
    }
  }
  return { x0, y0, width, height, dm };
}

/** Terrarium: v = metres + 32768; red v / 256, green v mod 256, blue the fraction x 256. */
export function terrariumRgb(dm: Int16Array): Uint8Array {
  const rgb = new Uint8Array(dm.length * 3);
  for (let i = 0; i < dm.length; i++) {
    const v = dm[i] + OFFSET_DM;
    const metres = Math.floor(v / 10);
    rgb[3 * i] = metres >> 8;
    rgb[3 * i + 1] = metres & 0xff;
    rgb[3 * i + 2] = Math.round(((v % 10) * 256) / 10);
  }
  return rgb;
}

/** The decimetres of Terrarium pixels, to the nearest. */
function decimetresOf(rgb: Uint8Array): Int16Array {
  const dm = new Int16Array(rgb.length / 3);
  for (let i = 0; i < dm.length; i++) {
    const metres = rgb[3 * i] * 256 + rgb[3 * i + 1] + rgb[3 * i + 2] / 256;
    dm[i] = Math.round(metres * 10 - OFFSET_DM);
  }
  return dm;
}

/** One tile's samples, by its place in the grid's own zoom. */
export function tileSamples(g: GroundGrid, x: number, y: number): Int16Array {
  const dm = new Int16Array(TILE_PIXELS * TILE_PIXELS);
  const west = x * TILE_PIXELS - g.x0;
  for (let j = 0; j < TILE_PIXELS; j++) {
    const from = (y * TILE_PIXELS - g.y0 + j) * g.width + west;
    dm.set(g.dm.subarray(from, from + TILE_PIXELS), j * TILE_PIXELS);
  }
  return dm;
}

/** The [x, y] of every tile of a grid of whole tiles, in its own zoom. */
export function gridTiles(g: GroundGrid): [number, number][] {
  const tiles: [number, number][] = [];
  for (let y = g.y0; y < g.y0 + g.height; y += TILE_PIXELS)
    for (let x = g.x0; x < g.x0 + g.width; x += TILE_PIXELS)
      tiles.push([x / TILE_PIXELS, y / TILE_PIXELS]);
  return tiles;
}

/** West, south, east, north of a zoom 15 grid, in degrees. */
export function gridBounds(g: GroundGrid): [number, number, number, number] {
  const world = 2 ** MAX_ZOOM * TILE_PIXELS;
  const lng = (x: number) => (x / world) * 360 - 180;
  const lat = (y: number) =>
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI;
  return [lng(g.x0), lat(g.y0 + g.height), lng(g.x0 + g.width), lat(g.y0)];
}

const webpOf = (dm: Int16Array): Promise<Buffer> =>
  sharp(terrariumRgb(dm), { raw: { width: TILE_PIXELS, height: TILE_PIXELS, channels: 3 } })
    .webp({ lossless: true, effort: 6 })
    .toBuffer();

/** Writes the archive of `g`, a zoom 15 grid of whole tiles, zoom by zoom. */
export async function writeTerrain(
  g: GroundGrid,
  file: string
): Promise<{ tiles: number; bytes: number }> {
  if ([g.x0, g.y0, g.width, g.height].some((v) => v % TILE_PIXELS !== 0))
    throw new Error(`terrain: the ground grid is not whole ${TILE_PIXELS} px tiles`);
  const tiles: PmtilesTile[] = [];
  let level = g;
  for (let z = MAX_ZOOM; z >= MIN_ZOOM; z--) {
    if (z < MAX_ZOOM) level = halveGrid(level);
    const grid = level;
    tiles.push(
      ...(await Promise.all(
        gridTiles(grid).map(async ([x, y]) => ({
          z,
          x,
          y,
          data: await webpOf(tileSamples(grid, x, y))
        }))
      ))
    );
  }
  const [west, south, east, north] = gridBounds(g);
  const { bytes } = writePmtiles(file, tiles, {
    metadata: { name: 'terrain', encoding: 'terrarium' },
    bounds: [west, south, east, north],
    center: [(west + east) / 2, (south + north) / 2, MIN_ZOOM],
    tileType: TileType.Webp,
    tileCompression: Compression.None
  });
  return { tiles: tiles.length, bytes };
}

/** One tile's samples in decimetres, decoded from the archive. */
export async function readTerrainTile(
  file: string,
  z: number,
  x: number,
  y: number
): Promise<Int16Array> {
  const got = await new PMTiles(new NodeFileSource(file)).getZxy(z, x, y);
  if (!got) throw new Error(`${file}: no tile ${z}/${x}/${y}`);
  const { data, info } = await sharp(new Uint8Array(got.data))
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3 || info.width !== TILE_PIXELS || info.height !== TILE_PIXELS)
    throw new Error(`${file}: tile ${z}/${x}/${y} is not ${TILE_PIXELS} px of red, green, blue`);
  return decimetresOf(data);
}
