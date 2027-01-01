import { describe, expect, it } from 'vitest';
import { allMeshes, cutMeshes, solidMeshes } from '../pipeline/lib/towers/solids';
import type { Item } from '../pipeline/lib/towers/items/types';
import { formatShapeFile, parseShapeFile, type ShapeFile } from '../pipeline/lib/towers/shape';
import { NotRaised, raiseShape } from './raise-shape';

const fileOf = (solids: unknown[], over: object = {}): ShapeFile =>
  parseShapeFile(
    JSON.stringify({
      ...{ format: 'sfh-shape/2', bid: 'b', lots: ['1'], sources: ['made up'], guesses: [] },
      frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
      shape: { solids },
      ...over
    }),
    'a file'
  );
const third = (solids: Item[], floors?: object): ShapeFile =>
  fileOf([], { format: 'sfh-shape/3', shape: { ...(floors && { floors }), solids } });

/** The corners of every solid and cut that are over the heights, sorted, each moved up by `by`. */
const cornersOver = ({ shape }: ShapeFile, over: number, by = 0): string[] =>
  allMeshes(shape)
    .flatMap(({ mesh: { positions } }) =>
      Array.from({ length: positions.length / 3 }, (_, i) => positions.slice(3 * i, 3 * i + 3))
    )
    .filter(([, , z]) => z > over + 1e-6)
    .map(([x, y, z]) =>
      [x, y, z + by].map((v) => (Math.round(v * 1e4) / 1e4 + 0).toFixed(4)).join()
    )
    .filter((corner, i, all) => all.indexOf(corner) === i)
    .sort();
const lowest = ({ shape }: ShapeFile): number =>
  Math.min(
    ...solidMeshes(shape).flatMap(({ mesh }) => [...mesh.positions].filter((_, i) => i % 3 === 2))
  );

/** Moves the file and holds what is over the ground to the same corners, moved. */
function raised(file: ShapeFile, by: number): ShapeFile {
  const made = raiseShape(file, by);
  // what comes from under the ground, or goes under it, has no counterpart
  expect(cornersOver(made, Math.max(0, by))).toEqual(cornersOver(file, Math.max(0, -by), by));
  expect(parseShapeFile(formatShapeFile(made), 'made').shape).toEqual(made.shape);
  return made;
}
const solidsOf = (file: ShapeFile) => file.shape.solids;

