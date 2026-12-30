// The wall of a solid that an item stands on, and where that puts the item.
import type { Point2, ShapeLevel, ShapeSolid } from '../shape.js';
import { rectOutline } from './outlines.js';
import { moved, placeSolid, toMillionth, type Placement } from './place.js';
import { SumError } from './sums.js';

/** Runs from its corner to the next one, with outside on its right. */
export type Wall = [from: Point2, to: Point2];

const levelsOf = (solid: ShapeSolid): ShapeLevel[] => {
  if ('levels' in solid) return solid.levels;
  if (!('box' in solid)) throw new Error(`${solid.name} is neither a box nor levels`);
  const [x0, y0, z0, x1, y1, z1] = solid.box;
  return [{ z: z0, rect: [x0, y0, x1, y1] }, { z: z1 }];
};

/**
 * The box or levels in its place, as levels. `placeSolid` leaves a box one at a quarter turn, and its
 * corner 0 is then another; the corners of an outline keep their order.
 */
export const placedLevels = ({ name, ...solid }: ShapeSolid, at: Placement): ShapeSolid =>
  placeSolid({ name, levels: levelsOf({ name, ...solid } as ShapeSolid) }, at);

/**
 * The wall that starts at the corner of the outline at the height. Where the outline changes there
 * it is the wall that goes up from there, and at the very top the one that ends there. Throws a
 * SumError when there is no such corner or height.
 */
export function wallOf(solid: ShapeSolid, corner: number, z: number): Wall {
  const levels = levelsOf(solid);
  // sums are right to a millionth
  const heights = levels.map((level) => toMillionth(level.z));
  const at = toMillionth(z);
  const top = heights.length - 1;
  const below = heights.findLastIndex((height) => height <= at);
  if (below < 0 || at > heights[top])
    throw new SumError(
      `"${solid.name}" goes from z ${heights[0]} to ${heights[top]}, and not to z ${at}`
    );

  let outline: Point2[] = [];
  for (const level of levels.slice(0, below + 1))
    outline = (level.rect ? rectOutline(level.rect) : level.outline) ?? outline;
  if (corner >= outline.length)
    throw new SumError(
      `"${solid.name}" has no corner ${corner}: ` +
        `its outline at z ${at} has corners 0 to ${outline.length - 1}`
    );
  const ends = [corner, (corner + 1) % outline.length];
  const next = levels[below + 1];
  const above = next && (next.rect ? rectOutline(next.rect) : next.outline);
  if (!above || heights[below] === at) return ends.map((c) => outline[c]) as Wall;
  const share = (z - levels[below].z) / (next.z - levels[below].z);
  return ends.map((c) =>
    [0, 1].map((k) => outline[c][k] + share * (above[c][k] - outline[c][k]))
  ) as Wall;
}

/**
 * Puts an item written on a south wall at y 0 on this wall, `along` metres from its start and `z` up.
 * Along x or y the turn is a whole number of quarters. Throws a SumError when the wall has no length.
 */
export function onWall([from, to]: Wall, along: number, z: number): Placement {
  const [dx, dy] = [0, 1].map((k) => toMillionth(to[k] - from[k]));
  const length = Math.hypot(dx, dy);
  if (!length) throw new SumError('the wall it stands on has no length');
  const turn =
    dy === 0 ? (dx > 0 ? 0 : 180)
    : dx === 0 ? (dy > 0 ? 90 : 270)
    : (Math.atan2(dy, dx) * 180) / Math.PI; // prettier-ignore
  return {
    turn,
    by: [moved(from[0], (along * dx) / length), moved(from[1], (along * dy) / length), z]
  };
}
