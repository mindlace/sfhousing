import { describe, expect, it } from 'vitest';
import { bayBridgeWest } from './bay-bridge-west';
import { roadZ, type TowerName } from './bay-bridge-west-sizes';
import { cableCentreZ, cableLine, ropeLines } from './bay-bridge-west-spans';
import { braceLines } from './bay-bridge-west-towers';
import type { Pair, Point } from './parts';
import { crossesBox, isInside, onlyParts, unmatchedEdges, volume } from './test/surface';

const mesh = bayBridgeWest();

// BB is docs/superpowers/design/2026-12-29-bridge-models/bay-bridge-west.md; its numbers are typed
// here, those of "Settled for the model" where the two differ.
const TOWERS: readonly { name: TowerName; x: number; tall: boolean }[] = [
  { name: 'W2', x: -1083.7, tall: false },
  { name: 'W3', x: -379.4, tall: true },
  { name: 'W5', x: 379.3, tall: true },
  { name: 'W6', x: 1083.6, tall: false }
];

const pointsOf = (...names: string[]): Point[] => {
  const { positions } = onlyParts(mesh, names);
  return Array.from({ length: positions.length / 3 }, (_, v) => [
    positions[v * 3],
    positions[v * 3 + 1],
    positions[v * 3 + 2]
  ]);
};
const highest = (points: readonly Point[]): number => Math.max(...points.map(([, , z]) => z));
const lowest = (points: readonly Point[]): number => Math.min(...points.map(([, , z]) => z));

/** Where a part's face lies on the way from a place inside it to one outside, both on a line. */
const faceBetween = (
  part: ReturnType<typeof onlyParts>,
  within: number,
  without: number,
  at: (along: number) => Point
): number => {
  if (!isInside(part, at(within)) || isInside(part, at(without))) return NaN;
  let [low, high] = [within, without];
  while (Math.abs(high - low) > 1e-3) {
    const half = (low + high) / 2;
    if (isInside(part, at(half))) low = half;
    else high = half;
  }
  return low;
};

/** The ends of a tower's crossed bars, each with the corners of the bar as it is drawn there. */
const barEnds = (name: TowerName, place: 'over' | 'under'): { end: Point; corners: Point[] }[] => {
  const drawn = pointsOf(`${name} ${place === 'over' ? '' : 'lower '}bracing`);
  return braceLines(name)[place].flatMap((line) =>
    [line, [line[1], line[0]] as const].map(([end, other]) => {
      const length = Math.hypot(...other.map((v, i) => v - end[i]));
      // in the plane that cuts the bar off square, no farther out than half its width and depth
      const corners = drawn.filter((p) => {
        const along = p.reduce(
          (sum, v, i) => sum + ((v - end[i]) * (other[i] - end[i])) / length,
          0
        );
        return Math.abs(along) < 0.005 && Math.hypot(...p.map((v, i) => v - end[i])) < 1.8;
      });
      const places = new Map(corners.map((p) => [p.map((v) => v.toFixed(2)).join(), p]));
      return { end, corners: [...places.values()] };
    })
  );
};

describe("the Bay Bridge's western span", () => {
  it('every part is closed and faces outward', () => {
    for (const { name } of mesh.parts) {
      const part = onlyParts(mesh, [name]);
      expect([name, unmatchedEdges(part)]).toEqual([name, 0]);
      expect(volume(part), name).toBeGreaterThan(0);
    }
  });

  it('stays under 40,000 triangles', () => {
    expect(mesh.indices.length / 3).toBeLessThanOrEqual(40_000);
  });

  it('has the parts of each tower and of the central anchorage', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    for (const { name } of TOWERS)
      expect(kinds).toMatchObject({
        [`${name} legs`]: 'solid',
        [`${name} bracing`]: 'brace',
        [`${name} lower bracing`]: 'brace',
        [`${name} top`]: 'solid',
        [`${name} pier`]: 'solid'
      });
    expect(kinds).toMatchObject({ 'W4 base': 'solid', 'W4 body': 'solid', 'W4 walls': 'solid' });
  });
});

/** The leg table of BB 8: z, then the outer |Y| of the core and the wing, the wing's half X. */
const LOW_LEGS = [
  [14, 15.26, 13.83, 4.68],
  [20, 14.91, 13.63, 4.27],
  [29.5, 14.45, 13.43, 3.86],
  [41, 13.98, 13.18, 3.48],
  [47, 13.81, 13.06, 3.34],
  [60, 13.59, 12.81, 3.15],
  [90, 12.9, 12.14, 2.89],
  [114, 12.39, 11.63, 2.59],
  [129, 12.08, 11.32, 2.43]
];
const TALL_LEGS = [
  [14, 15.84, 14.07, 4.82],
  [20, 15.51, 13.89, 4.47],
  [29.5, 14.98, 13.69, 4.0],
  [41, 14.47, 13.45, 3.6],
  [47, 14.25, 13.34, 3.45],
  [60, 13.85, 13.1, 3.27],
  [90, 13.21, 12.48, 2.92],
  [114, 12.69, 11.99, 2.66],
  [129, 12.4, 11.68, 2.52],
  [147, 12.03, 11.29, 2.34]
];

