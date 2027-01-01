// The shape files of the hand-made towers (`pipeline/towers/`): the format, its checks, its hash
// and its writer. pipeline/towers/README.md describes the format for a person writing one.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pointInRing, ringArea } from '../../../src/lib/solids/rings.js';
import { canonicalJson } from '../lock.js';
import { shapeFileName } from './drawn.js';
import { isFields, isText, itemProblems, type Fields } from './items/form.js';
import { rectOutline } from './items/outlines.js';
import { everySolid, toMillionth } from './items/place.js';
import { describedText } from './items/text.js';
import type { Basis, Described } from './items/types.js';
import { writeOut } from './items/write-out.js';
import { reviewProblems, type ShapeReview } from './review-form.js';

export { rectOutline, shapeFileName };
export type { ReviewedPatch, ShapeReview, Verdict } from './review-form.js';

export type Point2 = [number, number];
export type Point3 = [number, number, number];

/** An outline at a height; a level with neither `outline` nor `rect` carries on the one below. */
export interface ShapeLevel {
  z: number;
  /** Corners, anticlockwise from above. */
  outline?: Point2[];
  /** x0, y0, x1, y1. */
  rect?: [number, number, number, number];
  holes?: Point2[][];
}

/** What writing out says of a solid. A file never has these. */
export interface FromItems {
  /** The names of the items it is in, its own last. */
  items?: string[];
  label?: string;
  basis?: Basis;
}

export type ShapeSolid = FromItems &
  (
    | {
        name: string;
        levels: ShapeLevel[];
        /** Every side wall, or the walls from corner `first` on to corner `last`. */
        curved?: true | [first: number, last: number][];
      }
    | {
        name: string;
        box: [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];
      }
    | {
        name: string;
        /** `side`: which way two sides face. Writing out says it of a turned post, never a file. */
        bar: { from: Point3; to: Point3; width: number; side?: Point3 };
      }
    | {
        name: string;
        /**
         * Closed: each ring flat and anticlockwise from outside, the curved ones one curved wall.
         * Writing a roof out gives it, never a file.
         */
        faces: { ring: Point3[]; curved?: true }[];
      }
  );

/** `count` solids from `first` on are joined, less `away`. */
export interface Cut {
  /** The path of the item that is taken away. */
  name: string;
  first: number;
  count: number;
  away: Shape;
}

export interface Shape {
  solids: ShapeSolid[];
  /**
   * What writing out takes away from some of the solids, inner cuts before outer ones; no key when
   * there is none. A file never has it.
   */
  cuts?: Cut[];
}

/** Something the file states that no source settles. */
export interface ShapeGuess {
  what: string;
  value?: string;
  why: string;
}

/** A shape against the LiDAR: its mean distances from the wall and the roof points, metres. */
export interface ShapeErrors {
  /** Null when no point measures a wall: the eaves are lower than the points counted, 4 m. */
  wallM: number | null;
  roofM: number;
  triangles: number;
}

/** Written by `scripts/assay score`: today's shape and the file's, on the same points. */
export interface Comparison {
  /** What was compared: `shapeHash`, `pointsHash` (review.ts) and the two of comparison.ts. */
  hashes: { shape: string; today: string; points: string; trees: string };
  /** How many points both were measured on. */
  points: number;
  /** The points left out of both, at the places that the review excuses as trees; null: all count. */
  trees: { places: number; points: number } | null;
  today: ShapeErrors;
  model: ShapeErrors;
}

/** A flat list of solids. Before it, `sfh-shape/1` held a shape for far and one for near. */
export const SHAPE_FORMAT_2 = 'sfh-shape/2';
/** Items, in groups or not, which are written out as solids. */
export const SHAPE_FORMAT = 'sfh-shape/3';

