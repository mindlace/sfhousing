// What of the Bay Bridge's western span is held to the scan, where, and what is left out. Every
// number is typed from BB (docs/superpowers/design/2026-12-29-bridge-models/bay-bridge-west.md; BB 1
// to 8 are the parts of its "Settled for the model"), never read from the model or its table: a
// wrong size there must not move the place it is looked for.
import { readFileSync } from 'node:fs';
import { bayBridgeWest } from '../../src/lib/map/bridges/bay-bridge-west';
import { guesses, roadZ } from '../../src/lib/map/bridges/bay-bridge-west-sizes';
import type { Pair } from '../../src/lib/map/bridges/parts';
import { heightOn } from '../../src/lib/map/bridges/sized';
import { both, checksOf, SOLID_M, STEELWORK_M, steps, type Look } from './boxes';
import type { FittedBridge } from './bridge';
import type { Box, Mask, Unlooked } from './fit';

const CSV = new URL(
  '../../docs/superpowers/design/2026-12-29-bridge-models/scripts/bay-bridge-west/lower-road.csv',
  import.meta.url
);
/** BB "The lower road": its points in the scan, (X, z), a row about every 20 m. */
const LOWER_ROAD: readonly Pair[] = readFileSync(CSV, 'utf8')
  .trim()
  .split('\n')
  .slice(1)
  .map((row): Pair => {
    const [x, z] = row.split(',').map(Number);
    return [x, z];
  });
/** The lower road under the upper one. */
const LOWER_M = 8.05;
/** The upper road: over those points, and BB "Roads against the deck lines" where there are none. */
const ROAD: readonly Pair[] = [
  ...LOWER_ROAD.map(([x, z]): Pair => [x, z + LOWER_M]),
  ...([
    [-1700, 46.4],
    [-1084, 64.8],
    [-748, 73.7],
    [0, 79.3],
    [1084, 64.7],
    [1444, 54]
  ] as Pair[])
].sort(([a], [b]) => a - b);

const SIDES = [
  { name: 'north-west', side: 1 },
  { name: 'south-east', side: -1 }
] as const;
const about = (x: number, half: number): Pair => [x - half, x + half];
const onSide = ([near, far]: Pair, side: number): Pair => (side > 0 ? [near, far] : [-far, -near]);

/** Boxes along the road, `low` to `high` over it; both sides of the axis. */
const alongRoad = (x: Pair, y: Pair, [low, high]: Pair): Box[] =>
  steps(x, 20).map(([from, to]) => {
    const roads = [heightOn(ROAD, from), heightOn(ROAD, to)];
    return both([from, to], y, [Math.min(...roads) + low, Math.max(...roads) + high]);
  });

// BB "Towers" and 8
const LOW = { bend: 40, platform: 136.8, road: 64.8, strut: 14.35, plate: 38.9, cross: 85.1 };
const TALL = { bend: 48, platform: 150.4, road: 78.3, strut: 15.05, plate: 47.5, cross: 98.7 };
const TOWERS = [
  { name: 'W2', x: -1083.7, ...LOW },
  { name: 'W3', x: -379.4, ...TALL },
  { name: 'W5', x: 379.3, ...TALL },
  { name: 'W6', x: 1083.6, ...LOW }
] as const;

/**
 * From the underside of the lowest X up. Under it, up to 14 m over the road, there are a few
 * points at every tower, in sheets that lean the same way along X: not identified. BB "Bracing":
 * the X is 1.8 deep and falls 1.10 a metre from its crossing; the boxes begin 1.2 under it, and at
 * the legs, where its plates reach down, over the vehicles.
 */
const bracingOver = ({
  x,
  road,
  platform,
  cross
}: Record<'x' | 'road' | 'platform' | 'cross', number>): Box[] => {
  const top = platform - 1.4;
  const u = about(x, 1.7);
  const deep = 1.8 * Math.hypot(1, 1.1);
  return [
    ...steps([0, 7.5], 0.5).map((v) => both(u, v, [cross - 1.1 * v[1] - deep - 1.2, top])),
    both(u, [7.5, 9.5], [road + 4.6, top])
  ];
};

const towerChecks = TOWERS.flatMap(
  ({ name, x, bend, platform, road, strut, plate, cross }): Look[] => [
    {
      name: `${name} legs, under the bend`,
      parts: [`${name} legs`],
      limitM: SOLID_M,
      boxes: [both(about(x, 5.6), [9.5, 16.8], [11.95, bend])]
    },
    {
      name: `${name} legs, over the bend`,
      parts: [`${name} legs`],
      limitM: SOLID_M,
      boxes: [both(about(x, 4.2), [7.5, 15], [bend, platform])]
    },
    {
      name: `${name} top`,
      parts: [`${name} top`],
      limitM: SOLID_M,
      boxes: [both(about(x, 3.8), [0, 12.4], [platform - 1.4, platform + 8])]
    },
    {
      name: `${name} bracing, over the roads`,
      parts: [`${name} bracing`],
      limitM: SOLID_M,
      boxes: bracingOver({ x, road, platform, cross })
    },
    // W6 is thin there
    ...(name === 'W6'
      ? []
      : [
          {
            name: `${name} bracing, under the roads`,
            parts: [`${name} lower bracing`],
            limitM: SOLID_M,
            boxes: [
              { u: about(x, 1.7), v: [-10, 10] as Pair, z: [strut - 0.2, plate + 0.4] as Pair }
            ]
          }
        ]),
    {
      name: `${name} pier`,
      parts: [`${name} pier`],
      limitM: SOLID_M,
      boxes: [
        name === 'W2'
          ? both(about(x, 8), [0, 18.8], [4.4, 12.2])
          : both(about(x, 17.4), [0, 29.4], [2, 12.2])
      ]
    }
  ]
);

