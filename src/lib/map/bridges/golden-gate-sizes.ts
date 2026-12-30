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
  haunchDu: number;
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
    webDu: 2.4,
    flangeDu: 2.55,
    stepsAt: [5.5, 8, 9.5],
    haunch: [
      [5.5, 108.6],
      [7.5, 107.2],
      [8, 105.7],
      [8.4, 103.9],
      [8.8, 101.5],
      [9.2, 99.4],
      [9.3, 94]
    ],
    haunchDu: 2.3
  },
  {
    bottom: 149.6,
    topMiddle: 160.2,
    topAtLegs: 161.5,
    webDu: 2.35,
    flangeDu: 2.55,
    stepsAt: [5.5, 8, 9.5],
    haunch: [
      [6, 148.6],
      [8, 147.5],
      [9, 145],
      [9.3, 142]
    ],
    haunchDu: 2.3
  },
  {
    bottom: 183.3,
    topMiddle: 192.5,
    topAtLegs: 193.7,
    webDu: 2.15,
    flangeDu: 2.3,
    stepsAt: [6.5, 9, 10.5],
    haunchWithin: { v: [10.2, 12], z: [178, 181] },
    haunchDu: 2
  },
  {
    bottom: 214.4,
    topMiddle: 222.7,
    topAtLegs: 223.7,
    webDu: 2.2,
    flangeDu: 2.3,
    stepsAt: [7.5, 11],
    haunchWithin: { v: [11.4, 12], z: [207, 212] },
    haunchDu: 2
  }
];

// a quarter of a pier's outline, (|du|, |v|) from the side to the end; over the shoulder its sides
// are set back between its corners, and its ends step out
const pierOutlines: Record<'water' | 'underShoulder' | 'overShoulder' | 'top', readonly Pair[]> = {
  water: [
    [10.8, 18.8],
    [4, 21.2]
  ],
  underShoulder: [
    [10.55, 18.6],
    [4, 21]
  ],
  overShoulder: [
    [9.7, 9.4],
    [10.55, 9.4],
    [10.55, 18.3],
    [7, 19.1],
    [7, 19.9],
    [4, 20.4],
    [4, 21]
  ],
  top: [
    [9.15, 9.4],
    [9.9, 9.4],
    [9.9, 18],
    [7, 18.5],
    [7, 19.2],
    [4, 19.7],
    [4, 20.4]
  ]
};

