/**
 * The ground grid: heights the pipeline writes and the page reads. Runs in a worker, so no imports.
 *
 * Bytes, little endian: `SFHG`, u32 version, u32 x0, y0, width, height; then one u16 a sample, all
 * low bytes then all high bytes, not compressed. The u16 is the zigzag of the sample minus its
 * prediction (west + north - north-west; west on the first row, north in the first column), taken
 * modulo 2^16.
 */

/** A sample is the centre of one Web Mercator zoom 15 pixel of a 256 px tile. (x0, y0) is the
 * global pixel index of the north-west sample; rows run north to south; decimetres NAVD88. */
export interface GroundGrid {
  x0: number;
  y0: number;
  width: number;
  height: number;
  dm: Int16Array;
}

const MAGIC = [0x53, 0x46, 0x48, 0x47]; // SFHG
const VERSION = 1;
const HEADER_BYTES = 24;
/** Pixels across the world at zoom 15. */
const WORLD_PIXELS = 2 ** 23;

function prediction(dm: Int16Array, width: number, i: number): number {
  if (i < width) return i === 0 ? 0 : dm[i - 1];
  if (i % width === 0) return dm[i - width];
  return dm[i - 1] + dm[i - width] - dm[i - width - 1];
}

export function encodeGround(g: GroundGrid): Uint8Array {
  const n = g.width * g.height;
  if (g.dm.length !== n) {
    throw new Error(`ground grid length ${g.dm.length} is not ${g.width} x ${g.height}`);
  }
  const bytes = new Uint8Array(HEADER_BYTES + 2 * n);
  const view = new DataView(bytes.buffer);
  bytes.set(MAGIC);
  [VERSION, g.x0, g.y0, g.width, g.height].forEach((v, k) => view.setUint32(4 + 4 * k, v, true));
  for (let i = 0; i < n; i++) {
    const delta = ((g.dm[i] - prediction(g.dm, g.width, i)) << 16) >> 16;
    const zigzag = ((delta << 1) ^ (delta >> 15)) & 0xffff;
    bytes[HEADER_BYTES + i] = zigzag & 0xff;
    bytes[HEADER_BYTES + n + i] = zigzag >> 8;
  }
  return bytes;
}

export function decodeGround(bytes: Uint8Array): GroundGrid {
  if (bytes.length < HEADER_BYTES) throw new Error(`ground grid length ${bytes.length} is short`);
  if (MAGIC.some((v, k) => bytes[k] !== v)) throw new Error('not a ground grid');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [version, x0, y0, width, height] = [4, 8, 12, 16, 20].map((at) => view.getUint32(at, true));
  if (version !== VERSION) throw new Error(`ground grid version ${version} is not ${VERSION}`);
  const n = width * height;
  if (bytes.length !== HEADER_BYTES + 2 * n) {
    throw new Error(`ground grid length ${bytes.length} does not hold ${width} x ${height}`);
  }
  const dm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const zigzag = bytes[HEADER_BYTES + i] | (bytes[HEADER_BYTES + n + i] << 8);
    // the Int16Array wraps the sum back modulo 2^16
    dm[i] = prediction(dm, width, i) + ((zigzag >>> 1) ^ -(zigzag & 1));
  }
  return { x0, y0, width, height, dm };
}

/** A position in sample units: (0, 0) is the north-west sample, i east, j south. */
function sampleAt(g: GroundGrid, lng: number, lat: number): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const px = ((lng + 180) / 360) * WORLD_PIXELS;
  const py = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD_PIXELS;
  return [px - g.x0 - 0.5, py - g.y0 - 0.5];
}

function bilinearM(g: GroundGrid, i: number, j: number): number {
  const ci = Math.min(Math.max(i, 0), g.width - 1);
  const cj = Math.min(Math.max(j, 0), g.height - 1);
  const west = Math.floor(ci);
  const north = Math.floor(cj);
  const east = Math.min(west + 1, g.width - 1);
  const south = Math.min(north + 1, g.height - 1);
  const at = (x: number, y: number) => g.dm[y * g.width + x];
  const top = at(west, north) + (at(east, north) - at(west, north)) * (ci - west);
  const bottom = at(west, south) + (at(east, south) - at(west, south)) * (ci - west);
  return (top + (bottom - top) * (cj - north)) / 10;
}

/** The height in metres at a place, held at the edge past the grid. */
export function groundAt(g: GroundGrid, lng: number, lat: number): number {
  return bilinearM(g, ...sampleAt(g, lng, lat));
}

/** The area centroid of a ring, or the mean of its points when it encloses nothing. */
function centroid(ring: [number, number][]): [number, number] {
  const [oi, oj] = ring[0];
  let area = 0;
  let ci = 0;
  let cj = 0;
  let si = 0;
  let sj = 0;
  ring.forEach(([ai, aj], k) => {
    const [bi, bj] = ring[(k + 1) % ring.length];
    const cross = (ai - oi) * (bj - oj) - (bi - oi) * (aj - oj);
    area += cross;
    ci += (ai - oi + (bi - oi)) * cross;
    cj += (aj - oj + (bj - oj)) * cross;
    si += ai;
    sj += aj;
  });
  if (area === 0) return [si / ring.length, sj / ring.length];
  return [oi + ci / (3 * area), oj + cj / (3 * area)];
}

/**
 * The median and lowest of the samples inside a footprint (rings of [lng, lat], even-odd), or the
 * height at the outer ring's centroid when no sample is inside.
 */
export function groundUnder(g: GroundGrid, rings: number[][][]): { medianM: number; minM: number } {
  const projected = rings.map((ring) => ring.map(([lng, lat]) => sampleAt(g, lng, lat)));
  let north = Infinity;
  let south = -Infinity;
  for (const ring of projected) {
    for (const [, j] of ring) {
      north = Math.min(north, j);
      south = Math.max(south, j);
    }
  }
  const inside: number[] = [];
  for (let j = Math.max(0, Math.ceil(north)); j <= Math.min(g.height - 1, south); j++) {
    const crossings: number[] = [];
    for (const ring of projected) {
      ring.forEach(([ai, aj], k) => {
        const [bi, bj] = ring[(k + 1) % ring.length];
        if (aj <= j !== bj <= j) crossings.push(ai + ((j - aj) * (bi - ai)) / (bj - aj));
      });
    }
    crossings.sort((a, b) => a - b);
    for (let k = 0; k + 1 < crossings.length; k += 2) {
      const from = Math.max(0, Math.ceil(crossings[k]));
      for (let i = from; i < Math.min(g.width, crossings[k + 1]); i++) {
        inside.push(g.dm[j * g.width + i]);
      }
    }
  }
  if (inside.length === 0) {
    const heightM = bilinearM(g, ...centroid(projected[0]));
    return { medianM: heightM, minM: heightM };
  }
  inside.sort((a, b) => a - b);
  const half = inside.length >> 1;
  const median = inside.length % 2 ? inside[half] : (inside[half - 1] + inside[half]) / 2;
  return { medianM: median / 10, minM: inside[0] / 10 };
}