describe('the towers', () => {
  it('stand where they were measured', () => {
    for (const { name, x, tall } of TOWERS) {
      const xs = pointsOf(`${name} legs`).map(([at]) => at);
      expect(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - x), name).toBeLessThan(0.1);
      // the beacon's pillar, 7.57 over the walkway; its lamp and rail, up to 9.15, are left out
      const top = tall ? 157.97 : 144.37;
      expect(Math.abs(highest(pointsOf(`${name} top`)) - top), name).toBeLessThan(0.1);
      expect(
        Math.abs(highest(pointsOf(`${name} legs`)) - (tall ? 150.4 : 136.8)),
        name
      ).toBeLessThan(0.05);
    }
  });

  it('the legs lean in as the scan has them', () => {
    const off: string[] = [];
    const near = (what: string, found: number, read: number): void => {
      if (!(Math.abs(found - read) < 0.055)) off.push(`${what}: ${found.toFixed(2)}, not ${read}`);
    };
    for (const { name, x, tall } of TOWERS) {
      const legs = onlyParts(mesh, [`${name} legs`]);
      for (const [z, core, wing, half] of tall ? TALL_LEGS : LOW_LEGS)
        for (const side of [1, -1]) {
          const mid = wing - 0.7;
          const at = `${name} ${side} z ${z}`;
          near(
            `${at} core`,
            faceBetween(legs, mid, 20, (y) => [x + 0.5, side * y, z]),
            core
          );
          near(
            `${at} wing`,
            faceBetween(legs, mid, 20, (y) => [x + 1.9, side * y, z]),
            wing
          );
          for (const way of [1, -1])
            near(
              `${at} half`,
              faceBetween(legs, 0, 9, (dx) => [x + way * dx, side * mid, z]),
              half
            );
        }
    }
    expect(off).toEqual([]);
  });

  it('the legs are as deep as they were read over the roads and as drawn at the foot', () => {
    for (const { name, x, tall } of TOWERS) {
      const legs = onlyParts(mesh, [`${name} legs`]);
      const outerLess = (dx: number, z: number): number => {
        const mid = (tall ? TALL_LEGS : LOW_LEGS).find(([at]) => at === z)![2] - 0.7;
        const at = (y: number): Point => [x + dx, y, z];
        return faceBetween(legs, mid, 20, at) - faceBetween(legs, mid, 5, at);
      };
      // over the roads
      expect(Math.abs(outerLess(0.5, 114) - (tall ? 3.77 : 3.65)), name).toBeLessThan(0.05);
      expect(Math.abs(outerLess(1.9, 114) - (tall ? 2.28 : 2.14)), name).toBeLessThan(0.05);
      // near the foot, 2 m up the even run from it
      expect(Math.abs(outerLess(0.5, 14) - (tall ? 5.79 : 5.22)), name).toBeLessThan(0.1);
      expect(Math.abs(outerLess(1.9, 14) - (tall ? 2.28 : 2.14)), name).toBeLessThan(0.05);
    }
  });

  it('three X stand over the roads and two under, none between', () => {
    for (const { name, x, tall } of TOWERS) {
      const over = onlyParts(mesh, [`${name} bracing`]);
      const under = onlyParts(mesh, [`${name} lower bracing`]);
      const topsAt = (part: typeof over, tops: number[]): void => {
        for (const z of tops) {
          expect(isInside(part, [x + 0.3, 0.01, z - 0.1]), `${name} under ${z}`).toBe(true);
          expect(isInside(part, [x + 0.3, 0.01, z + 0.1]), `${name} over ${z}`).toBe(false);
        }
      };
      topsAt(over, tall ? [141.5, 120.6, 98.7] : [128, 107, 85.1]);
      topsAt(under, tall ? [57.3, 33.8] : [46.4, 28.7]);
      expect(braceLines(name).over).toHaveLength(6);
      expect(braceLines(name).under).toHaveLength(4);
      expect(lowest(pointsOf(`${name} bracing`)), name).toBeGreaterThan(roadZ(x));
      const underTops = barEnds(name, 'under').flatMap(({ corners }) => corners);
      expect(highest(underTops), name).toBeLessThan(roadZ(x) - 9);
      // the strut under the lower road, whose top is 8.05 under the upper one's (BB)
      expect(highest(pointsOf(`${name} lower bracing`)), name).toBeLessThan(roadZ(x) - 8.05);
    }
  });

  it("the bars' tops lie on the lines read off the scan", () => {
    // read off the points for this model, z at |Y| 2.2 to 6.8: one bar up and one down from each X
    const lines = {
      low: { over: [127.13, 106.2, 84.28], slope: 1.105, under: 28.03, underSlope: 0.815 },
      tall: { over: [140.75, 119.8, 97.89], slope: 1.108, under: 33.06, underSlope: 1.075 }
    };
    for (const { name, x, tall } of TOWERS) {
      const read = tall ? lines.tall : lines.low;
      const over = onlyParts(mesh, [`${name} bracing`]);
      const under = onlyParts(mesh, [`${name} lower bracing`]);
      const rows = [
        ...read.over.map((z) => [over, z, read.slope] as const),
        [under, read.under, read.underSlope] as const
      ];
      for (const [part, z, slope] of rows)
        for (const y of [3, 6.5])
          for (const way of [1, -1]) {
            const top = z + way * slope * y;
            const found = faceBetween(part, top - 0.6, top + 0.6, (at) => [x + 0.3, y, at]);
            expect(Math.abs(found - top), `${name} ${z} ${way} |Y| ${y}`).toBeLessThan(0.12);
          }
    }
  });

  it('every bar ends inside a leg, all four of its drawn corners', () => {
    for (const { name } of TOWERS) {
      // the highest bars run on through the tops of the legs into the housings on them
      const legs = onlyParts(mesh, [`${name} legs`, `${name} top`]);
      const ends = [...barEnds(name, 'over'), ...barEnds(name, 'under')];
      expect(ends, name).toHaveLength(20);
      for (const { end, corners } of ends) {
        expect(corners, `${name} ${end}`).toHaveLength(4);
        const loose = corners.filter((corner) => !isInside(legs, corner));
        expect(loose, `${name} ${end}`).toEqual([]);
      }
      const drawn = onlyParts(mesh, [`${name} bracing`, `${name} lower bracing`]);
      const { over, under } = braceLines(name);
      for (const [from, to] of [...over, ...under]) {
        const quarter = from.map((v, i) => v + (to[i] - v) / 4) as [number, number, number];
        expect(isInside(drawn, quarter), name).toBe(true);
      }
    }
  });

  it('plates join the bars at the legs, level on top where they were read', () => {
    // BB "Bracing": the tops at the legs; then |Y| on that level, read off the points
    const tops: Record<'low' | 'tall', [part: 'over' | 'under', z: number, ys: number[]][]> = {
      low: [
        ['over', 118.5, [7.9, 8.5]],
        ['over', 97, [8.35, 8.9]],
        ['over', 74.7, [8.8, 9.4]],
        ['under', 38.9, [9.2, 9.5]],
        ['under', 20.4, [9.35, 9.8]]
      ],
      tall: [
        ['over', 132.1, [7.8, 8.4]],
        ['over', 110.5, [8.3, 8.8]],
        ['over', 88.3, [8.7, 9.3]],
        ['under', 47.5, [9.15, 9.4]],
        ['under', 23.4, [9.2, 9.7]]
      ]
    };
    const off: string[] = [];
    for (const { name, x, tall } of TOWERS)
      for (const [place, z, ys] of tops[tall ? 'tall' : 'low'])
        for (const y of ys)
          for (const [side, dx] of [
            [1, 1.2],
            [-1, -1.2]
          ]) {
            const part = onlyParts(mesh, [`${name} ${place === 'over' ? '' : 'lower '}bracing`]);
            const top = faceBetween(part, z - 0.5, z + 0.5, (at) => [x + dx, side * y, at]);
            if (!(Math.abs(top - z) < 0.1)) off.push(`${name} ${z} |Y| ${y}: ${top.toFixed(2)}`);
          }
    expect(off).toEqual([]);
  });

  it('the plates at the legs reach in and down as far as they were read', () => {
    // read off the points: [part, z, |Y| of the edge between the bars there], and [part, |Y|, the
    // z of the underside there]
    type Row = [part: 'over' | 'under', at: number, read: number];
    const read: Record<'low' | 'tall', { edges: Row[]; undersides: Row[] }> = {
      low: {
        edges: [
          ['over', 115.3, 7.25],
          ['over', 93.9, 7.7],
          ['under', 35.8, 8.5],
          ['under', 18.6, 7.75]
        ],
        undersides: [
          ['over', 8.5, 112.2],
          ['over', 8.95, 90.75],
          ['over', 9.1, 70.1],
          ['under', 9.25, 32.85]
        ]
      },
      tall: {
        edges: [
          ['over', 128.9, 7.22],
          ['over', 107.4, 7.65],
          ['under', 43.6, 8.5],
          ['under', 20.2, 8.25]
        ],
        undersides: [
          ['over', 8.4, 125.65],
          ['over', 8.8, 104.35],
          ['over', 8.85, 84.05],
          ['under', 9.35, 39.6]
        ]
      }
    };
    const off: string[] = [];
    for (const { name, x, tall } of TOWERS) {
      const { edges, undersides } = read[tall ? 'tall' : 'low'];
      const partOf = (place: 'over' | 'under') =>
        onlyParts(mesh, [`${name} ${place === 'over' ? '' : 'lower '}bracing`]);
      for (const side of [1, -1]) {
        for (const [place, z, y] of edges) {
          const edge = faceBetween(partOf(place), y + 0.5, y - 0.5, (at) => [x + 1, side * at, z]);
          if (!(Math.abs(edge - y) < 0.15)) off.push(`${name} z ${z}: |Y| ${edge.toFixed(2)}`);
        }
        for (const [place, y, z] of undersides) {
          const foot = faceBetween(partOf(place), z + 0.7, z - 1, (at) => [x + 1, side * y, at]);
          if (!(Math.abs(foot - z) < 0.2)) off.push(`${name} |Y| ${y}: z ${foot.toFixed(2)}`);
        }
      }
    }
    expect(off).toEqual([]);
  });

  it('each leg stands in a shoe', () => {
    // read off the points: z, then the core's outer |Y|, the wing's, and the wing's half X
    const read = {
      low: [
        [12.15, 15.9, 14.4, 5.27],
        [12.9, 15.57, 14.05, 4.95],
        [13.5, 15.42, 13.87, 4.75]
      ],
      tall: [
        [12.15, 16.4, 14.58, 5.44],
        [12.9, 16.14, 14.3, 5.12],
        [13.5, 15.92, 14.1, 4.93]
      ]
    };
    const off: string[] = [];
    for (const { name, x, tall } of TOWERS) {
      const legs = onlyParts(mesh, [`${name} legs`]);
      for (const [z, core, wing, half] of read[tall ? 'tall' : 'low'])
        for (const side of [1, -1]) {
          const faces = {
            core: [faceBetween(legs, 13, 20, (y) => [x + 0.5, side * y, z]), core],
            wing: [faceBetween(legs, 13, 20, (y) => [x + 3, side * y, z]), wing],
            half: [faceBetween(legs, 0, 9, (dx) => [x + side * dx, side * 13, z]), half]
          };
          for (const [face, [found, at]] of Object.entries(faces))
            if (!(Math.abs(found - at) < 0.12))
              off.push(`${name} ${z} ${face} ${found}, not ${at}`);
        }
      // the leg alone over it
      expect(isInside(legs, [x + 0.5, tall ? 15.95 : 15.4, 13.7]), name).toBe(false);
    }
    expect(off).toEqual([]);
  });

  it('a strut stands over each pier and one under the lower road, from leg to leg', () => {
    for (const { name, x, tall } of TOWERS) {
      const under = onlyParts(mesh, [`${name} lower bracing`]);
      const [foot, head] = tall ? [15.05, 19.35] : [14.35, 18.05];
      const strut = (at: number): Point => [x, 5, at];
      expect(faceBetween(under, 17, 11, strut)).toBeCloseTo(foot, 1);
      expect(faceBetween(under, 17, head + 0.4, strut)).toBeCloseTo(head, 1);
      const road = tall ? 68.4 : 54.8;
      const legs = onlyParts(mesh, [`${name} legs`]);
      for (const [z, y] of [
        [17, 0],
        [road, 0],
        [17, 11.9],
        [road, 11.9]
      ])
        expect(isInside(y ? legs : under, [x + 0.1, y, z]), `${name} z ${z} ${y}`).toBe(true);
    }
  });

  it('the way through each tower is clear over both roads', () => {
    for (const { name, x } of TOWERS) {
      const road = roadZ(x);
      expect(
        crossesBox(mesh, { x: [x - 10, x + 10], y: [-8, 8], z: [road - 8, road + 5] }),
        name
      ).toBe(0);
    }
  });

  it('the tops have the girders, the housings and the openings that were read', () => {
    for (const { name, x, tall } of TOWERS) {
      const top = onlyParts(mesh, [`${name} top`]);
      const walk = tall ? 150.4 : 136.8;
      const filled = (dx: number, y: number, h: number) => isInside(top, [x + dx, y, walk + h]);
      for (const side of [1, -1]) {
        for (const [dx, y, h] of [
          [0.5, 6, -1], // the strut
          [0.5, 6, 4.6], // the high girder, a trough
          [1.15, 6, 5.6],
          [0.5, 6, 1.15], // the strut's floor
          [1.15, 6, 2.1],
          [0.5, 4.5, 3.5], // a post
          [2.3, 10, 6.1], // the housing
          [1.5, 10, 6.45],
          [1.1, 8.3, 5.6], // its shoulders
          [1.1, 11.8, 5.3],
          [3.4, 10, 3.1], // the covers over the cable
          [-3.4, 10, 3.1]
        ])
          expect(filled(dx, side * y, h), `${name} ${dx} ${y} ${h}`).toBe(true);
        for (const [dx, y, h] of [
          [0.5, 6, 5], // between the lips of the two girders
          [0.5, 6, 1.5],
          [0, 2.5, 3.5], // the openings between the girders
          [0, 6.5, 3.5],
          [2.3, 10, 6.45], // where the housing slopes
          [1.1, 11.8, 5.6],
          [3.4, 10, 3.5]
        ])
          expect(filled(dx, side * y, h), `${name} ${dx} ${y} ${h}`).toBe(false);
      }
      expect(filled(0.5, 0.5, 3.5), name).toBe(true);
    }
  });
});