// BB "Cables" and 3: the top of the cable, whose centre is 0.37 lower
const CABLES: readonly { name: string; x: Pair; top: (x: number) => number }[] = [
  // from there to X -1463 it is under the truss, seen from one side only; then it comes up through
  // the road
  {
    name: 'on land',
    x: [-1693, -1561],
    top: (x) => 1.01034e-4 * (x + 1570) ** 2 + 0.168885 * (x + 1570) + 32.7425
  },
  {
    name: 'W1 to W2',
    x: [-1437.5, -1087.4],
    top: (x) => 6.131e-4 * (x + 1454.1) ** 2 + 56.21
  },
  { name: 'W2 to W3', x: [-1080, -383.1], top: (x) => 5.714e-4 * (x + 748.4) ** 2 + 75.92 },
  { name: 'W3 to W4', x: [-375.7, -24.4], top: (x) => 6.122e-4 * (x + 35.8) ** 2 + 81.51 },
  { name: 'W4 to W5', x: [24.4, 375.6], top: (x) => 6.088e-4 * (x - 34.8) ** 2 + 81.51 },
  { name: 'W5 to W6', x: [383, 1079.9], top: (x) => 5.729e-4 * (x - 748.5) ** 2 + 75.72 },
  {
    name: 'W6 to Yerba Buena',
    x: [1087.3, 1444.2],
    top: (x) => 6.163e-4 * (x - 1452.5) ** 2 + 56.37
  }
];
const CENTRE_M = 0.37;
const LAND_CABLE_OVER_ROAD: Pair = [-1451, -1443.5];
const alongCable = (
  { x, top }: { x: Pair; top: (x: number) => number },
  step: number,
  [low, high]: Pair
) =>
  steps(x, step).map(([from, to]) => {
    const heights = [top(from) - CENTRE_M, top(to) - CENTRE_M];
    return {
      u: [from, to] as Pair,
      z: [Math.min(...heights) + low, Math.max(...heights) + high] as Pair
    };
  });
const cableChecks = SIDES.flatMap(({ name, side }) =>
  CABLES.map((cable): Look => ({
    name: `${name} cable, ${cable.name}`,
    parts: [`${name} cable`],
    limitM: SOLID_M,
    boxes: (cable.name === 'on land'
      ? [cable.x, LAND_CABLE_OVER_ROAD].flatMap((x) => alongCable({ ...cable, x }, 10, [-2, 2.5]))
      : alongCable(cable, 20, [-2, 2.5])
    ).map((box) => ({
      ...box,
      v: onSide(cable.name === 'on land' ? [9.3, 10.75] : [9, 11.1], side)
    }))
  }))
);

/** BB 8 "Piers": the pointed bases: their two sides, then (|Y|, half X) of the rim. */
const BASES: readonly { x: number; sides: Pair; rows: readonly Pair[] }[] = [
  {
    x: -379.4,
    sides: [-16.55, 16.85],
    rows: [
      [18, 16.7],
      [20, 15.8],
      [22, 14.4],
      [24, 11.7],
      [26, 8.5],
      [28, 5.1]
    ]
  },
  {
    x: 379.3,
    sides: [-14.7, 14.7],
    rows: [
      [18, 14.7],
      [20, 14.3],
      [22, 13.3],
      [24, 10.9],
      [26, 7.5],
      [28, 4.3]
    ]
  },
  {
    x: 1083.6,
    sides: [-15.6, 16],
    rows: [
      [18, 15.8],
      [20, 15],
      [22, 13.8],
      [24, 11.3],
      [26, 7.9],
      [28, 4.3]
    ]
  }
];

/** BB 7: the nodes of each span; its ends are low ones at the supports, with no rope. */
const SPANS = [
  { name: 'W1 to W2', first: -1437.15, panel: 9.2375, last: 38 },
  { name: 'W2 to W3', first: -1081.25, panel: 9.2027, last: 76 },
  { name: 'W3 to W4', first: -376.97, panel: 9.2372, last: 38 },
  { name: 'W4 to W5', first: 25.91, panel: 9.2378, last: 38 },
  { name: 'W5 to W6', first: 381.83, panel: 9.2016, last: 76 },
  { name: 'W6 to Yerba Buena', first: 1085.88, panel: 9.2395, last: 38 }
] as const;
const trussChecks = SPANS.map(({ name, first, panel, last }): Look => ({
  name: `truss, ${name}`,
  parts: ['truss'],
  limitM: STEELWORK_M,
  boxes: alongRoad([first - 0.4, first + panel * last + 0.4], [9.35, 11], [-10.5, -0.8])
}));

const ROPE_XS = SPANS.flatMap(({ first, panel, last }) =>
  Array.from({ length: last - 1 }, (_, i) => first + panel * (i + 1))
);
const cableTop = (x: number): number =>
  CABLES.find((cable) => x >= cable.x[0] && x <= cable.x[1])!.top(x);
