// Changes to a copy of a hand-made tower's shape (pipeline/towers), by which the tools and those who
// judge a model are tried: a wall moved, a part gone, a block added. `inCopy` gives the copy.
import {
  rectOutline,
  SHAPE_FORMAT_2,
  shapeFileName,
  type Point2,
  type Point3,
  type ShapeFile,
  type ShapeSolid
} from '../pipeline/lib/towers/shape.js';

export { inCopy } from './assay-copy.js';

/** A side of the building's own frame. */
export type Side = '+x' | '-x' | '+y' | '-y';
export type Change = (solids: ShapeSolid[]) => ShapeSolid[];

const isBox = (s: ShapeSolid): s is Extract<ShapeSolid, { box: unknown }> => 'box' in s;
const hasLevels = (s: ShapeSolid): s is Extract<ShapeSolid, { levels: unknown }> => 'levels' in s;

/** Every height over the ground changed so; a part with nothing left between its ends goes. */
export const heights = (to: (z: number) => number): Change => {
  const of = (z: number) => (z > 0 ? Math.max(to(z), 0) : z);
  return (solids) =>
    solids.flatMap((s): ShapeSolid[] => {
      if (isBox(s)) {
        const [x0, y0, z0, x1, y1, z1] = s.box;
        return of(z1) > of(z0) ? [{ ...s, box: [x0, y0, of(z0), x1, y1, of(z1)] }] : [];
      }
      if (hasLevels(s)) {
        const levels = s.levels.map((level) => ({ ...level, z: of(level.z) }));
        return levels[0].z < levels.at(-1)!.z && levels.filter(({ z }) => z === 0).length < 2
          ? [{ ...s, levels }]
          : [];
      }
      // a roof, which only the items of a later version come to
      if ('faces' in s) {
        const before = new Set(s.faces.flatMap(({ ring }) => ring.map(([, , z]) => z)));
        const faces = s.faces.map((face) => ({
          ...face,
          ring: face.ring.map(([x, y, z]): Point3 => [x, y, of(z)])
        }));
        // two heights that become one leave a face with nothing between its ends
        return new Set([...before].map(of)).size === before.size ? [{ ...s, faces }] : [];
      }
      const [from, to_] = [s.bar.from, s.bar.to].map(([x, y, z]) => [x, y, of(z)] as const);
      return [{ ...s, bar: { ...s.bar, from: [...from], to: [...to_] } }];
    });
};

const axisOf = (side: Side): 0 | 1 => (side[1] === 'x' ? 0 : 1);
const signOf = (side: Side): 1 | -1 => (side[0] === '+' ? 1 : -1);

/** A ring's part that is not past `at` towards the side. */
export function cutRing(ring: Point2[], side: Side, at: number): Point2[] {
  const [axis, sign] = [axisOf(side), signOf(side)];
  const past = (p: Point2) => sign * (p[axis] - at);
  return ring.flatMap((p, i) => {
    const next = ring[(i + 1) % ring.length];
    const [a, b] = [past(p), past(next)];
    const kept: Point2[] = a <= 0 ? [p] : [];
    if (a * b < 0) {
      const share = a / (a - b);
      kept.push([0, 1].map((k) => p[k] + share * (next[k] - p[k])) as Point2);
    }
    return kept;
  });
}

/** Everything past `at` towards the side is gone. */
export const without =
  (side: Side, at: number): Change =>
  (solids) =>
    solids.flatMap((s): ShapeSolid[] => {
      const [axis, sign] = [axisOf(side), signOf(side)];
      if (isBox(s)) {
        const box = [...s.box] as typeof s.box;
        const [low, high] = [axis, axis + 3];
        if (sign > 0) box[high] = Math.min(box[high], at);
        else box[low] = Math.max(box[low], at);
        return box[low] < box[high] ? [{ ...s, box }] : [];
      }
      if (!hasLevels(s)) return [];
      const levels = s.levels.map(({ z, outline, rect, holes }) => {
        if (holes) throw new Error(`${s.name} has holes: take another model`);
        const ring = outline ?? (rect && rectOutline(rect));
        return ring ? { z, outline: cutRing(ring, side, at) } : { z };
      });
      if (levels[0].outline!.length < 3) return [];
      const end = levels.findIndex(({ outline }) => outline && outline.length < 3);
      return [{ name: s.name, levels: end < 0 ? levels : levels.slice(0, end) }];
    });

