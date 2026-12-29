// Every size of the Golden Gate model, with where it comes from. Metres in the bridge's frame
// (GG "Frame"): u along the axis, north positive; v across, west positive; z NAVD88. GG and PUB
// are golden-gate.md and published.md in docs/superpowers/design/2026-12-29-bridge-models/; SK is
// the throwaway sketch beside them, so a number only it has is a guess.
import type { Pair } from './parts';

export interface Sized {
  source: 'scan' | 'drawing' | 'decks' | 'fit' | 'guess';
  from: string;
}

/** A rectangle of a leg's stepped cross: |du| <= du, |v| from v0 to v1. */
interface Step {
  du: number;
  v0: number;
  v1: number;
  /** A step that ends above its row slopes from the first height to the second. */
  slope?: Pair;
}

/** A row of the leg table, over z. */
export interface LegRow {
  z: Pair;
  core: Step;
  middle?: Step;
  outer?: Step;
}

/** A row of the base: the inner edges of its two steps are in `legBaseInner`. */
export interface BaseRow {
  z: Pair;
  core: Step;
  middle: Omit<Step, 'v0'>;
  outer: Omit<Step, 'v0'>;
}

export interface Strut {
  bottom: number;
  topMiddle: number;
  topAtLegs: number;
  webDu: number;
  flangeDu: number;
  /** The |v| where the top steps up, in equal rises. */
  stepsAt: readonly number[];
  /** Under it, one of the two: the points, (|v|, z), or only the ranges they lie in. */
  haunch?: readonly Pair[];
  haunchWithin?: { v: Pair; z: Pair };
}

const line: readonly Pair[] = [
  [-1304, 56.79],
  [-1210, 59.97],
  [-1140, 62.06],
  [-1090, 63.18],
  [-994, 66.07],
  [-860, 69.8],
  [-776, 71.97],
  [-632, 75.2],
  [-592, 75.69],
  [-430, 78.35],
  [-336, 79.65],
  [-208, 80.86],
  [-90, 81.46],
  [0, 81.65],
  [106, 81.61],
  [156, 81.43],
  [226, 80.95],
  [344, 79.75],
  [444, 78.44],
  [606, 75.59],
  [632, 75.27],
  [808, 71.28],
  [982, 66.47],
  [1012, 65.9],
  [1040, 66.03],
  [1086, 66.8],
  [1344, 72.25],
  [1406, 73.79]
];

const baseRow: BaseRow = {
  z: [13.3, 20.4],
  core: { du: 8, v0: 11.2, v1: 16.35 },
  middle: { du: 4.8, v1: 17.4 },
  outer: { du: 2.7, v1: 18.5 }
};

const upperRows: readonly LegRow[] = [
  {
    z: [21.3, 121.6],
    core: { du: 6.92, v0: 12.07, v1: 15.3 },
    middle: { du: 3.74, v0: 11.03, v1: 16.36 },
    outer: { du: 1.6, v0: 10, v1: 17.42 }
  },
  {
    z: [122.5, 161.4],
    core: { du: 5.86, v0: 12.07, v1: 15.34 },
    middle: { du: 2.65, v0: 11, v1: 16.42 },
    outer: { du: 1.6, v0: 10, v1: 17.44, slope: [162.4, 163.2] }
  },
  {
    z: [162.2, 193.8],
    core: { du: 4.79, v0: 12.07, v1: 15.36 },
    middle: { du: 2.66, v0: 11.05, v1: 16.43, slope: [194.6, 195.4] }
  },
  {
    z: [194.6, 223.7],
    core: { du: 3.73, v0: 12.07, v1: 15.36 }
  }
];

