// Items written out as the flat list of solids that the rest of the code reads.
import type { FromItems, Point3, Problems, Shape, ShapeSolid } from '../shape.js';
import { mirrorSolid, placeSolid } from './place.js';
import {
  AXES,
  MOST_ITEMS,
  MOST_SOLIDS,
  type Described,
  type Item,
  type ItemKeys,
  type Num,
  type Repeat,
  type Steps
} from './types.js';

/** What an item hands down to those in it. */
interface Outer extends FromItems {
  items: string[];
  /** The names of the first copy of each, with its number. */
  path: string[];
}

/** Whether a solid's numbers are good, as the item has them; tells what is wrong. */
type IsGood = (solid: ShapeSolid) => boolean;

/** form.ts lets nothing but numbers through. */
const numberOf = (v: Num): number => v as number;

/** What the items come to: their solids, and all that is worked through for them. */
interface Size {
  solids: number;
  items: number;
}

/** 0 when either is, however large the other. */
const times = (a: number, b: number): number => (a && b ? a * b : 0);

/** How many of the item there are, its images among them. */
function copiesOf({ mirror, repeat }: ItemKeys): number {
  const images = mirror ? 2 : 1;
  if (!repeat) return images;
  if ('step' in repeat) return times(images, numberOf(repeat.count));
  return AXES.reduce((count, axis) => {
    const places = repeat[axis] ?? [0];
    return times(count, Array.isArray(places) ? places.length : numberOf(places.count));
  }, images);
}

const sizeOf = (items: readonly Item[]): Size =>
  items
    .map(sizeOfOne)
    .reduce(
      (sum, { solids, items }) => ({ solids: sum.solids + solids, items: sum.items + items }),
      { solids: 0, items: 0 }
    );

/** The item's size, worked out from the counts: no copy is made. */
function sizeOfOne(item: Item): Size {
  const copies = copiesOf(item);
  const inside = 'group' in item ? sizeOf(item.group) : { solids: 1, items: 0 };
  return {
    solids: times(copies, inside.solids),
    items: Math.max(1, times(copies, 1 + inside.items))
  };
}

/** How many items a file is written with: a group is not one, but each in it is. */
export const entriesOf = ({ solids }: Described): number =>
  solids.reduce((sum, item) => sum + ('group' in item ? entriesOf({ solids: item.group }) : 1), 0);

/** What is too many of the size; null when nothing is. */
function tooMany({ solids, items }: Size): string | null {
  if (solids > MOST_SOLIDS) return `comes to ${solids} solids, ${MOST_SOLIDS} at most`;
  if (items > MOST_ITEMS)
    return `comes to ${items} items, those of no solid too, ${MOST_ITEMS} at most`;
  return null;
}

/** Tells the innermost items whose copies alone are too many; false when there is none. */
function tellTooMany(items: readonly Item[], inside: string[], problems: Problems): boolean {
  const told = items.map((item) => {
    const problem = tooMany(sizeOfOne(item));
    if (!problem) return false;
    const path = [...inside, item.name];
    if ('group' in item && tellTooMany(item.group, path, problems)) return true;
    if (copiesOf(item) < 2) return false;
    problems.at(path.join(' / ')).add(problem);
    return true;
  });
  return told.includes(true);
}

/** The places n times the step, never a running sum. */
const placesAlong = (places: Num[] | Steps): number[] =>
  Array.isArray(places)
    ? places.map(numberOf)
    : Array.from({ length: numberOf(places.count) }, (_, n) => n * numberOf(places.step));

/** How far each copy is moved, along x first, then y, then z. */
export function placesOf(repeat: Repeat): Point3[] {
  if ('step' in repeat) {
    const [x, y, z] = repeat.step.map((step) => placesAlong({ step, count: repeat.count }));
    return x.map((_, n) => [x[n], y[n], z[n]]);
  }
  const [xs, ys, zs] = AXES.map((axis) => placesAlong(repeat[axis] ?? [0]));
  return zs.flatMap((z) => ys.flatMap((y) => xs.map((x): Point3 => [x, y, z])));
}

/** What the item comes to, copy by copy, the image of each right after it. */
function copiesMade(solids: ShapeSolid[], { move, mirror, repeat }: ItemKeys): ShapeSolid[][] {
  const { by = [0, 0, 0], turn = 0 } = move ?? {};
  const at = { turn: numberOf(turn), by: by.map(numberOf) as Point3 };
  const own = move ? solids.map((solid) => placeSolid(solid, at)) : solids;
  const images = [own];
  if (mirror) {
    const [axis, line] = 'x' in mirror ? (['x', mirror.x] as const) : (['y', mirror.y] as const);
    images.push(own.map((solid) => mirrorSolid(solid, axis, numberOf(line))));
  }
  if (!repeat) return images;
  return placesOf(repeat).flatMap((by) =>
    images.map((image) => image.map((solid) => placeSolid(solid, { turn: 0, by })))
  );
}

/** The item's solids, in the order of the file, named from the item on. */
function solidsOf(item: Item, outer: Outer, isGood: IsGood): ShapeSolid[] {
  const copies = copiesOf(item);
  if (!copies) return [];
  const { name, label = outer.label, basis = outer.basis, move, mirror, repeat, ...kind } = item;
  const named = (copy: number) => (copies > 1 ? `${name} ${copy + 1}` : name);
  const from: FromItems & Pick<Outer, 'items'> = {
    items: [...outer.items, name],
    ...(label && { label }),
    ...(basis && { basis })
  };
  const path = [...outer.path, named(0)];

  let solids: ShapeSolid[];
  if ('group' in kind)
    solids = kind.group.flatMap((inner) => solidsOf(inner, { ...from, path }, isGood));
  else {
    // the numbers are as written, and are placed only once they are known to be good
    const solid = { name: path.join(' / '), ...kind } as ShapeSolid;
    solids = isGood(solid) ? [{ ...solid, ...from }] : [];
  }
  const inGroup = 'group' in kind;
  return copiesMade(solids, { name, move, mirror, repeat }).flatMap((copy, n) =>
    copy.map((solid) => ({
      ...solid,
      name: inGroup ? `${named(n)} / ${solid.name}` : named(n)
    }))
  );
}

/** The solids of a well-formed shape; null when it is told what is wrong with it. */
export function writeOut({ solids }: Described, problems: Problems, isGood: IsGood): Shape | null {
  const size = sizeOf(solids);
  const problem = tooMany(size) ?? (size.solids ? null : 'comes to no solids');
  if (problem) {
    if (!tellTooMany(solids, [], problems)) problems.add(problem);
    return null;
  }
  let allGood = true;
  const told: IsGood = (solid) => {
    const good = isGood(solid);
    allGood &&= good;
    return good;
  };
  const written = solids.flatMap((item) => solidsOf(item, { items: [], path: [] }, told));
  return allGood ? { solids: written } : null;
}
