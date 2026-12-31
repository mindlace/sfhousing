// Every size of the model of the Bay Bridge's western span, with where it comes from. Metres in
// the bridge's frame (BB "Frame"): X along the axis from the middle of W4, positive to Yerba
// Buena; Y across, positive to the north-west; z NAVD88. BB is bay-bridge-west.md in
// docs/superpowers/design/2026-12-29-bridge-models/, and BB 1 to 8 are the parts of its "Settled
// for the model". H### is a drawing of the HAER record. "Read for the model": off the same points.
import type { Pair } from './parts';
import { guessesOf, heightOn, type Sized } from './sized';

export type TowerName = 'W2' | 'W3' | 'W5' | 'W6';
/** W2 and W6 are alike, and so are W3 and W5, which are 13.6 taller. */
export type TowerKind = 'low' | 'tall';

const towerKinds: Record<TowerName, TowerKind> = { W2: 'low', W3: 'tall', W5: 'tall', W6: 'low' };

const road: readonly Pair[] = [
  [-1804, 43.14],
  [-1750, 44.83],
  [-1720, 45.76],
  [-1502, 52.29],
  [-1440, 54.1],
  [-1372, 56.11],
  [-1260, 59.58],
  [-1042, 66.01],
  [-958, 68.53],
  [-926, 69.49],
  [-892, 70.38],
  [-818, 72.24],
  [-774, 73.14],
  [-704, 74.5],
  [-668, 75.2],
  [-612, 76],
  [-562, 76.7],
  [-536, 76.97],
  [-456, 77.77],
  [-422, 78.03],
  [-348, 78.54],
  [-310, 78.71],
  [-244, 78.99],
  [-174, 79.25],
  [-148, 79.25],
  [-60, 79.31],
  [-6, 79.35],
  [0, 79.35],
  [56, 79.34],
  [118, 79.36],
  [192, 79.24],
  [236, 79.05],
  [320, 78.71],
  [392, 78.22],
  [526, 77.08],
  [566, 76.58],
  [598, 76.15],
  [686, 74.74],
  [728, 73.9],
  [822, 71.86],
  [852, 71.15],
  [876, 70.59],
  [952, 68.49],
  [1078, 64.85],
  [1260, 59.46],
  [1280, 58.85],
  [1408, 55],
  [1444, 54.02],
  [1464, 53.58],
  [1484, 53.24],
  [1512, 52.91],
  [1568, 52.25]
];

/** A leg's cross at a height: the outer |Y| of its core and its wing, the wing's half width. */
export interface LegRow {
  z: number;
  core: number;
  wing: number;
  wingHalf: number;
}

// from the pier to the bend, to the upper road and to the platform
const legRows: Record<TowerKind, readonly [LegRow, LegRow, LegRow, LegRow]> = {
  low: [
    { z: 11.9, core: 15.41, wing: 13.86, wingHalf: 4.74 },
    { z: 34, core: 14.15, wing: 13.29, wingHalf: 3.58 },
    { z: 64.8, core: 13.44, wing: 12.72, wingHalf: 3.08 },
    { z: 136.8, core: 11.96, wing: 11.12, wingHalf: 2.4 }
  ],
  tall: [
    { z: 11.9, core: 15.94, wing: 14.1, wingHalf: 4.9 },
    { z: 36, core: 14.56, wing: 13.52, wingHalf: 3.65 },
    { z: 78.3, core: 13.39, wing: 12.75, wingHalf: 3 },
    { z: 150.4, core: 12.01, wing: 11.2, wingHalf: 2.34 }
  ]
};

/**
 * The plate that joins the bars to a leg: its level top, then the corners of its free side from
 * there down, each with how far it stands in from the inner face of the leg's core and how far
 * under the top it is.
 */
export interface LegPlate {
  top: number;
  side: readonly Pair[];
}

