// The ground grid as terrain.pmtiles: elevation tiles in the Terrarium encoding, lossless WebP,
// zoom 8 to 15, that MapLibre draws the ground from. Not in GROUND_CODE_PATHS: drawing tiles does
// not change the locked surface.
import { Compression, PMTiles, TileType } from 'pmtiles';
import sharp from 'sharp';
import type { GroundGrid } from '../../../src/lib/data/ground-codec.js';
import { GROUND } from '../../ground-config.js';
import { NodeFileSource } from '../pmtiles-file.js';
import { writePmtiles, type PmtilesTile } from '../pmtiles-write.js';

const TILE_PIXELS = 256;
const MAX_ZOOM = 15;
const MIN_ZOOM = 8;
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

/**
 * `level`, with the pixels off the city's grid `g` taken from `far`, bilinear between its samples
 * and held at its edge. `across` is the samples of `g` in a pixel, `farAcross` in one of `far`'s.
 * Whole zoom 15 tiles end between pixels at every zoom drawn, so no pixel is part of each.
 */
function withFar(
  level: GroundGrid,
  g: GroundGrid,
  across: number,
  far: GroundGrid,
  farAcross: number
): GroundGrid {
  const { x0, y0, width, height } = level;
  const dm = level.dm.slice();
  /** Each pixel's two samples of `far` on one axis and how far it is to the second. */
  const reads = (from: number, count: number, first: number, size: number) =>
    Array.from({ length: count }, (_, i) => {
      const at = ((from + i + 0.5) * across) / farAcross - 0.5 - first;
      const held = Math.min(Math.max(at, 0), size - 1);
      const low = Math.floor(held);
      return { low, high: Math.min(low + 1, size - 1), share: held - low };
    });
  const columns = reads(x0, width, far.x0, far.width);
  const rows = reads(y0, height, far.y0, far.height);
  const [west, east] = [g.x0 / across - x0, (g.x0 + g.width) / across - x0];
  const [north, south] = [g.y0 / across - y0, (g.y0 + g.height) / across - y0];
  for (let j = 0; j < height; j++) {
    const upper = rows[j].low * far.width;
    const lower = rows[j].high * far.width;
    for (let i = 0; i < width; i++) {
      if (j >= north && j < south && i >= west && i < east) continue;
      const { low, high, share } = columns[i];
      const above = far.dm[upper + low] * (1 - share) + far.dm[upper + high] * share;
      const below = far.dm[lower + low] * (1 - share) + far.dm[lower + high] * share;
      dm[j * width + i] = Math.round(above * (1 - rows[j].share) + below * rows[j].share);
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
export function gridTiles(g: Omit<GroundGrid, 'dm'>): [number, number][] {
  const tiles: [number, number][] = [];
  for (let y = g.y0; y < g.y0 + g.height; y += TILE_PIXELS)
    for (let x = g.x0; x < g.x0 + g.width; x += TILE_PIXELS)
      tiles.push([x / TILE_PIXELS, y / TILE_PIXELS]);
  return tiles;
}

/** West, south, east, north of a zoom 15 grid, in degrees. */
export function gridBounds(g: Omit<GroundGrid, 'dm'>): [number, number, number, number] {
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

/**
 * Writes the archive of `g`, a zoom 15 grid of whole tiles, zoom by zoom. Its tiles past the edge
 * of `g` hold `far`, the ground on GROUND.far's zoom; with none, the edge itself, drawn on.
 */
export async function writeTerrain(
  g: GroundGrid,
  far: GroundGrid | null,
  file: string
): Promise<{ tiles: number; bytes: number }> {
  if ([g.x0, g.y0, g.width, g.height].some((v) => v % TILE_PIXELS !== 0))
    throw new Error(`terrain: the ground grid is not whole ${TILE_PIXELS} px tiles`);
  const tiles: PmtilesTile[] = [];
  let level = g;
  let farLevel = far;
  for (let z = MAX_ZOOM; z >= MIN_ZOOM; z--) {
    if (z < MAX_ZOOM) level = halveGrid(level);
    if (farLevel && z < GROUND.far.zoom) farLevel = halveGrid(farLevel);
    const farAcross = 2 ** (MAX_ZOOM - Math.min(z, GROUND.far.zoom));
    const grid =
      farLevel && z < MAX_ZOOM
        ? withFar(level, g, 2 ** (MAX_ZOOM - z), farLevel, farAcross)
        : level;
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