// one quarter of the ring, (|du|, |v|), from the side to the tip
const fenderOuter: readonly Pair[] = [
  [23.6, 0],
  [23.6, 16],
  [23.1, 20],
  [22.05, 24],
  [20.5, 28],
  [18.3, 32],
  [15.25, 36],
  [10.9, 39.9],
  [8.2, 41.85],
  [4.8, 44],
  [0, 45.45]
];
const fenderInner: readonly Pair[] = [
  [20.45, 0],
  [20.5, 14],
  [19.9, 18],
  [19.1, 22],
  [18.85, 24.1],
  [17.8, 26.1],
  [16.7, 28.1],
  [14.35, 32.15],
  [10.4, 36.25],
  [4.7, 40.35],
  [0, 42.4]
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
    source: 'scan',
    from: 'GG 7: the inner edges of the base steps, 40 points',
    middle: 9.9,
    outer: 9.05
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
    from: 'GG 1 and 7, from the leg up: a floor, a block, the saddle, a post and the light on it',
    floor: { du: 4.35, v: [11.5, 16] as Pair, z: [223.7, 223.85] as Pair },
    block: { du: 3.35, v: [12.1, 15.3] as Pair, z: [223.7, 225.1] as Pair },
    saddle: { du: 3.5, v: [12.6, 14.8] as Pair, z: [225.1, 226.15] as Pair },
    post: { du: 0.8, v: [12.55, 14.45] as Pair, z: [226.15, 229] as Pair },
    light: { du: 1.25, v: [12.85, 14.55] as Pair, z: [229, 230.2] as Pair }
  },
  saddleCover: {
    source: 'scan',
    from: 'GG 7: over the cable, from the ends of the saddle up to the post; |du| at the foot and top',
    du: [4, 0.8] as Pair,
    v: [13.1, 14.3] as Pair,
    z: [226.15, 227.62] as Pair
  },
  struts: {
    source: 'scan',
    from: "GG 1; the flanges' depth, the third's steps and the haunches' |du|, GG 7",
    rows: struts,
    flangeDeep: 0.5
  },
  strutEnds: { source: 'guess', from: 'inside the legs: |v| of struts and haunches', v: 12.1 },
  haunchPairing: {
    source: 'guess',
    from: 'SK; GG 1 gives struts 3 and 4 ranges only: the haunch is high at its inner |v|',
    highAtInner: true
  },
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
  piers: {
    source: 'scan',
    from: 'GG 1; the outlines, GG 7',
    outlines: pierOutlines,
    shoulderZ: 4.2,
    topZ: 13.2
  },
  pierFoot: {
    source: 'fit',
    from: 'the height taken for "at the water"; under the map sea, straight down',
    waterZ: 1,
    z: -11
  },
  fender: {
    source: 'scan',
    from: 'GG 1 and 7: the means of its four quarters, about `middle` from the tower',
    middle: [0.17, -0.1] as Pair,
    outer: fenderOuter,
    inner: fenderInner,
    top: 4.43,
    hut: { du: [19.7, 23.4] as Pair, v: [-1, 3.5] as Pair, top: 7 },
    mast: { du: [21.1, 23.3] as Pair, v: [-0.9, 0.9] as Pair, top: 17.1 }
  },
  footbridge: {
    source: 'scan',
    from: 'GG 1 and 7: at v -8.3, its floor at 3.2 between rails up to the top',
    du: [10, 20.7] as Pair,
    v: [-8.8, -7.7] as Pair,
    z: [3, 4.2] as Pair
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
    from: 'SK; GG 4: ends at S2 and N1, about 11 short of each tower, clear of the walk. GG 7',
    main: 628.9,
    sideTower: 651.4,
    southPylon: 981.5,
    northPylon: 982.45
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
    from: 'GG 5 and 7; |v| from the middle of the pylon, see pylonSouthAxis',
    u: [-1101.2, -1091.15] as Pair,
    outer: { z: [8, 62] as Pair, v: [18.8, 17.62] as Pair },
    low: { innerV: 14.33, top: 69.1 },
    middle: { innerV: 12.37, top: 70.9 },
    high: { u: [-1098.75, -1093.5] as Pair, v: [13.55, 16.25] as Pair, top: 72.6 },
    notchFoot: [63.1, 65.4] as Pair,
    slotFoot: [54.2, 56.5] as Pair
  },
  pylonS2: {
    source: 'scan',
    from: 'GG 5 and 7; its opening is read below z 28',
    u: [-991.45, -981.36] as Pair,
    outer: { z: [8, 62] as Pair, v: [18.85, 17.65] as Pair },
    openV: 6,
    low: { innerV: 14.33, top: 72.3 },
    middle: { innerV: 12.37, top: 74.2 },
    high: { u: [-988.9, -983.8] as Pair, v: [13.55, 16.25] as Pair, top: 75.9 },
    notchFoot: [66.5, 68.8] as Pair,
    slotFoot: [57.8, 59.9] as Pair
  },
  pylonSouthAxis: {
    source: 'scan',
    from: 'GG 7: the middle of S1 and S2, 0.13 east of the axis at every height',
    v: -0.13
  },
  pylonSouthNotches: {
    source: 'scan',
    from: 'GG 7: half widths, along u, of what is cut into the outer faces down from the tops',
    notch: 1.9,
    slot: 0.65
  },
  pylonSouthMiddle: {
    source: 'guess',
    from: 'SK: S1 solid below closedTo, S2 closed from openTo to closedTo; the shafts end there',
    s1: { closedTo: 61.6 },
    s2: { openTo: 40, closedTo: 64.6 }
  },
  pylonSouthMiddleBlock: {
    source: 'scan',
    from: 'GG 5: how far it stands in from the faces along u',
    inset: 1.2
  },
  trussIntoS2: {
    source: 'fit',
    from: "GG 5: the truss's top chord runs on to the middle block of S2; 0.2 into it",
    toU: -982.7
  },
  pylonN1: {
    source: 'scan',
    from: 'GG 5b and 7: a block with four corners standing round it, on a wider foot',
    u: [982.15, 991] as Pair,
    v: [11.78, 16.27] as Pair,
    lowerV: 17.5,
    ledge: [55.3, 57] as Pair,
    corners: { along: 2, inner: 1.2, outer: 1.82, top: 72.2 },
    block: { u: [983.4, 989.8] as Pair, v: [12.37, 15.1] as Pair, top: 74.1 },
    // how the notches between the corners slope in at their feet
    feet: {
      outer: [65.6, 67] as Pair,
      middle: [62.6, 64.6] as Pair,
      inner: [67.4, 68.5] as Pair,
      ends: [66, 67] as Pair
    },
    middleHalf: 1.25
  },
  pylonN1Middle: {
    source: 'guess',
    from: 'SK: solid from side to side up to lowerTop, and between |v| to top',
    v: 4,
    top: 64.1
  },
  pylonN2: {
    source: 'scan',
    from: 'GG 5b and 7: as N1, with no wider foot; its outer face leans in',
    u: [1081.75, 1090.75] as Pair,
    v: [18.3, 23.35] as Pair,
    foot: { z: [30, 66] as Pair, outerV: 23.65 },
    corners: { along: 2.07, inner: 1.9, outer: 1.95, top: 72.75 },
    block: { u: [1083, 1089.5] as Pair, v: [19.42, 22.15] as Pair, top: 74.7 },
    feet: {
      outer: [66.5, 68] as Pair,
      middle: [68.4, 69.6] as Pair,
      inner: [67.2, 67.8] as Pair,
      ends: [66.3, 68.6] as Pair
    },
    middleHalf: 1.3
  },
  pylonN2Seat: {
    source: 'scan',
    from: 'GG 5b and 7: what stands before the wall under the road; the top from the west half',
    v: 8.55,
    toU: 1090.57,
    top: 56.55
  },
  pylonN2Wall: {
    source: 'scan',
    from: 'GG 7: the wall between the shafts of N2, to where the road hides it',
    toU: 1089.53,
    top: 65
  },
  southHousing: {
    source: 'scan',
    from: 'GG 5 and 7: its sides as (u, v), and the block that steps out west, wider at its foot',
    top: 27.55,
    west: [
      [-1160, 18.1],
      [-1151, 17.46],
      [-1145, 17.19],
      [-1139, 16.97],
      [-1133, 16.86],
      [-1101, 16.86]
    ] as readonly Pair[],
    east: [
      [-1200, -26.5],
      [-1181, -21.4],
      [-1175, -20.5],
      [-1163, -18.55],
      [-1151, -17.65],
      [-1139, -17.15],
      [-1127, -17.02],
      [-1101, -17.02]
    ] as readonly Pair[],
    stepped: {
      z: [12, 27.55] as Pair,
      south: [-1202, -1200.05] as Pair,
      north: [-1155.9, -1159.75] as Pair,
      westV: [22.25, 21.33] as Pair
    }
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
      [1002.55, 35],
      [1011.65, 63]
    ] as readonly [Pair, Pair],
    ledge: { fromU: [1045.6, 1049.7] as Pair, fromZ: [38, 50.7] as Pair, v: 22.9, top: 50.7 }
  },
  northHousingTop: { source: 'fit', from: 'under the road, 0.3 under the drawn slab', below: 1.8 },
  northWalls: {
    source: 'scan',
    from: 'GG 5b: the outer face of both, to z 63 in the west',
    v: 11.63
  },
  northWallsUnseen: {
    source: 'guess',
    from: 'how thick they are, how far they run on into N1 and the housing, and what fills the slit',
    thick: 1,
    into: 1,
    slitInto: 0.1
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
  northTrussClear: {
    source: 'fit',
    from: "clear of the drawn slabs' edges: a top chord's outer face, `by` out past what was read",
    west: [
      { fromU: 1165.8, toU: 1188.63, by: 0.4 },
      { fromU: 1219.19, toU: 1231.48, by: 0.25 },
      { fromU: 1261.75, toU: 1268, by: 0.3 }
    ],
    middle: [],
    east: [{ fromU: 1219.12, toU: 1229.5, by: -0.1 }]
  },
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
  northTrussUnderSlab: {
    source: 'fit',
    from: "the west top chord on from here, where the slab lies over it: under the slab's foot",
    fromU: 1268,
    top: 2.2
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