export interface ShapeFile {
  format: typeof SHAPE_FORMAT_2 | typeof SHAPE_FORMAT;
  bid: string;
  /** Every lot the building stands on, sorted. */
  lots: string[];
  name?: { text: string; source: string };
  sources: string[];
  guesses: ShapeGuess[];
  /** Metres; +x is `angle` degrees anticlockwise of east. */
  frame: { crs: 'EPSG:7131'; origin: Point2; angle: number };
  /** Buildings the model stands in for; `alsoOn` names their lots outside `lots`. */
  replaces?: { bid: string; alsoOn?: string[] }[];
  /**
   * Parts that have to stand past the building's space, by their solids' name; of a version 3 file
   * also by the name of any item, or its path without copies' numbers (boundary.ts).
   */
  outside?: { part: string; why: string }[];
  /** The solids are drawn as they are, not joined into one; the owner has to have reviewed it. */
  join?: false;
  /** What is drawn, at every zoom; the items of a version 3 file written out. */
  shape: Shape;
  /** `shape` as a version 3 file has it. No key of the file. */
  described?: Described;
  /** What someone who did not make the shape found of it (review.ts); none yet when it is not there. */
  review?: ShapeReview;
  /** Whether the shape is closer to the points than today's (comparison.ts). */
  comparison?: Comparison;
}

export const TOWERS_DIR = path.join(import.meta.dirname, '../../towers');

/** A point of EPSG:7131 in the file's frame. */
export function toFrame({ origin, angle }: ShapeFile['frame'], [x, y]: Point2): Point2 {
  const turn = (angle * Math.PI) / 180;
  const [east, north] = [x - origin[0], y - origin[1]];
  return [
    east * Math.cos(turn) + north * Math.sin(turn),
    north * Math.cos(turn) - east * Math.sin(turn)
  ];
}

/** Square metres: twice a triangle's area under this has its corners on one line. */
const ON_ONE_LINE = 1e-9;

const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const isNumbers = (v: unknown, count: number): v is number[] =>
  Array.isArray(v) && v.length === count && v.every((n) => Number.isFinite(n));
const isRing = (v: unknown): v is Point2[] =>
  Array.isArray(v) && v.length >= 3 && v.every((p) => isNumbers(p, 2));

/** The side of the line a to b that c is on: 1 left, -1 right, 0 on it. */
function sideOf(a: Point2, b: Point2, c: Point2): number {
  const twiceArea = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return Math.abs(twiceArea) < ON_ONE_LINE ? 0 : Math.sign(twiceArea);
}

/** Metres: a corner this far past an edge's bounds, by rounding, still touches the edge. */
const WITHIN_M = 1e-9;

/** Whether c, on the line a to b, is on the edge itself. */
const within = (a: Point2, b: Point2, c: Point2): boolean =>
  [0, 1].every(
    (k) => Math.min(a[k], b[k]) - WITHIN_M <= c[k] && c[k] <= Math.max(a[k], b[k]) + WITHIN_M
  );

/** Whether the edges a to b and c to d cross or touch. Two on one line may do neither. */
function edgesMeet(a: Point2, b: Point2, c: Point2, d: Point2): boolean {
  const [ofC, ofD, ofA, ofB] = [sideOf(a, b, c), sideOf(a, b, d), sideOf(c, d, a), sideOf(c, d, b)];
  return (
    (ofC * ofD < 0 && ofA * ofB < 0) ||
    (ofC === 0 && within(a, b, c)) ||
    (ofD === 0 && within(a, b, d)) ||
    (ofA === 0 && within(c, d, a)) ||
    (ofB === 0 && within(c, d, b))
  );
}

const edgesOf = (ring: Point2[]): [Point2, Point2][] =>
  ring.map((corner, i) => [corner, ring[(i + 1) % ring.length]]);

