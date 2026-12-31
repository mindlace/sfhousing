// Moves the heights of a hand-made shape by one amount, for move-shapes.ts: a file's heights are over
// its building's ground, so when the ground's height changes they change the other way, and the model
// stays where it stood in the survey. What stands on the ground keeps its foot, so its walls still
// reach the ground: they are cut off there, or go on down to it.
import { canonicalJson } from '../pipeline/lib/lock.js';
import { everySolid, toMillionth, withEachSolid } from '../pipeline/lib/towers/items/place.js';
import type { Item, ItemLevel, Num, Repeat } from '../pipeline/lib/towers/items/types.js';
import {
  formatShapeFile,
  parseShapeFile,
  shapeFileName,
  type Point2,
  type Point3,
  type Shape,
  type ShapeFile,
  type ShapeLevel,
  type ShapeSolid
} from '../pipeline/lib/towers/shape.js';

/** The shape has a part that no rule moves; the file is for a person. */
export class NotRaised extends Error {}

/** One solid that no rule moves, and why. */
class PartNotRaised extends NotRaised {
  constructor(
    readonly part: string,
    readonly why: string
  ) {
    super(`${part} ${why}`);
  }
}
const goneUnder = (name: string): NotRaised =>
  new PartNotRaised(name, 'would stand wholly under the ground or lose its size');

/** The foot of a leaning bar goes no farther along it, in plan, to reach the ground. */
const BAR_FOOT_M = 3;

type Rings = Pick<ShapeLevel, 'outline' | 'rect' | 'holes'>;
const ringsOf = ({ z: _z, ...rings }: ShapeLevel): Rings => rings;
const hasRings = ({ outline, rect }: ShapeLevel): boolean => !!(outline ?? rect);
const between = (a: number, b: number, share: number): number => toMillionth(a + (b - a) * share);

const cornersOf = ({ outline, rect }: Rings): Point2[] => {
  if (outline) return outline;
  const [x0, y0, x1, y1] = rect!;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; // prettier-ignore
};

/** The outline that a slope from one to the other has at this share of its height. */
function ringsAt(below: Rings, above: Rings, share: number): Rings {
  const at = (one: Point2[], other: Point2[]) =>
    one.map(([x, y], i): Point2 => [
      between(x, other[i][0], share),
      between(y, other[i][1], share)
    ]);
  const holes = below.holes?.map((hole, h) => at(hole, above.holes![h]));
  const { rect: one } = below;
  const { rect: other } = above;
  return {
    ...(one && other
      ? { rect: one.map((v, i) => between(v, other[i], share)) as ShapeLevel['rect'] }
      : { outline: at(cornersOf(below), cornersOf(above)) }),
    ...(holes && { holes })
  };
}

/** The levels, moved; those of a solid that stands on the ground are cut at its foot. */
function levelsRaised(levels: readonly ShapeLevel[], by: number, name: string): ShapeLevel[] {
  const foot = levels[0].z;
  const up = levels.map((level) => ({ ...level, z: toMillionth(level.z + by) }));
  if (foot > 0) return up;
  if (up.at(-1)!.z <= foot) throw goneUnder(name);
  if (by > 0) {
    // straight down to the ground from where the lowest slope began
    const isSlope =
      hasRings(levels[1]) &&
      canonicalJson(ringsOf(levels[1])) !== canonicalJson(ringsOf(levels[0]));
    return [levels[0], ...(isSlope ? up : up.slice(1))];
  }
  // the first level over the foot, and the one that it goes up from
  const next = up.findIndex(({ z }) => z > foot);
  const rings = up.slice(0, next).findLast(hasRings)!;
  const share = (foot - up[next - 1].z) / (up[next].z - up[next - 1].z);
  const atFoot = hasRings(up[next])
    ? ringsAt(ringsOf(rings), ringsOf(up[next]), share)
    : ringsOf(rings);
  const isStraight =
    !hasRings(up[next]) || canonicalJson(ringsOf(up[next])) === canonicalJson(ringsOf(rings));
  return [{ z: foot, ...(isStraight ? ringsOf(rings) : atFoot) }, ...up.slice(next)];
}

/** The bar, moved; an end on the ground goes along the bar to where the ground is now. */
function barEnds(from: Point3, to: Point3, by: number, name: string): [Point3, Point3] {
  const up = ([x, y, z]: Point3): Point3 => [x, y, toMillionth(z + by)];
  const [low, high] = from[2] <= to[2] ? [from, to] : [to, from];
  if (low[2] > 0) return [up(from), up(to)];
  if (low[2] === high[2]) throw new PartNotRaised(name, 'lies flat on the ground');
  const share = -by / (high[2] - low[2]);
  const alongM = Math.abs(share) * Math.hypot(high[0] - low[0], high[1] - low[1]);
  if (alongM > BAR_FOOT_M)
    throw new PartNotRaised(name, `leans so little that its foot would move over ${BAR_FOOT_M} m`);
  const foot: Point3 = [between(low[0], high[0], share), between(low[1], high[1], share), low[2]];
  return low === from ? [foot, up(to)] : [up(from), foot];
}