const struts: readonly Strut[] = [
  {
    bottom: 110,
    topMiddle: 121.1,
    topAtLegs: 122.4,
    webDu: 2.3,
    flangeDu: 2.55,
    stepsAt: [5.5, 8, 9.5],
    haunch: [
      [5.5, 109],
      [7.3, 106],
      [8.5, 103],
      [8.8, 100],
      [9.2, 94]
    ]
  },
  {
    bottom: 149.6,
    topMiddle: 160.2,
    topAtLegs: 161.5,
    webDu: 2.3,
    flangeDu: 2.55,
    stepsAt: [5.5, 8, 9.5],
    haunch: [
      [6, 148.6],
      [8, 147.5],
      [9, 145],
      [9.3, 142]
    ]
  },
  {
    bottom: 183.3,
    topMiddle: 192.5,
    topAtLegs: 193.7,
    webDu: 2.2,
    flangeDu: 2.3,
    stepsAt: [5.5, 8, 9.5],
    haunchWithin: { v: [10.2, 12], z: [178, 181] }
  },
  {
    bottom: 214.4,
    topMiddle: 222.7,
    topAtLegs: 223.7,
    webDu: 2.2,
    flangeDu: 2.3,
    stepsAt: [7.5, 11],
    haunchWithin: { v: [11.4, 12], z: [207, 212] }
  }
];

// (du, v) from the middle of the pier, in its own measure: it is scaled to the half sizes
const pierOutline: readonly Pair[] = [
  [10, -16.5],
  [10, 16.5],
  [7.5, 18.6],
  [4.6, 18.8],
  [3.8, 20.7],
  [-3.8, 20.7],
  [-4.6, 18.8],
  [-7.5, 18.6],
  [-10, 16.5],
  [-10, -16.5],
  [-7.5, -18.6],
  [-4.6, -18.8],
  [-3.8, -20.7],
  [3.8, -20.7],
  [4.6, -18.8],
  [7.5, -18.6]
];

// one quarter of the ring, (|du|, |v|), from the side to the tip
const fenderOuter: readonly Pair[] = [
  [23.5, 0],
  [23.5, 10],
  [22.9, 20],
  [21.6, 25],
  [19.5, 30],
  [15.8, 35],
  [10.8, 40],
  [6.3, 43],
  [0, 45.3]
];
const fenderInner: readonly Pair[] = [
  [20.6, 0],
  [20.7, 10],
  [19.7, 20],
  [18.5, 25],
  [15.7, 30],
  [11.5, 35],
  [4.9, 40]
];

// GG 5c "Centre line of the drawn deck", (u, v)
const viaductLine: readonly Pair[] = [
  [-1300, -55.19],
  [-1280, -43.84],
  [-1260, -33.23],
  [-1240, -23.65],
  [-1220, -16.07],
  [-1200, -10.02],
  [-1180, -5.4],
  [-1160, -2.2],
  [-1140, -0.41],
  [-1120, 0.03],
  [-1100, -0.13],
  [1100, -0.05],
  [1120, -0.05],
  [1140, -0.08],
  [1160, 0.08],
  [1180, 0.29],
  [1200, 0.43],
  [1220, 0.83],
  [1240, 2.24],
  [1260, 4.89],
  [1280, 8.61],
  [1300, 13.57]
];

/** Two of a group's legs, the south one first: (u, v). */
type LegPair = readonly [south: Pair, north: Pair];

// GG 5c "South legs", the centres, from the south: the third, B, A
const southBents: readonly { west: LegPair; east: LegPair }[] = [
  {
    west: [
      [-1252.74, -18.57],
      [-1244.38, -15.12]
    ],
    east: [
      [-1245.21, -35.18],
      [-1239.07, -32.64]
    ]
  },
  {
    west: [
      [-1193.62, 1.05],
      [-1184.79, 3.01]
    ],
    east: [
      [-1188.18, -16.41],
      [-1182.3, -15.12]
    ]
  },
  {
    west: [
      [-1147.12, 8.34],
      [-1138.48, 9.04]
    ],
    east: [
      [-1144.49, -9.72],
      [-1138.55, -9.25]
    ]
  }
];

