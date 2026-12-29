// The solids of the kinds of item that need computing: rim and roof.
import { pointInRing } from '../../../../src/lib/solids/rings.js';
import type { Point2, Point3, ShapeSolid } from '../shape.js';
import { rectOutline } from './outlines.js';
import { moved, toMillionth } from './place.js';
import { saidOf, SumError } from './sums.js';
import type { Rim, Roof } from './types.js';

/** With their sums worked out. */
export type PlainRim = Rim<number>;
export type PlainRoof = Roof<number>;

/** Metres: two points nearer than this are one, apart by rounding alone. */
const ONE_POINT_M = 2e-6;

const outlineOf = (rim: PlainRim): Point2[] =>
  'rect' in rim ? rectOutline(rim.rect) : rim.outline;

/**
 * The block on a rim's outline, as high as the rim: its numbers are wrong where the rim's are. Throws
 * a SumError when it has no height, which a block would be told of at both its ends.
 */
export function blockOf(name: string, rim: PlainRim): ShapeSolid {
  const { z, in: _in, out: _out, sides: _sides, ...ground } = rim;
  if (z[0] === z[1]) throw new SumError(`the rim has no height, from z ${z[0]} to z ${z[1]}`);
  return { name, levels: [{ z: z[0], ...ground }, { z: z[1] }] };
}

/** The solids that a rim comes to. */
export const rimCount = ({ sides }: Pick<Rim, 'sides'>): number => sides?.length ?? 1;

/** What the name of a rim's solid adds to the rim's: nothing for one that goes all the way round. */
export const sideName = ({ sides }: Pick<Rim, 'sides'>, side: number): string =>
  sides ? `, side ${side + 1}` : '';

/** Moved out so far, or in below 0, the wall between the corners has no place. */
const tooFar = (outM: number, from: number, to: number): SumError =>
  new SumError(
    `goes ${outM < 0 ? 'in' : 'out'} ${Math.abs(outM)} m, too far for the wall ` +
      `from corner ${from} to corner ${to}`
  );

/**
 * The walls through the corners, `at` those of an outline that runs anticlockwise, moved out by so
 * many metres, or in by so many below 0, and mitred. `isRing`: the last leads on to the first.
 */
function shifted(outline: Point2[], at: number[], isRing: boolean, outM: number): Point2[] {
  const corners = at.map((corner) => outline[corner]);
  if (outM === 0) return corners;
  const count = corners.length;
  const walls = corners.slice(isRing ? 0 : 1).map((_, i) => {
    const [[x, y], [toX, toY]] = [corners[i], corners[(i + 1) % count]];
    const length = Math.hypot(toX - x, toY - y);
    return [(toX - x) / length, (toY - y) / length];
  });
  const out = corners.map(([x, y], i): Point2 => {
    const [before, after] = isRing
      ? [walls[(i + count - 1) % count], walls[i]]
      : [walls[i - 1] ?? walls[i], walls[i] ?? walls[i - 1]];
    const reach = outM / (1 + before[0] * after[0] + before[1] * after[1]);
    return [
      toMillionth(x + reach * (before[1] + after[1])),
      toMillionth(y - reach * (before[0] + after[0]))
    ];
  });
  walls.forEach(([along, up], i) => {
    const next = (i + 1) % count;
    const [[x, y], [toX, toY]] = [out[i], out[next]];
    if ((toX - x) * along + (toY - y) * up > ONE_POINT_M) return;
    throw tooFar(outM, at[i], at[next]);
  });
  return out;
}

type Line = [Point2, Point2];

const crossOf = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
const between = ([ax, ay]: Point2, [bx, by]: Point2): Point2 => [bx - ax, by - ay];

/** How far a point is from a line's nearest point. */
function distanceTo([a, b]: Line, p: Point2): number {
  const [along, reach] = [between(a, b), between(a, p)];
  const share =
    (along[0] * reach[0] + along[1] * reach[1]) / (along[0] * along[0] + along[1] * along[1]);
  const at = Math.max(0, Math.min(1, share));
  return Math.hypot(reach[0] - at * along[0], reach[1] - at * along[1]);
}

