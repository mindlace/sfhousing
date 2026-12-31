// What of the Golden Gate's model is held to the scan, where, and what is left out. Every number is
// typed from GG (docs/superpowers/design/2026-12-29-bridge-models/golden-gate.md), never read from
// the model or its table: a wrong size there must not move the place it is looked for.
import { goldenGate } from '../../src/lib/map/bridges/golden-gate';
import { guesses, roadZ } from '../../src/lib/map/bridges/golden-gate-sizes';
import type { Pair } from '../../src/lib/map/bridges/parts';
import { heightOn } from '../../src/lib/map/bridges/sized';
import { both, checksOf, SOLID_M, STEELWORK_M, steps, type Look } from './boxes';
import type { FittedBridge } from './bridge';
import type { Box, Mask, Unlooked } from './fit';

const TOWER_U = 640.21;
const ENDS = [
  { name: 'south', side: -1 },
  { name: 'north', side: 1 }
] as const;
/**
 * The points on open steelwork scatter by 0.1 to 0.2 (GG "Frame"). On members under a metre wide
 * the hidden inner side is told by a point on the outer one, so a point must count as on it.
 */
const SCATTER_M = 0.2;

/** The road, GG "Frame" and 5c. */
const ROAD: readonly Pair[] = [
  [-1300, 56.93],
  [-1240, 58.93],
  [-1180, 60.83],
  [-1140, 62.06],
  [-1090, 63.2],
  [-985, 66.3],
  [-640, 74.9],
  [-320, 79.8],
  [0, 81.64],
  [320, 80.1],
  [640, 74.95],
  [985, 66.4],
  [1090, 66.9],
  [1140, 67.94],
  [1200, 69.2],
  [1260, 70.48],
  [1300, 71.32]
];

/** Boxes under the road, `below` from the higher to the lower; both sides of the axis. */
const underRoad = (u: Pair, v: Pair, [high, low]: Pair): Box[] =>
  steps(u, 20).map(([from, to]) => {
    const roads = [heightOn(ROAD, from), heightOn(ROAD, to)];
    return {
      u: [from, to],
      v,
      z: [Math.min(...roads) - low, Math.max(...roads) - high],
      eachSide: true
    };
  });

/** GG 2: the fits of the cable's top; its centre is about 0.5 lower. */
function cableCentre(u: number): number {
  const t = u / TOWER_U;
  const top =
    u < -TOWER_U
      ? 746.95 + 1.0363 * u + 3.52e-4 * u ** 2
      : u > TOWER_U
        ? 744.9 - 1.031 * u + 3.488e-4 * u ** 2
        : 84.97 + 0.37 * t + 139.91 * t ** 2 - 0.29 * t ** 3 + 2.91 * t ** 4;
  return top - 0.5;
}

const alongCable = (u: Pair, step: number, [low, high]: Pair) =>
  steps(u, step).map(([from, to]) => {
    const heights = [cableCentre(from), cableCentre(to)];
    return {
      u: [from, to] as Pair,
      z: [Math.min(...heights) + low, Math.max(...heights) + high] as Pair
    };
  });
const cableBoxes = (u: Pair, side: number): Box[] =>
  alongCable(u, 20, [-2, 2.5]).map((box) => ({
    ...box,
    v: side > 0 ? [12.6, 14.8] : [-14.8, -12.6]
  }));

// GG 1, the rows of the leg table with the ledge over each
const LEG_ROWS: readonly { name: string; z: Pair; du: number }[] = [
  { name: '13 to 21', z: [13.4, 21.3], du: 9 },
  { name: '21 to 122', z: [21.3, 122.5], du: 8 },
  { name: '122 to 162', z: [122.5, 162.2], du: 7 },
  { name: '162 to 194', z: [162.2, 194.6], du: 6 },
  { name: '194 to 224', z: [194.6, 223.6], du: 5 }
];