describe('the piers', () => {
  it('go down to z -11', () => {
    for (const name of ['W2 pier', 'W3 pier', 'W5 pier', 'W6 pier', 'W4 base'])
      expect(lowest(pointsOf(name)), name).toBeCloseTo(-11, 3);
  });

  it('have the steps and cut corners that were read', () => {
    // half X and half Y of the lower step, its corners' cut, |Y| to |X|, half Y of the upper one
    const read = {
      W2: [7.55, 18.25, 16.1, 3.7, 17.95],
      W3: [7.85, 18.83, 16.4, 3.7, 18.5],
      W5: [7.85, 19.4, 17.1, 3.7, 19.05],
      W6: [7.55, 18.55, 16.4, 3.8, 18.2]
    };
    for (const { name, x } of TOWERS) {
      const pier = onlyParts(mesh, [`${name} pier`]);
      const [halfX, halfY, cutY, cutX, upperY] = read[name];
      const z = 9.9;
      expect(faceBetween(pier, 0, 12, (dx) => [x + dx, 12, z])).toBeCloseTo(halfX, 1);
      expect(faceBetween(pier, 0, 40, (y) => [x + 0.5, y, z])).toBeCloseTo(halfY, 1);
      // midway along the cut
      const [dx, y] = [(halfX + cutX) / 2, (cutY + halfY) / 2];
      expect(isInside(pier, [x + dx - 0.1, y - 0.1, z]), name).toBe(true);
      expect(isInside(pier, [x + dx + 0.1, y + 0.1, z]), name).toBe(false);
      // the steps' tops, between the legs and at them
      const up = (at: number) => (h: number) => [x + 0.5, at, h] as const;
      expect(faceBetween(pier, 8, 20, up(5))).toBeCloseTo(10.05, 2);
      expect(faceBetween(pier, 8, 20, up(15))).toBeCloseTo(11.9, 2);
      expect(isInside(pier, [x + 0.5, 7.5, 11])).toBe(true);
      expect(isInside(pier, [x + 0.5, 7.3, 11])).toBe(false);
      expect(faceBetween(pier, 15, 40, (at) => [x + 0.5, at, 11.85])).toBeCloseTo(upperY, 1);
    }
  });

  it('stand back at the sides between the legs', () => {
    // read off the points: half X there, over z 7.45 and under it
    const read = { W2: [6.62, 7.13], W3: [7.47], W5: [7.43], W6: [7.15] };
    for (const { name, x } of TOWERS) {
      const pier = onlyParts(mesh, [`${name} pier`]);
      const [over, under] = read[name];
      const face = (y: number, z: number, side: number) =>
        Math.abs(faceBetween(pier, 0, side * 12, (dx) => [x + dx, y, z]));
      for (const side of [1, -1])
        for (const y of [-8.7, 0, 8.7]) {
          expect(Math.abs(face(y, 9, side) - over), `${name} ${y}`).toBeLessThan(0.05);
          if (under) expect(Math.abs(face(y, 6, side) - under), `${name} ${y}`).toBeLessThan(0.05);
        }
      expect(face(9.1, 9, 1), name).toBeGreaterThan(over + 0.35);
      // the upper step's inner corners are cut: none stands out over that
      for (const y of [7.5, 8.5]) expect(isInside(pier, [x + over + 0.1, y, 10.2])).toBe(false);
    }
  });

  it('the legs stand on them, with no slit between', () => {
    for (const { name, x } of TOWERS) {
      const both = onlyParts(mesh, [`${name} legs`, `${name} pier`]);
      for (const z of [11.8, 11.95])
        for (const y of [12.8, -12.8]) expect(isInside(both, [x + 1, y, z]), name).toBe(true);
    }
  });

  it('the pointed bases have the outlines and slopes that were read; W2 has none', () => {
    // the two sides, then half X at |Y| 20, 22, 24, 26, 28, the tip
    const rims: [TowerName, Pair, number[], number][] = [
      ['W3', [-16.55, 16.85], [15.8, 14.4, 11.7, 8.5, 5.1], 28.8],
      ['W5', [-14.7, 14.7], [14.3, 13.3, 10.9, 7.5, 4.3], 28.4],
      ['W6', [-15.6, 16], [15, 13.8, 11.3, 7.9, 4.3], 28.35]
    ];
    for (const [name, [west, east], halves, tip] of rims) {
      const { x } = TOWERS.find((t) => t.name === name)!;
      const pier = onlyParts(mesh, [`${name} pier`]);
      expect(faceBetween(pier, 0, -30, (dx) => [x + dx, 3, 5])).toBeCloseTo(west, 1);
      expect(faceBetween(pier, 0, 30, (dx) => [x + dx, 3, 5])).toBeCloseTo(east, 1);
      halves.forEach((half, i) => {
        const y = 20 + 2 * i;
        const at = (dx: number): Point => [x + dx, y, 5];
        const [a, b] = [-30, 30].map((to) => faceBetween(pier, 0, to, at));
        expect(Math.abs((b - a) / 2 - half), `${name} |Y| ${y}`).toBeLessThan(0.1);
      });
      expect(Math.abs(faceBetween(pier, 0, 40, (y) => [x + 0.01, y, 5]) - tip)).toBeLessThan(0.1);
      const top = (dx: number, y: number) => faceBetween(pier, 5, 9, (z) => [x + dx, y, z]);
      expect(top(8.2, 3)).toBeCloseTo(7.4, 1);
      expect(top(0.5, 28)).toBeCloseTo(5.85, 1);
    }
    const w2 = pointsOf('W2 pier');
    expect(Math.max(...w2.map(([x]) => Math.abs(x + 1083.7)))).toBeCloseTo(7.55, 2);
  });
});

describe('the central anchorage W4', () => {
  it('has its measured steps', () => {
    // the highest tier is the foot of the walls, open between them for the lower road
    const body = onlyParts(mesh, ['W4 body', 'W4 walls']);
    // z, then |Y| of a side in its middle and at a corner, |X| of an end at a pylon and between
    // them: BB 8 has them at mid-height of each tier; last, how far off the model may be
    const read = [
      [12, 13.5, 13.19, 29.67, 28.4, 0.055],
      [25, 13.16, 12.86, 29.17, 27.77, 0.055],
      // the ledge under this tier is left out, and its faces lean out to the one below instead
      [28.8, 12.96, 12.66, 28.77, 27.28, 0.21],
      [45, 12.35, 12.04, 28.08, 26.6, 0.055],
      [65, 12.04, 11.73, 27.55, 26.0, 0.055],
      [69, 11.87, 11.58, 24.6, 24.6, 0.055],
      // one block here, 0.06 out at the corners
      [71.5, 11.38, 11.32, 24.55, NaN, 0.065]
    ];
    const off: string[] = [];
    for (const [z, middle, corner, pylon, between, limit] of read)
      for (const way of [1, -1]) {
        const found = {
          middle: [faceBetween(body, 10, 20, (y) => [way * 5, way * y, z]), middle],
          corner: [faceBetween(body, 10, 20, (y) => [way * 23.8, way * y, z]), corner],
          pylon: [faceBetween(body, 20, 40, (x) => [way * x, 9.5, z]), pylon],
          between: [faceBetween(body, 20, 40, (x) => [way * x, 2, z]), between]
        };
        for (const [face, [at, bb]] of Object.entries(found))
          if (!Number.isNaN(bb) && !(Math.abs(at - bb) < limit))
            off.push(`z ${z} ${face} ${at.toFixed(2)}, not ${bb}`);
      }
    expect(off).toEqual([]);
  });

  it('stands on its base', () => {
    const base = onlyParts(mesh, ['W4 base']);
    expect(faceBetween(base, 0, -50, (x) => [x, 3, 5])).toBeCloseTo(-36.5, 2);
    expect(faceBetween(base, 0, 50, (x) => [x, 3, 5])).toBeCloseTo(35.75, 2);
    expect(faceBetween(base, 0, -50, (y) => [3, y, 5])).toBeCloseTo(-21.5, 2);
    expect(faceBetween(base, 0, 50, (y) => [3, y, 5])).toBeCloseTo(21.8, 2);
    // the round corner of 6.1: 1.79 short of the square one, measured along the diagonal's legs
    expect(isInside(base, [35.75 - 1.95, 21.8 - 1.95, 5])).toBe(true);
    expect(isInside(base, [35.75 - 1.6, 21.8 - 1.6, 5])).toBe(false);
    const top = (x: number, y: number) => faceBetween(base, 5, 9, (z) => [x, y, z]);
    expect(top(0.5, 3)).toBeCloseTo(7.45, 2);
    expect(top(0.5, 21)).toBeCloseTo(5.87, 2);
    // read off the points, half way down the slope
    expect(Math.abs(top(0.5, 17.7) - 6.68)).toBeLessThan(0.1);
    expect(Math.abs(top(32.8, 0.5) - 6.57)).toBeLessThan(0.1);
  });

  it('has a wall on each side of the upper road', () => {
    const walls = onlyParts(mesh, ['W4 walls']);
    for (const side of [1, -1]) {
      const across = (y: number): Point => [10, side * y, 80];
      expect(faceBetween(walls, 10, 5, across)).toBeCloseTo(9.1, 2);
      // out from the scan's 11.12, to hide the drawn road's edge: 11.1 to each side of a line that
      // lies up to 0.15 off the axis here; on its foot, which ends at 11.38
      const outer = faceBetween(walls, 10, 15, across);
      expect(outer).toBeGreaterThanOrEqual(11.1 + 0.15);
      expect(outer).toBeLessThanOrEqual(11.38 - 0.04);
      expect(outer).toBeCloseTo(11.33, 2);
      const top = (x: number) => faceBetween(walls, 80, 90, (z) => [x, side * 10, z]);
      for (const [x, z] of [
        [0.1, 84.96],
        [2.4, 84.96],
        [20, 84.53],
        [23, 84.46],
        [24, 83.55],
        // the ribs
        [5, 85.65],
        [15.5, 85.37]
      ])
        for (const way of [1, -1])
          expect(Math.abs(top(way * x) - z), `X ${way * x}`).toBeLessThan(0.07);
    }
    const points = pointsOf('W4 walls');
    const ends = points.filter(([, , z]) => z > 73).map(([x]) => Math.abs(x));
    expect(Math.max(...ends)).toBeCloseTo(24.3, 2);
    expect(highest(points)).toBeLessThan(85.7);
  });

  it('both roads run through it', () => {
    const upper = roadZ(0);
    expect(crossesBox(mesh, { x: [-40, 40], y: [-9, 9], z: [upper + 0.1, upper + 20] })).toBe(0);
    // from the lower road's top to the upper one's: the body's top lies inside the lower slab
    expect(crossesBox(mesh, { x: [-40, 40], y: [-9, 9], z: [upper - 8.05, upper] })).toBe(0);
    const body = onlyParts(mesh, ['W4 body']);
    const slab = [1.5, 0].map((down) => roadZ(24) - 8.05 - down);
    const floor = faceBetween(body, 60, 90, (z) => [20, 0.5, z]);
    expect(floor).toBeGreaterThan(slab[0]);
    expect(floor).toBeLessThan(slab[1]);
  });
});