// over the roads, between two X and under the lowest; under them, the same for each kind
const plateOver = (top: number): LegPlate => ({
  top,
  side: [
    [0.95, 0],
    [1.45, 2.1],
    [1.45, 4.2],
    [0.95, 6.3]
  ]
});
const lowestPlateOver = (top: number): LegPlate => ({
  top,
  side: [
    [0.95, 0],
    [1.7, 1.9],
    [0, 5.5]
  ]
});
// the last corner of the lowest plate is inside the strut over the pier
const legPlates: Record<TowerKind, Record<'over' | 'under', readonly LegPlate[]>> = {
  low: {
    over: [plateOver(118.5), plateOver(97), lowestPlateOver(74.7)],
    under: [
      {
        top: 38.9,
        side: [
          [0.5, 0],
          [1.1, 2.4],
          [1.1, 3.65],
          [0.7, 6.05]
        ]
      },
      {
        top: 20.4,
        side: [
          [0.8, 0],
          [2.2, 1],
          [2.2, 4.3]
        ]
      }
    ]
  },
  tall: {
    over: [plateOver(132.1), plateOver(110.5), lowestPlateOver(88.3)],
    under: [
      {
        top: 47.5,
        side: [
          [0.5, 0],
          [1.1, 2.5],
          [1.1, 5.4],
          [0.5, 7.9]
        ]
      },
      {
        top: 23.4,
        side: [
          [0.8, 0],
          [1.6, 1],
          [1.6, 6.2]
        ]
      }
    ]
  }
};

/** A pier: half sizes of its two steps, and where a corner's cut leaves a side and an end. */
export interface PierSize {
  lower: Pair;
  upper: Pair;
  cut: { sideY: number; endX: number };
}

const pierSizes: Record<TowerName, PierSize> = {
  W2: { lower: [7.55, 18.25], upper: [7.25, 17.95], cut: { sideY: 16.1, endX: 3.7 } },
  W3: { lower: [7.85, 18.83], upper: [7.55, 18.5], cut: { sideY: 16.4, endX: 3.7 } },
  W5: { lower: [7.85, 19.4], upper: [7.55, 19.05], cut: { sideY: 17.1, endX: 3.7 } },
  W6: { lower: [7.55, 18.55], upper: [7.25, 18.2], cut: { sideY: 16.4, endX: 3.8 } }
};

/** A pointed base: its two sides up to |Y| `sidesTo`, then (|Y|, half X) up to the tip. */
export interface PierBase {
  sides: Pair;
  rows: readonly Pair[];
  tip: number;
  /** The slope's outline is the rim's, drawn in to these half sizes at its foot and its head. */
  slopeFoot: Pair;
  slopeHead: Pair;
}

const pierBases: Partial<Record<TowerName, PierBase>> = {
  W3: {
    sides: [-16.55, 16.85],
    rows: [
      [20, 15.8],
      [22, 14.4],
      [24, 11.7],
      [26, 8.5],
      [28, 5.1]
    ],
    tip: 28.8,
    slopeFoot: [15.4, 27.5],
    slopeHead: [9.5, 21]
  },
  W5: {
    sides: [-14.7, 14.7],
    rows: [
      [20, 14.3],
      [22, 13.3],
      [24, 10.9],
      [26, 7.5],
      [28, 4.3]
    ],
    tip: 28.4,
    slopeFoot: [13.4, 27],
    slopeHead: [8.5, 22]
  },
  W6: {
    sides: [-15.6, 16],
    rows: [
      [20, 15],
      [22, 13.8],
      [24, 11.3],
      [26, 7.9],
      [28, 4.3]
    ],
    tip: 28.35,
    slopeFoot: [14.6, 27],
    slopeHead: [8.5, 21]
  }
};

/** A tier of W4: each face at its foot and its head. */
export interface Tier {
  z: Pair;
  /** The sides' |Y|, in their middle and at the corners, and the |X| where that changes. */
  side: Pair;
  corner: Pair;
  changesAt: number;
  /** The ends' |X| at the pylons. */
  pylon: Pair;
}

