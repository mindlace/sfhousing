// Items written out as the flat list of solids that the rest of the code reads.
import type { Cut, FromItems, Point3, Problems, Shape, ShapeLevel, ShapeSolid } from '../shape.js';
import {
  blockOf,
  rimCount,
  rimSolids,
  roofSolid,
  sideName,
  type PlainRim,
  type PlainRoof
} from './kinds.js';
import { mirrorSolid, placeSolid, toMillionth, withEachSolid } from './place.js';
import { floorHeights, numberOf, saidOf, SumError, type Names } from './sums.js';
import {
  AXES,
  MOST_ITEMS,
  MOST_SOLIDS,
  type ByFloor,
  type Described,
  type Floors,
  type Item,
  type ItemKeys,
  type Num,
  type Places,
  type Repeat,
  type RoofItem,
  type Steps
} from './types.js';

/** What an item hands down to those in it. */
interface Outer extends FromItems {
  items: string[];
  /** The names of the copy of each that is being worked out, with its number. */
  path: string[];
  /** What the names in a sum stand for. */
  names: Names;
}

/** What is wrong with a solid's numbers, as the item has them; none when they are good. */
type FaultsOf = (solid: ShapeSolid) => string[];

/** What writing out tells, each item's first problem alone, and how it checks a solid. */
interface Run {
  problems: Problems;
  /** The items told of; two may have one path. The floors of the whole stand for themselves. */
  told: Set<Item | Floors>;
  faultsOf: FaultsOf;
  /** The names each item that nothing is made of has been checked with. */
  checked: Map<Item, Set<string>>;
  /** A number for the floors of each set of names, those of the same heights having the same. */
  floorsNumbers: { byHeights: Map<string, number>; byList: WeakMap<number[], number> };
  /** Items worked through so far, those that nothing is made of too. */
  walked: number;
  /** The item that a count of 0 leaves out which is being checked, and `walked` without it. */
  leftOut: { path: string[]; from: number };
}

/** Too many items are worked through, those that nothing is made of too. */
class TooManyWalked extends Error {
  constructor(
    readonly items: number,
    /** The item that is alone too many. */
    readonly path?: string[]
  ) {
    super();
  }
}

/**
 * Counts an item inside one that a count of 0 leaves out; throws past the limit. The item left out
 * is counted already, in the size of the whole.
 */
function countWalked(run: Run, path: string[], isLeftOut: boolean): void {
  if (!isLeftOut) {
    if (run.walked > MOST_ITEMS) throw new TooManyWalked(run.walked);
    run.leftOut = { path, from: run.walked - 1 };
    return;
  }
  const items = ++run.walked - run.leftOut.from;
  if (items > MOST_ITEMS) throw new TooManyWalked(items, run.leftOut.path);
}

/** Which floors these are. Told by their heights only once for each list, which may be long. */
function floorsNumber({ floorsNumbers: { byHeights, byList } }: Run, floors: number[]): number {
  let number = byList.get(floors);
  if (number === undefined) {
    const heights = floors.join();
    number = byHeights.get(heights) ?? byHeights.size;
    byHeights.set(heights, number);
    byList.set(floors, number);
  }
  return number;
}