/** BB "Cables": each span's parabola, the cable's TOP: a, the vertex's X and height, to X. */
const PARABOLAS: [a: number, at: number, low: number, to: number][] = [
  [6.131e-4, -1454.1, 56.21, -1083.7],
  [5.714e-4, -748.4, 75.92, -379.4],
  [6.122e-4, -35.8, 81.51, 0],
  [6.088e-4, 34.8, 81.51, 379.3],
  [5.729e-4, 748.5, 75.72, 1083.6],
  [6.163e-4, 1452.5, 56.37, Infinity]
];
const cableTop = (x: number): number => {
  const [a, at, low] = PARABOLAS.find(([, , , to]) => x <= to)!;
  return a * (x - at) ** 2 + low;
};

/** BB 7: each span's first node, panel and last k. */
const SPANS: [first: number, panel: number, last: number][] = [
  [-1437.15, 9.2375, 38],
  [-1081.25, 9.2027, 76],
  [-376.97, 9.2372, 38],
  [25.91, 9.2378, 38],
  [381.83, 9.2016, 76],
  [1085.88, 9.2395, 38]
];

const SIDES = [
  { name: 'north-west', side: 1 },
  { name: 'south-east', side: -1 }
] as const;

/** The height of a line at x, straight between its points. */
const lineZ = (line: readonly Point[], x: number): number => {
  const next = line.findIndex(([at]) => at >= x);
  const [a, b] = [line[next - 1], line[next]];
  return a[2] + ((b[2] - a[2]) * (x - a[0])) / (b[0] - a[0]);
};

describe('the cables', () => {
  it('have the parts of the spans', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    expect(kinds).toMatchObject({
      'north-west cable': 'cable',
      'south-east cable': 'cable',
      'north-west ropes': 'rope',
      'south-east ropes': 'rope',
      truss: 'truss'
    });
  });

  it('hang as the scan has them', () => {
    const xs = [-1300, -1200, -900, -748, -500, -200, -36, 35, 200, 500, 748, 900, 1200, 1300];
    for (const x of xs)
      expect(Math.abs(cableCentreZ(x) + 0.365 - cableTop(x)), `x ${x}`).toBeLessThan(0.1);
    for (const { name, side } of SIDES) {
      const cable = onlyParts(mesh, [`${name} cable`]);
      for (const x of xs) {
        const top = faceBetween(cable, cableTop(x) - 0.365, cableTop(x) + 1, (z) => [
          x,
          side * 10.06,
          z
        ]);
        expect(Math.abs(top - cableTop(x)), `${name} x ${x}`).toBeLessThan(0.15);
      }
    }
  });

  it('run from anchorage to anchorage, each on its own side', () => {
    for (const { side } of SIDES) {
      const line = cableLine(side);
      expect(line.every(([, y]) => Math.abs(y - side * 10.06) < 1e-9)).toBe(true);
      expect(line.every(([x], i) => i === 0 || x > line[i - 1][0])).toBe(true);
      // no longer a step than the Golden Gate's, but where the cable is inside W4
      const bay = line.filter(([x]) => x >= -1440.3);
      const long = bay.slice(1).filter(([x], i) => x - bay[i][0] > 15.22);
      expect(long.map(([x]) => x)).toEqual([24.3]);
      // on land it hardly bends: half way along a step it is as near to its curve as those are
      const land = line.filter(([x]) => x <= -1440.3);
      for (let i = 1; i < land.length; i++) {
        const x = (land[i][0] + land[i - 1][0]) / 2;
        expect(Math.abs((land[i][2] + land[i - 1][2]) / 2 - cableCentreZ(x))).toBeLessThan(0.035);
      }
      expect(line[0][0]).toBeLessThan(-1693);
      expect(line.at(-1)![0]).toBeGreaterThan(1444.4);
    }
  });

  it('pass through every tower top and into W4', () => {
    for (const { side } of SIDES) {
      const line = cableLine(side);
      for (const { name, x } of TOWERS) {
        const [near] = [...line].sort((a, b) => Math.abs(a[0] - x) - Math.abs(b[0] - x));
        expect(isInside(onlyParts(mesh, [`${name} top`]), near), `${name} ${side}`).toBe(true);
      }
      const walls = onlyParts(mesh, ['W4 walls']);
      for (const x of [-24, 0, 24])
        expect(isInside(walls, [x, side * 10.06, lineZ(line, x)]), `W4 ${x}`).toBe(true);
    }
  });
});

describe('the ropes', () => {
  const xsOf = (side: number): number[] =>
    ropeLines()
      .filter((r) => r.side === side)
      .map((r) => r.foot[0])
      .sort((a, b) => a - b);

  it('hang at every panel point but the two ends of a span, alike on both sides', () => {
    expect(xsOf(1)).toEqual(xsOf(-1));
    const xs = xsOf(1);
    let used = 0;
    for (const [first, panel, last] of SPANS) {
      const within = xs.filter((x) => x > first + 1 && x < first + panel * last - 1);
      used += within.length;
      expect(within, `span at ${first}`).toHaveLength(last - 1);
      expect(Math.abs(within[0] - (first + panel)), `first of ${first}`).toBeLessThan(0.05);
      // BB: 9.20 m in the two main spans on each side, 9.24 in the others
      const spacing = last === 76 ? 9.2 : 9.24;
      for (let i = 1; i < within.length; i++)
        expect(Math.abs(within[i] - within[i - 1] - spacing), `${within[i]}`).toBeLessThan(0.01);
    }
    expect(used).toBe(xs.length);
  });

  // BB 7 has 11.6 to 11.8; its own table gives 11.52 by W6, whose first node is 2.28 from 1083.6
  it('begin 11.5 to 11.8 m from a tower, so none stands at one', () => {
    for (const { name, x } of TOWERS)
      for (const way of [1, -1]) {
        const nearest = Math.min(
          ...xsOf(1)
            .map((at) => way * (at - x))
            .filter((d) => d > 0)
        );
        expect(nearest, `${name} ${way}`).toBeGreaterThan(11.5);
        expect(nearest, `${name} ${way}`).toBeLessThan(11.8);
      }
  });

  it('each reach from the truss to the cable and are drawn', () => {
    const truss = onlyParts(mesh, ['truss']);
    const loose: string[] = [];
    const ropesAt = ropeLines().map((r) => r.foot[0]);
    const offRope = (x: number): number => Math.min(...ropesAt.map((at) => Math.abs(x - at)));
    for (const { name, side } of SIDES) {
      const drawn = onlyParts(mesh, [`${name} ropes`]);
      const line = cableLine(side);
      for (const { foot, head } of ropeLines().filter((r) => r.side === side)) {
        const [x, y, z] = foot;
        if (!isInside(truss, foot)) loose.push(`${name} ${x} foot`);
        if (!(Math.abs(head[2] - lineZ(line, x)) < 0.05)) loose.push(`${name} ${x} head`);
        if (!(head[2] - z > 0.5)) loose.push(`${name} ${x} short`);
        for (const at of [z + 0.05, (z + head[2]) / 2, head[2] - 0.05])
          if (!isInside(drawn, [x + 0.01, y + 0.01, at])) loose.push(`${name} ${x} bare at ${at}`);
      }
      // as wide as its four ropes of 0.057 m together, so that from afar it is as strong as they are
      const halves = pointsOf(`${name} ropes`).map(([x]) => offRope(x));
      expect(Math.max(...halves), name).toBeCloseTo(0.114, 3);
    }
    expect(loose).toEqual([]);
  });
});

describe('the stiffening truss', () => {
  const truss = () => onlyParts(mesh, ['truss']);
  /** Inside the truss's width. */
  const Y = 10;

  it('follows the road', () => {
    const part = truss();
    const off: string[] = [];
    for (let at = -1400; at <= 1400; at += 50) {
      const span = SPANS.find(([first, panel, last]) => at < first + panel * last);
      if (!span || at < span[0]) continue;
      const [first, panel] = span;
      // the middle of a panel, clear of the posts and diagonals
      const x = first + (Math.floor((at - first) / panel) + 0.5) * panel;
      const middle = roadZ(x) - 9.74;
      for (const y of [Y, -Y]) {
        const faces = [-1, 1].map((way) =>
          faceBetween(part, middle, middle + way * 1.5, (z) => [x, y, z])
        );
        const found = (faces[0] + faces[1]) / 2;
        if (!(Math.abs(found - middle) < 0.1)) off.push(`${x} ${y}: ${found - roadZ(x)}`);
        // 9.28 to 10.2 under the road
        if (!(Math.abs(faces[1] - faces[0] - 0.92) < 0.05)) off.push(`${x} ${y} deep`);
      }
    }
    expect(off).toEqual([]);
  });

  it('has its top chord 0.6 under the road', () => {
    const part = truss();
    for (const x of [-900, -200, 200, 900]) {
      const span = SPANS.find(([first, panel, last]) => x < first + panel * last)!;
      const at = span[0] + (Math.floor((x - span[0]) / span[1]) + 0.5) * span[1];
      const middle = roadZ(at) - 0.6;
      const faces = [-1, 1].map((way) =>
        faceBetween(part, middle, middle + way * 1.5, (z) => [at, Y, z])
      );
      expect(Math.abs((faces[0] + faces[1]) / 2 - middle), `${x}`).toBeLessThan(0.1);
    }
  });

  it('has a post at every panel point', () => {
    const part = truss();
    const bare: number[] = [];
    for (const [first, panel, last] of SPANS)
      for (let k = 1; k < last; k++) {
        const x = first + panel * k;
        if (!isInside(part, [x, Y, roadZ(x) - 5])) bare.push(x);
      }
    expect(bare).toEqual([]);
  });

  it('the diagonals meet low where they were read', () => {
    const part = truss();
    // BB "Stiffening truss", each with the panel of its span, and the next low node
    const read: [x: number, panel: number][] = [
      [-1062.8, 9.203],
      [400.3, 9.201],
      [-1418.8, 9.24],
      [-358.6, 9.24],
      [44.35, 9.24],
      [1104.4, 9.24]
    ];
    for (const [low, panel] of read)
      for (const x of [low, low + 2 * panel]) {
        // BB: they meet 9.6 under the road, the top chord 0.6 under it; 1.1 up from there
        const along = (1.1 * panel) / 9;
        const filled = (at: number) => isInside(part, [at, Y, roadZ(at) - 8.5]);
        for (const way of [1, -1]) {
          expect(filled(x + way * along), `${x} ${way}`).toBe(true);
          // at the high node beside it they are not there
          expect(filled(x + panel + way * along), `${x + panel} ${way}`).toBe(false);
        }
      }
  });

  it('leaves room for the lower road', () => {
    const part = truss();
    for (let x = -1440; x < 1440; x += 20) {
      const [a, b] = [roadZ(x), roadZ(x + 20)];
      const box = {
        x: [x, x + 20] as Pair,
        y: [-9.5, 9.5] as Pair,
        z: [Math.max(a, b) - 9.6, Math.min(a, b) - 6.8] as Pair
      };
      expect(crossesBox(part, box), `${x}`).toBe(0);
    }
  });

  it('stops at each tower and at W4', () => {
    const part = truss();
    const points = pointsOf('truss');
    const all = { y: [-20, 20] as Pair, z: [0, 100] as Pair };
    // BB 7: 2.4 from a tower's centre, at X +-25.9 by W4
    const stops = [...TOWERS.map((t) => [t.name, t.x, 2.4] as const), ['W4', 0, 25.9] as const];
    for (const [name, x, clear] of stops) {
      const within = { x: [x - clear + 0.05, x + clear - 0.05] as Pair, ...all };
      expect(crossesBox(part, within), name).toBe(0);
      for (const way of [1, -1]) {
        const nearest = Math.min(...points.map(([at]) => way * (at - x)).filter((d) => d > 0));
        expect(nearest, `${name} ${way}`).toBeLessThan(clear + 0.2);
      }
    }
    for (const { name, x } of TOWERS) {
      const legs = onlyParts(mesh, [`${name} legs`]);
      const inside = points.filter((p) => Math.abs(p[0] - x) < 8 && isInside(legs, p));
      expect(inside, name).toEqual([]);
    }
  });

  it('runs out to W1 and into the Yerba Buena anchorage', () => {
    const xs = pointsOf('truss').map(([x]) => x);
    expect(Math.abs(Math.min(...xs) - -1437.15)).toBeLessThan(0.05);
    expect(Math.abs(Math.max(...xs) - 1436.98)).toBeLessThan(0.05);
  });
});

