import { describe, expect, it } from 'vitest';
import { bayBridgeWest } from './bay-bridge-west';
import { roadZ, type TowerName } from './bay-bridge-west-sizes';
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
    expect(mesh.indices.length / 3).toBeLessThan(40_000);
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
          [0.5, 6, 2.1],
          [0.5, 6, 5], // the high girder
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
      expect(faceBetween(pier, 0, 12, (dx) => [x + dx, 5, z])).toBeCloseTo(halfX, 1);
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
      expect(faceBetween(walls, 10, 15, across)).toBeCloseTo(11.12, 2);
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
