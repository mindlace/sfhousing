// The ground as the map draws it far off. MapLibre covers the distance with coarse terrain tiles:
// each pixel is a mean of the grid's, and the mesh over them has its corners where four meet. A
// cliff becomes a slope, well under the grid at its top.
//
// A terrain tile is drawn from the level below its zoom; one of zoom 8 draws level 8, the source's
// lowest, with two pixels a square. From zoom 12 all three coarse levels are drawn under the city:
// - Level 9 in a view along the city from its edge, or a steeply tilted one.
// - Level 8 in a low window at a steep pitch; with two pixels a square under about 400 px high.
// - Level 8 in any view while its tiles load: MapLibre always loads the source's lowest level, and
//   draws the finest loaded one over a place that lacks its own.
// So all three are held here, and none can go. A tile of zoom 7 or less has no heights and is drawn
// at sea level: a gap there, far off, is accepted. Past the grid's edge the drawn ground is not the
// edge held here, but no building of the city stands near enough to meet that. The mesh worker
// makes the far ground and sends it with the grid.
import type { GroundGrid } from '$lib/data/ground-codec';

/** A pixel of level 11 is this many samples across. */
const SAMPLES = 16;
/** mesh-grid.ts units a level 11 pixel. */
const PIXEL_UNITS = SAMPLES * 2 ** 5;
/** The levels under level 11, down to the source's lowest: 10, 9 and 8. */
const COARSER_LEVELS = 3;
/** A tile of the source is this many pixels across. */
const TILE_PIXELS = 256;

/** Corners of squares by their place in the world, `width` a row, and the height of each. */
export interface FarGround {
  x0: number;
  y0: number;
  width: number;
  height: number;
  metres: Float32Array;
}
/** Pixels: the samples of the grid in each, summed in decimetres and counted. */
interface Pixels extends Omit<FarGround, 'metres'> {
  sums: Float64Array;
  counts: Float64Array;
}

const held = new WeakMap<GroundGrid, FarGround>();

/** The level 11 pixels the grid touches. */
function pixelsOf(g: GroundGrid): Pixels {
  const x0 = Math.floor(g.x0 / SAMPLES);
  const y0 = Math.floor(g.y0 / SAMPLES);
  const width = Math.ceil((g.x0 + g.width) / SAMPLES) - x0;
  const height = Math.ceil((g.y0 + g.height) / SAMPLES) - y0;
  const sums = new Float64Array(width * height);
  const counts = new Float64Array(width * height);
  const firstEnd = (x0 + 1) * SAMPLES - g.x0;
  const { dm } = g;
  for (let j = 0; j < g.height; j++) {
    const row = j * g.width;
    const rowEnd = row + g.width;
    let at = (Math.floor((g.y0 + j) / SAMPLES) - y0) * width;
    for (let i = row, end = row + firstEnd; i < rowEnd; end += SAMPLES, at++) {
      const last = Math.min(end, rowEnd);
      counts[at] += last - i;
      let sum = 0;
      for (; i < last; i++) sum = (sum + dm[i]) | 0;
      sums[at] += sum;
    }
  }
  return { x0, y0, width, height, sums, counts };
}

/** The next level out: four pixels in one. */
function halved(p: Pixels): Pixels {
  const x0 = p.x0 >> 1;
  const y0 = p.y0 >> 1;
  const width = ((p.x0 + p.width + 1) >> 1) - x0;
  const height = ((p.y0 + p.height + 1) >> 1) - y0;
  const sums = new Float64Array(width * height);
  const counts = new Float64Array(width * height);
  for (let j = 0, from = 0; j < p.height; j++)
    for (let i = 0; i < p.width; i++, from++) {
      const to = (((p.y0 + j) >> 1) - y0) * width + ((p.x0 + i) >> 1) - x0;
      sums[to] += p.sums[from];
      counts[to] += p.counts[from];
    }
  return { x0, y0, width, height, sums, counts };
}