/** Whether two lines cross or touch, but for rounding. */
function meet(one: Line, other: Line): boolean {
  const areApart = ([a, b]: Line, [c, d]: Line) =>
    crossOf(between(a, b), between(a, c)) * crossOf(between(a, b), between(a, d)) >= 0;
  if (!areApart(one, other) && !areApart(other, one)) return true;
  return (
    other.some((p) => distanceTo(one, p) <= ONE_POINT_M) ||
    one.some((p) => distanceTo(other, p) <= ONE_POINT_M)
  );
}

/** Where the line through `one` meets the line through `other`. */
function crossing([a, b]: Line, [c, d]: Line): Point2 {
  const along = between(a, b);
  const share = crossOf(between(a, c), between(c, d)) / crossOf(along, between(c, d));
  return [a[0] + share * along[0], a[1] + share * along[1]];
}

/** The sine of the most that a wall may turn from another and still be a piece of it, 6 degrees. */
const STRAIGHT_ON = 0.1;

/**
 * Throws a SumError when the inner line of a rim along the walls through the corners `at` comes to
 * another wall of the outline, or is past it. An end is square to its wall, so at a sharp corner it
 * is past the wall beside it: there the line counts only from where it crosses that one.
 */
function checkInside(outline: Point2[], at: number[], inner: Point2[], inM: number): void {
  const count = outline.length;
  const wallFrom = (corner: number): Line => [outline[corner], outline[(corner + 1) % count]];
  const own = at.slice(0, -1);
  /** The wall beside an end, with the pieces that go straight on from it. */
  const beside = (corner: number, step: 1 | -1): number[] => {
    const wall = between(...wallFrom(corner));
    const pieces: number[] = [];
    for (let next = corner; !own.includes(next); next = (next + step + count) % count) {
      const piece = between(...wallFrom(next));
      const size = Math.hypot(...wall) * Math.hypot(...piece);
      const goesOn = wall[0] * piece[0] + wall[1] * piece[1] > 0;
      if (!goesOn || Math.abs(crossOf(wall, piece)) > STRAIGHT_ON * size) break;
      pieces.push(next);
    }
    return pieces;
  };
  const before = beside((at[0] + count - 1) % count, -1);
  const after = beside(at.at(-1)!, 1);
  const last = inner.length - 2;
  inner.slice(1).forEach((next, i) => {
    const whole: Line = [inner[i], next];
    const line: Line = [...whole];
    const first = i === 0 ? before : [];
    const end = i === last ? after : [];
    const met = (walls: number[]) => walls.map(wallFrom).find((wall) => meet(whole, wall));
    const [from, to] = [met(first), met(end)];
    if (from) line[0] = crossing(whole, from);
    if (to) line[1] = crossing(whole, to);
    const [along, left] = [between(...whole), between(...line)];
    const isLeft =
      along[0] * left[0] + along[1] * left[1] > ONE_POINT_M * Math.hypot(along[0], along[1]);
    const comesTo = outline.some(
      (_, corner) =>
        !first.includes(corner) && !end.includes(corner) && meet(line, wallFrom(corner))
    );
    const middle: Point2 = [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2];
    if (!isLeft || comesTo || !pointInRing(middle, outline)) throw tooFar(-inM, at[i], at[i + 1]);
  });
}

/**
 * A wall that follows the outline, which is that of a solid: one solid with a hole, or one for each
 * pair of `sides`, its ends square to the wall. Throws a SumError when it cannot be.
 */