/** Whether the ring crosses or touches itself, folds back on itself or has a corner twice. */
function crossesItself(ring: Point2[]): boolean {
  const edges = edgesOf(ring);
  for (let i = 0; i < edges.length; i++) {
    const [a, b] = edges[i];
    const [, c] = edges[(i + 1) % edges.length];
    if (a[0] === b[0] && a[1] === b[1]) return true;
    const turnsBack = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0;
    if (sideOf(a, b, c) === 0 && turnsBack) return true;
    for (let j = i + 2; j < edges.length; j++) {
      if (i === 0 && j === edges.length - 1) continue;
      if (edgesMeet(a, b, ...edges[j])) return true;
    }
  }
  return false;
}

const ringsMeet = (one: Point2[], other: Point2[]): boolean =>
  edgesOf(one).some((e) => edgesOf(other).some((f) => edgesMeet(...e, ...f)));

/** Collects problems, each led by where it is. */
export class Problems {
  readonly found: string[];
  constructor(
    private readonly where = '',
    found: string[] = []
  ) {
    this.found = found;
  }

  at(where: string): Problems {
    return new Problems(this.where ? `${this.where}, ${where}` : where, this.found);
  }

  add(what: string): void {
    this.found.push(this.where ? `${this.where}: ${what}` : what);
  }

  /** Reports the keys not among `known`. */
  keys(v: Fields, known: readonly string[]): void {
    for (const key of Object.keys(v)) if (!known.includes(key)) this.add(`unknown key "${key}"`);
  }
}

/** The level's own rings, outline first; null when it has none or they cannot be read. */
function ownRings(level: Fields, problems: Problems): Point2[][] | null {
  const { outline, rect, holes = [] } = level;
  if (outline !== undefined && rect !== undefined) {
    problems.add('both an outline and a rect');
    return null;
  }
  if (outline === undefined && rect === undefined) {
    if (level.holes !== undefined) problems.add('holes without an outline or a rect');
    return null;
  }
  let outer: Point2[];
  if (rect !== undefined) {
    if (!isNumbers(rect, 4)) {
      problems.add('the rect is not four numbers');
      return null;
    }
    if (rect[2] <= rect[0] || rect[3] <= rect[1]) {
      problems.add('the rect has no size');
      return null;
    }
    outer = rectOutline(rect as NonNullable<ShapeLevel['rect']>);
  } else if (isRing(outline)) outer = outline;
  else {
    problems.add('the outline is not a list of three or more corners');
    return null;
  }
  if (!Array.isArray(holes) || !holes.every(isRing)) {
    problems.add('holes is not a list of rings of three or more corners');
    return null;
  }
  return [outer, ...holes];
}

/** Problems of the rings of one level, each by itself and one against another. */
function ringProblems([outline, ...holes]: Point2[][], problems: Problems): void {
  if (crossesItself(outline)) problems.add('the outline crosses itself');
  else if (ringArea(outline) < 0) problems.add('the outline runs clockwise');
  holes.forEach((hole, h) => {
    if (crossesItself(hole)) problems.add(`hole ${h + 1} crosses itself`);
    if (ringsMeet(hole, outline) || !pointInRing(hole[0], outline))
      problems.add(`hole ${h + 1} is not inside the outline`);
    for (const [k, other] of holes.slice(0, h).entries())
      if (ringsMeet(hole, other) || pointInRing(hole[0], other) || pointInRing(other[0], hole))
        problems.add(`hole ${h + 1} meets hole ${k + 1}`);
  });
}

/** Whether the outline below reaches the one above by a slope: ring for ring, corner for corner. */
function slopeProblems(below: Point2[][], above: Point2[][], problems: Problems): void {
  if (below[0].length !== above[0].length)
    problems.add(`a slope from ${below[0].length} corners to ${above[0].length}`);
  if (below.length !== above.length) {
    problems.add(`a slope from ${below.length - 1} holes to ${above.length - 1}`);
    return;
  }
  for (let r = 1; r < below.length; r++) {
    if (below[r].length !== above[r].length)
      problems.add(`hole ${r} slopes from ${below[r].length} corners to ${above[r].length}`);
    else if (ringArea(below[r]) * ringArea(above[r]) < 0)
      problems.add(`hole ${r} turns the other way from the level below`);
  }
}