/** BB "Suspenders": four ropes a group, 0.54 apart along X and 0.92 across; the model has a bar. */
const FOUR_ROPES: readonly Pair[] = [
  [-0.27, -0.46],
  [-0.27, 0.46],
  [0.27, -0.46],
  [0.27, 0.46]
];
/** The groups by what is looked at of each: from over the vehicles to under the cable's bands. */
const ROPES = ROPE_XS.map((x) => {
  const [road, cable] = [heightOn(ROAD, x), cableTop(x) - CENTRE_M];
  const z: Pair = [road + 4.5, cable - 1.5];
  // of one so short that nothing is left between, nothing is looked at
  return { x, z, road, cable, short: z[1] <= z[0] + 1 };
});
const ropeChecks = SIDES.map(({ name, side }): Look => ({
  name: `${name} ropes`,
  parts: [`${name} ropes`],
  limitM: STEELWORK_M,
  standsFor: FOUR_ROPES,
  everyBox: true,
  boxes: ROPES.filter(({ short }) => !short).map(({ x, z }) => ({
    u: about(x, 0.9),
    v: onSide([9.2, 10.9], side),
    z
  }))
}));

/** BB "Central anchorage W4" and 8. */
const w4Checks: Look[] = [
  {
    name: 'W4 base',
    parts: ['W4 base'],
    limitM: SOLID_M,
    boxes: [{ u: [-37, 36.3], v: [-22, 22.3], z: [2, 7.7] }]
  },
  {
    name: 'W4 body',
    parts: ['W4 body'],
    limitM: SOLID_M,
    boxes: [
      both([-30.3, 30.3], [11, 14.1], [7.4, 70.6]),
      ...(
        [
          [-30.3, -24],
          [24, 30.3]
        ] as Pair[]
      ).flatMap((x) => [
        both(x, [5, 14.1], [7.4, 70.6]),
        // over z 40 the ends between the pylons are not seen
        both(x, [0, 5], [7.4, 40])
      ])
    ]
  },
  {
    name: 'W4 walls',
    parts: ['W4 walls'],
    limitM: SOLID_M,
    // their inner sides over the upper road only
    boxes: [both([-23, 23], [10.4, 12], [70.6, 86]), both([-25, 25], [8.8, 10.4], [79.6, 86])]
  }
];

/** The ground beside the San Francisco anchorage, read off the points, and beside the other, BB 6. */
const SF_GROUND: Readonly<Record<string, readonly Pair[]>> = {
  'north-west': [
    [-1748, 22.1],
    [-1738, 21.7],
    [-1730, 15.2],
    [-1720, 9.6],
    [-1705, 6.4]
  ],
  'south-east': [
    [-1748, 17.5],
    [-1740, 11.8],
    [-1733, 8.1],
    [-1705, 5.2]
  ]
};
const YB_GROUND: Readonly<Record<string, readonly Pair[]>> = {
  'north-west': [
    [1430, 24.1],
    [1442, 32.7],
    [1454, 40.3],
    [1466, 45.6]
  ],
  'south-east': [
    [1430, 27.4],
    [1442, 34.5],
    [1454, 39.7],
    [1466, 42.5],
    [1472, 43.8]
  ]
};
/** Boxes along a wall up to `top`, from a metre over the ground beside it, or from `least`. */
const overGround = (
  x: Pair,
  v: Pair,
  top: number,
  ground: readonly Pair[],
  least = -Infinity
): Box[] =>
  steps(x, 2)
    .map((u): Box => {
      const foot = Math.max(heightOn(ground, u[0]), heightOn(ground, u[1])) + 1;
      return { u, v, z: [Math.max(foot, least), top] };
    })
    .filter(({ z }) => z[1] > z[0]);