// the ledge at 26.95, 0.13 to 0.36 wide, is left out: the faces lean in over the tier above it
const w4Tiers: readonly Tier[] = [
  {
    z: [7.45, 20.85],
    side: [13.56, 13.41],
    corner: [13.25, 13.11],
    changesAt: 22.75,
    pylon: [29.77, 29.57]
  },
  {
    z: [20.85, 26.95],
    side: [13.2, 13.11],
    corner: [12.9, 12.81],
    changesAt: 22.75,
    pylon: [29.21, 29.12]
  },
  {
    z: [26.95, 30.65],
    side: [13.11, 12.95],
    corner: [12.81, 12.64],
    changesAt: 22.75,
    pylon: [29.12, 28.75]
  },
  {
    z: [30.65, 62.95],
    side: [12.47, 12.2],
    corner: [12.16, 11.89],
    changesAt: 22.75,
    pylon: [28.25, 27.84]
  },
  {
    z: [62.95, 67.75],
    side: [12.04, 12.04],
    corner: [11.73, 11.73],
    changesAt: 20.5,
    pylon: [27.55, 27.55]
  }
];

/** A cable's top over one span: top = `by` (x - `at`)² + `low`. */
export interface CableCurve {
  by: number;
  at: number;
  low: number;
}

// from W1 to Yerba Buena
const cableCurves: readonly CableCurve[] = [
  { by: 6.131e-4, at: -1454.1, low: 56.21 },
  { by: 5.714e-4, at: -748.4, low: 75.92 },
  { by: 6.122e-4, at: -35.8, low: 81.51 },
  { by: 6.088e-4, at: 34.8, low: 81.51 },
  { by: 5.729e-4, at: 748.5, low: 75.72 },
  { by: 6.163e-4, at: 1452.5, low: 56.37 }
];

/** A span's panel points: at `first` + `panel` k, k from 0 to `last`; even k low, odd k high. */
export interface NodeSpan {
  first: number;
  panel: number;
  last: number;
}

// from W1 to Yerba Buena
const nodeSpans: readonly NodeSpan[] = [
  { first: -1437.15, panel: 9.2375, last: 38 },
  { first: -1081.25, panel: 9.2027, last: 76 },
  { first: -376.97, panel: 9.2372, last: 38 },
  { first: 25.91, panel: 9.2378, last: 38 },
  { first: 381.83, panel: 9.2016, last: 76 },
  { first: 1085.88, panel: 9.2395, last: 38 }
];