export function rimSolids(name: string, rim: PlainRim): ShapeSolid[] {
  const { z, in: inM = 0, out: outM = 0, sides } = rim;
  const [low, high] = z;
  if (inM < 0) throw new SumError('in is under 0');
  if (outM < 0) throw new SumError('out is under 0');
  if (inM === 0 && outM === 0) throw new SumError('goes neither in nor out');
  const outline = outlineOf(rim);
  if (!sides) {
    const all = [...outline.keys()];
    const outer = shifted(outline, all, true, outM);
    const hole = shifted(outline, all, true, -inM);
    return [{ name, levels: [{ z: low, outline: outer, holes: [hole] }, { z: high }] }];
  }
  const last = outline.length - 1;
  const past = sides.flat().find((corner) => corner > last);
  if (past !== undefined)
    throw new SumError(`sides goes to corner ${past}, and the last is ${last}`);
  return sides.map(([first, to], side) => {
    const count = ((to - first + outline.length) % outline.length) + 1;
    const at = Array.from({ length: count }, (_, i) => (first + i) % outline.length);
    const [outer, inner] = [outM, -inM].map((by) => shifted(outline, at, false, by));
    if (inM > 0) checkInside(outline, at, inner, inM);
    const ring = [...outer, ...inner.toReversed()];
    return {
      name: `${name}${sideName(rim, side)}`,
      levels: [{ z: low, outline: ring }, { z: high }]
    };
  });
}

/** Flats that make a vault's curve. */
const FEWEST_STEPS = 4;
const MOST_STEPS = 12;

/** The lengths along the ridge and across it: a roof along y is made as one along x and turned. */
interface Ground {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
}

/** The points of a roof's top over a rect's edge, anticlockwise: each side's from its corner on. */
type Loop = [Point3[], Point3[], Point3[], Point3[]];

/** A roof's top. */
interface Top {
  /** Over the edge of the eaves, or over the walls when there are none. */
  outer: Loop;
  /** Over the walls. */
  walls: Loop;
  /** Which of `outer`'s points a line between two slopes goes to from each of `walls`'s. */
  across: number[];
  slopes: Point3[][];
}

/** The corners without those that are the same as the one before. */
const ringOf = (corners: Point3[]): Point3[] =>
  corners.filter((p, i) => p.some((v, k) => v !== corners.at(i - 1)![k]));

/** The items from one place of a list on to another, past its end to its start. */
function fromTo<T>(list: readonly T[], from: number, to: number): T[] {
  const count = ((to - from + list.length) % list.length) + 1;
  return Array.from({ length: count }, (_, i) => list[(from + i) % list.length]);
}

/** The edge of a roof that is the same all along its ridge, by its heights across. */
function loopAlong(u0: number, u1: number, profile: Point2[]): Loop {
  const at = (u: number, points: Point2[]) => points.map(([v, z]): Point3 => [u, v, z]);
  const last = profile.length - 1;
  return [
    at(u0, [profile[0]]),
    at(u1, profile.slice(0, last)),
    at(u1, [profile[last]]),
    at(u0, profile.slice(1).toReversed())
  ];
}

/**
 * The top of a gable, a shed or a vault, whose profile is the points across, from v0 to v1. `outM`:
 * how far its slopes go on past the walls.
 */
function alongRidge({ u0, u1 }: Ground, profile: Point2[], outM: number): Top {
  /** Further out on the line through two points of the profile, past the second. */
  const past = ([v, z]: Point2, [toV, toZ]: Point2): Point2 => {
    const by = toV > v ? outM : -outM;
    return [moved(toV, by), moved(toZ, ((toZ - z) / (toV - v)) * by)];
  };
  const last = profile.length - 1;
  const wide = [
    past(profile[1], profile[0]),
    ...profile.slice(1, last),
    past(profile[last - 1], profile[last])
  ];
  const [start, end] = [moved(u0, -outM), moved(u1, outM)];
  const outer = loopAlong(start, end, wide);
  return {
    outer,
    walls: loopAlong(u0, u1, profile),
    across: [...outer.flat().keys()],
    slopes: wide.slice(1).map((next, k): Point3[] => [
      [start, ...wide[k]],
      [end, ...wide[k]],
      [end, ...next],
      [start, ...next]
    ])
  };
}

