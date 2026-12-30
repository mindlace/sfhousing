// A written-out solid turned, moved or mirrored, on its numbers, and a shape with all in its cuts.
import type { Point2, Point3, Shape, ShapeLevel, ShapeSolid } from '../shape.js';
import { rectOutline } from './outlines.js';

type LevelSolid = Extract<ShapeSolid, { levels: ShapeLevel[] }>;
type Bar = Extract<ShapeSolid, { bar: unknown }>['bar'];

/** Turned about the origin, `turn` degrees anticlockwise, then moved. */
export interface Placement {
  turn: number;
  by: Point3;
}

/** Past this much of a bar's direction being up, two of its sides face x, or its `side`. */
export const NEARLY_UPRIGHT = 0.99;

/** The number to a millionth, never a negative zero. */
export const toMillionth = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** The number moved; untouched when it is moved by 0. */
export const moved = (v: number, by: number): number => (by === 0 ? v + 0 : toMillionth(v + by));

/** Cosine and sine of 0, 90, 180 and 270 degrees. */
const QUARTERS: readonly Point2[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1]
];

/** The quarter turns in the angle, 0 to 3; null when it is no whole number of them. */
function quartersOf(turn: number): number | null {
  const quarters = (((turn % 360) + 360) % 360) / 90;
  return Number.isInteger(quarters) ? quarters : null;
}

