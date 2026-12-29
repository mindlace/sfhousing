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
    from: 'SK; GG 4 says only that it ends at the pylons and about 11 short of each tower',
    main: 629.2,
    sideTower: 651.2,
    sidePylon: 981.5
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