/** Along the side's axis, a place past `at` towards the side as it stands `out` metres further out. */
const movedPast = (side: Side, at: number, out: number) => {
  const sign = signOf(side);
  return (v: number) => (sign * (v - at) > 0 ? v + sign * out : v);
};

export const movedPoint = (side: Side, at: number, out: number) => {
  const [axis, to] = [axisOf(side), movedPast(side, at, out)];
  return (p: Point2) => p.map((v, k) => (k === axis ? to(v) : v)) as Point2;
};

/** Every corner past `at` towards the side stands so much further out. */
export const moved =
  (side: Side, at: number, out: number): Change =>
  (solids) => {
    const [axis, to] = [axisOf(side), movedPast(side, at, out)];
    const point = movedPoint(side, at, out);
    return solids.map((s) => {
      if (isBox(s))
        return { ...s, box: s.box.map((v, k) => (k % 3 === axis ? to(v) : v)) as typeof s.box };
      if (!hasLevels(s)) return s;
      const levels = s.levels.map(({ z, outline, rect, holes }) => {
        const ring = outline ?? (rect && rectOutline(rect));
        return {
          z,
          ...(ring && { outline: ring.map(point) }),
          ...(holes && { holes: holes.map((hole) => hole.map(point)) })
        };
      });
      return { ...s, levels };
    });
  };

export const gone =
  (part: string): Change =>
  (solids) => {
    if (!solids.some(({ name }) => name === part)) throw new Error(`no part is named ${part}`);
    return solids.filter(({ name }) => name !== part);
  };

export const added =
  (box: [number, number, number, number, number, number]): Change =>
  (solids) => [...solids, { name: 'made part', box }];

type Box = [number, number, number, number, number, number];

/**
 * The file with its solids changed. One of version 3 is refused: it is written from its items, so
 * that the change would be lost without a word.
 */
export function withChange(file: ShapeFile, change: Change): ShapeFile {
  if (file.format !== SHAPE_FORMAT_2)
    throw new Error(
      `${shapeFileName(file)} is of version 3, and only the solids of version 2 are changed`
    );
  return { ...file, shape: { solids: change(file.shape.solids) } };
}

/** What is done to a copy, for `damaged`. */
export type Damage =
  /** Corners past `at` towards the side stand `out` metres further out, or in when it is under 0. */
  | { what: 'wall moved' | 'wall over the neighbour'; side: Side; at: number; out: number }
  | { what: 'part removed'; index: number }
  | { what: 'roof flattened' }
  | { what: 'block added' | 'thin wall'; box: Box };

/** Metres between a roof's last two levels from which it is taken for a gable or a hip. */
const SLOPES_M = 1;

const slopes = (s: ShapeSolid): boolean => {
  const [below, last] = hasLevels(s) ? s.levels.slice(-2) : [];
  return !!last && !!(last.outline ?? last.rect) && last.z - below.z > SLOPES_M;
};

/** Whether the text has the name as words of its own, in any letters. */
const names = (text: string, name: string): boolean =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}(?![\\p{L}\\p{N}])`,
    'iu'
  ).test(text);

/** Without the part, and without what the maker says of it, which would tell that it is gone. */
function withoutPart(file: ShapeFile, index: number): ShapeFile {
  const part = file.shape.solids[index]?.name;
  if (part === undefined) throw new Error(`${file.bid} has no part ${index}`);
  const { outside, ...others } = withChange(file, (solids) => solids.filter((_, i) => i !== index));
  const left = outside?.filter((of) => !names(of.part, part) && !names(of.why, part));
  return {
    ...others,
    guesses: file.guesses.filter(
      ({ what, value = '', why }) => ![what, value, why].some((text) => names(text, part))
    ),
    ...(left?.length && { outside: left })
  };
}

/** The file with one thing wrong in its shape. */
export function damaged(file: ShapeFile, damage: Damage): ShapeFile {
  const changed = (change: Change) => withChange(file, change);
  switch (damage.what) {
    case 'wall moved':
    case 'wall over the neighbour':
      return changed(moved(damage.side, damage.at, damage.out));
    case 'part removed':
      return withoutPart(file, damage.index);
    case 'roof flattened':
      return changed((solids) =>
        solids.flatMap((s) => {
          if (!hasLevels(s) || !slopes(s)) return [s];
          const levels = s.levels.slice(0, -1);
          return levels.length < 2 ? [] : [{ ...s, levels }];
        })
      );
    case 'block added':
    case 'thin wall':
      return changed(added(damage.box));
  }
}