/** A solid as it is written out, moved. Throws when it would not be there any more. */
export function solidRaised(solid: ShapeSolid, by: number): ShapeSolid {
  const { name } = solid;
  /** Throws when what stood over the ground, up to `top`, would not. */
  const seen = (top: number): void => {
    if (top > 0 && toMillionth(top + by) <= 0) throw goneUnder(name);
  };
  if ('levels' in solid) {
    seen(solid.levels.at(-1)!.z);
    return { ...solid, levels: levelsRaised(solid.levels, by, name) };
  }
  if ('box' in solid) {
    const [x0, y0, z0, x1, y1, z1] = solid.box;
    seen(z1);
    const [foot, top] = [z0 > 0 ? toMillionth(z0 + by) : z0, toMillionth(z1 + by)];
    if (top <= foot) throw goneUnder(name);
    return { ...solid, box: [x0, y0, foot, x1, y1, top] };
  }
  if ('bar' in solid) {
    const top = Math.max(solid.bar.from[2], solid.bar.to[2]);
    seen(top);
    const [from, to] = barEnds(solid.bar.from, solid.bar.to, by, name);
    if (Math.min(solid.bar.from[2], solid.bar.to[2]) <= 0 && from[2] === to[2] && top > 0)
      throw goneUnder(name);
    return { ...solid, bar: { ...solid.bar, from, to } };
  }
  const heights = solid.faces.flatMap(({ ring }) => ring.map(([, , z]) => z));
  const [foot, top] = [Math.min(...heights), Math.max(...heights)];
  seen(top);
  const at = (z: number): number => (z === foot && foot <= 0 ? z : toMillionth(z + by));
  if (heights.some((z) => z !== foot && at(z) <= at(foot))) throw goneUnder(name);
  const faces = solid.faces.map((face) => ({
    ...face,
    ring: face.ring.map(([x, y, z]): Point3 => [x, y, at(z)])
  }));
  return { ...solid, faces };
}

/** The number moved; a sum stays a sum. */
const numRaised = (v: Num, by: number): Num =>
  typeof v === 'number' ? toMillionth(v + by) : `${v} ${by < 0 ? '-' : '+'} ${Math.abs(by)}`;

const isByFloor = (repeat: Repeat | undefined): boolean => !!repeat && 'floors' in repeat;

/** Whether the copies of the item stand at different heights. */
function isStacked({ repeat }: Item): boolean {
  if (!repeat) return false;
  if ('floors' in repeat) return true;
  return 'step' in repeat ? repeat.step[2] !== 0 : repeat.z !== undefined;
}

const isNumeric = (v: unknown): boolean =>
  typeof v === 'object' && v !== null ? Object.values(v).every(isNumeric) : typeof v !== 'string';

/** Moves the numbers of an item that is no group; with `foot`, what stands on the ground keeps it. */
function numbersRaised(item: Item, by: number, foot: boolean): Item {
  const ofFoot = (z: Num): Num => (foot ? z : numRaised(z, by));
  if ('box' in item) {
    const [x0, y0, z0, x1, y1, z1] = item.box;
    return { ...item, box: [x0, y0, ofFoot(z0), x1, y1, numRaised(z1, by)] };
  }
  if ('rim' in item) {
    const [low, high] = item.rim.z;
    return { ...item, rim: { ...item.rim, z: [ofFoot(low), numRaised(high, by)] } };
  }
  if ('roof' in item) {
    const { base, eave, ridge } = item.roof;
    const heights = { base: ofFoot(base), eave: numRaised(eave, by), ridge: numRaised(ridge, by) };
    return { ...item, roof: { ...item.roof, ...heights } };
  }
  const up = (point: readonly Num[]) => [point[0], point[1], numRaised(point[2], by)];
  if ('bar' in item) {
    const { from, to } = item.bar;
    const isPlain = foot && isNumeric([from, to]);
    const [a, b] = isPlain
      ? barEnds(from as Point3, to as Point3, by, item.name)
      : [up(from), up(to)];
    return { ...item, bar: { ...item.bar, from: a, to: b } } as Item;
  }
  if ('levels' in item) {
    const levels: ItemLevel[] =
      foot && isNumeric(item.levels)
        ? levelsRaised(item.levels as ShapeLevel[], by, item.name)
        : item.levels.map((level, i) => ({
            ...level,
            z: i ? numRaised(level.z, by) : ofFoot(level.z)
          }));
    return { ...item, levels };
  }
  return item;
}

