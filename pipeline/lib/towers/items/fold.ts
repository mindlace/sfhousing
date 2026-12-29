// A version 2 file's solids as items, those that are moved copies of another as its repeats. What
// is folded is written out as the same solids, number for number, in another order.
import type { Point3, ShapeSolid } from '../shape.js';
import { placeSolid, toMillionth } from './place.js';
import { AXES, type Axis, type Item, type Places, type Steps } from './types.js';
import { placesOf } from './write-out.js';

/** Fewer alike than this are left as they are. */
const FEWEST = 3;
/** How far a place, rounded to a millionth, may be from an even step's to be written as one, m. */
const EVEN_M = 1e-6;

const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]] as const; // prettier-ignore

/** A solid's first corner, by which it is told where it stands. */
function cornerOf(solid: ShapeSolid): Point3 {
  if ('bar' in solid) return solid.bar.from;
  if ('box' in solid) return [solid.box[0], solid.box[1], solid.box[2]];
  if ('faces' in solid) return solid.faces[0].ring[0];
  const { z, rect, outline } = solid.levels[0];
  const [x, y] = rect ?? outline![0];
  return [x, y, z];
}

/** The solid moved, its numbers alone as text. */
function numbersAt(solid: ShapeSolid, by: Point3): string {
  const { name: _name, ...numbers } = placeSolid(solid, { turn: 0, by });
  return JSON.stringify(numbers);
}

/**
 * What a solid has in common with those that may be copies of it: its form, and its name but for the
 * numbers in it. One that the file's `outside` names is joined to none of another name, since an
 * entry for an item covers its copies.
 */
function likenessOf(solid: ShapeSolid, index: number, outside: ReadonlySet<string>): string {
  const form = numbersAt(solid, cornerOf(solid).map((v) => 0 - v) as Point3);
  const { name } = solid;
  // copies are named for the item with their number, and an entry for that name is another solid's
  const takesAName = [...outside].some(
    (part) => part.replace(/ \d+$/, '') === name && part !== name
  );
  if (takesAName) return JSON.stringify(['alone', index]);
  if (outside.has(name)) return JSON.stringify(['outside', name, form]);
  return JSON.stringify(['', name.replace(/\d+(\.\d+)?/g, '#'), form]);
}

/** A place as a key: whole millionths. */
const keyOf = (at: readonly number[]): string => at.map((v) => Math.round(v * 1e6)).join();

type Grid = [number[], number[], number[]];
const sizeOf = (grid: Grid): number => grid.reduce((size, { length }) => size * length, 1);
const isFull = ([xs, ys, zs]: Grid, has: (at: Point3) => boolean): boolean =>
  xs.every((x) => ys.every((y) => zs.every((z) => has([x, y, z]))));

/** The largest full grid found that holds 0, 0, 0, each axis's places in no order. */
function largestGrid(places: readonly Point3[], has: (at: Point3) => boolean): Grid {
  const along = AXES.map((_, axis) =>
    places.filter((at) => at.every((v, k) => k === axis || v === 0)).map((at) => at[axis])
  );
  let largest: Grid = [[0], [0], [0]];
  for (const place of places) {
    // from the grid of the first and this one, as far as each axis in turn lets it grow
    const seed = place.map((v) => (v === 0 ? [0] : [0, v])) as Grid;
    if (!isFull(seed, has)) continue;
    for (const order of ORDERS) {
      const grid: Grid = [...seed];
      for (const axis of order)
        grid[axis] = along[axis].filter((v) =>
          isFull(grid.map((values, k) => (k === axis ? [v] : values)) as Grid, has)
        );
      if (sizeOf(grid) > sizeOf(largest)) largest = grid;
    }
  }
  return largest;
}

interface Line {
  step: Point3;
  count: number;
}

/** The longest line of even steps from 0, 0, 0. */
function longestLine(places: readonly Point3[], has: (at: Point3) => boolean): Line {
  let longest: Line = { step: [0, 0, 0], count: 1 };
  for (const step of places) {
    if (step.every((v) => v === 0)) continue;
    let count = 2;
    while (has(step.map((v) => v * count) as Point3)) count++;
    if (count > longest.count) longest = { step, count };
  }
  return longest;
}

