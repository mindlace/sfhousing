// A version 2 file's solids folded into items with repeats: what is joined, what is left as it is,
// and that a committed file gets its own solids back.
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../lib/lock';
import { foldSolids } from '../lib/towers/items/fold';
import type { Item, Repeat } from '../lib/towers/items/types';
import { entriesOf } from '../lib/towers/items/write-out';
import {
  formatShapeFile,
  parseShapeFile,
  readShapeFiles,
  SHAPE_FORMAT,
  shapeFileName,
  TOWERS_DIR,
  type Point2,
  type Point3,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { towersToCheck } from './tower-sample';

const files = readShapeFiles(TOWERS_DIR);

type Box = [number, number, number, number, number, number];
const rounded = (v: number) => Math.round(v * 1e6) / 1e6;
/** A box of 1 by 2 by 3 with its low corner there, with no error of a sum. */
const boxAt = (name: string, [x, y, z]: Point3): ShapeSolid => ({
  name,
  box: [x, y, z, x + 1, y + 2, z + 3].map(rounded) as Box
});
const boxesAt = (...corners: Point3[]) => corners.map((at, i) => boxAt(`box ${i + 1}`, at));

/** The solids by their numbers alone, in one order. */
const numbersOf = (solids: readonly ShapeSolid[]): string[] =>
  solids
    .map(({ name: _name, items: _items, label: _label, basis: _basis, ...rest }) =>
      canonicalJson(rest)
    )
    .sort();

/**
 * The solids as a version 2 file has them: writing out says of each which items it came from. One of
 * faces is left out, as only writing out a roof makes it and no file of any version may hold it.
 */
const asVersion2 = (solids: readonly ShapeSolid[]): ShapeSolid[] =>
  solids
    .filter((solid) => !('faces' in solid))
    .map(({ items: _items, label: _label, basis: _basis, ...solid }) => solid);

/** The solids that the items come to in a file of version 3, as its text is read. */
function writtenOut(items: Item[], file: ShapeFile = files.values().next().value!): ShapeSolid[] {
  const folded: ShapeFile = { ...file, format: SHAPE_FORMAT, described: { solids: items } };
  return parseShapeFile(formatShapeFile(folded), shapeFileName(file)).shape.solids;
}

/** The items, once they are known to come to the solids. */
function folded(solids: ShapeSolid[], outside?: string[]): Item[] {
  const items = foldSolids(solids, outside);
  expect(numbersOf(writtenOut(items))).toEqual(numbersOf(solids));
  return items;
}
const repeats = (items: Item[]): (Repeat | undefined)[] => items.map(({ repeat }) => repeat);

describe('foldSolids', () => {
  it('finds an even row, an uneven one, a grid and a stair', () => {
    const even = boxesAt([0.1, 0, 5], [4.4, 0, 5], [8.7, 0, 5], [13, 0, 5]);
    expect(folded(even)).toEqual([{ ...even[0], repeat: { x: { step: 4.3, count: 4 } } }]);

    const uneven = boxesAt([2, 3, 0], [2, 3, 12.9], [2, 3, 16.15]);
    expect(folded(uneven)).toEqual([{ ...uneven[0], repeat: { z: [0, 12.9, 16.15] } }]);

    const grid = [0, 3.1, 6.2].flatMap((z) => [1, 9].map((x): Point3 => [x, -4, z]));
    expect(repeats(folded(boxesAt(...grid)))).toEqual([{ x: [0, 8], z: { step: 3.1, count: 3 } }]);

    const stair = Array.from({ length: 12 }, (_, n): Point3 => [1, 1 + 0.28 * n, 0.18 * n]);
    const treads = boxesAt(...stair);
    expect(repeats(folded(treads))).toEqual([{ step: [0, 0.28, 0.18], count: 12 }]);
  });

  it('finds the whole grid with others of its form about it', () => {
    const grid = [0, 5, 7].flatMap((y) => [0, 3, 4, 9].map((x): Point3 => [x, y, 0]));
    const items = folded(boxesAt(...grid, [0, 20, 0], [3, 20, 0], [11, 1, 1]));
    expect(items[0].repeat).toEqual({ x: [0, 3, 4, 9], y: [0, 5, 7] });
    expect(items).toHaveLength(4);
  });

  it('writes a row that is even but for rounding as steps', () => {
    const thirds = boxesAt([0, 0, 0], [0.333333, 0, 0], [0.666667, 0, 0], [1, 0, 0]);
    expect(repeats(folded(thirds))).toEqual([{ x: { step: 0.333333333, count: 4 } }]);
    // to the side of the first that they are on
    const down = boxesAt([0, 0, 9], [0, 0, 6], [0, 0, 3]);
    expect(repeats(folded(down))).toEqual([{ z: { step: -3, count: 3 } }]);
  });

  it('joins outlines, bars, holes and curved walls of one form alone', () => {
    const ring = (x: number): Point2[] => [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]]; // prettier-ignore
    const hole = (x: number): Point2[] => [[x + 1, 1], [x + 2, 1], [x + 1, 2]]; // prettier-ignore
    const drum = (x: number): ShapeSolid => ({
      name: `drum ${x}`,
      levels: [{ z: 1, outline: ring(x), holes: [hole(x)] }, { z: 4 }],
      curved: [[0, 2]]
    });
    const bar = (x: number): ShapeSolid => ({
      name: `bar ${x}`,
      bar: { from: [x, 0, 1], to: [x + 1, 0, 9], width: 0.2 }
    });
    const flat: ShapeSolid = {
      name: 'drum 90',
      levels: [{ z: 1, outline: ring(90), holes: [hole(90)] }, { z: 4 }]
    };
    const wide: ShapeSolid = {
      name: 'bar 90',
      bar: { from: [90, 0, 1], to: [91, 0, 9], width: 0.3 }
    };
    const items = folded([0, 10, 25].flatMap((x) => [drum(x), bar(x)]).concat(flat, wide));
    const repeat = { x: [0, 10, 25] };
    expect(items).toEqual([{ ...drum(0), repeat }, { ...bar(0), repeat }, flat, wide]);
  });

  it('puts a repeat where its first copy stood', () => {
    const [a, b, c] = boxesAt([5, 0, 0], [0, 0, 0], [9, 0, 0]);
    const post: ShapeSolid = { name: 'post', box: [0, 0, 0, 0.1, 0.1, 9] };
    const lid: ShapeSolid = { name: 'lid', box: [0, 0, 9, 9, 9, 10] };
    expect(folded([post, a, lid, b, c])).toEqual([post, { ...a, repeat: { x: [-5, 0, 4] } }, lid]);
  });

  it('leaves two alike as they are', () => {
    const two = boxesAt([0, 0, 0], [5, 0, 0]);
    expect(folded(two)).toEqual(two);
    // and two in one place
    const same = [...two, boxAt('box 3', [0, 0, 0])];
    expect(folded(same)).toEqual(same);
    const row = boxesAt([0, 0, 0], [5, 0, 0], [7, 0, 0], [30, 1, 2], [40, 3, 5]);
    expect(folded(row)).toEqual([{ ...row[0], repeat: { x: [0, 5, 7] } }, row[3], row[4]]);
  });

  it('joins no solids whose names differ but for numbers', () => {
    const at = (names: string[]) => names.map((name, i) => boxAt(name, [i * i, 0, 0]));
    const mixed = at(['fin 1', 'pier 2', 'fin 3', 'pier 4']);
    expect(folded(mixed)).toEqual(mixed);
    expect(folded(at(['band 1 at 9', 'band 1 at 30.95', 'band 12 at 4']))).toHaveLength(1);
  });

  it('keeps a solid that `outside` names apart from its like', () => {
    const row = boxesAt([0, 0, 0], [5, 0, 0], [7, 0, 0], [8, 0, 0]);
    expect(folded(row, ['box 2'])).toEqual([{ ...row[0], repeat: { x: [0, 7, 8] } }, row[1]]);
    // an entry for the name covers all that have it
    const fins = row.map((solid) => ({ ...solid, name: 'fin' }));
    expect(folded(fins, ['fin'])).toHaveLength(1);
    // as a repeat its copies would be named fin 1, fin 2 and so on
    expect(folded(fins, ['fin 2'])).toEqual(fins);
  });

  it('leaves a copy that would not come back number for number', () => {
    const boxes: Box[] = [
      [0, 0, 0, 1, 1, 1],
      [2, 0, 0, 3, 1, 1],
      [4.00000004, 0, 0, 5.00000004, 1, 1],
      [6, 0, 0, 7, 1, 1]
    ];
    const row = boxes.map((box, i): ShapeSolid => ({ name: `box ${i}`, box }));
    expect(folded(row)).toEqual([{ ...row[0], repeat: { x: [0, 2, 6] } }, row[2]]);
  });

  it('makes at most 25 entries of the west face of 706 Mission', () => {
    const { shape } = files.get('aa444d8e-a965-42da-b78f-f680b3788e7e')!;
    const west = shape.solids.filter(({ name }) => name.startsWith('west, '));
    expect(west).toHaveLength(100);
    expect(folded(west).length).toBeLessThanOrEqual(25);
  });

  it('gives every file that is checked its solids back', () => {
    expect(files.size).toBeGreaterThan(2000);
    const checked = towersToCheck().files;
    expect(checked.size).toBeGreaterThanOrEqual(200);
    const lost: string[] = [];
    for (const file of checked.values()) {
      const solids = asVersion2(file.shape.solids);
      const outside = file.outside?.map(({ part }) => part);
      const back = numbersOf(writtenOut(foldSolids(solids, outside), file));
      if (back.join('\n') !== numbersOf(solids).join('\n')) lost.push(shapeFileName(file));
    }
    expect(lost).toEqual([]);
  });
});

describe('entriesOf', () => {
  it('counts the items of a file, those in cuts too, but no group', () => {
    const [one, two] = boxesAt([0, 0, 0], [5, 0, 0]) as Item[];
    const group = [one, { name: 'inner', group: [two] }];
    const outer: Item = { name: 'outer', group, repeat: { x: [0, 20] } };
    expect(entriesOf({ solids: [outer, { ...one, repeat: { x: [0, 1, 2] } }] })).toBe(3);
    expect(entriesOf({ solids: [{ ...one, cut: [outer] }] })).toBe(3);
  });
});