/** What is in `found` but more than `limit` from what was read, for a message that names it. */
const apart = (
  rows: readonly (readonly [what: string, found: number, read: number])[],
  limit: number
): string[] =>
  rows
    .filter(([, found, read]) => !(Math.abs(found - read) <= limit))
    .map(([what, found, read]) => `${what}: ${found.toFixed(2)}, not ${read}`);

/** BB 3: the top of the land cable. */
const landTop = (x: number): number =>
  1.01034e-4 * (x + 1570) ** 2 + 0.168885 * (x + 1570) + 32.7425;

describe('the parts of the two ends', () => {
  it('are there, each of its kind', () => {
    const kinds = Object.fromEntries(mesh.parts.map((p) => [p.name, p.kind]));
    expect(kinds).toMatchObject({
      W1: 'solid',
      'land truss': 'truss',
      'steel tower': 'solid',
      'steel tower bracing': 'brace',
      'San Francisco anchorage': 'solid',
      'Yerba Buena anchorage': 'solid'
    });
  });

  it('no foot floats', () => {
    // a place on each foot, and BB's ground there
    const feet: [part: string, x: number, y: number, ground: number][] = [
      ['W1', -1446.9, 14.2, 3.6],
      ['W1', -1434.3, 7.4, 3.6],
      ['W1', -1440.5, 0, 3.6],
      ['steel tower', -1590.3, 13.6, 5.5],
      ['steel tower', -1586.3, 9.6, 5.5],
      ['steel tower', -1561.1, 13.6, 5.5],
      ['steel tower', -1557.1, 9.6, 5.5],
      ['San Francisco anchorage', -1693.3, 13.9, 4],
      ['San Francisco anchorage', -1693.3, 6.3, 4],
      ['San Francisco anchorage', -1700.3, 0, 4],
      ['San Francisco anchorage', -1705.1, 14.8, 4],
      ['San Francisco anchorage', -1747.3, 16.3, 6],
      ['Yerba Buena anchorage', 1431, 10, 24.1],
      ['Yerba Buena anchorage', 1435, 0, 24.1],
      ['Yerba Buena anchorage', 1435, 14.8, 24.1],
      ['Yerba Buena anchorage', 1462, 16.7, 40],
      ['Yerba Buena anchorage', 1476.4, 16.7, 43.8]
    ];
    const floating = feet.flatMap(([name, x, y, ground]) => {
      const part = onlyParts(mesh, [name]);
      return [1, -1]
        .filter((side) => !isInside(part, [x, side * y, ground - 4.95]))
        .map((side) => `${name} ${x} ${side * y}`);
    });
    expect(floating).toEqual([]);
    for (const [name, , , ground] of feet)
      expect(lowest(pointsOf(name)), name).toBeLessThanOrEqual(ground - 5);
  });
});

describe('pier W1', () => {
  const pier = () => onlyParts(mesh, ['W1']);

  it('begins inside the edge of the drawn upper road', () => {
    const inner = (side: number) => faceBetween(pier(), 13, 10.8, (y) => [-1442, side * y, 56.8]);
    // the edge lies at 11.02 from the axis to the north-west and at 11.18 to the south-east; the
    // scan has the face at 11.1 to 11.25
    for (const side of [1, -1]) {
      expect(inner(side)).toBeLessThan(11.02);
      expect(inner(side)).toBeGreaterThan(10.95);
    }
  });

  it('has the sections of the scan', () => {
    const part = pier();
    // BB 2: z, the main block's X and outer |Y|, the wings' X and their |Y|, west and east
    const table = [
      [8.5, -1445.08, -1435.81, 15.65, -1447.0, -1434.16, 14.34, 14.1],
      [12.5, -1444.37, -1436.17, 15.33, -1446.6, -1434.46, 14.03, 13.77],
      [17, -1444.49, -1436.6, 15.1, -1446.42, -1434.7, 13.8, 13.5],
      [25, -1444.32, -1436.7, 15.02, -1446.31, -1434.81, 13.71, 13.41],
      [36, -1444.3, -1436.81, 14.92, -1446.18, -1434.93, 13.57, 13.27],
      [44.2, -1444.28, -1436.51, 14.85],
      [52, -1443.93, -1436.9, 14.5]
    ];
    const rows = table.flatMap(([z, west, east, outer, wingWest, wingEast, yWest, yEast]) =>
      [1, -1].flatMap((side) => {
        // past the wings, where only the main block is
        const beside = (x: number): Point => [x, side * (outer - 0.4), z];
        const wing = (x: number): Point => [x, side * 12, z];
        const across = (x: number) => (y: number) => [x, side * y, z] as Point;
        const main: [string, number, number][] = [
          [`z ${z} west`, faceBetween(part, -1440, -1455, beside), west],
          [`z ${z} east`, faceBetween(part, -1440, -1425, beside), east],
          [`z ${z} outer`, faceBetween(part, 13, 25, across(-1440)), outer]
        ];
        if (wingWest === undefined) return main;
        return [
          ...main,
          [`z ${z} wing west`, faceBetween(part, -1440, -1455, wing), wingWest],
          [`z ${z} wing east`, faceBetween(part, -1440, -1425, wing), wingEast],
          [`z ${z} west wing outer`, faceBetween(part, 10, 25, across(-1445.8)), yWest],
          [`z ${z} east wing outer`, faceBetween(part, 10, 25, across(-1435.3)), yEast]
        ] as [string, number, number][];
      })
    );
    expect(rows).toHaveLength(2 * (5 * 7 + 2 * 3));
    expect(apart(rows, 0.08)).toEqual([]);
  });

  it('steps back where it was read to', () => {
    const part = pier();
    const top = (x: number, y: number, from: number) =>
      faceBetween(part, from, 65, (z) => [x, y, z]);
    const rows = [1, -1].flatMap((side): [string, number, number][] => [
      ['top', top(-1440, side * 13, 50), 57.23],
      ['shaft', top(-1442, side * 8, 45), 46.4],
      ['west wing', top(-1445.5, side * 12, 38), 39.95],
      ['east wing', top(-1435.5, side * 12, 38), 41.35],
      // the way between the shafts
      ['shaft inside', faceBetween(part, 9, 3, (y) => [-1443, side * y, 25]), 7.28]
    ]);
    expect(apart(rows, 0.06)).toEqual([]);
    expect(Math.abs(highest(pointsOf('W1')) - 57.23)).toBeLessThan(0.05);
    // what stands round it 6.15 high is a fence: the ground lies open inside it
    for (const y of [16.5, -17]) expect(isInside(part, [-1440, y, 3.7])).toBe(false);
  });

  it('has the wall, the beam and the cable bent of the drawing', () => {
    const part = pier();
    const at = (y: number, z: number) => (x: number) => [x, y, z] as Point;
    const rows: [string, number, number][] = [
      ['wall', faceBetween(part, -1440.5, -1430, at(0, 25)), -1439.89],
      ['wall, low', faceBetween(part, -1440.5, -1430, at(0, 8)), -1438.67],
      ['beam', faceBetween(part, -1440.5, -1430, at(0, 43)), -1438.67],
      ['beam, foot', faceBetween(part, 43, 38, (z) => [-1439, 0, z]), 41.5],
      ['strut, top', faceBetween(part, 51.5, 53, (z) => [-1440.3, 0, z]), 52.1],
      ['strut, foot', faceBetween(part, 51.5, 49, (z) => [-1440.3, 0, z]), 50.87],
      ['post', faceBetween(part, -1440.3, -1437, at(10.06, 48)), -1439.53],
      ['post, inside', faceBetween(part, 10.06, 8, (y) => [-1440.3, y, 48]), 9.29]
    ];
    expect(apart(rows, 0.02)).toEqual([]);
    // the beam holds the lower road and ends inside its slab
    const beam = faceBetween(part, 43, 48, (z) => [-1440.5, 0, z]);
    expect(beam).toBeGreaterThan(roadZ(-1440.5) - 9.5);
    expect(beam).toBeLessThan(roadZ(-1440.5) - 8.1);
  });

  it('carries each cable on a saddle', () => {
    const part = pier();
    const read = [
      [-1443, 56.08],
      [-1441.5, 56.28],
      [-1440.4, 56.4],
      [-1438.6, 56.19]
    ];
    const rows = [1, -1].flatMap((side) => [
      ...read.map(([x, z]): [string, number, number] => [
        `X ${x}`,
        faceBetween(part, 54.5, 60, (at) => [x, side * 10.06, at]),
        z
      ]),
      ...[
        [9.8, 9, 9.55],
        [10.4, 10.9, 10.6]
      ].map(([from, to, y]): [string, number, number] => [
        `|Y| ${y}`,
        faceBetween(part, from, to, (at) => [-1441.5, side * at, 55.6]),
        y
      ])
    ]);
    expect(apart(rows, 0.03)).toEqual([]);
  });

  it('leaves room for both roads', () => {
    const part = pier();
    const [upper, lower] = [roadZ(-1440), roadZ(-1440) - 8.05];
    const x: Pair = [-1455, -1425];
    expect(crossesBox(part, { x, y: [-9.2, 9.2], z: [upper + 0.05, 70] })).toBe(0);
    expect(crossesBox(part, { x, y: [-7.25, 7.25], z: [lower + 0.05, 50.8] })).toBe(0);
  });
});