export const SIZES = {
  road: {
    source: 'decks',
    from: "the upper road's published deck, 0.05 off a point of it at most, with as little bend",
    rows: road
  },
  towers: {
    source: 'scan',
    from: 'BB "Towers": the middle of the legs at their foot',
    x: { W2: -1083.7, W3: -379.4, W5: 379.3, W6: 1083.6 },
    kind: towerKinds
  },
  legs: {
    source: 'scan',
    from: 'BB 8: the lines nearest to its rows, 0.05 off one at most; the top is BB "Towers"',
    coreHalf: 1.2,
    rows: legRows
  },
  legDepth: {
    source: 'scan',
    from: 'BB 8: across Y, over the roads; the wings keep theirs below (H382)',
    core: { low: 3.65, tall: 3.77 },
    wing: { low: 2.14, tall: 2.28 }
  },
  legDepthAtFoot: { source: 'drawing', from: 'BB 8, H382', core: { low: 5.22, tall: 5.79 } },
  legDepthAtBend: {
    source: 'guess',
    from: 'BB 8: thinly seen; as if it ran evenly from the foot to the road',
    core: { low: 4.56, tall: 5.06 }
  },
  legShoes: {
    source: 'scan',
    from: 'read for the model: round the foot of each leg, and how far it stands out of it',
    top: 13.6,
    out: { foot: 0.6, top: 0.1 }
  },
  bracing: {
    source: 'scan',
    from: 'BB "Bracing": the tops of the plates at the crossings, from the highest down',
    over: { low: [128, 107, 85.1], tall: [141.5, 120.6, 98.7] },
    under: { low: 28.7, tall: 33.8 }
  },
  bracingUnseen: {
    source: 'guess',
    from: 'BB: the upper crossing under the roads, where the bars seen below it would meet',
    under: { low: 46.4, tall: 57.3 }
  },
  bracingSlopes: {
    source: 'scan',
    from: 'read for the model, where BB has 1.10 over the roads and 0.80 and 1.10 under them',
    over: { low: 1.105, tall: 1.105 },
    under: { low: 0.815, tall: 1.075 }
  },
  bracingBars: {
    source: 'scan',
    from: 'BB "Bracing": along X, and deep square to the bar',
    along: 2.6,
    deep: { over: 1.8, under: 2.2 }
  },
  bracingPlates: {
    source: 'scan',
    from: 'read for the model',
    // from where the bars' tops would meet up to the plate's
    rise: { over: 0.85, under: 0.75 },
    // half of its width at the top and at its sides, and of the height of those
    flatHalf: 0.8,
    sideHalf: 2.1,
    sideHigh: 1
  },
  legPlates: {
    source: 'scan',
    from: 'BB "Bracing": the tops at the legs; how far in and down they reach, read for the model',
    sizes: legPlates
  },
  bracingEnds: {
    source: 'fit',
    from: "a bar and a plate end this share of the way into a leg's wing, their corners inside it",
    ofWing: 0.5
  },
  pierStrut: {
    source: 'scan',
    from: 'BB 8',
    half: 1.25,
    z: { low: [14.35, 18.05], tall: [15.05, 19.35] } satisfies Record<TowerKind, Pair>
  },
  lowerRoadStrut: {
    source: 'drawing',
    from: 'BB 8, H382',
    middle: { low: 54.8, tall: 68.4 },
    deep: 2.45
  },
  lowerRoadStrutHalf: { source: 'guess', from: 'as wide as the one over the pier', half: 1.25 },
  strutEnds: { source: 'fit', from: "|Y| inside the legs' cores and wings", y: 12 },
  top: {
    source: 'scan',
    from: 'BB 8 "Tower top": h is over the platform; the top strut is one with the girder on it',
    strut: { half: 1.3, h: [-1.15, 2.2] as Pair },
    girder: { half: 1.3, y: 7.9, h: [4.75, 5.65] as Pair },
    post: { half: 1.3, y: [3.9, 5.1] as Pair, h: [2.2, 4.75] as Pair },
    pillar: { half: 1.3, y: 0.95, h: [1.3, 7.57] as Pair },
    // from the axis outwards
    innerShoulder: { half: 1.2, y: [7.9, 8.75] as Pair, h: 5.65 },
    housing: { half: 2.4, y: [8.75, 11.15] as Pair, h: 6.2, crown: { half: 1.6, h: 6.53 } },
    outerShoulder: { half: 1.2, y: [11.15, 11.93] as Pair, h: [5.55, 5.33] as Pair },
    cableCover: { x: [2.4, 3.5] as Pair, y: [9.2, 10.9] as Pair, h: [3.55, 3.2] as Pair }
  },
  topStrutEnds: { source: 'fit', from: '|Y| inside the legs, whose faces stand at 8.3', y: 9 },
  cableCoverFoot: { source: 'guess', from: 'BB 8: the underside of the covers', h: 1.2 },
  piers: {
    source: 'scan',
    from: 'BB 8 "Piers"; the upper step stands round each leg, its foot as wide as the lower one',
    lowerTop: 10.05,
    upperTop: 11.9,
    upperFrom: 7.4,
    sizes: pierSizes
  },
  pierBases: {
    source: 'scan',
    from: 'BB 8 "Piers"; the foot of the slope read for the model',
    sidesTo: 18,
    rim: 5.85,
    top: 7.4,
    sizes: pierBases
  },
  pierFoot: { source: 'fit', from: 'under the map sea, straight down', z: -11 },
  w4Base: {
    source: 'scan',
    from: 'BB 8 "W4"; the foot of the slope and its corners read for the model',
    x: [-36.5, 35.75] as Pair,
    y: [-21.5, 21.8] as Pair,
    corner: 6.1,
    rim: 5.87,
    slopeFoot: { x: 34.95, y: 20.4, corner: 5 },
    slopeHead: { x: 30.3, y: 15.5, corner: 0.4 },
    top: 7.45
  },
  w4Body: {
    source: 'scan',
    from: 'BB 8 "W4": its faces at mid-height; how each leans, read for the model',
    tiers: w4Tiers,
    // the ends' |X| between the pylons, for the tiers from the foot up
    betweenPylons: [
      [28.55, 28.24],
      [27.85, 27.72],
      [27.72, 27.25]
    ] as readonly Pair[]
  },
  w4EndsUnseen: {
    source: 'guess',
    from: 'BB 8: the ends between the pylons for the tiers over those: they lean as the pylons do',
    betweenPylons: [
      [26.77, 26.36],
      [26, 26]
    ] as readonly Pair[]
  },
  w4Pylons: {
    source: 'drawing',
    from: 'BB 8, H370: the |Y| of their inner sides at the foot and the head of the tiers',
    z: [7.45, 67.75] as Pair,
    y: [5.2, 6.1] as Pair
  },
  w4Seat: {
    source: 'scan',
    from: 'BB 8 "W4", its tier from 67.75: the lower road lies on it',
    z: [67.75, 70.45] as Pair,
    side: 11.87,
    corner: 11.58,
    changesAt: 18.3,
    end: 24.6
  },
  w4Walls: {
    source: 'scan',
    from: 'BB 8 "W4": beside the roads, on a wider foot; (|X|, z) of the top, level between',
    y: [9.1, 11.12] as Pair,
    foot: { x: 24.55, outerY: 11.38, z: [70.45, 72.45] as Pair },
    top: [
      [2.5, 84.96],
      [23, 84.46],
      [24.3, 83.28]
    ] as readonly Pair[]
  },
  w4Ribs: {
    source: 'scan',
    from: 'read for the model, where BB 8 "W4" has |X| 5 and 15; over the walls only',
    x: [5.2, 15.5],
    half: { foot: 1.4, top: 0.7 },
    rise: 0.72
  },
  cable: { source: 'scan', from: 'BB "Cables": |Y| of their centres', y: 10.06 },
  cableWidth: { source: 'drawing', from: 'H356: 28 3/4 inches across', radius: 0.365 },
  cableCurves: {
    source: 'scan',
    from: 'BB "Cables": the parabolas of the six spans, the top of the cable',
    spans: cableCurves
  },
  cableStations: {
    source: 'fit',
    from: "points at equal steps, no longer than the Golden Gate's",
    step: 15.2
  },
  cableEnds: {
    source: 'fit',
    from: "until the ends are built: at W1's cable bent (H366) and where BB 1's hood begins",
    x: [-1440.3, 1444.4] as Pair
  },
  ropeWidth: {
    source: 'guess',
    from: "the plan's 0.068 for a group; H389 draws four ropes of 0.057 each",
    across: 0.068
  },
  ropeLeast: { source: 'fit', from: 'a shorter rope is left out', length: 0.5 },
  trussNodes: { source: 'scan', from: 'BB 7: every diagonal was found', spans: nodeSpans },
  trussEnds: {
    source: 'scan',
    from: "BB 7: how far from a tower's centre and from X 0 the chords stop; the outer two ends",
    fromTower: 2.4,
    fromW4: 25.9,
    west: -1437.15,
    east: 1436.98
  },
  truss: {
    source: 'scan',
    from: 'BB "Stiffening truss": |Y| 9.55 to 10.5, kept 0.03 in from 10.5, clear of the wings',
    y: 10,
    across: 0.93,
    bottomBelow: 9.74,
    bottomDeep: 0.92
  },
  trussTop: {
    source: 'guess',
    from: 'BB: hidden under the slab, inferred from the diagonals (H389: 9.14 between chords)',
    below: 0.6,
    deep: 0.92
  },
  trussWeb: {
    source: 'scan',
    from: 'read for the model off the points, seen from the side',
    post: 0.4,
    diagonal: 0.5,
    // under the road, where two diagonals meet at a low node (BB "Stiffening truss")
    meetBelow: 9.6
  }
} satisfies Record<string, Sized & Record<string, unknown>>;

/** The upper road at x. */
export const roadZ = (x: number): number => heightOn(SIZES.road.rows, x);

/** Names of the groups that are guesses. */
export const guesses = (): string[] => guessesOf(SIZES);