const towerChecks = ENDS.flatMap(({ name, side }): Look[] => {
  const at = side * TOWER_U;
  const u = (du: number): Pair => [at - du, at + du];
  return [
    ...LEG_ROWS.map((row) => ({
      name: `${name} tower legs, z ${row.name}`,
      parts: [`${name} tower legs`],
      limitM: SOLID_M,
      boxes: [{ u: u(row.du), v: [9, 19.5] as Pair, z: row.z, eachSide: true }]
    })),
    {
      name: `${name} tower struts`,
      parts: [`${name} tower struts`],
      limitM: SOLID_M,
      boxes: (
        [
          [93, 123],
          [141, 162],
          [177, 194.5],
          [206, 224.5]
        ] as Pair[]
      ).map((z) => ({ u: u(3.6), v: [-12, 12], z }))
    },
    {
      name: `${name} tower top`,
      parts: [`${name} tower top`],
      limitM: SOLID_M,
      boxes: [{ u: u(5.4), v: [10.5, 17], z: [223.7, 232], eachSide: true }]
    },
    {
      name: `${name} pier`,
      parts: [`${name} pier`],
      limitM: SOLID_M,
      boxes: [{ u: u(12), v: [-22.5, 22.5], z: [2, 13.4] }]
    }
  ];
});

const SPANS: readonly { name: string; u: Pair }[] = [
  { name: 'south span', u: [-981, -634] },
  { name: 'main span', u: [-634, 634] },
  { name: 'north span', u: [634, 981] }
];
const spanChecks: Look[] = [
  ...(['west', 'east'] as const).flatMap((name) =>
    SPANS.map((span) => ({
      name: `${name} cable, ${span.name}`,
      parts: [`${name} cable`],
      limitM: SOLID_M,
      boxes: cableBoxes(span.u, name === 'west' ? 1 : -1)
    }))
  ),
  ...SPANS.map((span) => ({
    name: `truss, ${span.name}`,
    parts: ['truss'],
    limitM: STEELWORK_M,
    // the chords' inner sides show 9 and 5 points a square metre there, 27 and 7 or more in the
    // side spans
    ...(span.name === 'main span' && { onFaceM: SCATTER_M, spacingM: 1 }),
    boxes: underRoad(span.u, [13, 15], [0.4, 10.3])
  }))
];

// GG 3; under the 10th from the middle they are too short to judge
const ROPE_US: readonly number[] = [
  ...Array.from({ length: 32 }, (_, i) => 10 + i).flatMap((i) => [
    15.217 * i - 0.1,
    -15.217 * i - 0.1
  ]),
  ...Array.from({ length: 20 }, (_, i) => 656.2 + 15.2 * i).flatMap((u) => [u, -u])
];
const ropeChecks = [1, -1].map((side): Look => {
  const name = side > 0 ? 'west ropes' : 'east ropes';
  return {
    name,
    parts: [name],
    limitM: STEELWORK_M,
    // from over the rails to under the cable's bands
    boxes: ROPE_US.map((u): Box => {
      const v: Pair = side > 0 ? [13, 14.4] : [-14.4, -13];
      return { u: [u - 0.9, u + 0.9], v, z: [heightOn(ROAD, u) + 4.5, cableCentre(u) - 1.5] };
    }).filter(({ z }) => z[1] > z[0] + 1)
  };
});

