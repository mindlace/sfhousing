import { describe, expect, it } from 'vitest';
import { unmatchedEdges } from '../../../../massing/test/mesh-checks';
import type { ModelMesh } from '../mesh/lot-control';
import { goldenGate } from './golden-gate';
import { besideLine, onLine } from './golden-gate-ends';
import { cableCentreZ, cableLine, ropeLines } from './golden-gate-spans';
import { roadZ, SIZES } from './golden-gate-sizes';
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
    // 0.1 past the faces: S2's at -981.3, N1's at 982.0
    for (const [pylon, u] of [
      ['pylon S2', -981.4],
      ['pylon N1', 982.1]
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
      expect(Math.abs(onLine(u, 0, 0)[1] - v), `u ${u}`).toBeLessThan(0.1);
    // half way between two rows the curve is outside the straight line, by 0.2 at most
    const between = onLine(-1250, 0, 0)[1] - (-33.23 - 23.65) / 2;
    expect(between).toBeGreaterThan(0.05);
    expect(between).toBeLessThan(0.25);
  });

  it('measures across the line square to it', () => {
    const [on, out] = [onLine(-1260, 0, 5), onLine(-1260, 10, 5)];
    expect(Math.hypot(out[0] - on[0], out[1] - on[1])).toBeCloseTo(10, 9);
    expect(out[2]).toBe(5);
    expect(out[1]).toBeGreaterThan(on[1]);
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
      for (const y of [15.65, -15.65]) {
        const both = [onlyParts(mesh, ['arch']), onlyParts(mesh, [pylon])];
        for (const part of both) expect(isInside(part, [u, y, 9.2]), `${pylon} ${y}`).toBe(true);
      }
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
});
