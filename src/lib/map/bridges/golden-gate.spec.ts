import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import type { ModelMesh } from '../mesh/lot-control';
import { goldenGate } from './golden-gate';
import { cableCentreZ, cableLine, ropeLines } from './golden-gate-spans';
import { roadZ, SIZES } from './golden-gate-sizes';
import { besideLine } from './golden-gate-viaducts';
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
        [`${side} tower bracing`]: 'brace'
      });
    expect(kinds.fender).toBe('solid');
    // a work floor of 2023, not the bridge's: GG 6
    expect(Object.keys(kinds).filter((name) => name.includes('platform'))).toEqual([]);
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
        9.05,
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

/** The heights at which a mesh's faces lie over or under (u, v), upright ones apart. */
const heightsAt = (part: ModelMesh, u: number, v: number): number[] => {
  const points = verticesOf(part);
  const heights: number[] = [];
  for (let t = 0; t < part.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((i) => points[part.indices[t + i]]);
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(area) < 1e-6) continue;
    const first = ((u - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (v - a[1])) / area;
    const second = ((b[0] - a[0]) * (v - a[1]) - (u - a[0]) * (b[1] - a[1])) / area;
    if (first < -1e-6 || second < -1e-6 || first + second > 1 + 1e-6) continue;
    heights.push(a[2] + first * (b[2] - a[2]) + second * (c[2] - a[2]));
  }
  return heights;
};

/** The stiffening truss's panel points, GG 3 and 4, short of its ends. */
const TRUSS_NODES = [
  ...Array.from({ length: 165 }, (_, i) => 7.6085 * (i - 82) - 0.1),
  ...[1, -1].flatMap((side) => Array.from({ length: 43 }, (_, k) => side * (656.2 + 7.6 * k)))
];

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
    // the north side span reads 0.1 to 0.2 over the south one mirrored
    for (const [u, z] of scan.filter(([at]) => at < -640))
      expect(Math.abs(cableCentreZ(-u) + 0.462 - (z + 0.15)), `u ${-u}`).toBeLessThan(0.2);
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

  it('the cables go in at the end of a saddle and do not show again', () => {
    for (const { side: tower, u } of TOWERS) {
      const top = onlyParts(mesh, [`${tower} tower top`]);
      const shows: string[] = [];
      for (const { side } of SIDES) {
        const line = cableLine(side);
        for (let du = -3.45; du < 3.5; du += 0.3) {
          // the cable's top, square to its slope
          const slope = (lineZ(line, u + du) - lineZ(line, u)) / du;
          const z = lineZ(line, u + du) + 0.462 * Math.hypot(1, slope);
          if (!isInside(top, [u + du, side * 13.71, z])) shows.push(`${side} ${du.toFixed(2)}`);
        }
      }
      expect(shows, tower).toEqual([]);
    }
  });

  it('the truss follows the road', () => {
    const chords = onlyParts(mesh, ['truss']);
    const off: string[] = [];
    // 13.33 out: inside the chords' inner face, clear of the posts and diagonals
    for (const u of TRUSS_NODES)
      for (const y of [13.33, -13.33]) {
        const zs = heightsAt(chords, u, y);
        if (!(Math.abs(Math.max(...zs) - (roadZ(u) - 0.45)) < 0.06)) off.push(`top ${u} ${y}`);
        if (!(Math.abs(Math.min(...zs) - (roadZ(u) - 9.3)) < 0.06)) off.push(`bottom ${u} ${y}`);
      }
    expect(off).toEqual([]);
  });

  it('the truss stops short of each tower', () => {
    const part = onlyParts(mesh, ['truss']);
    const points = verticesOf(part);
    // the square end of the diagonal from the side span's end node, 651.2, reaches 10.675
    expect(points.filter(([x]) => Math.abs(Math.abs(x) - 640.21) < 10.65)).toEqual([]);
    const across: number[][] = [];
    for (let t = 0; t < part.indices.length; t += 3) {
      const us = [0, 1, 2].map((i) => points[part.indices[t + i]][0]);
      for (const tower of [-640.21, 640.21])
        if (Math.min(...us) < tower && Math.max(...us) > tower) across.push(us);
    }
    expect(across).toEqual([]);
  });

  it('the truss ends inside the pylons S2 and N1', () => {
    const chords = onlyParts(mesh, ['truss']);
    // 0.1 past the faces: S2's at -981.36, N1's at 982.15
    for (const [pylon, u] of [
      ['pylon S2', -981.46],
      ['pylon N1', 982.25]
    ] as const)
      for (const y of [13.83, -13.83]) {
        const [top, bottom]: Point[] = [1.03, 8.76].map((below) => [u, y, roadZ(u) - below]);
        expect(isInside(chords, top), `${pylon} ${y} top`).toBe(true);
        expect(isInside(chords, bottom), `${pylon} ${y} bottom`).toBe(true);
        // S2's upper block stands back from its face: the top chord enters it farther in
        expect(isInside(onlyParts(mesh, [pylon]), bottom), `${pylon} ${y}`).toBe(true);
      }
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
    // at every node of the step, not only where it is widest
    const chords = onlyParts(mesh, ['truss']);
    const atTop = (u: number, y: number): boolean =>
      heightsAt(chords, u, y).some((z) => z > roadZ(u) - 1.7);
    for (let k = 12; k <= 30; k++) {
      // just inside the step at its two ends
      const u = Math.min(Math.max(7.6085 * k - 0.1, 91.25), 228.1);
      expect([k, atTop(u, 14.615), atTop(u, 14.625)]).toEqual([k, true, false]);
    }
  });
});