// GG 5c, span ends of the north's middle and east trusses; the tops of the cross-members, GG 5b
const northBents: readonly { middle: LegPair; east: LegPair; crossTops: readonly number[] }[] = [
  {
    middle: [
      [1142.93, 6.95],
      [1158.12, 6.95]
    ],
    east: [
      [1142.93, -8.3],
      [1158.12, -8.3]
    ],
    crossTops: [25, 31.6, 38, 44.5, 50.9, 57.4]
  },
  {
    middle: [
      [1211.44, 6.95],
      [1226.79, 6.95]
    ],
    east: [
      [1211.44, -8.3],
      [1226.79, -8.3]
    ],
    crossTops: [23.3, 30.5, 37.5, 44.7, 51.7, 58.8]
  },
  {
    middle: [
      [1276.41, 13.13],
      [1291.14, 16.66]
    ],
    east: [
      [1279.79, -1.71],
      [1294.6, 1.71]
    ],
    crossTops: [27.7, 34.2, 40.6, 47.2, 53.6, 60.1]
  }
];

// GG 5c "Joints of the west truss", to where the model ends; a list a span
const northWestJoints: readonly (readonly Pair[])[] = [
  [
    [1142.93, 14.35],
    [1150.58, 14.35],
    [1158.12, 14.35]
  ],
  [
    [1158.12, 14.35],
    [1165.8, 14.35],
    [1173.37, 14.35],
    [1181.07, 14.35],
    [1188.63, 14.35],
    [1196.26, 14.35],
    [1203.96, 14.35],
    [1211.44, 14.35]
  ],
  [
    [1211.44, 14.35],
    [1219.19, 14.35],
    [1226.78, 14.35]
  ],
  [
    [1226.78, 14.35],
    [1231.48, 14.95],
    [1239.08, 15.93],
    [1246.57, 16.89],
    [1254.15, 17.87],
    [1261.75, 18.85],
    [1269.32, 19.82],
    [1274.43, 20.45]
  ],
  [
    [1274.43, 20.45],
    [1282.01, 22.2],
    [1289.6, 23.96]
  ]
];