/** GG 5 and 5b: the arch, the pylons and what stands between them. */
const endChecks: Look[] = [
  {
    name: 'arch, outer ribs',
    parts: ['arch'],
    limitM: STEELWORK_M,
    boxes: [both([-1090.7, -991.9], [14.7, 16.6], [10, 53.5])]
  },
  {
    name: 'arch, inner ribs',
    parts: ['arch'],
    limitM: STEELWORK_M,
    onFaceM: SCATTER_M,
    // the deck hides them from z 47 up
    boxes: [both([-1090.7, -991.9], [5.8, 7.2], [10, 47])]
  },
  {
    name: 'arch truss',
    parts: ['arch truss'],
    limitM: STEELWORK_M,
    boxes: underRoad([-1090.7, -991.9], [14.7, 16.6], [0.4, 9.8])
  },
  {
    name: 'pylon S1',
    parts: ['pylon S1'],
    limitM: SOLID_M,
    // its outer sides show further down, beside the housings
    boxes: [
      both([-1102, -1090.2], [11.5, 19.6], [28.5, 73.5]),
      both([-1102, -1090.2], [16.6, 19.6], [10, 28.5])
    ]
  },
  {
    name: 'pylon S2',
    parts: ['pylon S2', 'truss ends at S2'],
    limitM: SOLID_M,
    boxes: [both([-992.4, -980.5], [6.5, 19.9], [6, 76.8])]
  },
  {
    name: 'pylon N1',
    parts: ['pylon N1'],
    limitM: SOLID_M,
    // the ground is at 55.2 west of it and at 33 east
    boxes: [
      { u: [981.2, 992], v: [11, 18.5], z: [55.8, 75] },
      { u: [981.2, 992], v: [-18.5, -11], z: [38.5, 75] }
    ]
  },
  {
    name: 'pylon N2',
    parts: ['pylon N2'],
    limitM: SOLID_M,
    // the ground is lower in the east
    boxes: [
      both([1081.2, 1091.2], [0, 24], [36, 75.6]),
      { u: [1081.2, 1091.2], v: [-24, -18], z: [26, 36] }
    ]
  },
  {
    name: 'south housing, walls',
    parts: ['south housing'],
    limitM: SOLID_M,
    // from over the ground beside them to under the roof, which is built higher than it is
    boxes: [
      { u: [-1201.9, -1155], v: [20.5, 23], z: [12, 27.2] },
      { u: [-1201.9, -1199], v: [-15, 22], z: [24, 27.2] },
      { u: [-1160.5, -1155], v: [18.6, 22.5], z: [12, 27.2] },
      { u: [-1152, -1101.3], v: [16.2, 18], z: [10, 27.2] },
      { u: [-1169, -1155], v: [-20, -17.6], z: [23, 27.2] },
      { u: [-1155, -1101.3], v: [-18.4, -16.4], z: [19, 27.2] }
    ]
  },
  {
    name: 'south housing, blocks',
    parts: ['south housing'],
    limitM: SOLID_M,
    boxes: [both([-1113.6, -1101.4], [12, 15.3], [28.8, 32.5])]
  },
  {
    name: 'north housing',
    parts: ['north housing'],
    limitM: SOLID_M,
    // its faces, each from over the ground beside it
    boxes: [
      { u: [1008, 1013], v: [12.5, 18.7], z: [56.5, 64] },
      { u: [1001, 1013], v: [-18.7, -12.5], z: [50, 64] },
      { u: [1009, 1030], v: [18.6, 19.9], z: [56, 64.4] },
      { u: [1030, 1081.7], v: [18.6, 19.9], z: [53, 64.4] },
      { u: [1003, 1018], v: [-19.9, -18.6], z: [36.5, 64.4] },
      { u: [1018, 1049], v: [-19.9, -18.6], z: [43.5, 64.4] },
      { u: [1049, 1081.7], v: [-19.9, -18.6], z: [53, 64.4] },
      both([1048, 1081.7], [22.2, 23.6], [43, 50.4]),
      both([1050.5, 1081.7], [20, 22.3], [50, 51.2])
    ]
  },
  {
    name: 'north walls',
    parts: ['north walls'],
    limitM: SOLID_M,
    boxes: [
      // the west one shows to 3.0 under the road, and is built up to the housing's top
      { u: [991.1, 1009], v: [10.8, 12.1], z: [57.5, 62.6] },
      { u: [991.1, 1009], v: [-12.5, -10.8], z: [38, 62.6] }
    ]
  }
];

/** Boxes round a line of places (u, v), `out` to each side, at heights over the ground or road. */
const alongLine = (places: readonly Pair[], out: number, z: (u: number) => Pair): Box[] =>
  places.slice(1).flatMap((to, i) => {
    const from = places[i];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    return steps([0, length], 2).map(([start, end]): Box => {
      const at = (along: number, axis: 0 | 1): number =>
        from[axis] + ((to[axis] - from[axis]) * along) / length;
      const ends = [at(start, 1), at(end, 1)];
      return {
        u: [at(start, 0), at(end, 0)],
        v: [Math.min(...ends) - out, Math.max(...ends) + out],
        z: z((at(start, 0) + at(end, 0)) / 2)
      };
    });
  });
/** The same round a line that runs across the bridge, from east to west. */
const acrossLine = (places: readonly Pair[], out: number, z: Pair): Box[] =>
  alongLine(
    places.map(([u, v]): Pair => [v, u]),
    out,
    () => z
  ).map((box) => ({ ...box, u: box.v, v: box.u }));
const overRoad =
  ([low, high]: Pair) =>
  (u: number): Pair => [heightOn(ROAD, u) + low, heightOn(ROAD, u) + high];
const about = ([u, v]: Pair, out: number, z: Pair): Box => ({
  u: [u - out, u + out],
  v: [v - out, v + out],
  z
});

