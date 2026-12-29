// The outlines of a solid's levels.
import type { Point2 } from '../shape.js';

/** The rect's corners, anticlockwise from its least. */
export const rectOutline = ([x0, y0, x1, y1]: [number, number, number, number]): Point2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];
