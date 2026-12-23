// The ground as the map draws it far off. MapLibre covers the distance with coarse terrain tiles:
// each pixel is a mean of the grid's, and the mesh over them has its corners where four meet. A
// cliff becomes a slope, well under the grid at its top.
import type { GroundGrid } from '$lib/data/ground-codec';

/** A far pixel is this many samples across: zoom 11's, the coarsest drawn in the city from zoom 12. */
const SAMPLES = 16;
/** mesh-grid.ts units a far pixel. */
const PIXEL_UNITS = SAMPLES * 2 ** 5;

/** The mesh's corners: where they start, in far pixels of the world, and each one's height. */
interface Far {
  x0: number;
  y0: number;
  width: number;
  height: number;
  metres: Float32Array;
}

const held = new WeakMap<GroundGrid, Far>();

/** The mean of the samples in each far pixel the grid touches. */
function pixelsOf(g: GroundGrid): Far {
  const x0 = Math.floor(g.x0 / SAMPLES);
  const y0 = Math.floor(g.y0 / SAMPLES);
  const width = Math.ceil((g.x0 + g.width) / SAMPLES) - x0;
  const height = Math.ceil((g.y0 + g.height) / SAMPLES) - y0;
  const sums = new Float64Array(width * height);
  const counts = new Uint32Array(width * height);
  const firstEnd = (x0 + 1) * SAMPLES - g.x0;
  for (let j = 0; j < g.height; j++) {
    const row = j * g.width;
    let at = (Math.floor((g.y0 + j) / SAMPLES) - y0) * width;
    for (let i = 0, end = firstEnd; i < g.width; end += SAMPLES, at++) {
      const last = Math.min(end, g.width);
      counts[at] += last - i;
      let sum = 0;
      for (; i < last; i++) sum += g.dm[row + i];
      sums[at] += sum;
    }
  }
  return { x0, y0, width, height, metres: Float32Array.from(sums, (s, k) => s / counts[k] / 10) };
}

function farOf(g: GroundGrid): Far {
  const known = held.get(g);
  if (known) return known;
  const pixels = pixelsOf(g);
  const width = pixels.width + 1;
  const height = pixels.height + 1;
  const metres = new Float32Array(width * height);
  const at = (i: number, j: number) =>
    pixels.metres[
      Math.min(Math.max(j, 0), pixels.height - 1) * pixels.width +
        Math.min(Math.max(i, 0), pixels.width - 1)
    ];
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++)
      metres[j * width + i] = (at(i - 1, j - 1) + at(i, j - 1) + at(i - 1, j) + at(i, j)) / 4;
  const far = { x0: pixels.x0, y0: pixels.y0, width, height, metres };
  held.set(g, far);
  return far;
}

/** The far ground at a place in mesh-grid.ts units, metres; held at the edge past the grid. */
export function farGroundM(g: GroundGrid, gx: number, gy: number): number {
  const { x0, y0, width, height, metres } = farOf(g);
  const i = Math.min(Math.max(gx / PIXEL_UNITS - x0, 0), width - 1);
  const j = Math.min(Math.max(gy / PIXEL_UNITS - y0, 0), height - 1);
  const west = Math.floor(i);
  const north = Math.floor(j) * width;
  const east = Math.min(west + 1, width - 1);
  const south = Math.min(north + width, (height - 1) * width);
  const top = metres[north + west] + (metres[north + east] - metres[north + west]) * (i - west);
  const bottom = metres[south + west] + (metres[south + east] - metres[south + west]) * (i - west);
  return top + (bottom - top) * (j - Math.floor(j));
}