export const SIZES = {
  road: { source: 'decks', from: 'GG "Frame": mean of the two drawn carriageways', line },
  towers: { source: 'scan', from: 'GG "Frame"', u: 640.21 },
  legs: {
    source: 'scan',
    from: 'GG 1',
    base: baseRow,
    rows: upperRows,
    // row 4's middle step starts farther out above this
    innerStepStops: { z: 178, v0: 12.07 }
  },
  legBaseInner: {
    source: 'guess',
    from: 'SK; GG 1 gives no inner edge for the base steps',
    middle: 10.4,
    outer: 9.3
  },
  collars: {
    source: 'scan',
    from: 'GG 1',
    proud: 0.5,
    z: [
      [126.5, 127.9],
      [166.5, 168]
    ] as readonly Pair[]
  },
  caps: {
    source: 'scan',
    from: 'GG 1',
    block: { du: 4.4, v: [11.5, 16] as Pair, z: [223.7, 225.1] as Pair },
    housing: { z: [225.1, 227.4] as Pair },
    lightTop: 230.2
  },
  capHousing: {
    source: 'guess',
    from: 'SK: the plan of the cable housing; its heights are in caps',
    foot: { du: 3.2, v: [12.6, 14.9] as Pair },
    head: { du: 1.2, v: [13, 14.5] as Pair }
  },
  lightPlan: { source: 'guess', from: 'SK', du: 0.4, v: [13.4, 14.1] as Pair },
  lightFoot: { source: 'fit', from: 'inside the cable housing, so the two meet', z: 227 },
  struts: { source: 'scan', from: 'GG 1', rows: struts },
  strutFlanges: {
    source: 'guess',
    from: 'SK: depth of the flanges, |v| the struts and haunches end at',
    deep: 0.9,
    endsAt: 12.1
  },
  haunchPairing: {
    source: 'guess',
    from: 'SK; GG 1 gives struts 3 and 4 ranges only: the haunch is high at its inner |v|',
    highAtInner: true
  },
  haunchWidth: { source: 'guess', from: 'SK; the haunch points are in struts (GG 1)', du: 1.6 },
  bracing: {
    source: 'drawing',
    from: 'PUB P4: the heights and two X panels',
    strutsAt: [72.2, 47.7, 23.2]
  },
  bracingCrossEnds: { source: 'scan', from: 'GG 1: the leg centres', v: 13.7 },
  bracingStrutEnds: { source: 'guess', from: 'fit: inside the leg, past its middle step', v: 12.1 },
  bracingMembers: {
    source: 'guess',
    from: 'SK',
    strut: { along: 3.4, deep: 2.4 },
    cross: { along: 3, deep: 1.9 }
  },
  platform: { source: 'scan', from: 'GG 1', du: 11.5, underside: 64.9 },
  platformWidth: { source: 'guess', from: 'SK: |v| of the platform', v: 18.5 },
  platformTop: { source: 'guess', from: 'thickness from SK', top: 66.2 },
  piers: {
    source: 'scan',
    from: 'GG 1',
    topHalf: { du: 9.9, v: 20.4 },
    footHalf: { du: 10.8, v: 21.2 },
    topZ: 13.2
  },
  pierOutline: {
    source: 'guess',
    from: 'SK: the points; GG 1 gives only the chamfer levels',
    points: pierOutline
  },
  pierFoot: {
    source: 'fit',
    from: 'the height taken for "at the water"; under the map sea, straight down',
    waterZ: 1,
    z: -11
  },
  fender: {
    source: 'scan',
    from: 'GG 1',
    outer: fenderOuter,
    inner: fenderInner,
    top: 4.43,
    hut: { du: [19.8, 23.3] as Pair, v: [-1, 3.5] as Pair, top: 17.1 }
  },
  fenderInnerTip: {
    source: 'guess',
    from: 'SK: the last two inner points',
    points: [
      [2.5, 41.4],
      [0, 42.4]
    ] as readonly Pair[]
  },
  footbridge: {
    source: 'guess',
    from: 'SK; GG 1 says only that it joins the pier at du -8',
    du: [-22, -8] as Pair,
    v: 1.5,
    z: [3.6, 4.4] as Pair
  },
  fenderFoot: { source: 'fit', from: 'under the map sea', z: -11 },
  cableCurve: {
    source: 'scan',
    from: 'GG 2 fits, the top of the cable: main by powers of u / towers.u, sides by powers of u',
    main: [84.97, 0.37, 139.91, -0.29, 2.91],
    south: [746.95, 1.0363, 3.52e-4],
    north: [744.9, -1.031, 3.488e-4]
  },
  cable: { source: 'scan', from: 'GG 2', v: 13.71 },
  cableWidth: { source: 'drawing', from: 'PUB STATS: 0.924 across', radius: 0.462 },
  cableEnds: {
    source: 'scan',
    from: 'GG 2: the side curves end at the pylons; then two points (u, z) of the straight centre',
    pylonU: 981,
    south: [
      [-992, 65],
      [-1091, 33.5]
    ] as readonly [Pair, Pair],
    north: [
      [992, 65.4],
      [1010, 59.6]
    ] as readonly [Pair, Pair]
  },
  cableHousingEnds: {
    source: 'guess',
    from: 'fit: 3 m on in the same line, to end inside S1 and the north housing',
    south: -1094,
    north: 1013
  },
  cableStations: {
    source: 'guess',
    from: 'equal steps of each side curve; the main span has a point at each rope spacing',
    sideSteps: 22
  },
  ropes: {
    source: 'scan',
    from: 'GG 3: main at spacing * i + offset, i up to mainLast each way; sides mirrored',
    spacing: 15.217,
    offset: -0.1,
    mainLast: 41,
    sideFirst: 656.2,
    sideSpacing: 15.2,
    sideCount: 20
  },
  ropeWidth: { source: 'drawing', from: 'PUB SEIS: a group of 4 ropes of 0.068', across: 0.272 },
  ropeFoot: { source: 'guess', from: 'SK: how far under the road a rope starts', below: 0.5 },
  truss: {
    source: 'scan',
    from: 'GG 4: chord faces |v| 13.3 and 14.35, top chord road -0.45 to -1.6, bottom -8.22 to -9.3',
    v: 13.83,
    topBelow: 1.03,
    bottomBelow: 8.76,
    chordAcross: 1.05,
    topDeep: 1.15,
    bottomDeep: 1.08
  },
  trussNodes: {
    source: 'scan',
    from: 'GG 3 and 4: half the rope spacings, a top node at each rope',
    mainSpacing: 7.6085,
    offset: -0.1,
    mainLast: 82,
    sideFirst: 656.2,
    sideSpacing: 7.6,
    sideLast: 42
  },
  trussEnds: {
    source: 'guess',
    from: 'SK; GG 4: ends at S2 and N1, about 11 short of each tower. North: N1 face at 982, GG 5b',
    main: 629.2,
    sideTower: 651.2,
    southPylon: 981.5,
    northPylon: 982.2
  },
  trussWeb: {
    source: 'guess',
    from: 'SK; GG 4 names posts and diagonals and gives no size',
    postAlong: 0.5,
    diagonalDeep: 0.75,
    across: 0.9
  },
  trussWestOut: {
    source: 'guess',
    from: 'fit to the drawn west walk: the top chord out to |v| outer between two main nodes k',
    outer: 14.62,
    fromNode: 12,
    toNode: 30
  },
  arch: {
    source: 'scan',
    from: 'GG 5: 13 panels, the tops of both chords from each end to the crown',
    v: 15.65,
    across: 0.9,
    firstU: -1090.05,
    panel: 7.5,
    lowerTops: [10.5, 24.4, 32.2, 37.6, 41.2, 43.5, 44.8],
    upperTops: [28.2, 34.7, 40, 43.6, 46.2, 48, 48.9]
  },
  archInner: { source: 'scan', from: 'GG 5; the inner ribs, as the outer in all else', v: 6.475 },
  archMembers: {
    source: 'guess',
    from: 'SK: depths along the rib, how far under the road the posts end, and a hair off their width',
    chordDeep: 1,
    postAcross: 0.86,
    postAlong: 0.6,
    diagonalDeep: 0.7,
    postsEndBelow: 8.9
  },
  archBars: {
    source: 'scan',
    from: 'GG 5: a letter a panel, south to north',
    arch: 'FFFFFFXRRRRRR',
    truss: 'RFRFRFXRFRFRF'
  },
  archEndPosts: {
    source: 'scan',
    from: 'GG 5: from and to at the south end; the north end mirrors it',
    outer: [-1090.42, -1089.37] as Pair,
    inner: [-1090.25, -1089.55] as Pair
  },
  archEndBars: {
    source: 'scan',
    from: 'GG 5: more bars of the south end panel as (u, z), run on into the chords; mirrored',
    outer: [
      [
        [-1089.9, 19.2],
        [-1082.55, 23.8]
      ],
      [
        [-1089.9, 18.85],
        [-1086.4, 17]
      ]
    ] as readonly (readonly Pair[])[],
    inner: [
      [
        [-1089.9, 39],
        [-1082.55, 34.7]
      ]
    ] as readonly (readonly Pair[])[]
  },
  archTruss: {
    source: 'scan',
    from: 'GG 5: tops of its chords',
    topBelow: 0.85,
    bottomBelow: 8.45
  },
  archTrussChord: { source: 'guess', from: 'SK', deep: 1 },
  archStruts: { source: 'guess', from: 'SK; GG 5 says where they are', side: 0.7 },
  archFeet: {
    source: 'scan',
    from: 'GG 5: the ledges the outer ribs stand on; the top falls to 8.2 at the edge',
    along: 2.1,
    outerV: 17.7,
    top: 9.3
  },
  archFeetUnseen: {
    source: 'guess',
    from: "the ledges' inner edge, |v| of those of the inner ribs, and where the end posts start",
    innerV: 13.6,
    innerRib: [5.4, 7.55] as Pair,
    postsFrom: 9
  },
  archFeetTop: {
    source: 'fit',
    from: '0.3 over the drawn ground at the ledges of S1, 9.38 at the highest',
    s1: 9.7
  },
  pylonS1: {
    source: 'scan',
    from: 'GG 5',
    u: [-1101.1, -1091.2] as Pair,
    outer: { z: [8, 62] as Pair, v: [18.6, 17.6] as Pair },
    low: { v: [14.5, 17.4] as Pair, top: 69.1 },
    middle: { innerV: 12.2, top: 70.9 },
    high: { u: [-1098.7, -1093.6] as Pair, v: [13.6, 16.2] as Pair, top: 72.6 }
  },
  pylonS2: {
    source: 'scan',
    from: 'GG 5; its opening is read below z 28',
    u: [-991.4, -981.3] as Pair,
    outer: { z: [8, 62] as Pair, v: [18.9, 17.6] as Pair },
    openV: 6,
    low: { v: [14.5, 17.4] as Pair, top: 72.3 },
    middle: { innerV: 12.2, top: 74.2 },
    high: { u: [-988.9, -983.8] as Pair, v: [13.6, 16.2] as Pair, top: 75.9 }
  },
  pylonSouthMiddle: {
    source: 'guess',
    from: 'SK: S1 solid below closedTo, S2 closed from openTo to closedTo; the shafts end there',
    s1: { closedTo: 61.6 },
    s2: { openTo: 40, closedTo: 64.6 }
  },
  pylonSouthMiddleBlock: {
    source: 'scan',
    from: 'GG 5: its outer |v|, and how far it stands in from the faces along u',
    outerV: 15.2,
    inset: 1.2
  },
  trussIntoS2: {
    source: 'fit',
    from: "GG 5: the truss's top chord runs on to the middle block of S2; 0.2 into it",
    toU: -982.7
  },
  pylonN1: {
    source: 'scan',
    from: 'GG 5b',
    u: [982, 991.1] as Pair,
    v: [11.8, 16.3] as Pair,
    lowerV: 17.5,
    lowerTop: 57,
    tops: [72.2, 74.1] as Pair
  },
  pylonN1Middle: {
    source: 'guess',
    from: 'SK: solid from side to side up to lowerTop, and between |v| to top',
    v: 4,
    top: 64.1
  },
  pylonN2: {
    source: 'scan',
    from: 'GG 5b',
    u: [1081.7, 1090.7] as Pair,
    v: [18.3, 23.4] as Pair,
    tops: [72.8, 74.7] as Pair
  },
  pylonNorthInner: {
    source: 'guess',
    from: 'SK: the plan of the higher blocks',
    n1: { u: [984, 989] as Pair, v: [13, 15.4] as Pair },
    n2: { u: [1083.7, 1088.7] as Pair, v: [19.4, 22.4] as Pair }
  },
  pylonN2Seat: {
    source: 'scan',
    from: 'GG 5b: the west half; the east half taken as it',
    v: 9,
    toU: 1091.4,
    top: 56.55,
    wallTop: 50.6
  },
  southHousing: {
    source: 'scan',
    from: 'GG 5: the west wall steps out south of stepU, to v at its top and foot',
    u: [-1200, -1101] as Pair,
    top: 27.55,
    westV: 16.9,
    stepU: -1159,
    stepped: { top: 21.4, foot: 22.5 },
    eastV: -17
  },
  southHousingRoof: {
    source: 'fit',
    from: 'over the drawn ground, which holds this roof too, to 28.2',
    top: 28.3
  },
  southHousingBlocks: {
    source: 'scan',
    from: 'GG 5: a block on each side against S1, its top as (u, z)',
    v: [12.2, 15.1] as Pair,
    tops: [
      [-1113.1, 29.3],
      [-1109.5, 29.3],
      [-1101, 31.9]
    ] as readonly Pair[]
  },
  northHousing: {
    source: 'scan',
    from: 'GG 5b: the leaning south face as (u, z)',
    v: 19.24,
    toU: 1082,
    face: [
      [998.5, 34],
      [1011.6, 63]
    ] as readonly [Pair, Pair],
    ledge: { fromU: 1048, v: 22.9, top: 50.7 }
  },
  northHousingTop: { source: 'fit', from: 'under the road, 0.3 under the drawn slab', below: 1.8 },
  northWalls: {
    source: 'scan',
    from: 'GG 5b: the outer face of both, to z 63 in the west',
    v: 11.63
  },
  northWallsUnseen: {
    source: 'guess',
    from: 'how thick they are, and how far they run on into N1 and the housing',
    thick: 1,
    into: 1
  },
  northWallsTop: {
    source: 'fit',
    from: "under the road, just under the housing's top; the scan has the west one to 3 under",
    below: 1.85
  },
  landFeet: {
    source: 'fit',
    from: 'every foot this far under the ground at its part (GG 5, 5b, 5c)',
    under: 5,
    ground: {
      s1: 8,
      s2: 5,
      southHousing: 8,
      n1: 24,
      n2: 20,
      northHousing: 20,
      northWalls: { west: 55.2, east: 33 },
      southLegs: [39.9, 27.47, 27.55],
      northLegs: 14
    }
  },
  viaductLine: {
    source: 'decks',
    from: 'GG 5c: midway between the outer edges of the drawn carriageways',
    points: viaductLine
  },
  southLegs: { source: 'scan', from: 'GG 5c; the third is weak but its SW leg', bents: southBents },
  southTrussWest: {
    source: 'scan',
    from: 'GG 5c, on the chord: span ends at the third, B and A; the east truss is on its legs',
    third: [
      [-1252.74, -18.57],
      [-1244.4, -15.05]
    ] as LegPair,
    b: [
      [-1193.66, 1.21],
      [-1184.86, 3.29]
    ] as LegPair,
    aNorth: [-1138.48, 9.21] as Pair
  },
  southTrussAtA: {
    source: 'guess',
    from: 'GG 5c: the west chord over the south leg of A',
    west: [-1147.13, 8.52] as Pair
  },
  southTrussEnd: {
    source: 'drawing',
    from: 'GG 5c: 38.10 from A, PUB; inside the face of S1',
    west: [-1100.38, 9.27] as Pair,
    east: [-1100.38, -9.33] as Pair
  },
  southTrussHeights: {
    source: 'scan',
    from: 'GG 5c, west, from the third to S1: the top chord weak; the east truss as it, a guess',
    topTop: 1.3,
    bottomTop: [9.05, 9.05, 9.05, 9.05, 8.8, 8.8, 8.8],
    bottomFoot: [9.3, 9.3, 9.2, 9.2, 9.1, 9.1, 9.1]
  },
  southTrussTopFoot: { source: 'guess', from: 'GG 5c: as deep as the north', below: 1.9 },
  southChord: { source: 'scan', from: 'GG 5c, the bottom chord', across: 0.95, deep: 0.3 },
  southWeb: {
    source: 'guess',
    from: 'GG 5c: the top chord as wide as the bottom one, posts and diagonals as the north',
    topAcross: 0.95,
    post: 0.65,
    diagonal: 0.35
  },
  southTrussBars: {
    source: 'guess',
    from: 'GG 5c: a letter a panel, south to north, from the third north leg to S1',
    spans: ['RFFXRRF', 'X', 'RFXRF', 'X', 'RFXRF']
  },
  southTrussLastBar: {
    source: 'scan',
    from: 'GG 5c: over the third leg one bar and no bottom chord; the east one as the west',
    bar: 'F'
  },
  southLegMembers: {
    source: 'scan',
    from: 'GG 5c "Sizes of the members": along or high as read, the depth behind a guess',
    leg: 0.8,
    cross: 0.3,
    bar: 0.3
  },
  southBracing: {
    source: 'scan',
    from: 'GG 5c: tops of the cross-members and where the X bars cross; the third, B, A',
    bents: [
      { tops: [42.4, 47.4], crossings: [44.9] },
      { tops: [29.3, 36.1, 42.8, 49.6], crossings: [32.9, 39.6, 46.4] },
      { tops: [29.3, 36.5, 43.7], crossings: [33.1, 40.3] }
    ]
  },
  southBracingUnseen: {
    source: 'guess',
    from: 'GG 5c: the top of A; three sides of the third are taken as its west one',
    a: { top: 50.9, crossing: 47.5 }
  },
  northLegs: {
    source: 'scan',
    from: 'GG 5b and 5c; the first two west pairs stand at the u of the others',
    westV: 14.3,
    bents: northBents
  },
  northThirdWestLegs: {
    source: 'guess',
    from: "GG 5b has their corners only; the centres are what 5c's script prints",
    legs: [
      [1274.62, 20.2],
      [1289.51, 23.69]
    ] as LegPair
  },
  northLegMembers: {
    source: 'guess',
    from: 'GG 5b gives none: as the south ones; the midway posts a hair under 5c for the chords',
    leg: 0.8,
    midwayPost: 0.61,
    cross: 0.3,
    bar: 0.3
  },
  northBracing: {
    source: 'scan',
    from: 'GG 5b: where the lowest bars meet the legs, a pair (south, north) a row',
    feet: [
      { west: [23.6, 20], middle: [21.1, 16.8], east: [16.8, 14.9] },
      { west: [18.7, 19.3], middle: [17.9, 17.8], east: [14.9, 14.9] },
      { west: [22.5, 23.6], middle: [21.7, 23.2], east: [20.5, 23.1] }
    ] as readonly { west: Pair; middle: Pair; east: Pair }[]
  },
  northTrussWest: { source: 'scan', from: 'GG 5c', joints: northWestJoints },
  northTrussWestBars: {
    source: 'scan',
    from: 'GG 5c: a letter a panel, south to north',
    spans: ['RF', 'RFFXRRF', 'RF', 'RFFXRRF', 'RF']
  },
  northTrussEnd: {
    source: 'drawing',
    from: 'GG 5c: 53.34 from the first bent, PUB; it falls on the seat of N2',
    middle: [1089.59, 6.95] as Pair,
    east: [1089.59, -8.3] as Pair
  },
  northTrussHeights: {
    source: 'scan',
    from: 'GG 5c, middles under the road at the legs, first to third bent; middle and east as west',
    top: [1.3, 1.3, 1.4, 1.4, 1.4, 1.4],
    bottom: [8.93, 8.96, 9, 9.03, 9.07, 9.1]
  },
  northTrussBars: {
    source: 'guess',
    from: 'GG 5c: the middle and east trusses, a letter a panel, south to north, from N2',
    spans: ['RFFXRRF', 'RF', 'RFFXRRF', 'RF', 'RFFXRRF', 'RF']
  },
  northMembers: {
    source: 'scan',
    from: 'GG 5c "Sizes of the members"; the depth of a post and a diagonal is a guess',
    chordAcross: 0.75,
    chordDeep: 0.6,
    post: 0.65,
    diagonal: 0.35
  }
} satisfies Record<string, Sized & Record<string, unknown>>;

/** The road at u, straight between the table's points and level past its ends. */
export function roadZ(u: number): number {
  const points = SIZES.road.line;
  const next = points.findIndex(([at]) => at >= u);
  if (next === 0) return points[0][1];
  if (next < 0) return points[points.length - 1][1];
  const [u0, z0] = points[next - 1];
  const [u1, z1] = points[next];
  return z0 + ((z1 - z0) * (u - u0)) / (u1 - u0);
}

/** Names of the groups that are guesses. */
export function guesses(): string[] {
  return Object.entries(SIZES)
    .filter(([, group]) => group.source === 'guess')
    .map(([name]) => name);
}