// GG 5c, the west truss's joints and the legs' centres
const SOUTH_WEST: readonly Pair[] = [
  [-1244.4, -15.05],
  [-1193.66, 1.21],
  [-1184.86, 3.29],
  [-1147.13, 8.52],
  [-1138.48, 9.21],
  [-1101.5, 9.27]
];
const SOUTH_LEGS: readonly { name: string; west: Pair[]; east: Pair[]; z: Pair }[] = [
  {
    name: 'A',
    west: [
      [-1147.12, 8.34],
      [-1138.48, 9.04]
    ],
    east: [
      [-1144.49, -9.72],
      [-1138.55, -9.25]
    ],
    z: [29, 52.5]
  },
  {
    name: 'B',
    west: [
      [-1193.62, 1.05],
      [-1184.79, 3.01]
    ],
    east: [
      [-1188.18, -16.41],
      [-1182.3, -15.12]
    ],
    z: [29, 50.4]
  }
];
const NORTH_WEST: readonly Pair[] = [
  [1142.93, 14.35],
  [1226.78, 14.35],
  [1274.43, 20.45],
  [1289.6, 23.96]
];
const NORTH_BENTS: readonly { name: string; rows: Pair[][]; z: Pair }[] = [
  {
    name: 'first',
    rows: [
      [
        [1142.93, 14.3],
        [1158.12, 14.3]
      ],
      [
        [1142.93, 6.95],
        [1158.12, 6.95]
      ],
      [
        [1142.93, -8.3],
        [1158.12, -8.3]
      ]
    ],
    z: [25, 57.8]
  },
  {
    name: 'second',
    rows: [
      [
        [1211.44, 14.3],
        [1226.79, 14.3]
      ],
      [
        [1211.44, 6.95],
        [1226.79, 6.95]
      ],
      [
        [1211.44, -8.3],
        [1226.79, -8.3]
      ]
    ],
    z: [25, 59.2]
  },
  {
    name: 'third',
    rows: [
      [
        [1274.62, 20.2],
        [1289.51, 23.69]
      ],
      [
        [1276.41, 13.13],
        [1291.14, 16.66]
      ],
      [
        [1279.79, -1.71],
        [1294.6, 1.71]
      ]
    ],
    z: [25, 60.4]
  }
];

const viaductChecks: Look[] = [
  {
    name: "south viaduct's west truss, bottom chord",
    parts: ['south viaduct truss'],
    limitM: STEELWORK_M,
    boxes: alongLine(SOUTH_WEST, 1, overRoad([-9.8, -8.3]))
  },
  ...SOUTH_LEGS.map((bent) => ({
    name: `south legs ${bent.name}`,
    parts: ['south legs'],
    limitM: STEELWORK_M,
    onFaceM: SCATTER_M,
    boxes: [...bent.west, ...bent.east].map((leg) => about(leg, 0.9, bent.z))
  })),
  ...SOUTH_LEGS.map((bent) => ({
    name: `south leg members ${bent.name}`,
    parts: ['south leg members'],
    limitM: STEELWORK_M,
    boxes: [bent.west, bent.east].flatMap((pair) => alongLine(pair, 0.8, () => bent.z))
  })),
  {
    name: "north viaduct's west truss",
    parts: ['north viaduct truss'],
    limitM: STEELWORK_M,
    boxes: alongLine(NORTH_WEST, 0.9, overRoad([-9.9, -0.4]))
  },
  ...NORTH_BENTS.map((bent) => ({
    name: `north legs, ${bent.name} bent`,
    parts: ['north legs'],
    limitM: STEELWORK_M,
    ...(bent.name !== 'first' && { onFaceM: SCATTER_M }),
    boxes: bent.rows.flatMap((row) => row.map((leg) => about(leg, 0.9, bent.z)))
  })),
  ...NORTH_BENTS.map((bent) => ({
    name: `north leg members, ${bent.name} bent`,
    parts: ['north leg members'],
    limitM: STEELWORK_M,
    boxes: bent.rows.flatMap((row) => alongLine(row, 0.8, () => bent.z))
  })),
  ...NORTH_BENTS.map((bent) => ({
    name: `north leg members, across the ${bent.name} bent`,
    parts: ['north leg members'],
    limitM: STEELWORK_M,
    boxes: [0, 1].flatMap((face) =>
      acrossLine(bent.rows.map((row) => row[face]).reverse(), 0.8, bent.z)
    )
  }))
];