/** BB 1 to 6. */
const endChecks: Look[] = [
  {
    name: 'W1',
    parts: ['W1'],
    limitM: SOLID_M,
    // over the ground; higher up beside the cable's bent, and the saddles
    boxes: [
      both([-1447.4, -1434], [6.7, 16.1], [4.6, 41.8]),
      both([-1444.6, -1436], [10.9, 16.1], [41.8, 57.8]),
      both([-1443.4, -1438.4], [9.3, 10.9], [55.5, 56.9])
    ]
  },
  {
    name: 'land truss',
    parts: ['land truss'],
    limitM: STEELWORK_M,
    boxes: alongRoad([-1705.2, -1442.6], [10.6, 12.4], [-11.8, 1.5])
  },
  {
    name: 'steel tower, legs',
    parts: ['steel tower'],
    limitM: STEELWORK_M,
    boxes: [-1588.3, -1559.1].map((x) => both(about(x, 2.4), [9.2, 14], [6.5, 38.2]))
  },
  {
    name: 'steel tower, bracing',
    parts: ['steel tower bracing'],
    limitM: STEELWORK_M,
    boxes: [
      both([-1588.3, -1559.1], [10.7, 12.1], [21.5, 39]),
      // the upper half of the bars across is a guess
      ...[-1588.3, -1559.1].map((x) => both(about(x, 0.7), [0, 10.8], [8.8, 24.9]))
    ]
  },
  {
    name: 'San Francisco anchorage, front',
    parts: ['San Francisco anchorage'],
    limitM: SOLID_M,
    // over the ground, to the seat of the truss
    boxes: [
      both([-1705, -1692.5], [4.9, 15.3], [6.4, 34.8]),
      both([-1705, -1698], [0, 4.9], [6.4, 34.8])
    ]
  },
  {
    name: 'San Francisco anchorage, sides',
    parts: ['San Francisco anchorage'],
    limitM: SOLID_M,
    boxes: SIDES.flatMap(({ name, side }) => [
      ...overGround([-1730, -1705], onSide([12.4, 14.7], side), 45.5, SF_GROUND[name], 15.9),
      ...overGround([-1730, -1705], onSide([13.6, 15.3], side), 15.9, SF_GROUND[name]),
      ...overGround([-1748.2, -1730], onSide([14, 16], side), 45.5, SF_GROUND[name], 15.9),
      ...overGround([-1748.2, -1730], onSide([14, 16.8], side), 15.9, SF_GROUND[name])
    ])
  },
  {
    name: 'San Francisco anchorage, top',
    parts: ['San Francisco anchorage'],
    limitM: SOLID_M,
    boxes: [both([-1748, -1698.6], [9.8, 15], [45.5, 49])]
  },
  {
    name: 'Yerba Buena anchorage, front',
    parts: ['Yerba Buena anchorage'],
    limitM: SOLID_M,
    // the pylons; then outside them, as the end of the truss stands before the rest
    boxes: [
      both([1430.5, 1437.5], [6.5, 13.6], [29.5, 42.2]),
      both([1434.8, 1439], [13, 15.2], [31, 55.8]),
      both([1436.8, 1439], [11.2, 13], [53.5, 55.8])
    ]
  },
  {
    name: 'Yerba Buena anchorage, sides',
    parts: ['Yerba Buena anchorage'],
    limitM: SOLID_M,
    boxes: SIDES.flatMap(({ name, side }) => [
      ...overGround([1439, 1461.4], onSide([13.6, 15.2], side), 53.5, YB_GROUND[name]),
      ...overGround([1461.4, 1477], onSide([15.8, 17.1], side), 53.5, YB_GROUND[name])
    ])
  },
  {
    name: 'Yerba Buena anchorage, top',
    parts: ['Yerba Buena anchorage'],
    limitM: SOLID_M,
    boxes: [both([1439, 1477], [9.2, 16.8], [53.5, 56.8])]
  }
];

/** The cells of each check that were seen, per cent. */
const SEEN: Readonly<Record<string, number>> = {
  'W2 legs, under the bend': 71.7,
  'W2 legs, over the bend': 85.4,
  'W2 top': 96.8,
  'W2 bracing, over the roads': 94.4,
  'W2 bracing, under the roads': 90.1,
  'W2 pier': 98.4,
  'W3 legs, under the bend': 65.0,
  'W3 legs, over the bend': 66.0,
  'W3 top': 79.1,
  'W3 bracing, over the roads': 78.4,
  'W3 bracing, under the roads': 89.3,
  'W3 pier': 94.1,
  'W5 legs, under the bend': 62.9,
  'W5 legs, over the bend': 69.0,
  'W5 top': 91.9,
  'W5 bracing, over the roads': 80.1,
  'W5 bracing, under the roads': 84.1,
  'W5 pier': 93.2,
  'W6 legs, under the bend': 58.6,
  'W6 legs, over the bend': 77.0,
  'W6 top': 95.6,
  'W6 bracing, over the roads': 94.8,
  'W6 pier': 73.9,
  'W4 base': 87.1,
  'W4 body': 82.0,
  'W4 walls': 98.8,
  'north-west cable, on land': 100.0,
  'north-west cable, W1 to W2': 100.0,
  'north-west cable, W2 to W3': 100.0,
  'north-west cable, W3 to W4': 100.0,
  'north-west cable, W4 to W5': 100.0,
  'north-west cable, W5 to W6': 100.0,
  'north-west cable, W6 to Yerba Buena': 100.0,
  'south-east cable, on land': 95.3,
  'south-east cable, W1 to W2': 100.0,
  'south-east cable, W2 to W3': 100.0,
  'south-east cable, W3 to W4': 100.0,
  'south-east cable, W4 to W5': 100.0,
  'south-east cable, W5 to W6': 100.0,
  'south-east cable, W6 to Yerba Buena': 100.0,
  'north-west ropes': 64.7,
  'south-east ropes': 68.5,
  'truss, W1 to W2': 88.9,
  'truss, W2 to W3': 89.6,
  'truss, W3 to W4': 83.3,
  'truss, W4 to W5': 87.1,
  'truss, W5 to W6': 86.8,
  'truss, W6 to Yerba Buena': 80.2,
  W1: 68.7,
  'land truss': 96.5,
  'steel tower, legs': 88.9,
  'steel tower, bracing': 92.8,
  'San Francisco anchorage, front': 60.1,
  'San Francisco anchorage, sides': 99.0,
  'San Francisco anchorage, top': 99.5,
  'Yerba Buena anchorage, front': 76.5,
  'Yerba Buena anchorage, sides': 94.7,
  'Yerba Buena anchorage, top': 100.0
};

const LOOKS: readonly Look[] = [
  ...towerChecks,
  ...w4Checks,
  ...cableChecks,
  ...ropeChecks,
  ...trussChecks,
  ...endChecks
];