function levelsProblems(solid: Fields, problems: Problems): void {
  problems.keys(solid, ['name', 'levels', 'curved']);
  const { levels, curved } = solid;
  if (!Array.isArray(levels) || levels.length < 2) {
    problems.add('fewer than two levels');
    return;
  }
  let [below, belowZ]: [Point2[][] | null, number] = [null, -Infinity];
  const cornerCounts = new Set<number>();
  const heights: number[] = [];
  for (const [i, level] of levels.entries()) {
    if (!isFields(level) || !Number.isFinite(level.z)) {
      problems.add(`level ${i + 1} has no height z`);
      return;
    }
    const z = level.z as number;
    const here = problems.at(`z ${z}`);
    here.keys(level, ['z', 'outline', 'rect', 'holes']);
    if (z < belowZ) problems.add(`z ${z} is lower than the level before, ${belowZ}`);
    const rings = ownRings(level, here);
    if (rings) {
      ringProblems(rings, here);
      if (below && z > belowZ) slopeProblems(below, rings, here);
      cornerCounts.add(rings[0].length);
    } else if (i === 0) problems.add('the first level has no outline');
    below = rings ?? below;
    belowZ = z;
    heights.push(z);
  }
  const last = heights.length - 1;
  for (const [end, next] of [
    [0, 1],
    [last, last - 1]
  ])
    if (heights[end] === heights[next])
      problems.at(`z ${heights[end]}`).add('the outline at this end has no height');
  if (curved === undefined || curved === true) return;
  // a pair counts corners from the outline's first, so it can mark other walls on another outline
  const [corners, ...others] = cornerCounts;
  if (others.length)
    problems.add(
      `curved pairs on outlines of ${corners} corners and of ${others.join(', ')}: split the solid`
    );
  const isCorner = (c: number) => Number.isInteger(c) && c >= 0 && c < Math.min(corners, ...others);
  if (
    !Array.isArray(curved) ||
    !curved.length ||
    !curved.every((pair) => isNumbers(pair, 2) && pair.every(isCorner) && pair[0] !== pair[1])
  )
    problems.add('curved is neither true nor pairs of two different corners every outline has');
}

function solidProblems(solid: unknown, number: number, problems: Problems): void {
  if (!isFields(solid)) {
    problems.at(`solid ${number}`).add('not an object');
    return;
  }
  const here = problems.at(isText(solid.name) ? solid.name : `solid ${number}`);
  if (!isText(solid.name)) here.add('no name');
  const kinds = ['levels', 'box', 'bar'].filter((kind) => solid[kind] !== undefined);
  if (kinds.length !== 1) {
    here.add('needs one of levels, box or bar');
    return;
  }
  if (kinds[0] === 'levels') {
    levelsProblems(solid, here);
    return;
  }
  here.keys(solid, ['name', kinds[0]]);
  if (kinds[0] === 'box') {
    const { box } = solid;
    if (!isNumbers(box, 6)) here.add('the box is not six numbers');
    else if ([0, 1, 2].some((axis) => box[axis + 3] <= box[axis])) here.add('the box has no size');
    return;
  }
  const { bar } = solid;
  if (!isFields(bar) || !isNumbers(bar.from, 3) || !isNumbers(bar.to, 3)) {
    here.add('the bar needs from and to, three numbers each, and a width');
    return;
  }
  here.keys(bar, ['from', 'to', 'width']);
  const { from, to } = bar;
  const width = Number.isFinite(bar.width) ? (bar.width as number) : 0;
  if (width <= 0 || from.every((v, axis) => v === to[axis])) here.add('the bar has no size');
}

function shapeSolidsProblems(shape: unknown, problems: Problems): void {
  if (!isFields(shape) || !Array.isArray(shape.solids) || !shape.solids.length) {
    problems.add('no solids');
    return;
  }
  problems.keys(shape, ['solids']);
  shape.solids.forEach((solid, i) => solidProblems(solid, i + 1, problems));
}