describe('the two ends of the Golden Gate', () => {
  const partPoints = (...names: string[]): Point[] => verticesOf(onlyParts(mesh, names));
  const highest = (points: readonly Point[]): number => Math.max(...points.map(([, , z]) => z));
  const lowest = (points: readonly Point[]): number => Math.min(...points.map(([, , z]) => z));

  it('has the arch, the pylons, the housings and the viaducts', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    expect(kinds).toMatchObject({
      arch: 'brace',
      'arch truss': 'truss',
      'arch struts': 'truss',
      'pylon S1': 'solid',
      'pylon S2': 'solid',
      'pylon N1': 'solid',
      'pylon N2': 'solid',
      'south housing': 'solid',
      'north housing': 'solid',
      'south viaduct truss': 'truss',
      'north viaduct truss': 'truss',
      'south legs': 'brace',
      'north legs': 'brace',
      'south leg members': 'truss',
      'north leg members': 'truss'
    });
  });

  it('every cable ends inside the masonry', () => {
    for (const side of [1, -1] as const) {
      const line = cableLine(side);
      expect(isInside(onlyParts(mesh, ['pylon S1']), line[0])).toBe(true);
      expect(isInside(onlyParts(mesh, ['north housing']), line.at(-1)!)).toBe(true);
    }
  });

  it('the viaducts bend as the road does', () => {
    // GG 5c, the centre line
    for (const [u, v] of [
      [-1260, -33.23],
      [-1200, -10.02],
      [1200, 0.43],
      [1280, 8.61]
    ])
      expect(Math.abs(besideLine(u, v).across), `u ${u}`).toBeLessThan(0.1);
    // half way between two rows the curve is outside the straight line, by 0.2 at most
    const between = -besideLine(-1250, (-33.23 - 23.65) / 2).across;
    expect(between).toBeGreaterThan(0.05);
    expect(between).toBeLessThan(0.25);
  });

  it('measures across the line square to it', () => {
    // a row of the line, then 10 m square to it by the slope between its neighbours, west and east
    const [u, v] = [-1260, -33.23];
    const slope = (-23.65 - -43.84) / 40;
    const length = Math.hypot(1, slope);
    for (const out of [10, -10]) {
      const place = besideLine(u - (out * slope) / length, v + out / length);
      expect(place.along).toBeCloseTo(u, 6);
      expect(place.across).toBeCloseTo(out, 6);
    }
    // GG 5c's script puts the third south leg's south-west corner post here
    const place = besideLine(-1252.74, -18.57);
    expect(Math.abs(place.along - -1248.5)).toBeLessThan(0.1);
    expect(Math.abs(place.across - 9.86)).toBeLessThan(0.1);
  });

  it('nothing of the ends comes through the road', () => {
    const over: string[] = [];
    for (const [names, below] of [
      [['south housing', 'north housing'], 1.79],
      [['south viaduct truss', 'north viaduct truss'], 0.9]
    ] as const)
      for (const name of names)
        for (const [x, y, z] of partPoints(name)) {
          const { along, across } = besideLine(x, y);
          if (Math.abs(across) < 12 && z > roadZ(along) - below + 1e-3)
            over.push(`${name} ${x} ${y} ${z}`);
        }
    expect(over).toEqual([]);
  });

  it('the arch stands under its truss', () => {
    const arch = partPoints('arch');
    // the chords end at the crown, far under the posts' tops
    expect(Math.abs(highest(arch.filter(([, , z]) => z < 52)) - 48.9)).toBeLessThan(0.05);
    for (let i = 0; i < 14; i++) {
      const u = -1090.05 + 7.5 * i;
      for (const side of [1, -1]) {
        const post = arch.filter(
          ([x, y, z]) => Math.abs(x - u) < 0.31 && side * y > 0 && z > roadZ(u) - 12
        );
        const off = highest(post) - (roadZ(u) - 8.95);
        expect(Math.abs(off), `u ${u} side ${side}`).toBeLessThan(0.6);
      }
    }
  });

  it('the arch stands on its footings, against the pylons', () => {
    for (const [pylon, u] of [
      ['pylon S1', -1090.05],
      ['pylon S2', -992.55]
    ] as const)
      for (const y of [15.65, 6.475, -6.475, -15.65]) {
        const both = [onlyParts(mesh, ['arch']), onlyParts(mesh, [pylon])];
        for (const part of both) expect(isInside(part, [u, y, 9.2]), `${pylon} ${y}`).toBe(true);
      }
  });

  // GG 5, at the crown's south: a node's u, and the middles of the lower and the upper chord there
  const ARCH_NODES = [
    [-1090.05, 10, 27.7],
    [-1082.55, 23.9, 34.2],
    [-1075.05, 31.7, 39.5],
    [-1067.55, 37.1, 43.1],
    [-1060.05, 40.7, 45.7],
    [-1052.55, 43, 47.5],
    [-1045.05, 44.3, 48.4]
  ] as const;
  const ARCH_RIBS = [15.65, 6.475, -6.475, -15.65];
  /** The same place at the arch's other end. */
  const acrossCrown = (u: number): number => 2 * -1041.3 - u;

  it('the arch has four ribs of one shape', () => {
    const part = onlyParts(mesh, ['arch']);
    const wrong: string[] = [];
    const check = (at: Point, expected = true) => {
      if (isInside(part, at) !== expected) wrong.push(`${at.map((x) => x.toFixed(2))}`);
    };
    for (const y of ARCH_RIBS)
      for (const end of [(u: number) => u, acrossCrown])
        ARCH_NODES.slice(1).forEach(([u1, low1, up1], i) => {
          const [u0, low0, up0] = ARCH_NODES[i];
          check([end((u0 + u1) / 2), y, (low0 + low1) / 2]);
          check([end((u0 + u1) / 2), y, (up0 + up1) / 2]);
          // the post, between the chords and over them
          check([end(u1), y, (low1 + up1) / 2 + 0.8]);
          check([end(u1), y, up1 + 1.5]);
          // the bar falls towards the crown: a quarter along, on it and not on the other way
          const quarter = end(u0 + (u1 - u0) / 4);
          check([quarter, y, up0 + (low1 - up0) / 4]);
          // (the end panel has more bars, below)
          if (i > 0) check([quarter, y, low0 + (up1 - low0) / 4], false);
        });
    // the middle panel has both
    for (const y of ARCH_RIBS)
      for (const share of [0.25, 0.75])
        check([-1045.05 + 7.5 * 0.25, y, 44.3 + (48.4 - 44.3) * share]);
    expect(wrong).toEqual([]);
  });

  it("the arch's end panels have the bars that were read", () => {
    const part = onlyParts(mesh, ['arch']);
    for (const end of [(u: number) => u, acrossCrown])
      for (const y of ARCH_RIBS) {
        // from z 19.3 on the end post to the lower chord's first node
        expect(isInside(part, [end(-1086.2), y, 21.5]), `low ${y}`).toBe(true);
        expect(isInside(part, [end(-1088.6), y, 18.15]), `short ${y}`).toBe(true);
        // from z 38.9 on the end post to the upper chord's, on the inner ribs alone
        expect(isInside(part, [end(-1086.2), y, 36.85]), `high ${y}`).toBe(Math.abs(y) < 7);
      }
  });

  it("the arch's end posts are as wide as they were read", () => {
    const part = onlyParts(mesh, ['arch']);
    for (const end of [(u: number) => u, acrossCrown])
      for (const y of ARCH_RIBS) {
        const [south, north] = Math.abs(y) > 10 ? [-1090.42, -1089.37] : [-1090.25, -1089.55];
        const inside = [south - 0.05, south + 0.05, north - 0.05, north + 0.05].map((u) =>
          isInside(part, [end(u), y, 45])
        );
        expect(inside, `${end(south)} ${y}`).toEqual([false, true, true, false]);
      }
  });

  it("every post of the arch ends in the truss's bottom chord or a strut at its level", () => {
    const loose: string[] = [];
    for (let i = 0; i < 14; i++) {
      const u = -1090.05 + 7.5 * i;
      for (const y of ARCH_RIBS)
        for (const part of ['arch', 'arch truss'])
          if (!isInside(onlyParts(mesh, [part]), [u + (i < 13 ? 0.1 : -0.1), y, roadZ(u) - 9.05]))
            loose.push(`${part} ${u} ${y}`);
    }
    expect(loose).toEqual([]);
    // no side of a post lies in a side of the chord, where the two would flicker
    const outer = partPoints('arch')
      .filter(([x, y, z]) => Math.abs(y) > 10 && z > roadZ(x) - 9.5)
      .map(([, y]) => Math.abs(y));
    const [near, far] = span(outer);
    expect(near).toBeGreaterThan(15.205);
    expect(far).toBeLessThan(16.095);
  });

  it('the bars of the truss over the arch meet in its middle panel', () => {
    const part = onlyParts(mesh, ['arch truss']);
    const u = -1041.3;
    // both bars of the middle panel, a quarter of the way from its south end
    const [top, bottom] = [roadZ(u) - 1.35, roadZ(u) - 8.95];
    const at = (share: number): Point => [
      -1045.05 + 7.5 * 0.25,
      15.65,
      bottom + (top - bottom) * share
    ];
    expect(isInside(part, at(0.25))).toBe(true);
    expect(isInside(part, at(0.75))).toBe(true);
    expect(isInside(part, at(0.5))).toBe(false);
  });

  it('each pylon has the tops that were measured', () => {
    for (const [name, top] of [
      ['pylon S1', 72.6],
      ['pylon S2', 75.9],
      ['pylon N1', 74.1],
      ['pylon N2', 74.7]
    ] as const)
      expect(highest(partPoints(name)), name).toBeCloseTo(top, 3);
    const s2 = onlyParts(mesh, ['pylon S2']);
    expect(isInside(s2, [-986, 0, 20])).toBe(false);
    expect(isInside(s2, [-986, 0, 45])).toBe(true);
    expect(isInside(s2, [-986, 15.9, 72.2])).toBe(true);
    expect(isInside(s2, [-986, 13, 75])).toBe(false);
  });

  it("the truss's top chord runs on to the middle block of S2", () => {
    const both = onlyParts(mesh, ['truss', 'truss ends at S2', 'pylon S2']);
    for (const y of [13.83, -13.83])
      for (let u = -980.5; u > -983; u -= 0.1)
        expect(isInside(both, [u, y, roadZ(u) - 1.03]), `${u} ${y}`).toBe(true);
    // the block's faces, GG 5
    const s2 = onlyParts(mesh, ['pylon S2']);
    const inside = [-990.3, -990.1, -982.6, -982.4].map((u) => isInside(s2, [u, 12.5, 73]));
    expect(inside).toEqual([false, true, true, false]);
  });

  it('two blocks stand on the south housing against S1, and rise to it', () => {
    const housing = onlyParts(mesh, ['south housing']);
    // GG 5: how high they are at u
    for (const [u, top] of [
      [-1112.9, 29.3],
      [-1110, 29.3],
      [-1105.25, 30.6],
      [-1102.3, 31.5]
    ])
      for (const side of [1, -1]) {
        for (const y of [12.3, 15]) {
          expect(isInside(housing, [u, side * y, top - 0.05]), `${u} ${side * y}`).toBe(true);
          expect(isInside(housing, [u, side * y, top + 0.1]), `${u} ${side * y}`).toBe(false);
        }
        for (const y of [0, 12.1, 15.2])
          expect(isInside(housing, [u, side * y, 28.5]), `${u} ${side * y}`).toBe(false);
      }
    expect(isInside(housing, [-1113.3, 13.5, 28.5])).toBe(false);
  });

  it('what lies close to the drawn ground is clear of it', () => {
    // the highest of the drawn ground over the roof, and over the ledges at S1
    const roof = heightsAt(onlyParts(mesh, ['south housing']), -1121.9, -11.9);
    expect(Math.max(...roof)).toBeGreaterThan(28.2);
    expect(Math.max(...roof)).toBeCloseTo(28.3, 3);
    const s1 = onlyParts(mesh, ['pylon S1']);
    for (const y of [-17, 17]) expect(Math.max(...heightsAt(s1, -1090, y))).toBeCloseTo(9.7, 3);
  });

  it("the north housing's top keeps to the road", () => {
    const housing = onlyParts(mesh, ['north housing']);
    for (let u = 1014; u < 1082; u += 4)
      for (const y of [-19, 0.1, 19]) {
        const under = roadZ(u) - Math.max(...heightsAt(housing, u, y));
        expect(Math.abs(under - 1.8), `${u} ${y}`).toBeLessThan(0.01);
      }
  });

  it('a wall on each side closes the way from N1 to the north housing', () => {
    const walls = onlyParts(mesh, ['north walls']);
    const all = onlyParts(mesh, ['north walls', 'pylon N1', 'north housing']);
    const open: string[] = [];
    for (const side of [1, -1]) {
      for (let u = 990.5; u < 1013; u += 0.5)
        for (const z of [side > 0 ? 55.3 : 33.1, 58, 63, roadZ(u) - 1.95])
          if (!isInside(all, [u, side * 11.5, z])) open.push(`${u} ${side} ${z}`);
      expect(isInside(walls, [1000, side * 11.6, 60])).toBe(true);
      expect(isInside(walls, [1000, side * 11.66, 60])).toBe(false);
      // and no slit where they meet N1's shafts, over its lower part
      for (const z of [57.5, 60, 64])
        for (const y of [11.65, 11.75, 11.85])
          if (!isInside(all, [990.8, side * y, z])) open.push(`N1 ${side * y} ${z}`);
    }
    expect(open).toEqual([]);
    expect(isInside(all, [998, 0, 60])).toBe(false);
  });

  it('the way over every pylon is clear', () => {
    const inside: Point[] = [];
    for (const u of [-1096, -986, 986.5, 1086])
      for (let y = -11; y <= 11; y += 1.5)
        for (const up of [0, 2, 4]) {
          const at: Point = [u, y, roadZ(u) + up];
          if (isInside(mesh, at)) inside.push(at);
        }
    expect(inside).toEqual([]);
  });

  it('reaches from the last south leg to the last north one', () => {
    const [min, max] = span(verticesOf(mesh).map(([x]) => x));
    const [south] = span(partPoints('south legs', 'south viaduct truss').map(([x]) => x));
    const [, north] = span(partPoints('north legs', 'north viaduct truss').map(([x]) => x));
    expect(min).toBe(south);
    expect(max).toBe(north);
    expect(Math.abs(min - -1252.74)).toBeLessThan(2);
    expect(Math.abs(max - 1294.6)).toBeLessThan(2);
  });

  it('no foot floats', () => {
    for (const [name, ground] of [
      ['pylon S1', 8],
      ['pylon S2', 5],
      ['south housing', 8],
      ['pylon N1', 24],
      ['pylon N2', 20],
      ['north housing', 20],
      ['south legs', 27.47],
      ['north legs', 14]
    ] as const)
      expect(lowest(partPoints(name)), name).toBeCloseTo(ground - 5, 3);
    // the third south leg stands on the hill, not on the housing
    const third = partPoints('south legs').filter(([x]) => x < -1230);
    expect(lowest(third)).toBeCloseTo(34.9, 3);
  });

  it('every leg reaches the truss it carries', () => {
    const loose: string[] = [];
    // a place of a leg, so far under the road, is inside both the leg and a chord
    const check = (which: 'south' | 'north', [u, v]: readonly [number, number], below: number) => {
      const place: Point = [u, v, roadZ(besideLine(u, v).along) - below];
      for (const part of [`${which} legs`, `${which} viaduct truss`])
        if (!isInside(onlyParts(mesh, [part]), place)) loose.push(`${u} ${v} ${part}`);
    };
    // the lower half of the bottom chord, GG 5c
    const [third, atB, atA] = SIZES.southLegs.bents;
    for (const [bent, below] of [
      [atB, 9.2],
      [atA, 9.05]
    ] as const)
      for (const leg of [...bent.west, ...bent.east]) check('south', leg, below);
    for (const [south, north] of [third.west, third.east]) {
      // the chords end in these legs, and the south ones run on up to the top chord
      check('south', [north[0] + 0.2, north[1] + 0.08], 9.25);
      check('south', [south[0] + 0.2, south[1] + 0.08], 1.7);
    }
    for (const bent of SIZES.northLegs.bents)
      for (const leg of [...bent.middle, ...bent.east]) check('north', leg, 9.15);
    for (const leg of SIZES.northThirdWestLegs.legs) check('north', leg, 9.15);
    expect(loose).toEqual([]);
  });

  it('the north trusses stand on the seat of N2', () => {
    for (const y of [6.95, -8.3])
      for (const part of ['north viaduct truss', 'pylon N2'])
        expect(isInside(onlyParts(mesh, [part]), [1089.59, y, 56.4]), `${part} ${y}`).toBe(true);
  });

  it('the north west truss runs through the joints that were read', () => {
    const part = onlyParts(mesh, ['north viaduct truss']);
    // GG 5c: a post half way up at each, and the bars R and F beside 1158.12
    for (const [u, v] of [
      [1142.93, 14.35],
      [1196.26, 14.35],
      [1239.08, 15.93],
      [1269.32, 19.82],
      [1289.6, 23.96]
    ])
      expect(isInside(part, [u, v, roadZ(besideLine(u, v).along) - 5]), `u ${u}`).toBe(true);
    const quarterUp = roadZ(1160) - 9 + 7.65 / 4;
    expect(isInside(part, [1158.12 + 7.68 / 4, 14.35, quarterUp])).toBe(true);
    expect(isInside(part, [1158.12 - 7.54 / 4, 14.35, quarterUp])).toBe(true);
    // no west truss between N2 and the first bent
    expect(partPoints('north viaduct truss').some(([x, y]) => x < 1142 && y > 8)).toBe(false);
  });

  it('the north trusses stand clear of the drawn slabs', () => {
    const part = onlyParts(mesh, ['north viaduct truss']);
    const upper = (from: number, to: number): Point[] =>
      verticesOf(part).filter(([x, , z]) => x > from && x < to && z > roadZ(x) - 5);
    // the west walk ends 14.77 to 14.83 out between u 1168.4 and 1188.5
    expect(Math.max(...upper(1165, 1189).map(([, y]) => y))).toBeCloseTo(15.125, 2);
    for (const u of [1168.4, 1188.5])
      expect(isInside(part, [u, 15.1, roadZ(u) - 1.3]), `u ${u}`).toBe(true);
    // GG 5c: the west top chord's middle was read 1.4 under the road past the second bent
    for (const [u, v] of [
      [1239.08, 15.93],
      [1261.75, 18.85]
    ])
      expect(isInside(part, [u, v, roadZ(besideLine(u, v).along) - 1.4]), `u ${u}`).toBe(true);
    // from u 1268 the slab, 1.5 thick, lies over the west one
    const under = upper(1268.5, 1300)
      .filter(([x, y]) => besideLine(x, y).across > 10)
      .map(([x, y, z]) => roadZ(besideLine(x, y).along) - z);
    expect(under.length).toBeGreaterThan(0);
    expect(Math.min(...under)).toBeGreaterThan(1.7);
  });

  it('the legs stand on the sides they were measured on', () => {
    // GG 5c, the legs' centres
    const south = onlyParts(mesh, ['south legs']);
    for (const [u, v] of [
      [-1138.48, 9.04],
      [-1147.12, 8.34],
      [-1138.55, -9.25],
      [-1144.49, -9.72],
      [-1184.79, 3.01],
      [-1193.62, 1.05],
      [-1182.3, -15.12],
      [-1188.18, -16.41],
      [-1252.74, -18.57],
      [-1245.21, -35.18]
    ])
      expect(isInside(south, [u, v, 45]), `${u} ${v}`).toBe(true);
    const north = onlyParts(mesh, ['north legs']);
    for (const [u, v] of [
      [1142.93, 14.3],
      [1158.12, 6.95],
      [1211.44, -8.3],
      [1276.41, 13.13],
      [1294.6, 1.71]
    ])
      expect(isInside(north, [u, v, 40]), `${u} ${v}`).toBe(true);
  });

  it('every truss has its bars the way they were read', () => {
    /** The two chords' middles at a panel's south and north joints, so far under the road. */
    const panel = (
      south: readonly [number, number],
      north: readonly [number, number],
      top: number,
      bottom: number
    ) =>
      [south, north].map(([u, v]) => {
        const road = roadZ(besideLine(u, v).along);
        return { top: [u, v, road - top] as Point, bottom: [u, v, road - bottom] as Point };
      });
    const quarter = (from: Point, to: Point): Point => [
      from[0] + (to[0] - from[0]) / 4,
      from[1] + (to[1] - from[1]) / 4,
      from[2] + (to[2] - from[2]) / 4
    ];
    const wrong: string[] = [];
    const check = (name: string, bar: 'R' | 'F', [south, north]: ReturnType<typeof panel>) => {
      const part = onlyParts(mesh, [name]);
      const rises = isInside(part, quarter(south.bottom, north.top));
      const falls = isInside(part, quarter(south.top, north.bottom));
      if (rises !== (bar === 'R') || falls !== (bar === 'F'))
        wrong.push(`${name} ${bar} ${south.top[0]} ${south.top[1]}`);
    };
    // GG 5c, the third leg's west and east side: F, and no bottom chord
    const south = 'south viaduct truss';
    check(south, 'F', panel([-1252.74, -18.57], [-1244.4, -15.05], 1.6, 9.17));
    check(south, 'F', panel([-1245.21, -35.18], [-1239.07, -32.64], 1.6, 9.17));
    // the spans north of it, RFFXRRF from the third to B: the first two panels, a seventh long
    const seventh = (from: readonly [number, number], to: readonly [number, number], i: number) =>
      [i, i + 1].map((k): [number, number] => [
        from[0] + ((to[0] - from[0]) * k) / 7,
        from[1] + ((to[1] - from[1]) * k) / 7
      ]) as [[number, number], [number, number]];
    for (const [from, to] of [
      [
        [-1244.4, -15.05],
        [-1193.66, 1.21]
      ],
      [
        [-1239.07, -32.64],
        [-1188.18, -16.41]
      ]
    ] as const) {
      check(south, 'R', panel(...seventh(from, to, 0), 1.6, 9.17));
      check(south, 'F', panel(...seventh(from, to, 1), 1.6, 9.17));
      check(south, 'R', panel(...seventh(from, to, 5), 1.6, 9.17));
    }
    // the north west truss, by its joints: before, over and past the second bent, and where the
    // top chord is under the slab
    const north = 'north viaduct truss';
    check(north, 'R', panel([1142.93, 14.35], [1150.58, 14.35], 1.3, 8.95));
    check(north, 'F', panel([1165.8, 14.35], [1173.37, 14.35], 1.3, 8.98));
    check(north, 'R', panel([1211.44, 14.35], [1219.19, 14.35], 1.4, 9.01));
    check(north, 'F', panel([1231.48, 14.95], [1239.08, 15.93], 1.4, 9.04));
    check(north, 'R', panel([1254.15, 17.87], [1261.75, 18.85], 1.4, 9.06));
    check(north, 'F', panel([1282.01, 22.2], [1289.6, 23.96], 2.2, 9.1));
    // the middle and the east one, RFFXRRF from N2 to the first bent, and RF over the second
    for (const y of [6.95, -8.3]) {
      const span = [
        [1089.59, y],
        [1142.93, y]
      ] as const;
      check(north, 'R', panel(...seventh(...span, 0), 1.3, 8.93));
      check(north, 'F', panel(...seventh(...span, 1), 1.3, 8.93));
      check(north, 'F', panel(...seventh(...span, 6), 1.3, 8.93));
      check(north, 'R', panel([1211.44, y], [1219.115, y], 1.4, 9.01));
      check(north, 'F', panel([1219.115, y], [1226.79, y], 1.4, 9.02));
    }
    // the one over the arch, GG 5
    for (const y of [15.65, -15.65])
      for (const [i, bar] of [
        [0, 'R'],
        [1, 'F'],
        [5, 'F'],
        [7, 'R'],
        [11, 'R'],
        [12, 'F']
      ] as const) {
        const [u0, u1] = [i, i + 1].map((k) => -1090.05 + 7.5 * k);
        check('arch truss', bar, panel([u0, y], [u1, y], 1.35, 8.95));
      }
    expect(wrong).toEqual([]);
  });

  it('level members and bars brace the legs as they were read', () => {
    const south = onlyParts(mesh, ['south leg members']);
    // GG 5c: B's cross-member with its top at 42.8, on its west and south sides; A's at 36.5
    for (const at of [
      [-1191.41, 1.54, 42.65],
      [-1192.26, -3.32, 42.65],
      [-1144.96, 8.52, 36.35]
    ] as Point[])
      expect(isInside(south, at), `${at}`).toBe(true);
    const north = onlyParts(mesh, ['north leg members']);
    // the first bent's first cross-member, 25.0
    expect(isInside(north, [1146.7, 14.3, 24.85])).toBe(true);
    // GG 5b: a bar runs up from the thin post at the first cross-member to the leg at the
    // second, and from the west leg to the middle one; a quarter along, and not the other way
    const zig = (from: Point, to: Point) => {
      const at = (share: number): Point => [
        from[0] + (to[0] - from[0]) * share,
        from[1] + (to[1] - from[1]) * share,
        from[2] + (to[2] - from[2]) / 4
      ];
      expect([isInside(north, at(0.25)), isInside(north, at(0.75))], `${from}`).toEqual([
        true,
        false
      ]);
    };
    zig([1150.53, 14.3, 24.85], [1142.93, 14.3, 31.45]);
    zig([1150.53, 6.95, 24.85], [1158.12, 6.95, 31.45]);
    zig([1219.115, -8.3, 23.15], [1211.44, -8.3, 30.35]);
    zig([1142.93, 14.3, 24.85], [1142.93, 6.95, 31.45]);
    zig([1142.93, -0.675, 24.85], [1142.93, -8.3, 31.45]);
  });
});
