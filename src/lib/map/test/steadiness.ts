// Test only: how steady a drawn part is as the map moves by thirds of a pixel, and how whole and
// wide a line is. From scripts/sketch/page.html in
// docs/superpowers/design/2026-12-29-bridge-models/.
import type { Pair } from '../bridges/parts';

export type Frame = Uint8Array; // RGBA, bottom row first
/** The same view with a part and without it. */
export interface Drawn {
  with: Frame;
  without: Frame;
}

/** Moves of the map to compare, px: along the screen and up it. */
export const MOVES: readonly Pair[] = [
  [0, 0],
  [1 / 3, 0],
  [0, 1 / 3],
  [1 / 3, 1 / 3],
  [2 / 3, 1 / 3],
  [1 / 3, 2 / 3]
];
/** Which of the moves are compared: those a third of a pixel apart. */
export const PAIRS: readonly Pair[] = [
  [0, 1],
  [0, 2],
  [1, 3],
  [2, 3],
  [3, 4],
  [3, 5]
];

const BLOCK_PX = 8;
/** Levels a pixel changes by where a part shows. */
const SEEN = 3;
/** How far square to a line its width is summed, px: past twice the least width of a cable. */
const REACH_PX = 4;

const heightOf = (frame: Frame, width: number): number => frame.length / 4 / width;

function shows({ with: a, without: b }: Drawn, at: number): boolean {
  return [at, at + 1, at + 2].some((i) => Math.abs(a[i] - b[i]) >= SEEN);
}

/**
 * How much of what a part adds to the picture changes between moves, per cent: its change of
 * green, summed over blocks of 8 by 8 pixels, so that a line that slides counts as steady.
 */
export function shimmerPct(frames: readonly Drawn[], width: number): number {
  const across = Math.ceil(width / BLOCK_PX);
  const added = frames.map(({ with: a, without: b }) => {
    const blocks = new Float64Array(across * Math.ceil(heightOf(a, width) / BLOCK_PX));
    for (let pixel = 0; pixel < a.length / 4; pixel++) {
      const row = Math.floor(pixel / width / BLOCK_PX);
      const column = Math.floor((pixel % width) / BLOCK_PX);
      blocks[row * across + column] += a[4 * pixel + 1] - b[4 * pixel + 1];
    }
    return blocks;
  });
  let [change, size] = [0, 0];
  for (const [i, j] of PAIRS)
    added[i].forEach((first, block) => {
      const second = added[j][block];
      change += Math.abs(first - second);
      size += (Math.abs(first) + Math.abs(second)) / 2;
    });
  return (100 * change) / size;
}

/** The pixels a part shows in, mean over the frames. */
export function changedPx(frames: readonly Drawn[]): number {
  let pixels = 0;
  for (const frame of frames)
    for (let at = 0; at < frame.with.length; at += 4) if (shows(frame, at)) pixels++;
  return pixels / frames.length;
}

/**
 * How much of each pixel a part covers, in every channel, 255 for all of it: from its picture over
 * a light ground and over a black one, so whatever its own colours are.
 */
export function coverage(overLight: Frame, overBlack: Frame, light: Frame): Frame {
  return overLight.map((v, i) => 255 - Math.round((255 * (v - overBlack[i])) / light[i]));
}

/** Every half pixel along a line that is on the canvas: the point and its segment's direction. */
function* pointsAlong(line: readonly Pair[], width: number, height: number) {
  for (let k = 1; k < line.length; k++) {
    const [[x0, y0], [x1, y1]] = [line[k - 1], line[k]];
    const length = Math.hypot(x1 - x0, y1 - y0);
    const [alongX, alongY] = [(x1 - x0) / length, (y1 - y0) / length];
    for (let far = 0; far < length; far += 0.5) {
      const [x, y] = [x0 + alongX * far, y0 + alongY * far];
      const inside = Math.min(x, y, width - x, height - y);
      if (inside > REACH_PX + 1) yield { x, y, alongX, alongY };
    }
  }
}

/**
 * The share of a line, px from the canvas's top left, where no pixel shows whose middle is within
 * a pixel of it, per cent. NaN when none of the line is on the canvas.
 */
export function breaksPct(f: Drawn, line: readonly Pair[], width: number): number {
  const height = heightOf(f.with, width);
  let [points, bare] = [0, 0];
  for (const { x, y } of pointsAlong(line, width, height)) {
    let drawn = false;
    for (let row = Math.floor(y) - 1; row <= Math.floor(y) + 1; row++)
      for (let column = Math.floor(x) - 1; column <= Math.floor(x) + 1; column++)
        if (Math.hypot(column + 0.5 - x, row + 0.5 - y) <= 1)
          drawn ||= shows(f, 4 * ((height - 1 - row) * width + column));
    points++;
    if (!drawn) bare++;
  }
  return (100 * bare) / points;
}

/** The width drawn across a line at each of its points. */
function* widthsAlong(f: Drawn, line: readonly Pair[], width: number, full: number) {
  const height = heightOf(f.with, width);
  for (const { x, y, alongX, alongY } of pointsAlong(line, width, height)) {
    // summed down a column, or along a row where the line is steep, and turned square to it
    const steep = Math.abs(alongY) > Math.abs(alongX);
    let covered = 0;
    for (let off = -REACH_PX; off <= REACH_PX; off++) {
      const column = Math.floor(x) + (steep ? off : 0);
      const row = Math.floor(y) + (steep ? 0 : off);
      const at = 4 * ((height - 1 - row) * width + column) + 1;
      covered += (f.with[at] - f.without[at]) / full;
    }
    yield covered * Math.max(Math.abs(alongX), Math.abs(alongY));
  }
}

/**
 * The greatest width drawn across a line, px from the canvas's top left: the change of green over
 * `full`, the change of a pixel wholly covered, summed over the pixels across it.
 */
export function widestPx(f: Drawn, line: readonly Pair[], width: number, full: number): number {
  let widest = 0;
  for (const across of widthsAlong(f, line, width, full)) widest = Math.max(widest, across);
  return widest;
}

/** The mean of the same along the line. NaN when none of the line is on the canvas. */
export function meanPx(f: Drawn, line: readonly Pair[], width: number, full: number): number {
  let [sum, points] = [0, 0];
  for (const across of widthsAlong(f, line, width, full)) {
    sum += across;
    points++;
  }
  return sum / points;
}