/** The cells of each check that were seen, per cent, as GG 7 has them. */
const SEEN: Readonly<Record<string, number>> = {
  'south tower legs, z 13 to 21': 73.7,
  'south tower legs, z 21 to 122': 70.2,
  'south tower legs, z 122 to 162': 93.9,
  'south tower legs, z 162 to 194': 89.5,
  'south tower legs, z 194 to 224': 85.5,
  'south tower struts': 66.9,
  'south tower top': 99.5,
  'south pier': 90.7,
  'north tower legs, z 13 to 21': 58.9,
  'north tower legs, z 21 to 122': 54.4,
  'north tower legs, z 122 to 162': 93.2,
  'north tower legs, z 162 to 194': 90.8,
  'north tower legs, z 194 to 224': 92.3,
  'north tower struts': 74.0,
  'north tower top': 99.6,
  'north pier': 83.5,
  fender: 97.4,
  'west cable, south span': 100.0,
  'west cable, main span': 100.0,
  'west cable, north span': 100.0,
  'east cable, south span': 100.0,
  'east cable, main span': 100.0,
  'east cable, north span': 100.0,
  'truss, south span': 90.4,
  'truss, main span': 98.4,
  'truss, north span': 82.1,
  'west ropes': 88.2,
  'east ropes': 88.4,
  'arch, outer ribs': 88.1,
  'arch, inner ribs': 55.2,
  'arch truss': 95.3,
  'pylon S1': 85.1,
  'pylon S2': 64.1,
  'pylon N1': 77.3,
  'pylon N2': 59.1,
  'south housing, walls': 97.8,
  'south housing, blocks': 89.3,
  'north housing': 96.0,
  'north walls': 56.6,
  "south viaduct's west truss, bottom chord": 56.4,
  'south legs A': 59.9,
  'south legs B': 77.4,
  'south leg members A': 69.3,
  'south leg members B': 88.8,
  "north viaduct's west truss": 95.7,
  'north legs, first bent': 75.0,
  'north legs, second bent': 83.4,
  'north legs, third bent': 82.5,
  'north leg members, first bent': 84.9,
  'north leg members, second bent': 91.4,
  'north leg members, third bent': 90.3,
  'north leg members, across the first bent': 62.2,
  'north leg members, across the second bent': 70.0,
  'north leg members, across the third bent': 66.5
};

const LOOKS: readonly Look[] = [
  ...towerChecks,
  {
    name: 'fender',
    parts: ['fender'],
    limitM: SOLID_M,
    boxes: [{ u: [-TOWER_U - 25, -TOWER_U + 25], v: [-47, 47], z: [2, 18] }]
  },
  ...spanChecks,
  ...ropeChecks,
  ...endChecks,
  ...viaductChecks
];

