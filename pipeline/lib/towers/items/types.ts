// The items of a version 3 shape file as they are written, and the limits they are held to.
// Nothing in this folder imports Node, so that a browser can write a file out too.

/** A number, or a sum in quotes. */
export type Num = number | string;

/** What an item rests on. One that says nothing is unknown, not measured. */
export const BASES = ['measured', 'photo', 'drawing', 'guess', 'generated'] as const;
export type Basis = (typeof BASES)[number];

export interface ItemKeys {
  /** Which one it is. */
  name: string;
  /** What it is, in any words. */
  label?: string;
  /** What is inside an item has the item's, unless it says otherwise; so has `label`. */
  basis?: Basis;
  /** Turned about its own origin, `turn` degrees anticlockwise, then moved. */
  move?: { by?: [Num, Num, Num]; turn?: Num };
  /** The item, and its image across the line where x or y is this. */
  mirror?: { x: Num } | { y: Num };
  repeat?: Repeat;
}

/** Copy n, from 0, is n times the step away. */
export interface Steps<Step = Num> {
  step: Step;
  count: Num;
}
/**
 * Copies of an item and its image: a grid of the places along each axis, from where the item is
 * written, or a line of steps.
 */
export type Repeat = Partial<Record<Axis, Num[] | Steps>> | Steps<[Num, Num, Num]>;
export const AXES = ['x', 'y', 'z'] as const;
export type Axis = (typeof AXES)[number];

export interface ItemLevel {
  z: Num;
  outline?: [Num, Num][];
  rect?: [Num, Num, Num, Num];
  holes?: [Num, Num][][];
}
export interface LevelsItem {
  levels: ItemLevel[];
  curved?: true | [first: number, last: number][];
}
export interface BoxItem {
  box: [x0: Num, y0: Num, z0: Num, x1: Num, y1: Num, z1: Num];
}
export interface BarItem {
  bar: { from: [Num, Num, Num]; to: [Num, Num, Num]; width: Num };
}
/** Items handled as one. */
export interface GroupItem {
  group: Item[];
}

export type Item = ItemKeys & (LevelsItem | BoxItem | BarItem | GroupItem);

/** `shape` as a version 3 file has it. */
export interface Described {
  solids: Item[];
}

/** Solids a file may come to once it is written out. */
export const MOST_SOLIDS = 5000;
/** How deep items may be nested; one in `shape.solids` is 1 deep. */
export const MOST_DEEP = 8;
/** Items worked through to write a file out, those that come to no solid too. */
export const MOST_ITEMS = 50_000;