describe('raiseShape on a version 2 file', () => {
  it.each([0.5, -0.5])('moves boxes, levels and bars by %d and keeps their feet', (by) => {
    const file = fileOf([
      { name: 'hall', box: [0, 0, 0, 9, 9, 6.1] },
      { name: 'cellar', box: [0, 0, -2, 4, 4, 5] },
      { name: 'lift', box: [2, 2, 6.1, 4, 4, 8] },
      { name: 'tower', levels: [{ z: 0, rect: [9, 0, 20, 9] }, { z: 5 }, { z: 5, rect: [10, 1, 19, 8] }, { z: 9 }] }, // prettier-ignore
      {
        name: 'dome',
        levels: [
          { z: 9, rect: [10, 1, 19, 8] },
          { z: 11, rect: [12, 3, 17, 6] }
        ]
      },
      { name: 'mast', bar: { from: [3, 3, 8], to: [3, 3, 12], width: 0.2 } }
    ]);
    const made = raised(file, by);
    expect(solidsOf(made)).toMatchObject([
      { box: [0, 0, 0, 9, 9, 6.1 + by] },
      { box: [0, 0, -2, 4, 4, 5 + by] },
      { box: [2, 2, 6.1 + by, 4, 4, 8 + by] },
      { levels: [{ z: 0 }, { z: 5 + by }, { z: 5 + by }, { z: 9 + by }] },
      { levels: [{ z: 9 + by }, { z: 11 + by }] },
      { bar: { from: [3, 3, 8 + by], to: [3, 3, 12 + by] } }
    ]);
    expect(lowest(made)).toBe(-2);
  });

  it('cuts a slope from the ground where the ground is now', () => {
    const ramp = { name: 'ramp', levels: [{ z: 0, rect: [0, 0, 10, 4] }, { z: 5, rect: [5, 0, 10, 4] }] }; // prettier-ignore
    expect(solidsOf(raised(fileOf([ramp]), -1))).toEqual([
      {
        name: 'ramp',
        levels: [
          { z: 0, rect: [1, 0, 10, 4] },
          { z: 4, rect: [5, 0, 10, 4] }
        ]
      }
    ]);
  });

  it('puts a slope on a straight foot when the ground sank', () => {
    const outline = [[0, 0], [8, 0], [4, 6]]; // prettier-ignore
    const top = [[1, 1], [7, 1], [4, 5]]; // prettier-ignore
    const spire = {
      name: 'spire',
      levels: [
        { z: 0, outline },
        { z: 5, outline: top }
      ]
    };
    expect(solidsOf(raised(fileOf([spire]), 1))).toEqual([
      {
        name: 'spire',
        levels: [
          { z: 0, outline },
          { z: 1, outline },
          { z: 6, outline: top }
        ]
      }
    ]);
  });

  it('leaves out the steps that go under the ground, and keeps holes', () => {
    const holes = [[[2, 2], [3, 2], [3, 3]]]; // prettier-ignore
    const fort = {
      name: 'fort',
      levels: [{ z: 0, rect: [0, 0, 9, 9] }, { z: 0.1 }, { z: 0.1, rect: [1, 1, 8, 8], holes }, { z: 2 }] // prettier-ignore
    };
    expect(solidsOf(raised(fileOf([fort]), -0.3))).toEqual([
      { name: 'fort', levels: [{ z: 0, rect: [1, 1, 8, 8], holes }, { z: 1.7 }] }
    ]);
  });

  it('takes the end of a leaning bar along the bar to the ground', () => {
    const brace = { name: 'brace', bar: { from: [0, 0, 0], to: [10, 0, 5], width: 0.3 } };
    const bars = [-1, 1].map((by) => solidsOf(raiseShape(fileOf([brace]), by))[0]);
    expect(bars).toMatchObject([
      { bar: { from: [2, 0, 0], to: [10, 0, 4] } },
      { bar: { from: [-2, 0, 0], to: [10, 0, 6] } }
    ]);
  });

  it('refuses a bar whose foot would move along it by more than some metres', () => {
    const rail = { name: 'rail', bar: { from: [0, 0, 0], to: [10, 0, 0.2], width: 0.3 } };
    const post = { name: 'post', bar: { from: [0, 0, 0], to: [0, 0, 5], width: 0.3 } };
    expect(() => raiseShape(fileOf([rail, post]), 3.5)).toThrow(/^rail leans so little/);
    expect(solidsOf(raiseShape(fileOf([post]), 3.5))).toMatchObject([{ bar: { to: [0, 0, 8.5] } }]);
  });

  it.each([1, -1])('refuses a bar that lies flat on the ground, moved by %d', (by) => {
    const kerb = { name: 'kerb', bar: { from: [0, 0, 0], to: [10, 0, 0], width: 0.3 } };
    expect(() => raiseShape(fileOf([kerb]), by)).toThrow(/^kerb lies flat on the ground/);
  });

  it('names every part that would be under the ground or have no size', () => {
    const file = fileOf([
      { name: 'hall', box: [0, 0, 0, 9, 9, 6] },
      { name: 'step', box: [9, 0, 0, 10, 2, 0.4] },
      { name: 'kerb', levels: [{ z: 0.1, rect: [9, 3, 10, 5] }, { z: 0.3 }] },
      { name: 'rail', bar: { from: [9, 6, 0.4], to: [12, 6, 0.4], width: 0.1 } }
    ]);
    expect(() => raiseShape(file, -0.5)).toThrow(NotRaised);
    expect(() => raiseShape(file, -0.5)).toThrow(/^step, kerb, rail would stand wholly under/);
  });
});

