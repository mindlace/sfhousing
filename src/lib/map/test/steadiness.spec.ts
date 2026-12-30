import { describe, expect, it } from 'vitest';
import type { Pair } from '../bridges/parts';
import {
  breaksPct,
  changedPx,
  coverage,
  meanPx,
  MOVES,
  shimmerPct,
  widestPx,
  type Frame
} from './steadiness';

const SIDE = 64;
const [GROUND, PART] = [200, 120];
/** Whether a point, px from the top left, is on the part. */
type Shape = (x: number, y: number) => boolean;

/** A frame of the part over the ground, its edges smoothed. */
function paint(shape: Shape, ground = GROUND, part: (x: number) => number = () => PART): Frame {
  const frame = new Uint8Array(SIDE * SIDE * 4).fill(255);
  const parts = 8;
  for (let row = 0; row < SIDE; row++)
    for (let x = 0; x < SIDE; x++) {
      let on = 0;
      for (let i = 0; i < parts * parts; i++)
        if (shape(x + ((i % parts) + 0.5) / parts, row + (Math.floor(i / parts) + 0.5) / parts))
          on++;
      const level = ground + ((part(x) - ground) * on) / parts ** 2;
      frame.fill(
        Math.round(level),
        4 * ((SIDE - 1 - row) * SIDE + x),
        4 * ((SIDE - 1 - row) * SIDE + x) + 3
      );
    }
  return frame;
}
const none = paint(() => false);
const drawn = (shape: Shape) => ({ with: paint(shape), without: none });
const LEVEL: readonly Pair[] = [
  [0, 20],
  [64, 20]
];
/** A line of that width along LEVEL. */
const along =
  (widthPx: number): Shape =>
  (_, y) =>
    Math.abs(y - 20) < widthPx / 2;
/** The same without the pixels from x 30 to `to`. */
const broken =
  (widthPx: number, to: number): Shape =>
  (x, y) =>
    along(widthPx)(x, y) && !(x > 30 && x < to);

describe('the measures of a steady line', () => {
  it('a line that does not change has no shimmer', () => {
    expect(
      shimmerPct(
        MOVES.map(() => drawn(along(2))),
        SIDE
      )
    ).toBe(0);
  });

  it('a line that comes and goes is far over the limit', () => {
    const last = MOVES.length - 1;
    const frames = MOVES.map((_, i) => drawn(i === 0 || i === last ? along(2) : () => false));
    expect(shimmerPct(frames, SIDE)).toBeGreaterThan(60);
  });

  it('a line that slides a third of a pixel is under it', () => {
    const slid = MOVES.map(([, up]) => drawn((x, y) => along(2)(x, y + up)));
    // clear of a block's edge, where a line belongs to one block or the other
    expect(shimmerPct(slid, SIDE)).toBeLessThan(1);
  });

  it('counts the pixels a part changes, mean over the moves', () => {
    const frames = [drawn(along(2)), drawn(() => false)];
    expect(changedPx(frames)).toBe(SIDE);
    const faint = none.map((v) => v - 2);
    expect(changedPx([{ with: faint, without: none }])).toBe(0);
  });

  it('finds a break of two pixels', () => {
    expect(breaksPct(drawn(broken(2, 32)), LEVEL, SIDE)).toBeGreaterThan(0);
    expect(breaksPct(drawn(broken(1.5, 32)), LEVEL, SIDE)).toBeGreaterThan(0);
    expect(breaksPct(drawn(along(2)), LEVEL, SIDE)).toBe(0);
    expect(breaksPct(drawn(along(1.5)), LEVEL, SIDE)).toBe(0);
  });

  it('a line that is nowhere on the canvas has no breaks to tell of', () => {
    const off = LEVEL.map(([x, y]): Pair => [x, y + 100]);
    expect(breaksPct(drawn(along(2)), off, SIDE)).toBeNaN();
  });

  it.each<[string, readonly Pair[]]>([
    ['level', LEVEL],
    [
      'slanting',
      [
        [4, 10],
        [60, 40]
      ]
    ],
    [
      'steep',
      [
        [20, 4],
        [40, 60]
      ]
    ]
  ])('a line two pixels wide measures 2, %s', (_, line) => {
    const [[x0, y0], [x1, y1]] = line;
    const length = Math.hypot(x1 - x0, y1 - y0);
    const two = drawn((x, y) => Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / length < 1);
    expect(Math.abs(widestPx(two, line, SIDE, PART - GROUND) - 2)).toBeLessThanOrEqual(0.05);
  });

  it('and one that is wider in one place measures its widest', () => {
    const bead = drawn((x, y) => along(x > 30 && x < 33 ? 5 : 2)(x, y));
    expect(Math.abs(widestPx(bead, LEVEL, SIDE, PART - GROUND) - 5)).toBeLessThanOrEqual(0.05);
  });

  it('the mean width tells a thin line from one wide in places', () => {
    // as wide at its widest as a line of 3, over an eighth of its length
    const uneven = drawn((x, y) => along(x > 24 && x < 32 ? 3 : 1)(x, y));
    expect(Math.abs(meanPx(drawn(along(2)), LEVEL, SIDE, PART - GROUND) - 2)).toBeLessThan(0.05);
    expect(meanPx(uneven, LEVEL, SIDE, PART - GROUND)).toBeLessThan(1.5);
  });

  it('a line of many colours measures its width by what it covers', () => {
    const colour = (x: number) => 40 + 3 * x;
    const covered = coverage(paint(along(2), GROUND, colour), paint(along(2), 0, colour), none);
    const bare = covered.map(() => 0);
    const measured = widestPx({ with: covered, without: bare }, LEVEL, SIDE, 255);
    expect(Math.abs(measured - 2)).toBeLessThanOrEqual(0.05);
  });
});