const whole: Pair = [-1310, 1310];
const MASKS: readonly Mask[] = [
  { why: 'the decks', u: whole, v: [-15, 15], overRoad: [-0.4, 1.7] },
  { why: 'the decks', u: [1078, 1093], v: [15, 18.2], overRoad: [-0.9, 1.7], eachSide: true },
  { why: 'vehicles', u: whole, v: [-9.7, 9.7], overRoad: [1.7, 4.5] },
  // half a metre to each side: between them a cable built too high would show
  ...[-981, -TOWER_U, TOWER_U].flatMap((from, i) =>
    alongCable([from, [-TOWER_U, TOWER_U, 981][i]], 0.5, [0.7, 1.9]).flatMap(({ u, z }) =>
      (
        [
          [12.7, 13.45],
          [13.95, 14.7]
        ] as const
      ).map((v): Mask => ({ why: 'hand ropes', u, v, z, eachSide: true }))
    )
  ),
  ...ENDS.flatMap(({ side }): Mask[] => {
    const at = side * TOWER_U;
    const about = (du: number): Pair => [at - du, at + du];
    return [
      { why: 'rails on the piers', u: about(11), v: [-21, 21], z: [13.45, 16.5] },
      {
        why: 'work floor round the legs',
        u: about(12.2),
        v: [9, 19],
        z: [64.4, 65.3],
        eachSide: true
      },
      {
        why: 'walks round the towers',
        u: about(11.5),
        v: [9.7, 21.8],
        z: [74.2, 78],
        eachSide: true
      }
    ];
  }),
  ...ENDS.flatMap(({ side }): Mask[] => {
    const at = side * TOWER_U;
    const box = (du: number, v: Pair, z: Pair, u: Pair = [at - du, at + du]): Mask => ({
      why: "rails on the towers' tops",
      u,
      v,
      z,
      eachSide: true
    });
    return [
      box(1.2, [0, 7.4], [223.4, 224]),
      box(1.2, [7.4, 11.5], [223.95, 224.9]),
      box(4.7, [11, 11.95], [223.95, 225.3]),
      box(4.7, [15.5, 16.4], [223.95, 225.3]),
      box(0, [11, 16.4], [223.95, 225.3], [at - 4.8, at - 4]),
      box(0, [11, 16.4], [223.95, 225.3], [at + 4, at + 4.8])
    ];
  }),
  { why: 'nets', u: [-981, 981], v: [14.4, 23], overRoad: [-9.3, -5.6], eachSide: true },
  {
    why: 'rails under the truss',
    u: [-981, 981],
    v: [13.4, 14.8],
    overRoad: [-12, -9.5],
    eachSide: true
  },
  {
    why: "the nets' inner edge",
    u: [-981, 981],
    v: [13, 14.4],
    overRoad: [-7.3, -6.3],
    eachSide: true
  },
  // beside every second rope or so, counted from the middle of the span
  ...[2, 6, 12, 16, 20, 24, 26, 30, 34, 38].flatMap((rope) =>
    ([1, -1] as const).map((side): Mask => {
      const at = side * rope * 15.217 - 0.1;
      return {
        why: 'frames beside the posts',
        u: side > 0 ? [at + 0.4, at + 3.8] : [at - 3.8, at - 0.4],
        v: [13, 15.6],
        overRoad: [-8, -3.4],
        eachSide: true
      };
    })
  ),
  {
    why: 'floor and nets outside the north tower',
    u: [TOWER_U - 12.5, TOWER_U + 12.5],
    v: [18.8, 23],
    z: [64, 69.5],
    eachSide: true
  },
  { why: 'shore at the north pier', u: [TOWER_U + 10.95, TOWER_U + 12.5], v: [-23, 23], z: [0, 6] },
  { why: 'Fort Point', u: [-1070, -1010], v: [-25, 25], z: [5, 22] },
  { why: 'walkway east of the ends', u: [-1310, -981], v: [-24, -16], z: [53, 63] },
  { why: 'walkway east of the ends', u: [981, 1310], v: [-24, -16], z: [53, 63] },
  { why: 'walk under the road at N2', u: [1089.7, 1092.3], v: [-18.3, 18.3], z: [50.1, 52] },
  ...(
    [
      [-1102, -1099.95],
      [-1092.3, -1088],
      [-994, -990.3],
      [-982.4, -979],
      [980, 982.05],
      [991.1, 994],
      [1080, 1081.6],
      [1088, 1092.3]
    ] as const
  ).map((u, i): Mask => ({
    why: 'rails beside the pylons',
    u,
    v: [10, i < 6 ? 14.3 : 18.2],
    overRoad: [-0.8, 5],
    eachSide: true
  })),
  // GG "What the scan does not show"
  ...(
    [
      [0, 5.8],
      [7.2, 14.7]
    ] as const
  ).map((v): Mask => ({
    why: "sway bracing between the arch's ribs",
    u: [-1090.6, -992],
    v,
    z: [9.7, 54],
    eachSide: true
  })),
  {
    why: 'walkway east of the ends',
    u: [-1091, -992],
    v: [-16, -14.6],
    overRoad: [-8.1, -5.4]
  },
  {
    why: 'the end of the north west top chord, built under the slab',
    u: [1268, 1300],
    v: [14, 25],
    overRoad: [-1.9, -0.4]
  },
  { why: 'nets', u: [1092, 1300], v: [13, 30], overRoad: [-7.2, -6.2] },
  { why: 'walk at the north pylon', u: [920, 982], v: [-15.7, -12], overRoad: [-5.2, -4.5] },
  { why: 'rail on the fender', u: [-TOWER_U - 24, -TOWER_U + 24], v: [-46, 46], z: [4.6, 6] }
];

/** Sizes of the table that stand off the scan on purpose: the checks stop short of them. */
const BUILT_OFF: Readonly<Record<string, string>> = {
  southHousingRoof: 'at 28.3 over the drawn ground, where the scan has 27.55',
  archFeetTop: 'the ledges under the arch at S1, at 9.7 over the drawn ground; 9.3 in the scan',
  northHousingTop: 'under the drawn slab, which hides it',
  northWallsTop: 'as the housing between them; the scan has the west one 1.15 lower',
  trussIntoS2: 'run on into the block of S2',
  northTrussClear:
    'the top chords 0.25 to 0.4 out in the west, 0.1 in in the east, clear of the slabs',
  northTrussUnderSlab: 'the west top chord 0.8 lower on from u 1268, under the drawn slab',
  landFeet: 'under the ground',
  pierFoot: 'under the sea',
  fenderFoot: 'under the sea'
};

/**
 * Where a checked part's faces are in none of its boxes, and why. As tight as the part: one built
 * past its boxes and these is a fault.
 */