describe('raiseShape on a version 3 file', () => {
  const described = (file: ShapeFile) => file.described!.solids;

  it.each([0.5, -0.5])('moves every kind of item by %d, sums as sums', (by) => {
    const file = third([
      { name: 'hall', label: 'wing', box: [0, 0, 0, 20, 9, '3 * 2'] },
      { name: 'parapet', rim: { rect: [0, 0, 20, 9], z: [5.9, 7], in: 0.3 } },
      { name: 'wall', rim: { rect: [0, 20, 20, 29], z: [0, 4], in: 0.3 } },
      { name: 'roof', roof: { kind: 'gable', along: 'x', rect: [0, 10, 9, 19], base: 0, eave: 3, ridge: 6 } }, // prettier-ignore
      { name: 'hip', roof: { kind: 'hip', along: 'x', slope: 2, rect: [1, 1, 9, 8], base: 6, eave: 6.5, ridge: 8 } }, // prettier-ignore
      { name: 'post', bar: { from: [30, 0, 0], to: [30, 0, 4], width: 0.3 }, repeat: { x: [0, 3] } }
    ]);
    const sign = by < 0 ? '-' : '+';
    expect(described(raised(file, by))).toMatchObject([
      { label: 'wing', box: [0, 0, 0, 20, 9, `3 * 2 ${sign} 0.5`] },
      { rim: { z: [5.9 + by, 7 + by] } },
      { rim: { z: [0, 4 + by] } },
      { roof: { base: 0, eave: 3 + by, ridge: 6 + by } },
      { roof: { base: 6 + by, eave: 6.5 + by, ridge: 8 + by } },
      { bar: { from: [30, 0, 0], to: [30, 0, 4 + by] }, repeat: { x: [0, 3] } }
    ]);
  });

  it.each([0.5, -0.5])('moves groups, cuts, copies and what stands on a wall by %d', (by) => {
    const file = third(
      [
        {
          name: 'wing',
          move: { by: [30, 0, 0], turn: 30 },
          group: [
            { name: 'block', box: [0, 0, 0, 10, 8, 14], cut: [
              { name: 'door', box: [1, -1, 0, 2, 1, 2.5] },
              { name: 'window', box: [4, -1, 5, 5, 1, 6], repeat: { z: [0, 4] } }
            ] },
            { name: 'plant', group: [{ name: 'fan', box: [1, 1, 14, 2, 2, 15] }], repeat: { x: { step: 3, count: 2 } } }
          ]
        },
        { name: 'slab', box: [0, 0, 0, 9, 9, 14] },
        { name: 'balcony', box: [0, -1, 1, 3, 0, 1.2], on: { of: 'slab', corner: 0, along: 2 }, repeat: { floors: [2, 3] } },
        { name: 'ledge', box: [0, 9, 1, 9, 9.5, 1.3], repeat: { floors: [2, 3] } }
      ], // prettier-ignore
      { from: 0, ground: 5, height: 4, count: 3 }
    );
    const made = raised(file, by);
    const [wing, slab, balcony, ledge] = described(made);
    expect(wing).toMatchObject({
      move: { by: [30, 0, 0], turn: 30 },
      group: [
        { box: [0, 0, 0, 10, 8, 14 + by], cut: [{ box: [1, -1, 0, 2, 1, 2.5 + by] }, { box: [4, -1, 5 + by, 5, 1, 6 + by] }] }, // prettier-ignore
        { move: { by: [0, 0, by] } }
      ]
    });
    expect(slab).toMatchObject({ box: [0, 0, 0, 9, 9, 14 + by] });
    expect(balcony).toMatchObject({ on: { z: by } });
    expect(ledge).toMatchObject({ move: { by: [0, 0, by] } });
    expect(cutMeshes(made.shape)).toHaveLength(cutMeshes(file.shape).length);
  });

  it('refuses copies of one item on the ground and over it', () => {
    const file = third([{ name: 'floor', box: [0, 0, 0, 9, 9, 3], repeat: { z: [0, 3, 6] } }]);
    expect(() => raiseShape(file, 0.4)).toThrow(/floor has copies on the ground and over it/);
  });

  it('refuses a slope from the ground that is written with sums', () => {
    const file = third([
      {
        name: 'ramp',
        levels: [
          { z: 0, rect: [0, 0, 10, 4] },
          { z: '2 + 3', rect: [5, 0, 10, 4] }
        ]
      }
    ]);
    expect(() => raiseShape(file, -1)).toThrow(/no rule moves the heights/);
  });
});