/** The top of a hip, whose ridge ends `slope` metres in from the ends of the walls. */
function hipped(
  { u0, u1, v0, v1 }: Ground,
  { eave, ridge, slope }: Extract<PlainRoof, { kind: 'hip' }>,
  outM: number
): Top {
  const middle = toMillionth((v0 + v1) / 2);
  const [first, last] = [moved(u0, slope), moved(u1, -slope)];
  const from: Point3 = [first, middle, ridge];
  const to: Point3 = last - first < ONE_POINT_M ? from : [last, middle, ridge];

  const half = (v1 - v0) / 2;
  const [short, long] = [Math.min(slope, half), Math.max(slope, half)];
  const fall = (length: number) => (0 - (ridge - eave) * outM) / length;
  const [left, right] = [moved(u0, -outM), moved(u1, outM)];
  const [front, back] = [moved(v0, -outM), moved(v1, outM)];
  // a corner of the eaves is on the steeper slope, as the lowest there
  const low = moved(eave, fall(short));
  const corners: Point3[] = [
    [left, front, low],
    [right, front, low],
    [right, back, low],
    [left, back, low]
  ];
  // the line between two slopes comes out at the eaves of the gentler one, so far past the wall
  const pastM = (outM * short) / long;
  const z = moved(eave, fall(long));
  let after: [Point3[], Point3[], Point3[], Point3[]] = [[], [], [], []];
  let across = [0, 1, 2, 3];
  if (outM - pastM > ONE_POINT_M && slope > half) {
    const [near, far] = [moved(v0, -pastM), moved(v1, pastM)];
    after = [[], [[right, near, z], [right, far, z]], [], [[left, far, z], [left, near, z]]]; // prettier-ignore
    across = [7, 2, 3, 6];
  } else if (outM - pastM > ONE_POINT_M) {
    const [near, far] = [moved(u0, -pastM), moved(u1, pastM)];
    after = [[[near, front, z], [far, front, z]], [], [[far, back, z], [near, back, z]], []]; // prettier-ignore
    across = [1, 2, 5, 6];
  }
  const outer = after.map((points, side) => [corners[side], ...points]) as Loop;
  const edge = outer.flat();
  const inside = [[to, from], [to], [from, to], [from]];
  return {
    outer,
    walls: [[[u0, v0, eave]], [[u1, v0, eave]], [[u1, v1, eave]], [[u0, v1, eave]]],
    across,
    slopes: inside.map((points, side) => [
      ...fromTo(edge, across[side], across[(side + 1) % 4]),
      ...points
    ])
  };
}

/** The points of a vault across, at equal angles on the arc through its eaves and its ridge. */
function arc({ v0, v1 }: Ground, eave: number, ridge: number, steps: number): Point2[] {
  const [half, rise] = [(v1 - v0) / 2, ridge - eave];
  const radius = (half * half + rise * rise) / (2 * rise);
  const widest = 2 * Math.atan(rise / half);
  const between = Array.from({ length: steps - 1 }, (_, i): Point2 => {
    const angle = widest * ((2 * (i + 1)) / steps - 1);
    return [
      toMillionth((v0 + v1) / 2 + radius * Math.sin(angle)),
      toMillionth(ridge - radius * (1 - Math.cos(angle)))
    ];
  });
  return [[v0, eave], ...between, [v1, eave]];
}

/** Throws a SumError with what is wrong with the roof's heights and lengths, `written` in the file. */
function checkRoof(roof: PlainRoof, { u0, u1, v0, v1 }: Ground, written: Roof): void {
  const wrong = (why: string) => new SumError(why);
  const { base, eave, ridge, eaves } = roof;
  if (!(u0 < u1 && v0 < v1)) throw wrong('the rect has no size');
  if (base > eave) throw wrong(`the base at ${base} is over the eave at ${eave}`);
  if (ridge <= eave) throw wrong(`the ridge at ${ridge} is not over the eave at ${eave}`);
  if (eaves && !(eaves.out > 0 && eaves.thick > 0))
    throw wrong('the out and thick of the eaves are not both over 0');
  if (roof.kind === 'hip') {
    const { slope } = roof;
    const half = (u1 - u0) / 2;
    const said = saidOf((written as Extract<Roof, { kind: 'hip' }>).slope, slope);
    if (slope <= 0) throw wrong(`the slope ${said} not over 0`);
    if (slope > half + ONE_POINT_M)
      throw wrong(`the slope ${said} over half the length, ${toMillionth(half)}`);
  }
  if (roof.kind === 'vault') {
    const { steps } = roof;
    const [rise, half] = [ridge - eave, (v1 - v0) / 2];
    if (!Number.isInteger(steps) || steps < FEWEST_STEPS || steps > MOST_STEPS) {
      const inFile = (written as Extract<Roof, { kind: 'vault' }>).steps;
      const said = typeof inFile === 'string' ? saidOf(inFile, steps) : `is ${steps},`;
      throw wrong(`steps ${said} not a whole number from ${FEWEST_STEPS} to ${MOST_STEPS}`);
    }
    if (rise > half + ONE_POINT_M)
      throw wrong(
        `the vault rises ${toMillionth(rise)}, over half its width, ${toMillionth(half)}`
      );
  }
}