const UNLOOKED: readonly Unlooked[] = [
  ...ENDS.flatMap(({ name, side }): Unlooked[] => {
    const u = (du: number): Pair => [side * TOWER_U - du, side * TOWER_U + du];
    return [
      {
        why: 'the foot, on the pier',
        parts: [`${name} tower legs`],
        u: u(8.1),
        v: [-18.6, 18.6],
        z: [13.1, 13.4]
      },
      {
        why: 'the ends, at the legs',
        parts: [`${name} tower struts`],
        u: u(2.6),
        v: [12, 12.2],
        z: [177, 224],
        eachSide: true
      },
      {
        why: 'under the water',
        parts: [`${name} pier`],
        u: u(10.9),
        v: [-21.3, 21.3],
        z: [-11.1, 2]
      }
    ];
  }),
  {
    why: 'under the water',
    parts: ['fender'],
    u: [-TOWER_U - 23.6, -TOWER_U + 23.9],
    v: [-45.6, 45.4],
    z: [-11.1, 2]
  },
  {
    why: 'under the road, to the housings',
    parts: ['west cable', 'east cable'],
    u: [-1091.1, -990],
    v: [13.2, 14.3],
    overRoad: [-30, -0.7],
    eachSide: true
  },
  {
    why: 'under the road, to the housings',
    parts: ['west cable', 'east cable'],
    u: [981, 1010.8],
    v: [13.1, 14.3],
    overRoad: [-7, 2.4],
    eachSide: true
  },
  {
    why: 'the top of the chords, by the slab',
    parts: ['truss'],
    u: [-982, 982.3],
    v: [13.2, 14.7],
    overRoad: [-1, -0.4],
    eachSide: true
  },
  ...[-981.4, 981.6].map((u): Unlooked => ({
    why: 'the ends, at the pylons',
    parts: ['truss'],
    u: [u - 0.7, u + 0.7],
    v: [13.2, 14.4],
    overRoad: [-9.4, -0.4],
    eachSide: true
  })),
  {
    why: 'the feet, among the rails',
    parts: ['west ropes', 'east ropes'],
    u: [-945.5, 945.5],
    v: [13.5, 13.9],
    overRoad: [1.6, 5.1],
    eachSide: true
  },
  ...alongCable([-945.5, 945.5], 15.2, [-7, 0.2]).map(({ u, z }): Unlooked => ({
    why: 'the heads, and those too short to judge',
    parts: ['west ropes', 'east ropes'],
    u,
    v: [13.5, 13.9],
    z,
    eachSide: true
  })),
  {
    why: 'the inner ribs, hidden by the road',
    parts: ['arch'],
    u: [-1090.6, -992],
    v: [5.9, 7],
    z: [47, 57.3],
    eachSide: true
  },
  {
    why: 'the posts, up behind the truss over them',
    parts: ['arch'],
    u: [-1090.6, -992],
    v: [15.1, 16.2],
    z: [53.4, 57.3],
    eachSide: true
  },
  {
    why: 'the feet, on the ledges',
    parts: ['arch'],
    u: [-1090.6, -992],
    v: [5.9, 16.2],
    z: [9.6, 10.2],
    eachSide: true
  },
  {
    why: 'the struts from side to side',
    parts: ['arch truss'],
    u: [-1090.6, -992],
    v: [-14.7, 14.7],
    overRoad: [-9.4, -8.5]
  },
  {
    why: 'the middle, hidden',
    parts: ['pylon S1'],
    u: [-1101.3, -1091],
    v: [-11.5, 11.5],
    z: [3, 61.7]
  },
  {
    why: 'in the ground, and the ledge',
    parts: ['pylon S1'],
    u: [-1101.3, -1088.9],
    v: [-19.1, 19.1],
    z: [3, 10]
  },
  {
    why: 'among the housings',
    parts: ['pylon S1'],
    u: [-1101.3, -1091],
    v: [-16.6, 16.6],
    z: [10, 28.5]
  },
  {
    why: 'the middle, hidden',
    parts: ['pylon S2'],
    u: [-991.5, -981.3],
    v: [-6.5, 6.5],
    z: [0, 64.7]
  },
  {
    why: 'in the ground, and the ledge',
    parts: ['pylon S2'],
    u: [-993.6, -981.3],
    v: [-19.2, 19.2],
    z: [0, 9.8]
  },
  {
    why: 'the middle, hidden',
    parts: ['pylon N1'],
    u: [982, 991.1],
    v: [-11, 11],
    z: [19, 64.2]
  },
  {
    why: 'in the ground',
    parts: ['pylon N1'],
    u: [982, 991.1],
    v: [-17.6, 17.6],
    z: [19, 55.8]
  },
  {
    why: 'in the ground',
    parts: ['pylon N2'],
    u: [1081.6, 1090.9],
    v: [-23.7, 23.7],
    z: [15, 26]
  },
  {
    why: 'in the ground',
    parts: ['pylon N2'],
    u: [1081.6, 1090.9],
    v: [-18, 23.7],
    z: [26, 36]
  },
  {
    why: 'the roof, built higher, and the walls in the ground',
    parts: ['south housing'],
    u: [-1203.2, -1101.1],
    v: [-26.6, 22.9],
    z: [3, 28.4]
  },
  {
    why: 'the blocks, at S1',
    parts: ['south housing'],
    u: [-1113.2, -1101.1],
    v: [12.1, 15.2],
    z: [28.3, 32],
    eachSide: true
  },
  {
    why: 'in the ground, and under the road',
    parts: ['north housing'],
    u: [996, 1081.9],
    v: [-23, 23],
    z: [15, 65]
  },
  {
    why: 'in the ground, and under the road',
    parts: ['north walls'],
    u: [989.9, 1012],
    v: [10.5, 11.9],
    z: [28.1, 64.6],
    eachSide: true
  },
  {
    why: 'hidden by the road and a walkway',
    parts: ['south viaduct truss'],
    u: [-1253, -1100.5],
    v: [-35.6, 9.8],
    overRoad: [-9.5, -1.1]
  },
  {
    why: 'the third bent, the feet and the shoes',
    parts: ['south legs'],
    u: [-1253.4, -1138],
    v: [-35.8, 9.6],
    overRoad: [-33.7, -1.6]
  },
  {
    why: 'across the bents, and the third',
    parts: ['south leg members'],
    u: [-1252.7, -1138.2],
    v: [-35.2, 8.5],
    z: [28.9, 51.1]
  },
  {
    why: 'hidden by the road',
    parts: ['north viaduct truss'],
    u: [1089.2, 1295.1],
    v: [-8.8, 24.5],
    overRoad: [-10.5, -0.9]
  },
  {
    why: 'the feet, the thinner posts and the tops',
    parts: ['north legs'],
    u: [1142.4, 1295.2],
    v: [-8.8, 24.3],
    overRoad: [-62.1, -8.9]
  },
  {
    why: 'the feet',
    parts: ['north leg members'],
    u: [1142.7, 1294.7],
    v: [-8.5, 23.8],
    z: [14, 25]
  }
];