/** Problems of a solid that writing out made of faces, where it is placed. */
function facesProblems(
  { name, faces }: Extract<ShapeSolid, { faces: unknown }>,
  problems: Problems
): void {
  const here = problems.at(name);
  if (!faces.every(({ ring }) => ring.every((corner) => isNumbers(corner, 3))))
    here.add('the roof has a corner that is not three numbers');
  else if (
    faces.some(({ ring }) => new Set(ring.map((corner) => corner.join())).size < ring.length)
  )
    here.add('the roof has no size');
}

/** A solid without what writing out says of it. */
function asWritten({ items: _items, label: _label, basis: _basis, ...solid }: ShapeSolid) {
  return solid;
}

/** The solid as a file could have it. */
function asInFile(solid: ShapeSolid): object {
  const written = asWritten(solid);
  if (!('bar' in written)) return written;
  const { side: _side, ...bar } = written.bar;
  return { ...written, bar };
}

/**
 * Checks the solids where they ended up: a number can become too large, or a thin solid nothing.
 * Of each item's copies the first that is wrong is told, and how many more are. False when any is.
 */
function placedAreGood(
  solids: ShapeSolid[],
  faultsOf: (solid: object) => string[],
  problems: Problems
): boolean {
  const wrong = new Map<string, { faults: string[]; more: number }>();
  for (const solid of solids) {
    const faults = faultsOf(asInFile(solid));
    if (!faults.length) continue;
    const item = solid.items!.join(' / ');
    const first = wrong.get(item);
    if (first) first.more++;
    else wrong.set(item, { faults, more: 0 });
  }
  for (const [item, { faults, more }] of wrong) {
    problems.found.push(...faults);
    if (more)
      problems.at(item).add(`${more} more of its copies ${more > 1 ? 'are' : 'is'} wrong too`);
  }
  return !wrong.size;
}

/** The items of a version 3 file as solids, once they are well formed and every solid is good. */
function writtenOut(described: unknown, problems: Problems): Shape | null {
  const before = problems.found.length;
  const faultsOf = (solid: object): string[] => {
    const own = new Problems('shape');
    // no item has `faces`: the form of each has been checked
    if ('faces' in solid) facesProblems(solid as Extract<ShapeSolid, { faces: unknown }>, own);
    else solidProblems(solid, 1, own);
    return own.found;
  };
  itemProblems(described, problems);
  if (problems.found.length > before) return null;
  const shape = writeOut(described as Described, problems, faultsOf);
  return shape && placedAreGood(everySolid(shape), faultsOf, problems) ? shape : null;
}

const HASHES = ['shape', 'today', 'points', 'trees'];
const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) > 0;
const isDistance = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0;

function comparisonProblems(comparison: unknown, problems: Problems): void {
  if (!isFields(comparison)) {
    problems.add('not an object');
    return;
  }
  const { hashes, points, trees } = comparison;
  const shapes = ['today', 'model'];
  problems.keys(comparison, ['hashes', 'points', 'trees', ...shapes]);
  if (isFields(hashes)) problems.at('hashes').keys(hashes, HASHES);
  for (const name of HASHES)
    if (!isFields(hashes) || !/^[0-9a-f]{64}$/.test(String(hashes[name])))
      problems.add(`no hash of ${name}`);
  if (!isCount(points)) problems.add('points is not a count');
  if (trees !== null) {
    const here = problems.at('trees');
    if (
      !isFields(trees) ||
      !isCount(trees.places) ||
      !(isCount(trees.points) || trees.points === 0)
    )
      here.add('neither null nor places and points');
    else here.keys(trees, ['places', 'points']);
  }
  for (const name of shapes) {
    const here = problems.at(name);
    const errors = comparison[name];
    if (!isFields(errors)) {
      here.add('no errors');
      continue;
    }
    here.keys(errors, ['wallM', 'roofM', 'triangles']);
    const { wallM, roofM, triangles } = errors;
    if (!(wallM === null || isDistance(wallM)) || !isDistance(roofM) || !isCount(triangles))
      here.add('needs wallM, roofM and triangles');
  }
  const [today, model] = shapes.map((name) => {
    const errors = comparison[name];
    return isFields(errors) && errors.wallM === null;
  });
  if (today !== model) problems.add('today and model: one has a wallM and the other none');
}