describe('the ends of the cables', () => {
  it('every cable ends inside an anchorage', () => {
    const [west, east] = ['San Francisco', 'Yerba Buena'].map((end) =>
      onlyParts(mesh, [`${end} anchorage`])
    );
    for (const { name, side } of SIDES) {
      const line = cableLine(side);
      const [first, last] = [line[0], line.at(-1)!];
      expect(isInside(west, first), name).toBe(true);
      expect(Math.abs(first[0] - -1693)).toBeLessThan(4);
      expect(Math.abs(first[2] - 13.2)).toBeLessThan(1);
      // in the hood over the walk, which ends at X 1450
      expect(isInside(east, last), name).toBe(true);
      expect(last[0]).toBeGreaterThan(1444.4);
      expect(last[0]).toBeLessThan(1450);
      expect(last[2]).toBeGreaterThan(54.25);
      // all of a cable's flat end is in there
      const ends = pointsOf(`${name} cable`).filter(
        ([x]) => x < first[0] + 0.2 || x > last[0] - 0.05
      );
      expect(ends.length).toBeGreaterThanOrEqual(12);
      expect(ends.filter((p) => !isInside(west, p) && !isInside(east, p))).toEqual([]);
    }
  });

  it('go down from W1 as the scan has them', () => {
    // BB 3
    const read = [
      [-1693, 13.5],
      [-1660, 18.36],
      [-1620, 24.55],
      [-1580, 31.06],
      [-1540, 37.9],
      [-1500, 45.06],
      [-1460, 52.54],
      [-1443, 55.82]
    ];
    const line = cableLine(1);
    const rows = read.flatMap(([x, z]): [string, number, number][] => [
      [`curve ${x}`, cableCentreZ(x) + 0.365, z],
      [`line ${x}`, lineZ(line, x) + 0.365, z]
    ]);
    expect(apart(rows, 0.03)).toEqual([]);
  });

  it('come down to the hoods as the scan has them', () => {
    // the first two are BB 1's; the others read for the model off the same points
    const read = [
      [1438, 56.2],
      [1443.5, 56.1],
      [1406, 57.58],
      [1415, 57.08],
      [1424, 56.64],
      [1433, 56.34]
    ];
    const line = cableLine(-1);
    const rows = read.map(([x, z]): [string, number, number] => [
      `${x}`,
      lineZ(line, x) + 0.365,
      z
    ]);
    expect(apart(rows, 0.1)).toEqual([]);
  });

  it('the cable bends over W1 and nowhere else on land', () => {
    const pier = onlyParts(mesh, ['W1']);
    for (const { side } of SIDES) {
      const line = cableLine(side);
      const slopes = line
        .slice(1)
        .map(([x, , z], i) => ({ x: line[i][0], slope: (z - line[i][2]) / (x - line[i][0]) }));
      const bends = slopes.slice(1).map(({ x, slope }, i) => [x, slope - slopes[i].slope]);
      const towers = [...TOWERS.map((t) => t.x), -24.3, 24.3];
      const kinks = bends
        .filter(([x, by]) => Math.abs(by) > 0.03 && !towers.some((t) => Math.abs(x - t) < 0.1))
        .map(([x]) => x);
      expect(kinks).toEqual([-1440.3]);
      const over = line.find(([x]) => x === -1440.3)!;
      expect(isInside(pier, over)).toBe(true);
      const land = slopes.filter(({ x }) => x < -1440.4);
      expect(land.length).toBeGreaterThan(6);
      // 0.154, 0.02 to each side, but by W1, where BB 3's curve is at 0.195
      expect(Math.min(...land.map((s) => s.slope))).toBeGreaterThan(0.143);
      expect(Math.max(...land.map((s) => s.slope))).toBeLessThan(0.196);
      // it sags: ever steeper on the way up, and under a straight line from end to end
      expect(land.every(({ slope }, i) => i === 0 || slope > land[i - 1].slope)).toBe(true);
      const straight = (line[0][2] + over[2]) / 2;
      const under = straight - lineZ(line, (line[0][0] + over[0]) / 2);
      expect(Math.abs(under - 1.65)).toBeLessThan(0.1);
      expect(Math.abs(landTop(-1443) - 55.82)).toBeLessThan(0.01);
    }
  });
});

/** BB 4: the land truss's nodes, on both sides of the panel over the steel tower. */
const LAND_NODES: readonly [first: number, panel: number][] = [
  [-1703.66, 9.605],
  [-1559.31, 9.604]
];

describe('the land truss', () => {
  const truss = () => onlyParts(mesh, ['land truss']);

  it('is deeper and wider than the main one', () => {
    const part = truss();
    const rows: [string, number, number][] = [];
    for (const [first, panel] of LAND_NODES)
      for (const k of [2, 5, 9]) {
        // the middle of a panel, clear of the posts and diagonals
        const x = first + (k + 0.5) * panel;
        for (const side of [1, -1]) {
          const up = (v: number): Point => [x, side * 11.45, roadZ(x) + v];
          const across = (v: number) => (y: number) => [x, side * y, roadZ(x) + v] as Point;
          rows.push(
            [`${x} top`, faceBetween(part, 0.7, 3, up), 1.25],
            [`${x} top's foot`, faceBetween(part, 0.7, -1, up), 0.1],
            [`${x} bottom's head`, faceBetween(part, -11, -9, up), -10.38],
            [`${x} bottom`, faceBetween(part, -11, -13, up), -11.5],
            [`${x} inside`, faceBetween(part, 11.45, 9, across(-11)), 10.8],
            [`${x} outside`, faceBetween(part, 11.45, 14, across(-11)), 12.1],
            [`${x} inside, top`, faceBetween(part, 11.45, 9, across(0.7)), 10.8],
            [`${x} outside, top`, faceBetween(part, 11.45, 14, across(0.7)), 12.1]
          );
        }
      }
    expect(apart(rows, 0.05)).toEqual([]);
    // the main one's: |Y| to 10.47, its bottom 10.2 under the road
    const main = pointsOf('truss');
    expect(Math.max(...main.map(([, y]) => Math.abs(y)))).toBeLessThan(10.8);
  });

  it('has a post every 9.6 m, 0.4 wide', () => {
    const part = truss();
    const posts = [
      ...Array.from({ length: 11 }, (_, i) => -1703.66 + 9.605 * (i + 1)),
      -1588.41,
      -1578.8,
      -1569,
      ...Array.from({ length: 12 }, (_, i) => -1559.31 + 9.604 * i)
    ];
    const rows = posts.flatMap((x): [string, number, number][] => {
      const at = (to: number): Point => [to, 11.45, roadZ(x) - 5];
      const [west, east] = [-1.5, 1.5].map((way) => faceBetween(part, x, x + way, at));
      return [
        [`post ${x}`, (west + east) / 2, x],
        [`wide ${x}`, east - west, 0.4]
      ];
    });
    expect(rows).toHaveLength(2 * 26);
    expect(apart(rows, 0.05)).toEqual([]);
  });

  it('its diagonals meet low at every other node, and cross over the steel tower', () => {
    const part = truss();
    const wrong: string[] = [];
    // 1.6 over the bottom chord's middle a diagonal is this far from its low node
    const along = (1.6 * 9.6) / 11.6;
    const filled = (x: number) => isInside(part, [x, 11.45, roadZ(x) - 9.34]);
    for (const [first, panel] of LAND_NODES)
      for (let k = 0; k <= 12; k++)
        for (const way of [1, -1]) {
          const out = way * along;
          // the first and the last node have a panel on one side only
          if ((k === 0 && first < -1700 && way < 0) || (k === 12 && first > -1600 && way > 0))
            continue;
          const x = first + k * panel;
          if (filled(x + out) !== (k % 2 === 0)) wrong.push(`${x} ${way}`);
        }
    expect(wrong).toEqual([]);
    // BB 4: the X between the two high nodes
    expect(isInside(part, [-1573.9, 11.45, roadZ(-1573.9) - 5.1])).toBe(true);
    for (const x of [-1578.8 + along, -1569 - along]) expect(filled(x), `${x}`).toBe(true);
    // 0.96 wide, square to the diagonal
    const [x, slope] = [-1703.66 + 4.5 * 9.605, 11.615 / 9.605];
    const at = (up: number): Point => [x, 11.45, roadZ(x) - 5.13 + up];
    const [low, high] = [-2, 2].map((to) => faceBetween(part, 0, to, at));
    expect(Math.abs((high - low) / Math.hypot(1, slope) - 0.96)).toBeLessThan(0.05);
  });

  it('runs from the seat of the anchorage to W1', () => {
    const xs = pointsOf('land truss').map(([x]) => x);
    expect(Math.abs(Math.min(...xs) - -1705)).toBeLessThan(0.15);
    expect(Math.abs(Math.max(...xs) - -1443)).toBeLessThan(0.05);
    // its ends are inside what it stands on
    const ends = onlyParts(mesh, ['W1', 'San Francisco anchorage']);
    const last = pointsOf('land truss').filter(([x]) => x < -1705 || x > -1443.05);
    expect(last.length).toBeGreaterThan(0);
    const low = last.filter(([x, , z]) => z < roadZ(x) - 9 && !isInside(ends, [x, 11.45, z]));
    expect(low).toEqual([]);
  });

  it('leaves room for the lower road and the cables', () => {
    const points = pointsOf('land truss');
    expect(Math.min(...points.map(([, y]) => Math.abs(y)))).toBeGreaterThan(10.06 + 0.37);
  });
});