function topOf(roof: PlainRoof, ground: Ground, outM: number): Top {
  const { eave, ridge } = roof;
  const { v0, v1 } = ground;
  if (roof.kind === 'hip') return hipped(ground, roof, outM);
  let profile: Point2[];
  if (roof.kind === 'gable')
    profile = [[v0, eave], [toMillionth((v0 + v1) / 2), ridge], [v1, eave]]; // prettier-ignore
  else if (roof.kind === 'vault') profile = arc(ground, eave, ridge, roof.steps);
  else if (roof.high === '+y' || roof.high === '-x') profile = [[v0, eave], [v1, ridge]]; // prettier-ignore
  else profile = [[v0, ridge], [v1, eave]]; // prettier-ignore
  return alongRidge(ground, profile, outM);
}

/**
 * A roof, solid from its base up, as closed faces: no corner of one lies on an edge of another but at
 * its ends. Throws a SumError when it cannot be, with its numbers as `written` in the file.
 */
export function roofSolid(name: string, roof: PlainRoof, written: Roof): ShapeSolid {
  const { rect, base, eaves = { out: 0, thick: 0 } } = roof;
  const [x0, y0, x1, y1] = rect;
  const isAlongX = roof.kind === 'shed' ? roof.high.endsWith('y') : roof.along === 'x';
  const ground = isAlongX
    ? { u0: x0, u1: x1, v0: y0, v1: y1 }
    : { u0: y0, u1: y1, v0: 0 - x1, v1: 0 - x0 };
  checkRoof(roof, ground, written);
  const { outer, walls, across, slopes } = topOf(roof, ground, eaves.out);
  /** The underside of the eaves, or the top itself when there are none. */
  const under = ([u, v, z]: Point3): Point3 => [u, v, moved(z, -eaves.thick)];
  const [edge, wall] = [outer.flat(), walls.flat()];
  const lowest = Math.min(...edge.map((p) => under(p)[2]));
  if (roof.eaves && lowest <= base)
    throw new SumError(`the eaves come down to ${lowest}, not over the base at ${base}`);

  /** The points over each side, those of both its corners among them. */
  const sidesOf = (loop: Loop) => loop.map((side, i) => [...side, loop[(i + 1) % 4][0]]);
  const onBase = ([u, v]: Point3): Point3 => [u, v, base];
  const faces = [
    walls.map(([corner]) => onBase(corner)).toReversed(),
    ...sidesOf(walls).map((side) => [
      onBase(side[0]),
      onBase(side.at(-1)!),
      ...side.map(under).toReversed()
    ]),
    ...(roof.eaves ? sidesOf(outer) : []).map((side) => [...side.map(under), ...side.toReversed()]),
    ...(roof.eaves ? across : []).map((from, i) => {
      const next = (i + 1) % across.length;
      return [...fromTo(edge, from, across[next]), wall[next], wall[i]].map(under).toReversed();
    })
  ].map((ring) => ({ ring }));
  const curved = roof.kind === 'vault' && { curved: true as const };
  const place = ([u, v, z]: Point3): Point3 => (isAlongX ? [u, v, z] : [0 - v, u, z]);
  return {
    name,
    faces: [...faces, ...slopes.map((ring) => ({ ring, ...curved }))]
      .map((face) => ({ ...face, ring: ringOf(face.ring).map(place) }))
      // a wall of no height, and the end of a hip's ridge that is one point
      .filter(({ ring }) => ring.length > 2)
  };
}