const FILE_KEYS = [
  'format',
  'bid',
  'lots',
  'name',
  'sources',
  'guesses',
  'frame',
  'replaces',
  'outside',
  'join',
  'shape',
  'review',
  'comparison'
] as const satisfies readonly Exclude<keyof ShapeFile, 'described'>[];

/** Keys of the format before a file had a review; scripts/convert-reviews.ts takes them out. */
export const OLD_KEYS = ['scores', 'accepted', 'pastFootprintM'] as const;

/** The file of what its text holds, or everything wrong with it. */
function readFile(value: unknown): { file: ShapeFile } | { problems: string[] } {
  const problems = new Problems();
  if (!isFields(value)) return { problems: ['not an object'] };
  if (value.format !== SHAPE_FORMAT_2 && value.format !== SHAPE_FORMAT)
    return {
      problems: [
        `the format is ${JSON.stringify(value.format)}, and only ${SHAPE_FORMAT_2} and ` +
          `${SHAPE_FORMAT} are read: one shape, under the key "shape"`
      ]
    };
  if (OLD_KEYS.some((key) => key in value))
    return { problems: ['the old format: run npx tsx scripts/convert-reviews.ts'] };
  problems.keys(value, FILE_KEYS);
  if (!isText(value.bid)) problems.add('no bid');

  const { lots, name, sources, guesses, frame, replaces, outside, review, comparison } = value;
  if (!isTexts(lots)) problems.add('no lots');
  else if (lots.some((lot, i) => i > 0 && lot <= lots[i - 1]))
    problems.add('the lots are not sorted, each once');
  if (name !== undefined) {
    if (!isFields(name) || !isText(name.text) || !isText(name.source))
      problems.add('the name needs a text and a source');
    else problems.at('name').keys(name, ['text', 'source']);
  }
  if (!isTexts(sources)) problems.add('no sources');

  if (!Array.isArray(guesses)) problems.add('guesses is not a list');
  else
    guesses.forEach((guess: unknown, i) => {
      const here = problems.at(`guess ${i + 1}`);
      if (!isFields(guess) || !isText(guess.what) || !isText(guess.why)) {
        here.add('needs what and why');
        return;
      }
      here.keys(guess, ['what', 'value', 'why']);
      if (guess.value !== undefined && !isText(guess.value)) here.add('the value is not a text');
    });

  if (!isFields(frame)) problems.add('no frame');
  else {
    problems.at('frame').keys(frame, ['crs', 'origin', 'angle']);
    if (frame.crs !== 'EPSG:7131') problems.add("the frame's crs is not EPSG:7131");
    if (!isNumbers(frame.origin, 2) || !Number.isFinite(frame.angle))
      problems.add('the frame needs an origin and an angle');
  }

  if (replaces !== undefined) {
    if (!Array.isArray(replaces)) problems.add('replaces is not a list');
    else
      replaces.forEach((replaced: unknown, i) => {
        const here = problems.at(`replaces ${i + 1}`);
        if (!isFields(replaced) || !isText(replaced.bid)) {
          here.add('no bid');
          return;
        }
        here.keys(replaced, ['bid', 'alsoOn']);
        if (replaced.bid === value.bid) here.add("the file's own building");
        if (replaced.alsoOn !== undefined && !isTexts(replaced.alsoOn))
          here.add('alsoOn is not a list of lots');
      });
  }

  if (outside !== undefined) {
    const named = new Set<string>();
    if (!Array.isArray(outside)) problems.add('outside is not a list');
    else
      outside.forEach((entry: unknown, i) => {
        const here = problems.at(`outside ${i + 1}`);
        if (!isFields(entry) || !isText(entry.part) || !isText(entry.why)) {
          here.add('needs part and why');
          return;
        }
        here.keys(entry, ['part', 'why']);
        if (named.has(entry.part)) here.add(`"${entry.part}" is named already`);
        named.add(entry.part);
      });
  }

  if (review !== undefined) reviewProblems(review, problems.at('review'));
  if (comparison !== undefined) comparisonProblems(comparison, problems.at('comparison'));
  if (value.join !== undefined) {
    if (value.join !== false) problems.add('join is only ever false');
    if (!isFields(review) || review.by !== 'owner')
      problems.add('join: false is only for a landmark that the owner has reviewed');
    if (Array.isArray(lots) && lots.length > 1) problems.add('join: false is only for one lot');
  }
  let written: Shape | null = null;
  if (value.format === SHAPE_FORMAT) written = writtenOut(value.shape, problems.at('shape'));
  else shapeSolidsProblems(value.shape, problems.at('shape'));
  if (value.join === false && written?.cuts)
    problems
      .at('shape')
      .at(written.cuts[0].name)
      .add('a cut, which a file with join: false cannot have');
  if (problems.found.length) return { problems: problems.found };
  const file = written ? { ...value, shape: written, described: value.shape } : value;
  return { file: file as unknown as ShapeFile };
}