const whole: Pair = [-1810, 1520];
const LAND: Pair = [-1810, -1446.2];
/** BB 3: from there on the road's edge steps in, to make room for the cable. */
const ROOM_X = -1463.3;
const BAY: readonly Pair[] = [
  [-1446.2, -24.6],
  [24.6, 1520]
];
const MASKS: readonly Mask[] = [
  ...[[LAND[0], ROOM_X] as Pair, ...BAY].map((u): Mask => ({
    why: 'the slabs, their barriers and floor beams',
    u,
    v: [-11.15, 11.15],
    overRoad: [-1, 1.3]
  })),
  ...(
    [
      [0, 9.7],
      [10.6, 11.15]
    ] as Pair[]
  ).map((v): Mask => ({
    why: 'the slabs, their barriers and floor beams',
    u: [ROOM_X, LAND[1]],
    v,
    overRoad: [-1, 1.3],
    eachSide: true
  })),
  {
    why: 'the slabs, their barriers and floor beams',
    u: [-24.6, 24.6],
    v: [-8.9, 8.9],
    overRoad: [-2.3, 1.3]
  },
  {
    why: 'the slabs, their barriers and floor beams',
    u: whole,
    v: [-9.5, 9.5],
    overRoad: [-2.3, -1]
  },
  {
    why: 'the slabs, their barriers and floor beams',
    u: whole,
    v: [-9.5, 9.5],
    overRoad: [-10.3, -6.3]
  },
  // the lower road's barriers stand in the truss's plane
  ...BAY.map((u): Mask => ({
    why: 'the slabs, their barriers and floor beams',
    u,
    v: [-9.9, 9.9],
    overRoad: [-8.2, -6.3]
  })),
  {
    why: 'the slabs, their barriers and floor beams',
    u: LAND,
    v: [-11.05, 11.05],
    overRoad: [-8.7, -6.3]
  },
  { why: 'vehicles', u: whole, v: [-8.9, 8.9], overRoad: [1.3, 4.5] },
  { why: 'vehicles', u: whole, v: [-8.9, 8.9], overRoad: [-6.6, -3.5] },
  // BB "Leave out"; the light poles, the sign over W4 and W2's wharf are in no box
  ...(
    [
      [800, 917],
      [-1124, -1108],
      [-456, -441],
      [-96, -82],
      [356, 372],
      [1388, 1403]
    ] as Pair[]
  ).map((u): Mask => ({
    why: 'work platforms hung round the truss',
    u,
    v: [10.55, 14],
    overRoad: [-12, -3.5],
    eachSide: true
  })),
  { why: 'a barge at W4', u: [-42, -15], v: [-30, -21.95], z: [2, 9] },
  ...TOWERS.flatMap(({ x, platform, strut }): Mask[] => {
    const over = ([low, high]: Pair): Pair => [platform + low, platform + high];
    const sides = (near: number, far: number, v: Pair, h: Pair, why: string): Mask[] =>
      [onSide([near, far], 1), onSide([near, far], -1)].map(([from, to]) => ({
        why,
        u: [x + from, x + to],
        v,
        z: over(h),
        eachSide: true
      }));
    const why = "walks, rails and lamps on the towers' tops";
    return [
      {
        why: 'walks round the legs at the roads',
        u: about(x, 4.7),
        v: [10.6, 15],
        overRoad: [-2.1, 1.4],
        eachSide: true
      },
      {
        why: 'walks round the legs at the roads',
        u: about(x, 4.7),
        v: [10.6, 15],
        overRoad: [-7.4, -6.2],
        eachSide: true
      },
      ...sides(1.6, 4, [0, 8.6], [-1.6, 8.2], why),
      ...sides(2.6, 4, [8.6, 12.6], [3.9, 5], why),
      ...sides(2.6, 4, [8.6, 12.6], [-0.5, 0.5], why),
      { why, u: about(x, 4), v: [11.6, 12.6], z: over([-0.5, 0.5]), eachSide: true },
      { why, u: about(x, 4), v: [1.3, 12.6], z: over([6.85, 8.2]), eachSide: true },
      { why, u: about(x, 4), v: [0, 1.3], z: over([7.85, 9.3]), eachSide: true },
      // a second echo comes late, and seems to lie inside what threw it back
      { why: 'late echoes inside the piers', u: about(x, 6), v: [-17, 17], z: [2, 9.3] },
      {
        why: 'late echoes inside the piers',
        u: about(x, 6),
        v: [9.4, 16],
        z: [9.3, 11.2],
        eachSide: true
      },
      {
        why: 'inside the strut over a pier, seen through its open sides',
        u: about(x, 0.95),
        v: [-9.4, 9.4],
        z: [strut - 0.2, strut + 3.35]
      }
    ];
  }),
  ...BASES.map(({ x }): Mask => ({
    why: "lamps at the corners of the piers' bases",
    u: about(x, 13),
    v: [20, 24.4],
    z: [7.9, 13.3],
    eachSide: true
  })),
  // BB 8: the fenders are three rows of beams, of which the model has the outer one as a wall
  ...BASES.flatMap(({ x, sides, rows }) =>
    [[0, 18] as Pair, ...steps([18, 28], 0.25)].map(([from, to]): Mask => {
      // 0.35 in from the outer row, and as much where that turns in to the tip
      const half = heightOn(rows, to) - (to > 18 ? 0.6 : 0.35);
      const middle = x + (sides[0] + sides[1]) / 2;
      return {
        why: "between the rows of the bases' fenders",
        u: about(middle, half),
        v: [from, to],
        z: [2, 5.5],
        eachSide: true
      };
    })
  ),
  {
    why: "between the rows of the bases' fenders",
    u: [-35.7, 35],
    v: [-20.8, 21.1],
    z: [2, 5.5]
  },
  ...(
    [
      [-397.5, -387.5],
      [-371.3, -361.5]
    ] as Pair[]
  ).map((u): Mask => ({
    why: 'gangways over the base of W3',
    u,
    v: [6.8, 10.9],
    z: [5.95, 9],
    eachSide: true
  })),
  {
    why: 'the rail of the road at Yerba Buena',
    u: [1449, 1478],
    v: [11, 12.7],
    overRoad: [0.3, 1.3]
  },
  {
    why: "rails and lamps on W4's walls",
    u: [-25, 25],
    v: [8.8, 12.4],
    z: [85.6, 87],
    eachSide: true
  },
  {
    // 0.15 deep in the scan, and past the limit only as the walls are built 0.21 out
    why: "the groove under the coping of W4's walls, 0.15 deep, behind walls built 0.21 out",
    u: [-23, 23],
    v: [10.4, 11.05],
    z: [83, 84.1],
    eachSide: true
  },
  { why: 'a sign on the wall of W4', u: [-14, -7], v: [-14, -11.42], z: [81.3, 84.4] },
  {
    why: 'walks on brackets outside the San Francisco anchorage',
    u: [-1734, -1719.5],
    v: [13.25, 17],
    z: [42.8, 45],
    eachSide: true
  },
  {
    why: 'trees beside the Yerba Buena anchorage',
    u: [1439, 1461.4],
    // the wall's own face is at 14.85, and nearer over z 42.5
    v: [14.95, 19],
    z: [35, 57]
  },
  { why: 'trees beside the Yerba Buena anchorage', u: [1461.4, 1478], v: [16.6, 19], z: [40, 58] },
  { why: 'trees beside the Yerba Buena anchorage', u: [1461, 1478], v: [12.8, 19], z: [54.9, 58] },
  {
    why: 'trees beside the Yerba Buena anchorage',
    u: [1452, 1460],
    v: [-19, -15.1],
    z: [38, 46]
  },
  {
    why: 'a pipe along the Yerba Buena anchorage',
    u: [1438.5, 1461.5],
    v: [-17.5, -14.4],
    z: [46.3, 48.1]
  },
  {
    why: 'a pipe along the Yerba Buena anchorage',
    u: [1461.5, 1478],
    v: [-17.5, -16.55],
    z: [45.7, 47.8]
  },
  // half a metre to each side: between them a cable built too high would show
  ...CABLES.filter(({ name }) => name !== 'on land').flatMap((cable) =>
    alongCable(cable, 0.5, [0.7, 1.9]).flatMap(({ u, z }) =>
      (
        [
          [9.06, 9.81],
          [10.31, 11.06]
        ] as const
      ).map((v): Mask => ({ why: 'hand ropes', u, v, z, eachSide: true }))
    )
  )
];