describe('the steel tower', () => {
  const LEGS = [
    { name: 'A', x: [-1589.13, -1587.45], top: 38, shoe: 9.95, footing: 7.55, strut: 9.85 },
    { name: 'B', x: [-1559.93, -1558.25], top: 38.8, shoe: 10.85, footing: 8.35, strut: 10.65 }
  ];

  it('stands on two legs a side, up to the truss', () => {
    const part = onlyParts(mesh, ['steel tower']);
    const truss = onlyParts(mesh, ['land truss']);
    const rows: [string, number, number][] = [];
    for (const { name, x, shoe, footing, top } of LEGS)
      for (const side of [1, -1]) {
        const middle = (x[0] + x[1]) / 2;
        const along = (z: number, y: number) => (at: number) => [at, side * y, z] as Point;
        const across = (z: number) => (at: number) => [middle, side * at, z] as Point;
        const up = (dx: number, y: number) => (at: number) => [middle + dx, side * y, at] as Point;
        rows.push(
          [`${name} west`, faceBetween(part, middle, middle - 5, along(20, 11.4)), x[0]],
          [`${name} east`, faceBetween(part, middle, middle + 5, along(20, 11.4)), x[1]],
          [`${name} inside`, faceBetween(part, 11.4, 9, across(20)), 10.8],
          [`${name} outside`, faceBetween(part, 11.4, 15, across(20)), 11.95],
          [`${name} shoe top`, faceBetween(part, footing + 0.5, 20, up(1.4, 11.4)), shoe],
          [
            `${name} shoe`,
            faceBetween(part, middle, middle + 5, along(shoe - 0.5, 12.2)) - middle,
            1.7
          ],
          [`${name} shoe outside`, faceBetween(part, 11.4, 15, across(shoe - 0.5)), 12.45],
          [`${name} footing top`, faceBetween(part, footing - 1, 20, up(1.9, 13.5)), footing],
          [`${name} footing`, faceBetween(part, middle, middle + 5, along(4, 13)) - middle, 2.1],
          [`${name} footing in`, faceBetween(part, 11.4, 5, across(footing - 0.3)), 9.5],
          [`${name} footing out`, faceBetween(part, 11.4, 20, across(footing - 0.3)), 13.7]
        );
        const head = faceBetween(part, 30, 45, (z) => [middle, side * 11.4, z]);
        expect(head, name).toBeGreaterThan(top);
        expect(isInside(truss, [middle, side * 11.4, head]), name).toBe(true);
      }
    expect(apart(rows, 0.03)).toEqual([]);
  });

  it('is braced across', () => {
    const part = onlyParts(mesh, ['steel tower', 'steel tower bracing']);
    const rows: [string, number, number][] = [];
    for (const { name, x, strut, top } of LEGS) {
      const middle = (x[0] + x[1]) / 2;
      // BB 4: the top of the bars from the feet up; from the middle up they are a guess
      const [axis, slope] = name === 'A' ? [24.04, 1.27] : [24.8, 1.25];
      for (const side of [1, -1]) {
        for (const y of [3, 5, 8]) {
          const line = axis - slope * y;
          const at = (z: number): Point => [middle, side * y, z];
          rows.push([`${name} ${y}`, faceBetween(part, line - 0.4, line + 2, at), line]);
          rows.push([
            `${name} ${y} deep`,
            line - faceBetween(part, line - 0.4, line - 3, at),
            0.7 * Math.hypot(1, slope)
          ]);
        }
        const strutTop = (z: number): Point => [middle, side * 2, z];
        rows.push([`${name} strut`, faceBetween(part, strut - 0.2, strut + 2, strutTop), strut]);
        const head = name === 'A' ? 38 : 38.85;
        rows.push([`${name} head`, faceBetween(part, head - 0.2, head + 2, strutTop), head]);
        // the guess: up to the legs' tops
        const high = axis + ((top - axis) * 6) / 11;
        expect(isInside(part, [middle, side * 6, high - 0.5]), name).toBe(true);
      }
      const at = (dx: number): Point => [middle + dx, 5, axis - slope * 5 - 0.5];
      rows.push([`${name} along`, faceBetween(part, 0, 3, at), 0.425]);
    }
    expect(apart(rows, 0.06)).toEqual([]);
  });

  it('is braced along each side with one X', () => {
    const part = onlyParts(mesh, ['steel tower bracing']);
    const open: string[] = [];
    // BB 4: from A at 22.7 to B at 38.05, and from A at 37.2 to B at 23.7
    for (const [a, b] of [
      [22.7, 38.05],
      [37.2, 23.7]
    ])
      for (const share of [0.1, 0.3, 0.7, 0.9])
        for (const side of [1, -1]) {
          const x = -1588.3 + 29.2 * share;
          const z = a + (b - a) * share;
          for (const [up, y, within] of [
            [0, 11.4, true],
            [0.45, 11.4, true],
            [-0.45, 11.4, true],
            [0.7, 11.4, false],
            [-0.7, 11.4, false],
            [0, 11.05, true],
            [0, 11.75, true],
            [0, 10.9, false],
            [0, 11.9, false]
          ] as const)
            if (isInside(part, [x, side * y, z + up]) !== within) open.push(`${x} ${z + up} ${y}`);
        }
    expect(open).toEqual([]);
    expect(isInside(part, [-1573.9, 11.4, 30.4])).toBe(true);
    // the plate on the crossing, read for the model, clear of the bars
    for (const y of [11.4, -11.4]) expect(isInside(part, [-1573.9, y, 29.1])).toBe(true);
  });
});

describe('the San Francisco anchorage', () => {
  const anchorage = () => onlyParts(mesh, ['San Francisco anchorage']);

  it('leans and steps in as the scan has it', () => {
    const part = anchorage();
    // BB 5: z, the outer |Y| of the main part, of the rear block and of a buttress, whose inner
    // |Y| is next; last an X between the buttress's front and the main part's
    const table = [
      [8, 14.88, 16.37, 13.97, 6.2, -1697],
      [13, 14.54, 16.0, 13.6, 6.8, -1698],
      [18, 14.0, 15.55, 13.09, 7.3, -1699.5],
      [22.5, 13.88, 15.5, 12.97, 7.3, -1700.5],
      [27.5, 13.74, 15.46, 12.83, 7.7, -1701.5],
      [32.3, 13.62, 15.4, 12.5, 7.7, -1702.8],
      [36, 13.42, 15.3],
      [42, 13.0, 14.93]
    ];
    const rows: [string, number, number][] = [];
    const loose: [string, number, number][] = [];
    for (const [z, main, rear, outer, inner, before] of table)
      for (const side of [1, -1]) {
        const at = (x: number) => (y: number) => [x, side * y, z] as Point;
        // by the front, between the openings and the buttresses
        rows.push([`z ${z} main`, faceBetween(part, 11.5, 25, at(-1707)), main]);
        rows.push([`z ${z} rear`, faceBetween(part, 11.5, 25, at(-1740)), rear]);
        if (outer === undefined) continue;
        loose.push([`z ${z} buttress`, faceBetween(part, 10, 25, at(before)), outer]);
        loose.push([`z ${z} buttress inside`, faceBetween(part, 10, 3, at(before)), inner]);
      }
    expect(apart(rows, 0.06)).toEqual([]);
    // the buttresses' sides lean in one line, where BB has a step or two
    expect(apart(loose, 0.2)).toEqual([]);
  });

  it('its rear block stands back at both ends', () => {
    const part = anchorage();
    // read for the model: z, |Y| at the ends
    const table = [
      [13, 15.4],
      [18, 14.97],
      [24, 14.9],
      [31, 14.82],
      [36, 14.69],
      [41, 14.35],
      [47, 14.1]
    ];
    const rows = table.flatMap(([z, end]) =>
      [1, -1].flatMap((side) =>
        [-1746.8, -1730.7].map((x): [string, number, number] => [
          `z ${z} X ${x}`,
          faceBetween(part, 11.5, 25, (y) => [x, side * y, z]),
          end
        ])
      )
    );
    expect(apart(rows, 0.1)).toEqual([]);
    for (const [from, to] of [
      [-1746.4, -1746],
      [-1731.6, -1731.2]
    ]) {
      expect(isInside(part, [from, 15.2, 30])).not.toBe(isInside(part, [to, 15.2, 30]));
    }
  });

  it('its front leans back to the seat of the truss', () => {
    const part = anchorage();
    const front = (z: number) => faceBetween(part, -1704, -1680, (x) => [x, 10.5, z]);
    const rows: [string, number, number][] = [
      ['foot', front(8), -1693.22],
      ['over the first ledge', front(11.6), -1694.1],
      ['under the last one', front(15.8), -1695.6],
      // x = -0.334 z - 1690.77
      ['z 17', front(17), -1696.45],
      ['z 25', front(25), -1699.12],
      ['z 33', front(33), -1701.79],
      ['seat', faceBetween(part, 33, 40, (z) => [-1703.5, 10.5, z]), 34.58],
      ['rear', faceBetween(part, -1740, -1760, (x) => [x, 5, 30]), -1747.4],
      ['main, over the seat', faceBetween(part, -1706, -1680, (x) => [x, 12.8, 36]), -1704.6]
    ];
    expect(apart(rows, 0.12)).toEqual([]);
  });

  it('runs on past the buttresses, stepping in 0.9 m at the wall between them', () => {
    const part = anchorage();
    // read for the model: z, the X of the step, 0.35 in from the main part's side
    const table = [
      [8, 14.5, -1700.2],
      [12, 14.2, -1700.97],
      [14, 14.2, -1701.2],
      [15.2, 14, -1701.45],
      [17, 13.7, -1702.15],
      [20, 13.6, -1702.5],
      [24, 13.5, -1703.0],
      [28, 13.4, -1703.55],
      [32, 13.3, -1704.05],
      [34, 13.2, -1704.35]
    ];
    const rows = table.flatMap(([z, out, x]) =>
      [out, 0, -out].map((y): [string, number, number] => [
        `z ${z}, Y ${y}`,
        faceBetween(part, -1706, -1690, (along) => [along, y, z]),
        x
      ])
    );
    expect(apart(rows, 0.08)).toEqual([]);
  });

  it('has an upright head at the outside of each buttress', () => {
    const part = anchorage();
    // read for the model
    const rows = [1, -1].flatMap((side): [string, number, number][] => [
      ...[30.5, 32, 33.5].map((z): [string, number, number] => [
        `front, z ${z}`,
        faceBetween(part, -1703, -1690, (x) => [x, side * 12, z]),
        -1700.6
      ]),
      ['top', faceBetween(part, 32, 40, (z) => [-1701, side * 12, z]), 33.85],
      ['outside', faceBetween(part, 12, 14, (y) => [-1700.8, side * y, 33]), 12.5],
      ['inside', faceBetween(part, 12, 9, (y) => [-1700.8, side * y, 33]), 11.6]
    ]);
    expect(apart(rows, 0.05)).toEqual([]);
  });

  it('stands up beside the upper road', () => {
    const part = anchorage();
    const top = (x: number, y: number) => faceBetween(part, 45.7, 60, (z) => [x, y, z]);
    const rows = [1, -1].flatMap((side): [string, number, number][] => [
      ['rear, west', top(-1746, side * 12), 48.15],
      ['rear, east', top(-1731, side * 12), 48.6],
      ['rear inside', faceBetween(part, 12, 8, (y) => [-1740, side * y, 47]), 10.26],
      ['rear outside', faceBetween(part, 12, 18, (y) => [-1740, side * y, 47.5]), 14.65],
      // 45.75 to 45.95 in BB; half way along it is that
      ['wall', top(-1717, side * 11.8), 45.95],
      // read for the model: a parapet 1.12 over the road
      ['parapet', top(-1720, side * 12.8), 46.88],
      ['parapet, front', top(-1708, side * 12.8), 47.24],
      ['front block', top(-1705.3, side * 12.8), 47.45],
      ['front block inside', faceBetween(part, 12, 8, (y) => [-1705, side * y, 47]), 10]
    ]);
    expect(apart(rows, 0.11)).toEqual([]);
  });

  it('takes the lower road in through its mouth, with three openings a side', () => {
    const part = anchorage();
    const mouth = (y: number): Point => [-1712, y, 41];
    const rows: [string, number, number][] = [];
    // BB 5
    for (const [west, east] of [
      [-1727.8, -1722.6],
      [-1721, -1716.4],
      [-1714.6, -1710.1]
    ])
      for (const side of [1, -1]) {
        const x = (west + east) / 2;
        // open from the hall to the outside
        const way = { x: [west + 0.05, east - 0.05] as Pair, z: [39, 43.85] as Pair };
        const y: Pair = side > 0 ? [5, 20] : [-20, -5];
        expect(crossesBox(part, { ...way, y }), `${x} ${side}`).toBe(0);
        rows.push(
          // level, then down to the outside
          [`${x} sill`, faceBetween(part, 38.5, 41, (z) => [x, side * 12, z]), 38.77],
          [`${x} sill, outside`, faceBetween(part, 37.5, 41, (z) => [x, side * 12.9, z]), 37.93],
          [`${x} head`, faceBetween(part, 44.2, 41, (z) => [x, side * 12, z]), 43.9],
          [`${x} west`, faceBetween(part, west - 0.3, x, (at) => [at, side * 12, 41]), west],
          [`${x} east`, faceBetween(part, east + 0.3, x, (at) => [at, side * 12, 41]), east]
        );
      }
    rows.push(['mouth', faceBetween(part, 11.8, 5, (y) => [-1706, y, 41]), 10.36]);
    expect(apart(rows, 0.03)).toEqual([]);
    expect(isInside(part, mouth(0))).toBe(false);
    // clear over the drawn slab, from the mouth to where it ends
    for (let x = -1719; x < -1700; x += 3)
      expect(
        crossesBox(part, {
          x: [x, x + 3],
          y: [-9.3, 9.3],
          z: [roadZ(x + 3) - 8.0, roadZ(x) - 1.5]
        }),
        `${x}`
      ).toBe(0);
  });
});