/** Puts a point of the plan in its place: exact for quarter turns, but for what it is moved by. */
function placer({ turn, by }: Placement): (p: Point2) => Point2 {
  const quarters = quartersOf(turn);
  if (quarters !== null) {
    const [cos, sin] = QUARTERS[quarters];
    return ([x, y]) => [moved(x * cos - y * sin, by[0]), moved(x * sin + y * cos, by[1])];
  }
  const angle = (turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return ([x, y]) => [
    toMillionth(x * cos - y * sin + by[0]),
    toMillionth(x * sin + y * cos + by[1])
  ];
}

/** The rectangle about two opposite corners. */
const about = ([ax, ay]: Point2, [bx, by]: Point2): [number, number, number, number] => [
  Math.min(ax, bx),
  Math.min(ay, by),
  Math.max(ax, bx),
  Math.max(ay, by)
];

/** The level with its rings changed. A rect gives an outline, so that its corners keep their order. */
function withRings(level: ShapeLevel, change: (ring: Point2[]) => Point2[]): ShapeLevel {
  const { rect, outline = rect && rectOutline(rect), holes, ...rest } = level;
  return {
    ...rest,
    ...(outline && { outline: change(outline) }),
    ...(holes && { holes: holes.map(change) })
  };
}

/** Of the four ways the sides of a square post face, the one from x on to before y. */
function firstQuarter([x, y]: Point3): Point3 {
  const four: Point2[] = [[x, y], [y, 0 - x], [0 - x, 0 - y], [0 - y, x]]; // prettier-ignore
  return [...(four.find((side) => side[0] > 0 && side[1] >= 0) ?? four[0]), 0];
}

/**
 * The bar with two of its sides facing this way. It says so only when `barMesh` would have them
 * face another: a square post turned by a quarter is the same post.
 */
function facing({ from, to, width }: Bar, side: Point3): Bar {
  const along = to.map((v, k) => v - from[k]);
  const nearlyUpright = Math.abs(along[2]) / Math.hypot(...along) > NEARLY_UPRIGHT;
  const isUpright = along[0] === 0 && along[1] === 0;
  const own = isUpright ? firstQuarter(side) : side;
  return { from, to, width, ...(nearlyUpright && own[1] !== 0 && { side: own }) };
}

/** Which way two sides of a nearly upright bar face when it does not say. */
const X: Point3 = [1, 0, 0];

export function placeSolid(solid: ShapeSolid, at: Placement): ShapeSolid {
  const place = placer(at);
  const lift = (z: number) => moved(z, at.by[2]);
  const place3 = ([x, y, z]: Point3): Point3 => [...place([x, y]), lift(z)];
  const quarters = quartersOf(at.turn);
  if ('bar' in solid) {
    const { from, to, width, side = X } = solid.bar;
    const turned = placer({ turn: at.turn, by: [0, 0, 0] })([side[0], side[1]]);
    return { ...solid, bar: facing({ from: place3(from), to: place3(to), width }, [...turned, 0]) };
  }
  if ('faces' in solid)
    return {
      ...solid,
      faces: solid.faces.map((face) => ({ ...face, ring: face.ring.map(place3) }))
    };
  if ('levels' in solid)
    return {
      ...solid,
      levels: solid.levels.map((level) => {
        const z = lift(level.z);
        if (quarters !== 0) return { ...withRings(level, (ring) => ring.map(place)), z };
        const { rect, outline, holes } = level;
        return {
          ...level,
          z,
          ...(rect && { rect: about(place([rect[0], rect[1]]), place([rect[2], rect[3]])) }),
          ...(outline && { outline: outline.map(place) }),
          ...(holes && { holes: holes.map((hole) => hole.map(place)) })
        };
      })
    };
  const { box, ...rest } = solid;
  const [x0, y0, z0, x1, y1, z1] = box;
  if (quarters === null) {
    const outline = rectOutline([x0, y0, x1, y1]).map(place);
    return { ...rest, levels: [{ z: lift(z0), outline }, { z: lift(z1) }] };
  }
  const [left, front, right, back] = about(place([x0, y0]), place([x1, y1]));
  return { ...rest, box: [left, front, lift(z0), right, back, lift(z1)] };
}

/** The curved pairs of an outline that runs the other way: corner k is now `corners` - 1 - k. */
function pairsBackwards({ levels, curved }: LevelSolid): LevelSolid['curved'] {
  if (!Array.isArray(curved)) return curved;
  // every outline of a solid with pairs has as many corners
  const { rect, outline = rect && rectOutline(rect) } = levels[0];
  const last = (outline?.length ?? 0) - 1;
  return curved.map(([from, to]) => [last - to, last - from]);
}

/** The solid's image across the line where the axis is `at`, its rings run backwards. */
export function mirrorSolid(solid: ShapeSolid, axis: 'x' | 'y', at: number): ShapeSolid {
  const across = (v: number) => moved(0 - v, 2 * at);
  const image = ([x, y]: Point2): Point2 => (axis === 'x' ? [across(x), y] : [x, across(y)]);
  const image3 = ([x, y, z]: Point3): Point3 => [...image([x, y]), z];
  if ('bar' in solid) {
    const { from, to, width, side = X } = solid.bar;
    const turned: Point3 = axis === 'x' ? [0 - side[0], side[1], 0] : [side[0], 0 - side[1], 0];
    return { ...solid, bar: facing({ from: image3(from), to: image3(to), width }, turned) };
  }
  if ('faces' in solid)
    return {
      ...solid,
      faces: solid.faces.map((face) => ({ ...face, ring: face.ring.map(image3).toReversed() }))
    };
  if ('levels' in solid) {
    const curved = pairsBackwards(solid);
    return {
      ...solid,
      levels: solid.levels.map((level) => withRings(level, (ring) => ring.map(image).toReversed())),
      ...(curved && { curved })
    };
  }
  const [x0, y0, z0, x1, y1, z1] = solid.box;
  const [left, front, right, back] = about(image([x0, y0]), image([x1, y1]));
  return { ...solid, box: [left, front, z0, right, back, z1] };
}

/** The shape with each of its solids changed so, and each of those its cuts take away. */
export const withEachSolid = (
  { solids, cuts }: Shape,
  change: (solid: ShapeSolid) => ShapeSolid
): Shape => ({
  solids: solids.map(change),
  ...(cuts && { cuts: cuts.map((cut) => ({ ...cut, away: withEachSolid(cut.away, change) })) })
});

/** The shape's solids, then those its cuts take away. */
export const everySolid = ({ solids, cuts = [] }: Shape): ShapeSolid[] => [
  ...solids,
  ...cuts.flatMap(({ away }) => everySolid(away))
];