/** Whether the item is still to be checked with these names; from now on it has been. */
function isUnchecked(run: Run, item: Item, { floors, storey }: Names): boolean {
  const seen = run.checked.get(item) ?? new Set();
  run.checked.set(item, seen);
  const key = `${floors && floorsNumber(run, floors)} ${storey}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function tell(run: Run, about: Item | Floors, lines: () => void): void {
  if (!run.told.has(about)) lines();
  run.told.add(about);
}

/** What `work` gives; null when a sum in it is wrong, and that is told of the item, at `path`. */
function worked<T>(run: Run, item: Item, path: string[], work: () => T): T | null {
  try {
    return work();
  } catch (e) {
    if (!(e instanceof SumError)) throw e;
    tell(run, item, () => run.problems.at(path.join(' / ')).add(e.message));
    return null;
  }
}

/** The names for what is in a group, or in the whole, told of as `about`: with its own floors. */
function insideNames(
  floors: Floors | undefined,
  names: Names,
  run: Run,
  about: Item | Floors,
  path: string[]
): Names | null {
  if (!floors) return names;
  try {
    return { ...names, floors: floorHeights(floors, names) };
  } catch (e) {
    if (!(e instanceof SumError)) throw e;
    const here = path.length ? run.problems.at(path.join(' / ')) : run.problems;
    tell(run, about, () => here.at('floors').add(e.message));
    return null;
  }
}

const isByFloor = <N>(repeat: Repeat<N> | undefined): repeat is ByFloor<N> =>
  repeat !== undefined && 'floors' in repeat;

function countOf(v: Num, names: Names): number {
  const count = numberOf(v, names);
  if (Number.isInteger(count) && count >= 0) return count;
  throw new SumError(`the count ${saidOf(v, count)} not a whole number of 0 or more`);
}

/** A first or last floor. */
function floorOf(v: Num, names: Names): number {
  const floor = numberOf(v, names);
  if (Number.isInteger(floor)) return floor;
  throw new SumError(`the floor ${saidOf(v, floor)} not a whole number`);
}

function floorRange({ floors }: ByFloor, names: Names): ByFloor<number> {
  if (!names.floors) throw new SumError('there are no floors to repeat by');
  const last = names.floors.length - 1;
  const [from, to] = floors.map((v) => floorOf(v, names));
  if (from < 1) throw new SumError(`the repeat goes from floor ${from}, and the first is 1`);
  if (to > last) throw new SumError(`the repeat goes to floor ${to}, and the last is ${last}`);
  if (from > to) throw new SumError(`the repeat goes from floor ${from} down to floor ${to}`);
  return { floors: [from, to] };
}

/** The repeat with its sums worked out. */
function repeatOf(repeat: Repeat, names: Names): Repeat<number> {
  if (isByFloor(repeat)) return floorRange(repeat, names);
  const number = (v: Num) => numberOf(v, names);
  if ('step' in repeat)
    return { step: repeat.step.map(number) as Point3, count: countOf(repeat.count, names) };
  return Object.fromEntries(
    AXES.flatMap((axis) => {
      const places = repeat[axis];
      if (places === undefined) return [];
      const numbers = Array.isArray(places)
        ? places.map(number)
        : { step: number(places.step), count: countOf(places.count, names) };
      return [[axis, numbers]];
    })
  );
}

/** One working out of an item: of each floor it is repeated on, or the one. */
interface Pass {
  storey: number | undefined;
  /** How far up it goes. */
  z: number;
}

function passesOf(repeat: Repeat<number> | undefined, { floors, storey }: Names): Pass[] {
  if (!isByFloor(repeat)) return [{ storey, z: 0 }];
  const [from, to] = repeat.floors;
  // floorRange has seen that the floors are there
  return floors!.slice(from - 1, to).map((z, i) => ({
    storey: toMillionth(floors![from + i] - z),
    z
  }));
}

/** What the items come to: their solids, and all that is worked through for them. */
interface Size {
  solids: number;
  items: number;
  /** The counting stopped here, past a limit: they come to more. */
  over?: true;
}

/** 0 when either is, however large the other. */
const times = (a: number, b: number): number => (a && b ? a * b : 0);

/** How many of the item there are, its images among them. */
function copiesOf({ mirror }: ItemKeys, repeat: Repeat<number> | undefined): number {
  const images = mirror ? 2 : 1;
  if (!repeat) return images;
  if (isByFloor(repeat)) return images * (repeat.floors[1] - repeat.floors[0] + 1);
  if ('step' in repeat) return times(images, repeat.count);
  return AXES.reduce((count, axis) => {
    const places = repeat[axis] ?? [0];
    return times(count, Array.isArray(places) ? places.length : places.count);
  }, images);
}

/** The name of a copy, numbered when there are more than one. */
const nameOf = (name: string, copies: number, copy: number): string =>
  copies > 1 ? `${name} ${copy + 1}` : name;

const sizeOf = (items: readonly Item[], outer: Outer, run: Run): Size =>
  items
    .map((item) => sizeOfOne(item, outer, run))
    .reduce(
      (sum, { solids, items, over }) => ({
        solids: sum.solids + solids,
        items: sum.items + items,
        ...((sum.over || over) && { over: true })
      }),
      { solids: 0, items: 0 }
    );

/** The items in an item: of its group, and those it is cut by. */
const innerOf = (item: Item): Item[] => [
  ...('group' in item ? item.group : []),
  ...(item.cut ?? [])
];

/** The solids that one copy of an item comes to by itself. */
function solidCount(item: Item): number {
  if ('group' in item) return 0;
  return 'rim' in item ? rimCount(item.rim) : 1;
}

/** The item's size, worked out from the counts: no copy is made. */
function sizeOfOne(item: Item, outer: Outer, run: Run): Size {
  const here = [...outer.items, item.name];
  const written = item.repeat;
  const repeat =
    written && worked(run, item, [...outer.path, item.name], () => repeatOf(written, outer.names));
  if (repeat === null) return { solids: 0, items: 1 };
  const copies = copiesOf(item, repeat);
  if (!copies) return { solids: 0, items: 1 };

  const inside = (names: Names, copy: number): Size => {
    const path = [...outer.path, nameOf(item.name, copies, copy)];
    const own = 'group' in item ? insideNames(item.floors, names, run, item, path) : names;
    if (!own) return { solids: 0, items: 0 };
    const { solids, ...size } = sizeOf(innerOf(item), { items: here, path, names: own }, run);
    return { ...size, solids: solids + solidCount(item) };
  };
  if (!isByFloor(repeat)) {
    const { solids, items, over } = inside(outer.names, 0);
    return {
      solids: times(copies, solids),
      items: Math.max(1, times(copies, 1 + items)),
      ...(over && { over })
    };
  }
  // floor by floor, since a count in it may use `storey`; no further than a limit
  const images = item.mirror ? 2 : 1;
  const size: Size = { solids: 0, items: 0 };
  for (const [p, { storey }] of passesOf(repeat, outer.names).entries()) {
    if (size.over || tooMany(size)) return { ...size, over: true };
    const { solids, items, over } = inside({ ...outer.names, storey }, p * images);
    size.solids += times(images, solids);
    size.items += times(images, 1 + items);
    if (over) size.over = true;
  }
  return size;
}

/** How many items a file is written with: a group is not one, but each in it or in a cut is. */
export const entriesOf = ({ solids }: Described): number =>
  solids.reduce(
    (sum, item) => sum + ('group' in item ? 0 : 1) + entriesOf({ solids: innerOf(item) }),
    0
  );

/** What is too many of the size; null when nothing is. */
function tooMany({ solids, items, over }: Size): string | null {
  const least = over ? 'at least ' : '';
  if (solids > MOST_SOLIDS) return `comes to ${least}${solids} solids, ${MOST_SOLIDS} at most`;
  if (items > MOST_ITEMS)
    return `comes to ${least}${items} items, those of no solid too, ${MOST_ITEMS} at most`;
  return null;
}

/** Tells the innermost items whose copies alone are too many; false when there is none. */
function tellTooMany(items: readonly Item[], outer: Outer, run: Run): boolean {
  const told = items.map((item) => {
    const problem = tooMany(sizeOfOne(item, outer, run));
    if (!problem) return false;
    // the sums were good when the whole was sized
    const repeat = item.repeat && repeatOf(item.repeat, outer.names);
    const copies = copiesOf(item, repeat);
    const here = [...outer.items, item.name];
    const names = { ...outer.names, storey: passesOf(repeat, outer.names)[0].storey };
    const path = [...outer.path, item.name];
    const own = 'group' in item ? insideNames(item.floors, names, run, item, path)! : names;
    if (tellTooMany(innerOf(item), { items: here, path, names: own }, run)) return true;
    // without copies only a rim is too many by itself, by its sides
    if (copies < 2 && !('rim' in item)) return false;
    run.problems.at([...outer.path, item.name].join(' / ')).add(problem);
    return true;
  });
  return told.includes(true);
}

/** The places n times the step, never a running sum. */
const placesAlong = (places: number[] | Steps<number, number>): number[] =>
  Array.isArray(places) ? places : Array.from({ length: places.count }, (_, n) => n * places.step);

/** How far each copy is moved, along x first, then y, then z. */
export function placesOf(repeat: Places<number>): Point3[] {
  if ('step' in repeat) {
    const [x, y, z] = repeat.step.map((step) => placesAlong({ step, count: repeat.count }));
    return x.map((_, n) => [x[n], y[n], z[n]]);
  }
  const [xs, ys, zs] = AXES.map((axis) => placesAlong(repeat[axis] ?? [0]));
  return zs.flatMap((z) => ys.flatMap((y) => xs.map((x): Point3 => [x, y, z])));
}

const NOTHING: Shape = { solids: [] };

const shapeOf = (solids: ShapeSolid[], cuts: Cut[]): Shape => ({
  solids,
  ...(cuts.length && { cuts })
});

/** The shapes as one, the solids of each after those of the one before. */
function together(shapes: readonly Shape[]): Shape {
  let from = 0;
  const cuts = shapes.flatMap((shape) => {
    const start = from;
    from += shape.solids.length;
    return (shape.cuts ?? []).map((cut) => ({ ...cut, first: start + cut.first }));
  });
  const solids = shapes.flatMap((shape) => shape.solids);
  return shapeOf(solids, cuts);
}

/** The shape less what each of the items comes to; one that comes to nothing cuts nothing. */
function lessAll({ solids, cuts = [] }: Shape, items: readonly [name: string, Shape][]): Shape {
  const own = items.map(([name, away]) => ({ name, first: 0, count: solids.length, away }));
  return shapeOf(
    solids,
    solids.length ? [...cuts, ...own.filter((c) => c.away.solids.length)] : []
  );
}

/** The shape as what is in an item, under the item's name. */
const under = (item: string, { solids, cuts = [] }: Shape): Shape =>
  shapeOf(
    solids.map((solid) => ({ ...solid, name: `${item} / ${solid.name}` })),
    cuts.map((cut) => ({ ...cut, name: `${item} / ${cut.name}`, away: under(item, cut.away) }))
  );

/** The item's move and mirror with their sums worked out: what they make of its shape. */
function imagesOf({ move, mirror }: ItemKeys, names: Names) {
  const number = (v: Num) => numberOf(v, names);
  const at = move && {
    turn: number(move.turn ?? 0),
    by: (move.by ?? [0, 0, 0]).map(number) as Point3
  };
  const line: ['x' | 'y', number] | undefined =
    mirror && ('x' in mirror ? ['x', number(mirror.x)] : ['y', number(mirror.y)]);
  return (shape: Shape): Shape[] => {
    const own = at ? withEachSolid(shape, (solid) => placeSolid(solid, at)) : shape;
    return line ? [own, withEachSolid(own, (solid) => mirrorSolid(solid, ...line))] : [own];
  };
}

const movedBy = (shape: Shape, by: Point3): Shape =>
  withEachSolid(shape, (solid) => placeSolid(solid, { turn: 0, by }));

/** A solid as the item has it, its sums worked out: not yet known to be a solid. */
function solidNumbers(kind: object, names: Names): object {
  const numbers = (v: unknown): unknown => {
    if (typeof v === 'string') return numberOf(v, names);
    return Array.isArray(v) ? v.map(numbers) : v;
  };
  const fields = (v: unknown, keys: readonly string[]): unknown => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    return Object.fromEntries(
      Object.entries(v).map(([key, value]) => [key, keys.includes(key) ? numbers(value) : value])
    );
  };
  const { levels, box, bar, rim, roof } = kind as {
    levels?: ShapeLevel[];
    box?: unknown;
    bar?: unknown;
    rim?: object;
    roof?: { eaves?: unknown };
  };
  return {
    ...kind,
    ...(levels !== undefined && {
      levels: Array.isArray(levels)
        ? levels.map((level) => fields(level, ['z', 'outline', 'rect', 'holes']))
        : levels
    }),
    ...(box !== undefined && { box: numbers(box) }),
    ...(bar !== undefined && { bar: fields(bar, ['from', 'to', 'width']) }),
    ...(rim && { rim: fields(rim, ['z', 'outline', 'rect', 'in', 'out']) }),
    ...(roof && {
      roof: {
        ...(fields(roof, ['rect', 'base', 'eave', 'ridge', 'slope', 'steps']) as object),
        ...(roof.eaves !== undefined && { eaves: fields(roof.eaves, ['out', 'thick']) })
      }
    })
  };
}

/**
 * The solids an item of any kind but a group comes to, where it is written; null when its sums or its
 * numbers are wrong, and that is told.
 */
function solidsHere(
  run: Run,
  item: Item,
  path: string[],
  kind: object,
  names: Names
): ShapeSolid[] | null {
  const name = path.join(' / ');
  const areGood = (solids: ShapeSolid[]): boolean => {
    const faults = solids.flatMap(run.faultsOf);
    if (faults.length) tell(run, item, () => run.problems.found.push(...faults));
    return !faults.length;
  };
  const numbers = worked(run, item, path, () => solidNumbers(kind, names));
  if (!numbers) return null;
  if ('rim' in numbers) {
    const rim = numbers.rim as PlainRim;
    const block = worked(run, item, path, () => blockOf(name, rim));
    if (!block || !areGood([block])) return null;
    return worked(run, item, path, () => {
      const solids = rimSolids(name, rim);
      if (solids.some((solid) => run.faultsOf(solid).length))
        throw new SumError('goes further in or out than the outline has room for');
      return solids;
    });
  }
  const solids =
    'roof' in numbers
      ? worked(run, item, path, () => [
          roofSolid(name, numbers.roof as PlainRoof, (kind as RoofItem).roof)
        ])
      : [{ name, ...numbers } as ShapeSolid];
  return solids && areGood(solids) ? solids : null;
}

/**
 * The item's solids, in the order of the file, and its cuts, named from the item on. Where a count of
 * 0 leaves it or an item about it out, nothing is made of it, and its sums and numbers are checked all
 * the same.
 */
function madeOf(item: Item, outer: Outer, run: Run, isLeftOut = false): Shape {
  const { name, label = outer.label, basis = outer.basis, cut = [], move, mirror, ...rest } = item;
  const { repeat: written, ...kind } = rest;
  const here = [...outer.items, name];
  const repeat =
    written && worked(run, item, [...outer.path, name], () => repeatOf(written, outer.names));
  if (repeat === null) return NOTHING;
  const copies = copiesOf(item, repeat);
  const isMade = !isLeftOut && copies > 0;
  // once for each set of names, however many floors and copies are about it
  if (!isMade && !isUnchecked(run, item, outer.names)) return NOTHING;
  if (!isMade) countWalked(run, [...outer.path, name], isLeftOut);
  const from: FromItems & Pick<Outer, 'items'> = {
    items: here,
    ...(label && { label }),
    ...(basis && { basis })
  };

  let passes = passesOf(repeat, outer.names).map((pass, p) => ({ ...pass, p }));
  // where nothing is made, a floor tells nothing that another of its height does not
  if (!isMade) passes = [...new Map(passes.map((pass) => [pass.storey, pass])).values()];
  const made = passes.flatMap(({ storey, z, p }) => {
    const names = { ...outer.names, storey };
    const copy = isByFloor(repeat) ? p * (mirror ? 2 : 1) : 0;
    const path = [...outer.path, isMade ? nameOf(name, copies, copy) : name];
    const images = worked(run, item, path, () => imagesOf({ name, move, mirror }, names));
    if (!images) return [];
    const own = 'group' in kind ? insideNames(kind.floors, names, run, item, path) : names;
    if (!own) return [];
    const inner = { ...from, path, names: own };
    let whole: Shape | null;
    if ('group' in kind)
      whole = together(kind.group.map((one) => madeOf(one, inner, run, !isMade)));
    else {
      // the numbers are as written, and are placed only once they are known to be good
      const solids = solidsHere(run, item, path, kind, names);
      whole = solids && { solids: solids.map((solid) => ({ ...solid, ...from })) };
    }
    const away = cut.map((one): [string, Shape] => [one.name, madeOf(one, inner, run, !isMade)]);
    if (!isMade || !whole) return [];
    const shapes = images(lessAll(whole, away));
    return isByFloor(repeat) ? shapes.map((shape) => movedBy(shape, [0, 0, z])) : shapes;
  });
  if (!isMade) return NOTHING;
  const all =
    repeat && !isByFloor(repeat)
      ? placesOf(repeat).flatMap((by) => made.map((shape) => movedBy(shape, by)))
      : made;
  return together(
    all.map((copy, n) => {
      const copyName = nameOf(name, copies, n);
      const named = under(copyName, copy);
      if ('group' in kind) return named;
      const side = (i: number) => ('rim' in kind ? sideName(kind.rim, i) : '');
      const solids = copy.solids.map((solid, i) => ({ ...solid, name: `${copyName}${side(i)}` }));
      return { ...named, solids };
    })
  );
}

/** What all the items come to; null when too many are worked through, and that is told. */
function allOf(items: readonly Item[], top: Outer, run: Run): Shape | null {
  try {
    const shape = together(items.map((item) => madeOf(item, top, run)));
    if (run.walked > MOST_ITEMS) throw new TooManyWalked(run.walked);
    return shape;
  } catch (e) {
    if (!(e instanceof TooManyWalked)) throw e;
    const here = e.path ? run.problems.at(e.path.join(' / ')) : run.problems;
    here.add(tooMany({ solids: 0, items: e.items, over: true })!);
    return null;
  }
}

/** The solids and cuts of a well-formed shape; null when it is told what is wrong with it. */
export function writeOut(
  { floors, solids }: Described,
  problems: Problems,
  faultsOf: FaultsOf
): Shape | null {
  const run: Run = {
    problems,
    told: new Set(),
    faultsOf,
    checked: new Map(),
    floorsNumbers: { byHeights: new Map(), byList: new WeakMap() },
    walked: 0,
    leftOut: { path: [], from: 0 }
  };
  const names = floors ? insideNames(floors, {}, run, floors, []) : {};
  if (!names) return null;
  const top: Outer = { items: [], path: [], names };
  const size = sizeOf(solids, top, run);
  if (run.told.size) return null;
  const problem = tooMany(size);
  if (problem) {
    if (!tellTooMany(solids, top, run)) problems.add(problem);
    return null;
  }
  run.walked = size.items;
  const written = allOf(solids, top, run);
  if (!written || run.told.size) return null;
  if (!written.solids.length) problems.add('comes to no solids');
  return written.solids.length ? written : null;
}