/** Everything wrong with a parsed shape file, each problem naming where it is; none when good. */
export function shapeProblems(value: unknown): string[] {
  const read = readFile(value);
  return 'problems' in read ? read.problems : [];
}

/** The file read and checked; throws, naming the file and every problem. */
export function parseShapeFile(text: string, fileName: string): ShapeFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new Error(`${fileName}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  const read = readFile(value);
  if ('problems' in read) throw new Error(`${fileName}:\n  ${read.problems.join('\n  ')}`);
  return read.file;
}

/** Every shape file in the folder by its building's id, in the order of the file names. */
export function readShapeFiles(dir: string): Map<string, ShapeFile> {
  const files = new Map<string, ShapeFile>();
  const names = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  for (const name of names.sort()) {
    const file = parseShapeFile(fs.readFileSync(path.join(dir, name), 'utf8'), name);
    const first = files.get(file.bid);
    if (first)
      throw new Error(`${name}: building ${file.bid} already has a file, ${shapeFileName(first)}`);
    if (name !== shapeFileName(file))
      throw new Error(`${name}: its building and lots make the name ${shapeFileName(file)}`);
    files.set(file.bid, file);
  }
  return files;
}

/** Every number in the value to a millionth, none of them a negative zero. */
function toMillionths(value: unknown): unknown {
  if (typeof value === 'number') return toMillionth(value);
  if (Array.isArray(value)) return value.map(toMillionths);
  if (!isFields(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, toMillionths(v)]));
}

const inOneOrder = (values: unknown[]): unknown[] =>
  values
    .map((value) => ({ value, text: canonicalJson(value) }))
    .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : 0))
    .map(({ value }) => value);

/**
 * The solids by their numbers alone, in one order however the file has them. Those that are cut are
 * one entry with all that is taken away from them, whichever item of theirs the file cuts.
 */
function hashedSolids({ solids, cuts = [] }: Shape): unknown[] {
  const entries = solids.map((solid): unknown => {
    const { name: _name, ...numbers } = asWritten(solid);
    return toMillionths(numbers);
  });
  const isLeft = (entry: unknown) => entry !== undefined;
  const ofSame = Map.groupBy(cuts, ({ first, count }) => `${first} ${count}`);
  for (const same of ofSame.values()) {
    const [{ first, count }] = same;
    const of = inOneOrder(entries.slice(first, first + count).filter(isLeft));
    const away = inOneOrder(same.flatMap((cut) => hashedSolids(cut.away)));
    entries.fill(undefined, first, first + count);
    entries[first] = { of, away };
  }
  return inOneOrder(entries.filter(isLeft));
}

/**
 * sha256 of the file's canonical JSON without what was found of it (`review`, `comparison`) and
 * `outside`, which moves no wall. Of a version 3 file the solids it comes to and their cuts are
 * taken, so names, labels and groups change nothing.
 */
export function shapeHash(file: ShapeFile): string {
  const { described: _described, ...rest } = file;
  const shape = file.format === SHAPE_FORMAT ? hashedSolids(file.shape) : file.shape;
  return createHash('sha256')
    .update(
      canonicalJson({
        ...rest,
        shape,
        review: undefined,
        comparison: undefined,
        outside: undefined
      })
    )
    .digest('hex');
}

const shapeText = (shape: Shape): string =>
  `{\n    "solids": [\n${shape.solids.map((s) => `      ${JSON.stringify(s)}`).join(',\n')}\n    ]\n  }`;

/**
 * The file as it is committed: its keys in the format's order, one line a solid. A version 3 file
 * is written as it was described, not as the solids it comes to.
 */
export function formatShapeFile(file: ShapeFile): string {
  const lines = FILE_KEYS.filter((key) => file[key] !== undefined).map((key) => {
    const text =
      key === 'shape'
        ? file.described
          ? describedText(file.described)
          : shapeText(file.shape)
        : key === 'lots' || key === 'frame' || key === 'name'
          ? JSON.stringify(file[key])
          : JSON.stringify(file[key], null, 2).replaceAll('\n', '\n  ');
    return `  ${JSON.stringify(key)}: ${text}`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}

/** The lots that only buildings the file replaces stand on, by what the file says. */
export const lotsOfReplaced = ({ replaces = [] }: Pick<ShapeFile, 'replaces'>): string[] =>
  [...new Set(replaces.flatMap(({ alsoOn = [] }) => alsoOn))].sort();

/** What tells which buildings a file draws. */
export type DrawnBy = Pick<ShapeFile, 'bid' | 'lots' | 'replaces'>;

/**
 * A problem for each building two files would draw: one that has a file and is replaced in another,
 * or that two files replace. `bids` are the two files' own buildings, the one at fault first.
 */
export function drawnTwice(
  files: ReadonlyMap<string, DrawnBy>
): { bids: [string, string]; problem: string }[] {
  const replacedIn = new Map<string, DrawnBy>();
  return [...files.values()].flatMap((file) =>
    (file.replaces ?? []).flatMap(({ bid }) => {
      const name = shapeFileName(file);
      const [itself, first] = [files.get(bid), replacedIn.get(bid)];
      replacedIn.set(bid, file);
      const out: { bids: [string, string]; problem: string }[] = [];
      if (itself)
        out.push({
          bids: [file.bid, bid],
          problem: `${name}: it replaces ${bid}, which ${shapeFileName(itself)} draws`
        });
      if (first)
        out.push({
          bids: [file.bid, first.bid],
          problem: `${bid} is replaced by both ${shapeFileName(first)} and ${name}`
        });
      return out;
    })
  );
}

/**
 * A problem for each building the file replaces that stands on a lot outside the file's own and
 * not named in its `alsoOn`: replacing it takes it off the map there too, so the file has to say
 * so. `lotsOf` gives each building's lots in the data; a building it does not hold has none.
 */
export function replacedElsewhere(
  file: ShapeFile,
  lotsOf: ReadonlyMap<string, string[]>
): string[] {
  return (file.replaces ?? []).flatMap(({ bid, alsoOn = [] }) => {
    const unsaid = (lotsOf.get(bid) ?? []).filter(
      (lot) => !file.lots.includes(lot) && !alsoOn.includes(lot)
    );
    return unsaid.length
      ? [`${shapeFileName(file)}: ${bid} also stands on ${unsaid.join(', ')}, not in its alsoOn`]
      : [];
  });
}
