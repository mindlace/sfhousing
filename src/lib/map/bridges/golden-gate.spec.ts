import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import type { ModelMesh } from '../mesh/lot-control';
import { goldenGate } from './golden-gate';
import type { Point } from './parts';
import { isInside, onlyParts, volume } from './test/surface';

const mesh = goldenGate();
const TOWERS = [
  { side: 'south', u: -640.21 },
  { side: 'north', u: 640.21 }
];

const verticesOf = (part: ModelMesh): Point[] =>
  Array.from({ length: part.positions.length / 3 }, (_, v) => [
    part.positions[v * 3],
    part.positions[v * 3 + 1],
    part.positions[v * 3 + 2]
  ]);
const span = (values: number[]): [number, number] => [Math.min(...values), Math.max(...values)];
const expectSpan = (values: number[], low: number, high: number): void => {
  const [min, max] = span(values);
  expect(min).toBeCloseTo(low, 3);
  expect(max).toBeCloseTo(high, 3);
};

describe('the Golden Gate model', () => {
  it('every part is closed and faces outward', () => {
    for (const { name } of mesh.parts) {
      const part = onlyParts(mesh, [name]);
      expect([name, unmatchedEdges(part)]).toEqual([name, 0]);
      expect(volume(part), name).toBeGreaterThan(0);
    }
  });

  it('has the parts of each tower, and the south fender', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    for (const { side } of TOWERS)
      expect(kinds).toMatchObject({
        [`${side} tower legs`]: 'solid',
        [`${side} tower top`]: 'solid',
        [`${side} tower struts`]: 'solid',
        [`${side} pier`]: 'solid',
        [`${side} tower bracing`]: 'brace',
        [`${side} platform`]: 'solid'
      });
    expect(kinds.fender).toBe('solid');
  });

  it('stays under 40,000 triangles', () => {
    expect(mesh.indices.length / 3).toBeLessThan(40_000);
  });

  it('the towers stand where they were measured', () => {
    for (const { side, u } of TOWERS) {
      const legs = verticesOf(onlyParts(mesh, [`${side} tower legs`]));
      const base = legs.filter(([, , z]) => z < 20.4 + 1e-3);
      expectSpan(
        base.map(([x]) => x - u),
        -8,
        8
      );
      expectSpan(
        legs.map(([, , z]) => z),
        13.3,
        223.7
      );
      expectSpan(
        legs.map(([, y]) => Math.abs(y)),
        9.3,
        18.5
      );
      const top = verticesOf(onlyParts(mesh, [`${side} tower top`]));
      expect(Math.abs(Math.max(...top.map(([, , z]) => z)) - 230.2)).toBeLessThan(0.001);
    }
  });

  it('the legs narrow at four heights', () => {
    for (const { side, u } of TOWERS) {
      const legs = onlyParts(mesh, [`${side} tower legs`]);
      for (const [z, reach] of [
        [100, 6.92],
        [150, 5.86],
        [180, 4.79],
        [200, 3.73]
      ])
        for (const [du, y] of [
          [1, 13.7],
          [-1, -13.7]
        ]) {
          // halve in on the face, from the middle of the leg
          let [within, without] = [0, 12];
          while (without - within > 1e-3) {
            const half = (within + without) / 2;
            if (isInside(legs, [u + du * half, y, z])) within = half;
            else without = half;
          }
          expect(Math.abs(within - reach), `${side} z ${z}`).toBeLessThan(0.01);
        }
    }
  });

  it('a step that ends slopes in, never out', () => {
    for (const { side, u } of TOWERS) {
      const legs = onlyParts(mesh, [`${side} tower legs`]);
      // half way up each last slope, past the du of the step that ends there
      for (const [du, y, z] of [
        [1.9, 16.6, 162.8],
        [3, 15.6, 195]
      ])
        expect(isInside(legs, [u + du, y, z]), `${side} z ${z}`).toBe(false);
    }
  });

  it("piers and fender go 12 m under the map's sea", () => {
    for (const name of ['south pier', 'north pier', 'fender'])
      expect(
        Math.min(...verticesOf(onlyParts(mesh, [name])).map(([, , z]) => z)),
        name
      ).toBeCloseTo(-11, 3);
  });

  it('the way through each tower is clear above the road', () => {
    for (const { side, u } of TOWERS) {
      const inside: Point[] = [];
      for (const du of [-2, -1, 0, 1, 2])
        for (let y = -9; y <= 9; y += 1.5)
          for (let z = 76; z <= 93; z += 1)
            if (isInside(mesh, [u + du, y, z])) inside.push([u + du, y, z]);
      expect(inside, side).toEqual([]);
    }
  });
});