/** Sizes of the table that are fitted to the model or the map, not read: what each stands for. */
const BUILT_OFF: Readonly<Record<string, string>> = {
  w4Walls:
    'their outer sides at 11.33, 0.21 and 0.14 outside the scan, to hide the edge of the drawn road; ' +
    '0.38 outside in the last 1.3 m at each end, which is not checked',
  bracingEnds: 'the ends of the bars, inside the legs',
  strutEnds: 'inside the legs',
  topStrutEnds: 'inside the legs',
  pierFoot: 'under the sea',
  cableStations: "the lengths of the cables' straight pieces",
  landCableStations: "the lengths of the cables' straight pieces, on land",
  landCableEnd: 'inside the San Francisco anchorage',
  trussJoints: "where the truss's chords have a joint of their own",
  w1TopInside:
    'at 10.98, inside the edge of the drawn road, 11.02 on one side; 11.1 to 11.25 in the scan',
  w1WallEnds: 'inside the shafts, and the top of the beam inside the drawn lower road',
  w1SaddleFoot: 'inside the drawn upper road',
  landFeet: 'under the ground',
  landTrussEnds: "0.1 into the anchorage's wall; -1705 in the scan",
  steelTowerHeads: "run up 0.2 into the land truss's chord",
  steelTowerBarEnds: 'inside the legs',
  sfFit: 'inside the body and the drawn roads',
  ybFit: 'inside the body and the drawn roads'
};

/** A wall's foot, from `least` up to where `overGround` begins, and a little over. */
const inGround = (x: Pair, v: Pair, least: number, ground: readonly Pair[]): Omit<Mask, 'why'>[] =>
  steps(x, 2).map((u) => ({
    u,
    v,
    z: [least, Math.max(heightOn(ground, u[0]), heightOn(ground, u[1])) + 1.8]
  }));

/**
 * Where a checked part's faces are in none of its boxes, and why. As tight as the part: one built
 * past its boxes and these is a fault.
 */