/**
 * The mesh over the pixels, `step` of them a square; held at the edge past them. A tile whose
 * neighbour is drawn at another level holds the pixels at its own edge, so a corner between tiles
 * is the lowest any of them gives it.
 */
function meshOf(p: Pixels, step: number): FarGround {
  const metres = Float32Array.from(p.sums, (sum, k) => sum / p.counts[k] / 10);
  const row = (y: number) => Math.min(Math.max(y - p.y0, 0), p.height - 1) * p.width;
  const column = (x: number) => Math.min(Math.max(x - p.x0, 0), p.width - 1);
  const x0 = Math.floor(p.x0 / step);
  const y0 = Math.floor(p.y0 / step);
  const width = Math.ceil((p.x0 + p.width) / step) - x0 + 1;
  const height = Math.ceil((p.y0 + p.height) / step) - y0 + 1;
  const corners = new Float32Array(width * height);
  for (let j = 0, at = 0; j < height; j++) {
    const y = (y0 + j) * step;
    const [north, south] = [row(y - 1), row(y)];
    for (let i = 0; i < width; i++, at++) {
      const x = (x0 + i) * step;
      const [west, east] = [column(x - 1), column(x)];
      const nw = metres[north + west];
      const ne = metres[north + east];
      const sw = metres[south + west];
      const se = metres[south + east];
      const between = x % TILE_PIXELS === 0;
      if (y % TILE_PIXELS !== 0)
        corners[at] = between ? Math.min(nw + sw, ne + se) / 2 : (nw + ne + sw + se) / 4;
      else corners[at] = between ? Math.min(nw, ne, sw, se) : Math.min(nw + ne, sw + se) / 2;
    }
  }
  return { x0, y0, width, height, metres: corners };
}

/** The mesh's height, `x` and `y` in its squares: two triangles each, split north-west to south-east. */
function meshM(mesh: FarGround, x: number, y: number): number {
  const { width, height, metres } = mesh;
  const i = Math.min(Math.max(x - mesh.x0, 0), width - 1);
  const j = Math.min(Math.max(y - mesh.y0, 0), height - 1);
  const west = Math.min(Math.floor(i), width - 2);
  const north = Math.min(Math.floor(j), height - 2) * width;
  const [u, v] = [i - west, j - north / width];
  const nw = metres[north + west];
  const se = metres[north + width + west + 1];
  const third = v >= u ? metres[north + width + west] : metres[north + west + 1];
  return v >= u
    ? nw + (third - nw) * v + (se - third) * u
    : nw + (third - nw) * u + (se - third) * v;
}

/**
 * Level 11's mesh with each corner at the lowest any of the meshes has there. The coarser meshes
 * are flat over each of its triangles, so between corners it is under all of them too.
 */
export function farGround(g: GroundGrid): FarGround {
  const known = held.get(g);
  if (known) return known;
  const pixels = pixelsOf(g);
  const far = meshOf(pixels, 1);
  let outer = pixels;
  for (let round = 1; round <= COARSER_LEVELS; round++) {
    outer = halved(outer);
    for (const step of [1, 2]) {
      const mesh = meshOf(outer, step);
      const squares = 2 ** round * step;
      for (let j = 0, at = 0; j < far.height; j++)
        for (let i = 0; i < far.width; i++, at++)
          far.metres[at] = Math.min(
            far.metres[at],
            meshM(mesh, (far.x0 + i) / squares, (far.y0 + j) / squares)
          );
    }
  }
  held.set(g, far);
  return far;
}

/** Gives a grid the far ground another thread made of it. */
export const holdFarGround = (g: GroundGrid, far: FarGround): void => void held.set(g, far);

/** The lowest far ground at a place in mesh-grid.ts units, metres; held at the edge past the grid. */
export function farGroundM(g: GroundGrid, gx: number, gy: number): number {
  return meshM(farGround(g), gx / PIXEL_UNITS, gy / PIXEL_UNITS);
}
