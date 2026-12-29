import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import type { ModelMesh } from '../mesh/lot-control';
import { goldenGate } from './golden-gate';
import { cableCentreZ, cableLine, ropeLines } from './golden-gate-spans';
import { roadZ } from './golden-gate-sizes';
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
        13.2,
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

  it('the legs stand on the piers, with no slit between', () => {
    for (const { side, u } of TOWERS) {
      const both = onlyParts(mesh, [`${side} tower legs`, `${side} pier`]);
      for (const y of [13.7, -13.7])
        expect(isInside(both, [u + 1, y, 13.25]), `${side} y ${y}`).toBe(true);
    }
  });

  it('each pier has the half sizes measured at its top and at the water', () => {
    for (const { side, u } of TOWERS) {
      const pier = verticesOf(onlyParts(mesh, [`${side} pier`]));
      for (const [z, along, across] of [
        [13.2, 9.9, 20.4],
        [1, 10.8, 21.2]
      ]) {
        const ring = pier.filter((p) => Math.abs(p[2] - z) < 1e-3);
        expect(Math.max(...ring.map(([x]) => Math.abs(x - u)))).toBeCloseTo(along, 3);
        expect(Math.max(...ring.map(([, y]) => Math.abs(y)))).toBeCloseTo(across, 3);
      }
    }
  });

  it('the level struts below the road end inside the legs', () => {
    for (const { side, u } of TOWERS) {
      const bracing = onlyParts(mesh, [`${side} tower bracing`]);
      const legs = onlyParts(mesh, [`${side} tower legs`]);
      for (const z of [23.2, 47.7, 72.2])
        for (const y of [11.2, -11.2]) {
          // past the inner face of the leg's middle step, 11.03
          expect(isInside(bracing, [u + 1.65, y, z]), `${side} z ${z}`).toBe(true);
          expect(isInside(legs, [u + 1.65, y, z]), `${side} z ${z}`).toBe(true);
        }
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

const SIDES = [
  { name: 'west', side: 1 },
  { name: 'east', side: -1 }
] as const;
/** The height of the cable's line at u, straight between its points. */
const lineZ = (line: readonly Point[], u: number): number => {
  const next = line.findIndex(([x]) => x >= u);
  const [a, b] = [line[next - 1], line[next]];
  return a[2] + ((b[2] - a[2]) * (u - a[0])) / (b[0] - a[0]);
};

describe('the Golden Gate spans', () => {
  it('has two cables, two sets of ropes and the truss', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    expect(kinds).toMatchObject({
      'west cable': 'cable',
      'east cable': 'cable',
      'west ropes': 'rope',
      'east ropes': 'rope',
      truss: 'truss'
    });
  });

  it('the cables hang as the scan has them', () => {
    // GG 2, tops
    const scan: [u: number, z: number][] = [
      [-980, 69.39],
      [-940, 83.83],
      [-900, 99.42],
      [-820, 133.9],
      [-740, 172.8],
      [-660, 216.4],
      [-600, 210],
      [-480, 164.3],
      [-360, 129.3],
      [-240, 104.6],
      [-120, 89.8],
      [0, 84.9]
    ];
    for (const [u, z] of scan)
      expect(Math.abs(cableCentreZ(u) + 0.462 - z), `u ${u}`).toBeLessThan(0.15);
  });

  it('each cable runs south to north, on its own side, into the ends it was measured to', () => {
    for (const { name, side } of SIDES) {
      const line = cableLine(side);
      expect(line.every(([, y]) => y === side * 13.71)).toBe(true);
      expect(line.every(([x], i) => i === 0 || x > line[i - 1][0])).toBe(true);
      expect(line[0][0]).toBe(-1094);
      expect(line[line.length - 1][0]).toBe(1013);
      // GG 2
      expect(lineZ(line, -1091)).toBeCloseTo(33.5, 6);
      expect(lineZ(line, -992)).toBeCloseTo(65, 6);
      expect(lineZ(line, 992)).toBeCloseTo(65.4, 6);
      expect(lineZ(line, 1010)).toBeCloseTo(59.6, 6);
      const cable = onlyParts(mesh, [`${name} cable`]);
      for (const [x, y, z] of [line[10], line[60]])
        expect(isInside(cable, [x, y, z]), `${name} u ${x}`).toBe(true);
    }
  });

  it('a rope group hangs at every measured place', () => {
    const lines = ropeLines();
    expect(lines).toHaveLength(246);
    for (const { side } of SIDES) {
      const us = lines.filter((r) => r.side === side).map((r) => r.foot[0]);
      expect(us.filter((u) => Math.abs(u) < 640)).toHaveLength(83);
      expect(us.filter((u) => u < -640)).toHaveLength(20);
      expect(us.filter((u) => u > 640)).toHaveLength(20);
    }
  });

  it('every rope reaches from the truss to the cable', () => {
    const truss = onlyParts(mesh, ['truss']);
    const ropes = {
      [1]: onlyParts(mesh, ['west ropes']),
      [-1]: onlyParts(mesh, ['east ropes'])
    };
    const loose: string[] = [];
    for (const { side, foot, head } of ropeLines()) {
      const [u, y, z] = foot;
      if (!isInside(truss, [u, y, z - 0.3])) loose.push(`${side} ${u} foot`);
      if (Math.abs(head[2] - lineZ(cableLine(side), u)) > 0.05) loose.push(`${side} ${u} head`);
      if (!isInside(ropes[side], [u, y, (z + head[2]) / 2])) loose.push(`${side} ${u} not drawn`);
    }
    expect(loose).toEqual([]);
  });

  it('the cables pass through the tower tops', () => {
    for (const { side: tower, u } of TOWERS) {
      const top = onlyParts(mesh, [`${tower} tower top`, `${tower} tower legs`]);
      for (const { side } of SIDES) {
        const node = cableLine(side).find(([x]) => x === u)!;
        expect(isInside(top, node), `${tower} ${side}`).toBe(true);
      }
    }
  });

  it('the truss follows the road', () => {
    const points = verticesOf(onlyParts(mesh, ['truss']));
    for (let k = -80; k <= 80; k += 2) {
      const u = 7.6085 * k - 0.1;
      const zs = points.filter(([x]) => Math.abs(x - u) < 0.1).map(([, , z]) => z);
      expect(Math.abs(Math.max(...zs) - (roadZ(u) - 0.45)), `top ${u}`).toBeLessThan(0.06);
      expect(Math.abs(Math.min(...zs) - (roadZ(u) - 9.3)), `bottom ${u}`).toBeLessThan(0.06);
    }
    // the square end of the diagonal from the side span's end node, 651.2, reaches 10.675
    expect(points.filter(([x]) => Math.abs(Math.abs(x) - 640.21) < 10.65)).toEqual([]);
  });

  it('the truss stands clear of the west walk', () => {
    const top = verticesOf(onlyParts(mesh, ['truss'])).filter(
      ([x, , z]) => Math.abs(x) < 640 && z > roadZ(x) - 1.7
    );
    const outermost = (side: number, keep: (u: number) => boolean): number =>
      side * Math.max(...top.filter(([x]) => keep(x)).map(([, y]) => side * y));
    const within = (u: number) => u > 91.1 && u < 228.3;
    expect(Math.abs(outermost(1, within) - 14.62)).toBeLessThan(0.01);
    expect(Math.abs(outermost(1, (u) => u < 91.1) - 14.355)).toBeLessThan(0.01);
    expect(Math.abs(outermost(1, (u) => u > 228.3) - 14.355)).toBeLessThan(0.01);
    expect(Math.abs(outermost(-1, () => true) - -14.355)).toBeLessThan(0.01);
  });
});