const UNLOOKED: readonly Unlooked[] = [
  ...TOWERS.flatMap(({ name, x, plate, strut, road }): Unlooked[] => [
    {
      why: 'the ends, at the legs',
      parts: [`${name} bracing`],
      u: about(x, 1.35),
      v: [9.4, 10.5],
      z: [road + 4.4, road + 32.2],
      eachSide: true
    },
    {
      why: 'the ends, at the legs',
      parts: [`${name} bracing`],
      u: about(x, 1.35),
      v: [7.4, 9.1],
      z: [road + 70.5, road + 71.8],
      eachSide: true
    },
    {
      why: 'the ends, at the legs',
      parts: [`${name} lower bracing`],
      u: about(x, 1.35),
      v: [9.9, 11.8],
      z: [strut - 0.1, plate + 0.5],
      eachSide: true
    },
    {
      why: 'between the legs under the lower road: not seen, and built where the bars would meet',
      parts: [`${name} lower bracing`],
      u: about(x, 1.35),
      v: [-11.2, 11.2],
      z: [name === 'W2' ? 32.9 : 39.6, road - 8.6]
    }
  ]),
  ...TOWERS.filter(({ name }) => name !== 'W2').map(({ name, x }): Unlooked => ({
    why: 'under the water',
    parts: [`${name} pier`],
    u: about(x, 17),
    v: [-28.9, 28.9],
    z: [-11, 2]
  })),
  {
    why: 'under the water and the wharf',
    parts: ['W2 pier'],
    u: about(-1083.7, 7.6),
    v: [-18.3, 18.3],
    z: [-11, 4.4]
  },
  { why: 'under the water', parts: ['W4 base'], u: [-36.6, 35.9], v: [-21.9, 21.9], z: [-11, 2] },
  ...(
    [
      [-28, -24.5],
      [24.5, 28]
    ] as Pair[]
  ).map((u): Unlooked => ({
    why: 'the ends between the pylons, over z 40: a guess',
    parts: ['W4 body'],
    u,
    v: [-5.1, 5.1],
    z: [40, 69.1]
  })),
  {
    why: 'the inner sides under the upper road, thinly seen',
    parts: ['W4 walls'],
    u: [-24.7, 24.7],
    v: [9, 9.2],
    z: [70.4, 79.7],
    eachSide: true
  },
  ...(
    [
      [-24.7, -22.9],
      [22.9, 24.7]
    ] as Pair[]
  ).map((u): Unlooked => ({
    why: 'their ends, built 0.38 out with the rest',
    parts: ['W4 walls'],
    u,
    v: [9, 11.5],
    z: [70.4, 84.7],
    eachSide: true
  })),
  {
    why: 'the last of their foot, under the ledge',
    parts: ['W4 walls'],
    u: [-24.7, 24.7],
    v: [11.3, 11.5],
    z: [70.4, 70.6],
    eachSide: true
  },
  ...SIDES.flatMap(({ name }): Unlooked[] => {
    const parts = [`${name} cable`];
    const v: Pair = [9.6, 10.5];
    const at = (why: string, u: Pair, z: Pair): Unlooked => ({
      why,
      parts,
      u,
      v,
      z,
      eachSide: true
    });
    return [
      at('at the San Francisco anchorage', [-1695, -1693], [12.4, 13.6]),
      ...alongCable({ ...CABLES[0], x: [-1561, -1451] }, 10, [-0.6, 0.6]).map(({ u, z }) =>
        at('under the land truss and up through the road: seen from one side only', u, z)
      ),
      at('on the saddle of W1', [-1443.6, -1437.4], [55, 56.7]),
      ...[-1087.5, -375.8, 375.5].map((u) => at('at a tower', [u, u + 0.2], [137.5, 152.8]))
    ];
  }),
  ...SIDES.flatMap(({ name, side }) =>
    ROPES.flatMap(({ x, z, road, cable, short }): Unlooked[] => {
      const at = (why: string, height: Pair): Unlooked => ({
        why,
        parts: [`${name} ropes`],
        // the bar is 0.228 wide
        u: about(x, 0.2),
        v: onSide([9.91, 10.21], side),
        z: height
      });
      const [foot, head] = [road - 0.9, cable + 0.2];
      return short
        ? [at('those so short that vehicles and hand ropes hide them', [foot, head])]
        : [
            at('the feet, beside the road', [foot, z[0]]),
            at('the heads, by the cable', [z[1], head])
          ];
    })
  ),
  {
    why: 'in the ground',
    parts: ['W1'],
    u: [-1447.1, -1434.1],
    v: [-15.8, 15.8],
    z: [-1.5, 4.6]
  },
  {
    why: 'the wall between the shafts, and what is under the roads: drawing',
    parts: ['W1'],
    u: [-1444.4, -1436.4],
    v: [-10.95, 10.95],
    z: [4.6, 55.5]
  },
  ...[-1588.3, -1559.1].flatMap((x): Unlooked[] => [
    {
      why: 'the footings, in the ground',
      parts: ['steel tower'],
      u: about(x, 2.2),
      v: [9.4, 13.8],
      z: [0, 6.5],
      eachSide: true
    },
    {
      why: "the heads, at the truss's chord",
      parts: ['steel tower'],
      u: about(x, 0.9),
      v: [10.7, 12],
      z: [38.2, 39],
      eachSide: true
    },
    {
      why: 'the upper half of the bars across, and the struts over them: a guess',
      parts: ['steel tower bracing'],
      u: about(x, 0.5),
      v: [-10.8, 10.8],
      z: [24.8, 39]
    }
  ]),
  ...SIDES.flatMap(({ name, side }): Unlooked[] => [
    ...[
      ...inGround([-1747.5, -1730], onSide([14.2, 16.5], side), -1, SF_GROUND[name]),
      ...inGround([-1730, -1692.9], onSide([13.9, 15], side), -1, SF_GROUND[name])
    ].map((mask) => ({ ...mask, why: 'in the ground', parts: ['San Francisco anchorage'] })),
    ...[
      ...inGround([1429.4, 1439.4], onSide([6.6, 15], side), 18.5, YB_GROUND[name]),
      ...inGround([1438.4, 1461.5], onSide([13, 15], side), 18.5, YB_GROUND[name]),
      ...inGround([1461.5, 1476.6], onSide([14.4, 16.9], side), 18.5, YB_GROUND[name])
    ].map((mask) => ({ ...mask, why: 'in the ground', parts: ['Yerba Buena anchorage'] }))
  ]),
  {
    why: 'the rear, against the hill',
    parts: ['San Francisco anchorage'],
    u: [-1747.5, -1746.1],
    v: [-16.4, 16.4],
    z: [-1, 45.5]
  },
  {
    why: 'the foot of the front, in the ground',
    parts: ['San Francisco anchorage'],
    u: [-1705, -1693.1],
    v: [-14, 14],
    z: [-1, 6.4]
  },
  {
    why: 'inside, round the lower road',
    parts: ['San Francisco anchorage'],
    u: [-1735, -1704.3],
    v: [-13.45, 13.45],
    z: [34.6, 45.6]
  },
  {
    why: 'the rear, against the hill',
    parts: ['Yerba Buena anchorage'],
    u: [1476.3, 1476.6],
    v: [-16.8, 16.8],
    z: [18.5, 54]
  },
  {
    why: 'in the ground',
    parts: ['Yerba Buena anchorage'],
    u: [1431, 1437],
    v: [-15, 15],
    z: [26, 31]
  },
  {
    why: 'the wall between the pylons: drawing',
    parts: ['Yerba Buena anchorage'],
    u: [1434, 1438.4],
    v: [-13.1, 13.1],
    z: [18.5, 55.5]
  },
  {
    why: 'inside, round the lower road',
    parts: ['Yerba Buena anchorage'],
    u: [1438.2, 1476.6],
    v: [-9.9, 9.9],
    z: [46.1, 53.6]
  },
  {
    why: 'the front of the wider part, in the hill and beside the walk',
    parts: ['Yerba Buena anchorage'],
    u: [1461.4, 1461.8],
    v: [-16.5, 16.5],
    z: [42, 53.6]
  },
  {
    why: 'the top of the wider part under the walk',
    parts: ['Yerba Buena anchorage'],
    u: [1474, 1476.6],
    v: [11.4, 15.9],
    z: [53.4, 53.6]
  }
];
const NOT_CHECKED: Readonly<Record<string, string>> = {
  ...Object.fromEntries(guesses().map((name) => [name, 'a guess'])),
  'how many ropes a group has, and how thick': 'one bar stands for the four of the scan',
  // no check looks at 83 groups a side; of 13, no more than 2 m high, the road's mask hides all
  'the ropes under about 7 m, near the low points':
    'hidden by vehicles and hand ropes: a group left out is not told, nor one under 2 m that is moved',
  'a few points under the lowest X of every tower':
    'not identified; in no box in the middle, counted in the boxes by the legs (|v| 7.5 to 9.5)',
  "truss's top chord": 'hidden by the slab',
  'crossings under the lower road': 'worked out from the bars under them, not seen',
  "legs' inner faces under the road": 'thinly seen',
  'W6 lower bracing': 'thin in the scan',
  'land cables from X -1561 to -1451': 'under the truss and in the road, seen from one side only',
  "W1's cable bent, wall and beam": 'from the drawings, under the roads',
  "W4's inner sides between the roads": 'thinly seen'
};