const NOT_CHECKED: Readonly<Record<string, string>> = {
  ...Object.fromEntries(guesses().map((name) => [name, 'a guess'])),
  'south tower bracing': 'the scan does not show it',
  'north tower bracing': 'the scan does not show it',
  'third south leg': 'weak in the scan, inside a scaffold',
  'arch struts': 'a guess; the scan shows ten of them, thinly',
  "the arch's inner ribs over z 47": 'under the road',
  'the ropes within 152 m of the middle': 'too short, among the rails',
  "the south viaduct's east truss, top chords, posts and bars": 'hidden by the deck and a walkway',
  "the north viaduct's middle and east trusses": 'hidden by the deck'
};

export const GOLDEN_GATE: FittedBridge = {
  structure: 'golden-gate-bridge',
  mesh: goldenGate,
  roadZ,
  // GG "Frame": the axis runs to a bearing of 354.7053
  frame: { at: [-122.4785486, 37.8197541], turnDeg: 95.2947 },
  scan: {
    // the road's line from the south approach to the north one
    line: [
      [-122.47652, 37.80805],
      [-122.47775, 37.8128],
      [-122.4779, 37.814],
      [-122.47922, 37.8255],
      [-122.48, 37.8305],
      [-122.4808, 37.8323]
    ],
    reachM: 75
  },
  trusses: [
    'truss',
    'truss ends at S2',
    'arch truss',
    'south viaduct truss',
    'north viaduct truss'
  ],
  roads: [
    {
      name: 'road',
      holds: (deck) => deck.paint === 'highway',
      count: 2,
      z: roadZ,
      range: [-1300, 1300],
      offM: 0.2
    }
  ],
  checks: checksOf(LOOKS, SEEN),
  masks: MASKS,
  unlooked: UNLOOKED,
  builtOff: BUILT_OFF,
  notChecked: NOT_CHECKED
};