describe('the Yerba Buena anchorage', () => {
  const anchorage = () => onlyParts(mesh, ['Yerba Buena anchorage']);

  it('has the front of the scan and the drawing', () => {
    const part = anchorage();
    const front = (y: number, z: number, from = 1445) =>
      faceBetween(part, from, 1420, (x) => [x, y, z]);
    const rows = [1, -1].flatMap((side): [string, number, number][] => [
      // x = 0.2496 z + 1424.84
      ['pylon, z 25', front(side * 10, 25), 1431.08],
      ['pylon, z 40', front(side * 10, 40), 1434.82],
      ['pylon, top', faceBetween(part, 40, 50, (z) => [1436, side * 10, z]), 41.85],
      ['pylon, inside', faceBetween(part, 10, 3, (y) => [1433, side * y, 28]), 6.71],
      ['pylon, outside', faceBetween(part, 10, 13.9, (y) => [1433, side * y, 28]), 13.41],
      // from here on read for the model
      ...[14.5, 13.7].flatMap((y): [string, number, number][] => [
        [`second front, z 30, ${y}`, front(side * y, 30), 1435.08],
        [`second front, z 36, ${y}`, front(side * y, 36), 1435.88],
        [`second front, z 42, ${y}`, front(side * y, 42), 1436.65]
      ]),
      ['over it, z 43', front(side * 13, 43), 1437.1],
      ['over it, z 46', front(side * 13, 46), 1437.34],
      ['over it, z 50', front(side * 13, 50), 1437.6]
    ]);
    rows.push(
      ['wall, z 21', front(0, 21), 1434.4],
      ['wall, z 41.9', front(0, 41.9), 1436.7],
      ['wall, z 30', front(0, 30), 1435.39]
    );
    expect(apart(rows, 0.05)).toEqual([]);
  });

  it('steps in at the sides and is wider at the rear', () => {
    const part = anchorage();
    const rows = [1, -1].flatMap((side): [string, number, number][] => {
      const outer = (x: number, z: number) => faceBetween(part, 13, 25, (y) => [x, side * y, z]);
      const top = (x: number, y: number) => faceBetween(part, 50, 60, (z) => [x, side * y, z]);
      return [
        ['z 35', outer(1450, 35), 14.85],
        ['z 44', outer(1450, 44), 14.5],
        ['z 50', outer(1450, 50), 14.2],
        ['step', faceBetween(part, 42, 50, (z) => [1450, side * 14.7, z]), 42.55],
        ['top, front', top(1439, 13), 55.42],
        ['wide, low', outer(1470, 40), 16.75],
        ['wide, high', outer(1470, 50), 16.35],
        ['wide, from', faceBetween(part, 1470, 1450, (x) => [x, side * 15.5, 50]), 1461.7],
        ['wide, to', faceBetween(part, 1470, 1490, (x) => [x, side * 15.5, 50]), 1476.5],
        ['walls inside', faceBetween(part, 13, 9, (y) => [1445, side * y, 54.8]), 11.5]
      ];
    });
    expect(apart(rows, 0.05)).toEqual([]);
  });

  it('stands high to the south-east, and has a walk behind a parapet to the north-west', () => {
    // all read for the model
    const part = anchorage();
    const top = (x: number, y: number) => faceBetween(part, 53, 60, (z) => [x, y, z]);
    const rows: [string, number, number][] = [
      ['south-east, rear', top(1460, -13), 54.93],
      ['south-east, wide', top(1470, -14), 54.75],
      ['south-east, inside', faceBetween(part, -13, -9, (y) => [1455, y, 54.6]), -12.35],
      ['south-east, from', faceBetween(part, 1447, 1453, (x) => [x, -12, 54.8]), 1449.6],
      ['north-west, to', faceBetween(part, 1447, 1456, (x) => [x, 13, 54.7]), 1451.3],
      ['parapet', top(1456, 14), 54.5],
      ['parapet, wide', top(1468, 16.1), 54.3],
      ['parapet, inside', faceBetween(part, 14, 12, (y) => [1456, y, 54.3]), 13.75],
      ['parapet, wide, inside', faceBetween(part, 16.1, 12, (y) => [1468, y, 54]), 15.85]
    ];
    for (const [x, y, z] of [
      [1455, 12.5, 53.85],
      [1455, -12, 53.93],
      [1470, 14, 53.55],
      [1470, -12, 53.64]
    ])
      rows.push([`walk ${x} ${y}`, top(x, y), z]);
    expect(apart(rows, 0.11)).toEqual([]);
  });

  it('closes each cable with a hood on the walk', () => {
    const part = anchorage();
    // BB 1
    const profile = [
      [1444.5, 56.31],
      [1446, 56.16],
      [1447, 55.85],
      [1448, 55.28],
      [1449, 54.51],
      [1449.9, 54.14]
    ];
    const rows = [1, -1].flatMap((side): [string, number, number][] => [
      ...profile.map(([x, z]): [string, number, number] => [
        `hood ${x}`,
        faceBetween(part, 53.9, 60, (at) => [x, side * 10.06, at]),
        z
      ]),
      ['from', faceBetween(part, 1445, 1440, (x) => [x, side * 10.06, 55]), 1444.4],
      ['inside', faceBetween(part, 10, 8, (y) => [1445.5, side * y, 55.5]), 9.35],
      ['outside', faceBetween(part, 10, 11.4, (y) => [1445.5, side * y, 55.5]), 10.65],
      ['walk', faceBetween(part, 53.9, 60, (z) => [1444, side * 11, z]), 54.25]
    ]);
    expect(apart(rows, 0.05)).toEqual([]);
  });
});

describe('the roads at the two ends', () => {
  const anchorages = () => onlyParts(mesh, ['San Francisco anchorage', 'Yerba Buena anchorage']);

  it('the lower road ends out of sight at both ends', () => {
    const part = anchorages();
    for (const x of [-1720, 1438]) {
      const top = roadZ(x) - 8.05;
      for (const y of [0, 9.3, -9.3])
        expect(isInside(part, [x, y, top - 0.75]), `${x} ${y}`).toBe(true);
      // the end's upper edge too, a little inside it
      for (const y of [0, 9.25, -9.25])
        expect(isInside(part, [x, y, top + 0.05]), `${x} ${y}`).toBe(true);
    }
  });

  it('the upper road stays in sight over both ends', () => {
    const over: number[] = [];
    const reach = (from: number, to: number) => {
      for (let x = from; x < to; x += 5) {
        const z: Pair = [Math.max(roadZ(x), roadZ(x + 5)) + 0.05, 200];
        if (crossesBox(mesh, { x: [x, x + 5], y: [-9, 9], z })) over.push(x);
      }
    };
    reach(-1760, -1430);
    reach(1430, 1470);
    expect(over).toEqual([]);
  });
});
