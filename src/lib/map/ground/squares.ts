// World-fixed squares over the ground grid, small where the ground bends. Worker-safe.
//
// Positions here are in samples: x east and y north from the grid's north-west sample, so the
// samples are the whole numbers and y is negative on the grid. A cell is the square between four
// samples, named by its south-west one.
import type { GroundGrid } from '$lib/data/ground-codec';

export const SHEET_EDGE_M = 32;
/**
 * The most the ground in a square may stray from a plane, highest to lowest. A triangle whose
 * corners are on the ground in that square is then never further than this off the ground. A
 * square of one cell is not cut again however it bends: a triangle in it can be off by a quarter
 * of its twist, how far its fourth corner is from the plane of the others.
 */
export const SQUARE_GAP_M = 1;
/** Pixels across the world at zoom 15, as the codec's. */
const WORLD_PIXELS = 2 ** 23;
/** A sample's spacing at San Francisco's latitude. */
const SAMPLE_M = 3.78;
/** The largest square's side in samples, a power of two: 8. */
const BLOCK = 2 ** Math.floor(Math.log2(SHEET_EDGE_M / SAMPLE_M));

function toSamples(g: GroundGrid, lng: number, lat: number): [x: number, y: number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  const px = ((lng + 180) / 360) * WORLD_PIXELS;
  const py = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * WORLD_PIXELS;
  return [px - g.x0 - 0.5, g.y0 + 0.5 - py];
}

/** A corner this near a line between samples is moved off it, by a little more each way. */
const ON_LINE = 1e-6;
const offLine = (v: number, by: number) => {
  const line = Math.round(v);
  return Math.abs(v - line) < by ? line + by : v;
};

/**
 * Where a ring's corner is. One on a line between samples is taken as some micrometres past it,
 * by other amounts in x and y, so that no corner is on a line and no edge runs along one or
 * through a sample.
 */
export function cornerSamples(g: GroundGrid, lng: number, lat: number): [x: number, y: number] {
  const [x, y] = toSamples(g, lng, lat);
  return [offLine(x, ON_LINE), offLine(y, ON_LINE * 1.618034)];
}

export function fromSamples(g: GroundGrid, x: number, y: number): [lng: number, lat: number] {
  const px = x + g.x0 + 0.5;
  const py = g.y0 + 0.5 - y;
  return [
    (px / WORLD_PIXELS) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / WORLD_PIXELS))) * 180) / Math.PI
  ];
}

/** A sample's height in metres, held at the edge past the grid. */
export function sampleM(g: GroundGrid, x: number, y: number): number {
  const i = Math.min(Math.max(x, 0), g.width - 1);
  const j = Math.min(Math.max(-y, 0), g.height - 1);
  return g.dm[j * g.width + i] / 10;
}

/** Whether the samples of a square leave their best plane by more than SQUARE_GAP_M in all. */
function bends(g: GroundGrid, x: number, y: number, size: number): boolean {
  const half = size / 2;
  let slopeX = 0;
  let slopeY = 0;
  let spread = 0;
  for (let j = 0; j <= size; j++)
    for (let i = 0; i <= size; i++) {
      const z = sampleM(g, x + i, y + j);
      slopeX += z * (i - half);
      slopeY += z * (j - half);
      spread += (i - half) ** 2;
    }
  slopeX /= spread;
  slopeY /= spread;
  let low = Infinity;
  let high = -Infinity;
  for (let j = 0; j <= size; j++)
    for (let i = 0; i <= size; i++) {
      const off = sampleM(g, x + i, y + j) - slopeX * i - slopeY * j;
      low = Math.min(low, off);
      high = Math.max(high, off);
    }
  return high - low > SQUARE_GAP_M;
}

/** The squares of one grid. They depend on the grid alone, so every sheet and edge agrees. */
export class Squares {
  readonly #grid: GroundGrid;
  /** Per block of BLOCK cells a side: the side of the square each of its cells is in. */
  readonly #blocks = new Map<number, Uint8Array>();
  #lastKey = NaN;
  #last: Uint8Array = new Uint8Array(0);

  constructor(g: GroundGrid) {
    this.#grid = g;
  }

  /** The side, in samples, of the square a cell is in. Its corner is at multiples of it. */
  sizeAt(cellX: number, cellY: number): number {
    const x = Math.floor(cellX / BLOCK);
    const y = Math.floor(cellY / BLOCK);
    const key = y * 2 ** 26 + x;
    if (key !== this.#lastKey) {
      let block = this.#blocks.get(key);
      if (!block) {
        block = new Uint8Array(BLOCK * BLOCK);
        this.#fill(block, x * BLOCK, y * BLOCK, 0, 0, BLOCK);
        this.#blocks.set(key, block);
      }
      this.#lastKey = key;
      this.#last = block;
    }
    return this.#last[(cellY - y * BLOCK) * BLOCK + cellX - x * BLOCK];
  }

