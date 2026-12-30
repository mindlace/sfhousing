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
  /** What it is, in any words. It is the item's alone: what is inside has none of it. */
  label?: string;
  /** What is inside an item has the item's, unless it says otherwise. */
  basis?: Basis;
  /** Taken away from this item and from nothing else. They go with it wherever it is put. */
  cut?: Item[];
  /** Stands on a wall. Not together with `move`. */
  on?: OnWall;
  /** Turned about its own origin, `turn` degrees anticlockwise, then moved. */
  move?: { by?: [Num, Num, Num]; turn?: Num };
  /** The item, and its image across the line where x or y is this. */
  mirror?: { x: Num } | { y: Num };
  repeat?: Repeat;
}

/**
 * Where an item stands that is written on a south wall at y 0, x along it and outside below 0:
 * `along` metres from the start of the wall and `z` up, or up from its floor when it is repeated by
 * floor; both are 0 unless given. The wall is that from corner `corner` on of the box or levels `of`
 * in the same list, as its outline is written, at that height; or a line with outside on its right.
 */
export type OnWall = ({ of: string; corner: number } | { line: [[Num, Num], [Num, Num]] }) & {
  along?: Num;
  z?: Num;
};

/**
 * The floors of a building: the ground one and `count` - 1 more of one height above it, or their
 * heights, the last of which is the top.
 */
export type Floors = ({ from: Num; ground: Num; height: Num; count: Num } | { z: Num[] }) & {
  basis?: Basis;
};

/** Copy n, from 0, is n times the step away. */
export interface Steps<Step = Num, Count = Num> {
  step: Step;
  count: Count;
}
/** A grid of the places along each axis, from where the item is written, or a line of steps. */
export type Places<N = Num> = Partial<Record<Axis, N[] | Steps<N, N>>> | Steps<[N, N, N], N>;
/** A copy on each floor from the first of these to the second, both counted from 1. */
export interface ByFloor<N = Num> {
  floors: [N, N];
}
/**
 * Copies of an item and its image. An item repeated by floor is written as if its floor were at
 * z 0.
 */
export type Repeat<N = Num> = Places<N> | ByFloor<N>;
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
/** A wall that follows an outline, from one height to another: so far in and out from it. */
export type Rim<N = Num> = {
  z: [from: N, to: N];
  in?: N;
  out?: N;
  /** Along the walls from corner `first` on to corner `last` alone. */
  sides?: [first: number, last: number][];
} & ({ outline: [N, N][] } | { rect: [N, N, N, N] });
export interface RimItem {
  rim: Rim;
}

export const ROOF_KINDS = ['gable', 'hip', 'shed', 'vault'] as const;
/** The ways a ridge may run. */
export const ALONG = ['x', 'y'] as const;
/** The sides a shed may be high on. */
export const HIGH = ['+x', '-x', '+y', '-y'] as const;
/** A roof on a rect, solid from `base` up. The rest are heights too, but for `slope` and `steps`. */
export type Roof<N = Num> = {
  rect: [N, N, N, N];
  base: N;
  eave: N;
  ridge: N;
  /** Its slopes go on past the walls, `thick` straight down. */
  eaves?: { out: N; thick: N };
} & (
  | { kind: 'gable'; along: (typeof ALONG)[number] }
  /** The ridge's ends stand `slope` metres in from the rect's. */
  | { kind: 'hip'; along: (typeof ALONG)[number]; slope: N }
  | { kind: 'shed'; high: (typeof HIGH)[number] }
  /** `steps` flats make the curve. */
  | { kind: 'vault'; along: (typeof ALONG)[number]; steps: N }
);
export interface RoofItem {
  roof: Roof;
}
/** Items handled as one. */
export interface GroupItem {
  group: Item[];
  /** Its own, for what is in it. */
  floors?: Floors;
}

export type Item = ItemKeys & (LevelsItem | BoxItem | BarItem | RimItem | RoofItem | GroupItem);

/** `shape` as a version 3 file has it. */
export interface Described {
  floors?: Floors;
  solids: Item[];
}

/** Solids a file may come to once it is written out, those that are cut away among them. */
export const MOST_SOLIDS = 5000;
/** How deep items may be nested, in groups and in cuts; one in `shape.solids` is 1 deep. */
export const MOST_DEEP = 8;
/** Items worked through to write a file out, those that come to no solid too. */
export const MOST_ITEMS = 50_000;