/** Moves the item as one, with all that is in it and all its copies. */
function wholeRaised(item: Item, by: number): Item {
  if (item.on) return { ...item, on: { ...item.on, z: numRaised(item.on.z ?? 0, by) } };
  const isPlain = !('group' in item) && !item.cut && !item.move && !isByFloor(item.repeat);
  if (isPlain) return numbersRaised(item, by, false);
  const [x, y, z] = item.move?.by ?? [0, 0, 0];
  return { ...item, move: { ...item.move, by: [x, y, numRaised(z, by)] } };
}

const lowestOf = (solid: ShapeSolid): number => {
  if ('levels' in solid) return solid.levels[0].z;
  if ('box' in solid) return solid.box[2];
  if ('bar' in solid) return Math.min(solid.bar.from[2], solid.bar.to[2]);
  return Math.min(...solid.faces.flatMap(({ ring }) => ring.map(([, , z]) => z)));
};

/** Moves an item of version 3; `path` has the names of the items it is in. */
function itemRaised(item: Item, by: number, path: string[], solids: ShapeSolid[]): Item {
  const here = [...path, item.name];
  const own = solids.filter(({ items }) => here.every((name, i) => items?.[i] === name));
  if (own.every((solid) => lowestOf(solid) > 0)) return wholeRaised(item, by);
  if (isStacked(item))
    throw new NotRaised(`${here.join(' / ')} has copies on the ground and over it`);
  const inside = (items: Item[]) => items.map((one) => itemRaised(one, by, here, solids));
  // the solid itself, without its cuts
  const isIt = ({ items }: ShapeSolid) => items?.length === here.length;
  const made =
    'group' in item
      ? { ...item, group: inside(item.group) }
      : numbersRaised(
          item,
          by,
          own.some((solid) => isIt(solid) && lowestOf(solid) <= 0)
        );
  return { ...made, ...(item.cut && { cut: inside(item.cut) }) };
}

/** Metres: numbers that differ by less are the same, but for the rounding of what is turned. */
const SAME_M = 1e-5;

/** Whether two values are the same, their numbers but for rounding, names of solids and items aside. */
function isAlike(one: unknown, other: unknown): boolean {
  if (typeof one === 'number' && typeof other === 'number') return Math.abs(one - other) < SAME_M;
  if (typeof one !== 'object' || typeof other !== 'object' || !one || !other) return one === other;
  const [a, b] = [Object.entries(one), Object.entries(other)];
  return (
    a.length === b.length &&
    a.every(([key, value]) => isAlike(value, (other as Record<string, unknown>)[key]))
  );
}

const numbersOf = (shape: Shape): object[] =>
  everySolid(shape).map(({ name: _name, items: _items, ...solid }) => solid);

/**
 * The file with every height moved by `by` metres, but for the feet of what stands on the ground:
 * the mesh over the ground is the same one, moved. What a version 3 file comes to is held to what
 * the same rule makes of the solids it came to before. Throws `NotRaised` with every part that
 * would not be there any more, or with what no rule moves.
 */
export function raiseShape(file: ShapeFile, by: number): ShapeFile {
  /** The parts that no rule moves, by why. */
  const left = new Map<string, Set<string>>();
  const wanted = withEachSolid(file.shape, (solid) => {
    try {
      return solidRaised(solid, by);
    } catch (e) {
      if (!(e instanceof PartNotRaised)) throw e;
      left.set(e.why, (left.get(e.why) ?? new Set()).add(e.part));
      return solid;
    }
  });
  if (left.size)
    throw new NotRaised(
      [...left].map(([why, parts]) => `${[...parts].join(', ')} ${why}`).join('; ')
    );
  const { described } = file;
  const solids = described && everySolid(file.shape);
  const raised: ShapeFile = described
    ? {
        ...file,
        described: {
          ...described,
          solids: described.solids.map((item) => itemRaised(item, by, [], solids!))
        }
      }
    : { ...file, shape: wanted };
  const name = shapeFileName(file);
  let read: ShapeFile;
  try {
    read = parseShapeFile(formatShapeFile(raised), name);
  } catch (e) {
    throw new NotRaised(`moved, it cannot be read: ${(e as Error).message}`, { cause: e });
  }
  if (!isAlike(numbersOf(read.shape), numbersOf(wanted)))
    throw new NotRaised('no rule moves the heights that its items are written with');
  return read;
}