  #fill(block: Uint8Array, x: number, y: number, i: number, j: number, size: number): void {
    if (size > 1 && bends(this.#grid, x + i, y + j, size)) {
      const half = size / 2;
      for (const [di, dj] of [
        [0, 0],
        [half, 0],
        [0, half],
        [half, half]
      ])
        // prettier-ignore
        this.#fill(block, x, y, i + di, j + dj, half);
      return;
    }
    for (let row = j; row < j + size; row++)
      block.fill(size, row * BLOCK + i, row * BLOCK + i + size);
  }

  /** The square a cell is in, as one number. */
  keyAt(cellX: number, cellY: number): number {
    const size = this.sizeAt(cellX, cellY);
    return Math.floor(cellY / size) * size * 2 ** 26 + Math.floor(cellX / size) * size;
  }

  /** The squares with a cell in [x0, x1] by [y0, y1], and some past it, block by block. */
  *within(x0: number, y0: number, x1: number, y1: number): Generator<Square> {
    const from = (v: number) => Math.floor(v / BLOCK) * BLOCK;
    for (let by = from(y0); by <= y1; by += BLOCK)
      for (let bx = from(x0); bx <= x1; bx += BLOCK)
        for (let j = 0; j < BLOCK; j++)
          for (let i = 0; i < BLOCK;) {
            const size = this.sizeAt(bx + i, by + j);
            if (j % size === 0) yield { x: bx + i, y: by + j, size };
            i += size;
          }
  }
}

export interface Square {
  /** The south-west sample. */
  x: number;
  y: number;
  size: number;
}

const byGrid = new WeakMap<GroundGrid, Squares>();

export function squaresOf(g: GroundGrid): Squares {
  let squares = byGrid.get(g);
  if (!squares) byGrid.set(g, (squares = new Squares(g)));
  return squares;
}

/** A place where an edge passes from one square to the next. */
export interface Crossing {
  lng: number;
  lat: number;
  /** In samples: one of the two is whole, exactly. */
  x: number;
  y: number;
  /** A cell of the square it passes into. */
  cellX: number;
  cellY: number;
}

/**
 * Where an edge passes between squares, in order from `a`. The places are worked out with the ends
 * in one fixed order, so they are the same, to the bit, from either end.
 */
export function crossings(g: GroundGrid, a: readonly number[], b: readonly number[]): Crossing[] {
  if (b[0] < a[0] || (b[0] === a[0] && b[1] < a[1])) {
    const back = crossings(g, b, a);
    const [startX, startY] = cornerSamples(g, b[0], b[1]);
    // the cell passed into is, the other way, the one passed out of
    return back
      .map((c, i) => ({
        ...c,
        cellX: i ? back[i - 1].cellX : Math.floor(startX),
        cellY: i ? back[i - 1].cellY : Math.floor(startY)
      }))
      .reverse();
  }
  const [ax, ay] = cornerSamples(g, a[0], a[1]);
  const [bx, by] = cornerSamples(g, b[0], b[1]);
  const squares = squaresOf(g);
  let cellX = Math.floor(ax);
  let cellY = Math.floor(ay);
  const [endX, endY] = [Math.floor(bx), Math.floor(by)];
  const [stepX, stepY] = [Math.sign(endX - cellX), Math.sign(endY - cellY)];
  const out: Crossing[] = [];
  let key = squares.keyAt(cellX, cellY);
  while (cellX !== endX || cellY !== endY) {
    const lineX = cellX + (stepX > 0 ? 1 : 0);
    const lineY = cellY + (stepY > 0 ? 1 : 0);
    const tx = cellX === endX ? Infinity : (lineX - ax) / (bx - ax);
    const ty = cellY === endY ? Infinity : (lineY - ay) / (by - ay);
    const t = Math.min(tx, ty);
    // held to the cell's own side, whatever the rounding
    const x = tx <= ty ? lineX : Math.min(Math.max(ax + (bx - ax) * t, cellX), cellX + 1);
    const y = tx <= ty ? Math.min(Math.max(ay + (by - ay) * t, cellY), cellY + 1) : lineY;
    if (tx <= ty) cellX += stepX;
    else cellY += stepY;
    const next = squares.keyAt(cellX, cellY);
    if (next === key) continue;
    key = next;
    out.push({ lng: a[0] + (b[0] - a[0]) * t, lat: a[1] + (b[1] - a[1]) * t, x, y, cellX, cellY });
  }
  return out;
}