/** Places along an axis as steps they may be written as, each to be tried; none when uneven. */
function stepsFor(places: readonly number[]): Steps<number, number>[] {
  const count = places.length;
  if (count < 3) return [];
  const mean = Math.round((places[count - 1] / (count - 1)) * 1e9) / 1e9;
  return [places[1], mean]
    .filter((step) => places.every((v, n) => Math.abs(v - n * step) <= EVEN_M))
    .map((step) => ({ step, count }));
}

/** Outward from 0 when it is at an end, otherwise upward. */
function inOrder(places: readonly number[]): number[] {
  const upward = places.toSorted((a, b) => a - b);
  return upward.at(-1) === 0 ? upward.reverse() : upward;
}

/** The largest repeat of the first of the solids that others of them make up, and which these are. */
function largestRepeat(
  alike: readonly ShapeSolid[]
): { repeat: Places<number>; copies: number[] } | null {
  if (alike.length < FEWEST) return null;
  const [first] = alike;
  const from = cornerOf(first);
  const places: Point3[] = [];
  const placed = new Set<string>();
  /** Which of the solids has these numbers. */
  const copyOf = new Map<string, number>();
  alike.forEach((solid, i) => {
    const at = cornerOf(solid).map((v, k) => toMillionth(v - from[k])) as Point3;
    const numbers = numbersAt(solid, [0, 0, 0]);
    if (placed.has(keyOf(at)) || numbersAt(first, at) !== numbers) return;
    places.push(at);
    placed.add(keyOf(at));
    copyOf.set(numbers, i);
  });
  const has = (at: Point3) => placed.has(keyOf(at));
  /** The solids that the repeat is written out as; null when any would be none of them. */
  const madeBy = (repeat: Places<number>): number[] | null => {
    const copies = placesOf(repeat).map((by) => copyOf.get(numbersAt(first, by)));
    const all = new Set(copies.filter((copy) => copy !== undefined));
    return all.size === copies.length ? [...all] : null;
  };

  const grid = largestGrid(places, has);
  const line = longestLine(places, has);
  if (Math.max(sizeOf(grid), line.count) < FEWEST) return null;
  const alongLine = line.count > sizeOf(grid) ? madeBy(line) : null;
  if (alongLine) return { repeat: line, copies: alongLine };
  let repeat: Partial<Record<Axis, number[] | Steps<number, number>>> = {};
  AXES.forEach((axis, k) => {
    if (grid[k].length > 1) repeat[axis] = inOrder(grid[k]);
  });
  for (const axis of AXES) {
    const listed = repeat[axis];
    if (!Array.isArray(listed)) continue;
    const even = stepsFor(listed).find((steps) => madeBy({ ...repeat, [axis]: steps }));
    if (even) repeat = { ...repeat, [axis]: even };
  }
  const copies = madeBy(repeat);
  return copies && copies.length >= FEWEST ? { repeat, copies } : null;
}

/**
 * The solids of a version 2 file as items: three or more of one form and of one name, but for the
 * numbers in it, are one item with a repeat, which stands where its first copy stood. `outside` is
 * the parts that the file's `outside` names.
 */
export function foldSolids(solids: readonly ShapeSolid[], outside: readonly string[] = []): Item[] {
  const named = new Set(outside);
  const alike = Map.groupBy(solids.keys(), (i) => likenessOf(solids[i], i, named));
  const items: [at: number, item: Item][] = [];
  for (let left of alike.values())
    while (left.length) {
      const [first] = left;
      const found = largestRepeat(left.map((i) => solids[i]));
      const item = solids[first] as Item;
      items.push([first, found ? { ...item, repeat: found.repeat } : item]);
      const taken = new Set(found?.copies ?? [0]);
      left = left.filter((_, k) => !taken.has(k));
    }
  return items.sort(([a], [b]) => a - b).map(([, item]) => item);
}