export const BAY_BRIDGE_WEST: FittedBridge = {
  structure: 'bay-bridge-west',
  mesh: bayBridgeWest,
  roadZ,
  // BB "Frame": the axis bears 40.3652
  frame: { at: [-122.3778393, 37.7981885], turnDeg: 49.6348 },
  // the axis from X -1800 to 1620
  scan: {
    line: [
      [-122.3910737, 37.7858313],
      [-122.3659246, 37.8093087]
    ],
    reachM: 70
  },
  trusses: ['truss', 'land truss'],
  // The edges are 11.1 and 9.3 from the road's own line, give or take 0.05. That line lies up to
  // 0.19 south-east of the axis at mid-bridge and on it at the ends: the pipeline lays a run's
  // stations on a line straight in metres, and `pointAt` (pipeline/lib/decks/polyline.ts) puts them
  // back on one straight in degrees.
  roads: [
    {
      name: 'upper road',
      holds: ({ rule }) => rule === 'measured',
      count: 1,
      z: roadZ,
      range: [-1700, 1430],
      offM: 0.2,
      edge: [10.9, 11.3]
    },
    {
      name: 'lower road',
      holds: ({ rule }) => rule === 'lower',
      count: 1,
      z: (x) => roadZ(x) - LOWER_M,
      range: [-1700, 1430],
      offM: 0.2,
      edge: [9.1, 9.5]
    }
  ],
  readings: [{ road: 'lower road', at: LOWER_ROAD, offM: 0.2 }],
  checks: checksOf(LOOKS, SEEN),
  masks: MASKS,
  unlooked: UNLOOKED,
  builtOff: BUILT_OFF,
  notChecked: NOT_CHECKED
};
