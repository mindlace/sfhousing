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
  /** Half X between the legs, over the ledge there and under it. */
  between: { over: number; under?: number };
}

const pierSizes: Record<TowerName, PierSize> = {
  W2: {
    lower: [7.55, 18.25],
    upper: [7.25, 17.95],
    cut: { sideY: 16.1, endX: 3.7 },
    between: { over: 6.62, under: 7.13 }
  },
  W3: {
    lower: [7.85, 18.83],
    upper: [7.55, 18.5],
    cut: { sideY: 16.4, endX: 3.7 },
    between: { over: 7.47 }
  },
  W5: {
    lower: [7.85, 19.4],
    upper: [7.55, 19.05],
    cut: { sideY: 17.1, endX: 3.7 },
    between: { over: 7.43 }
  },
  W6: {
    lower: [7.55, 18.55],
    upper: [7.25, 18.2],
    cut: { sideY: 16.4, endX: 3.8 },
    between: { over: 7.15 }
  }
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

/** W1 at a height: its main block along X and its outer |Y|, and the same of its two wings. */
export interface PierRow {
  z: number;
  main: Pair;
  outer: number;
  wings: Pair;
  /** The outer |Y| of the west wing and of the east one. */
  wingOuter: Pair;
}

// a tier has a row at its foot and one at its head
const w1Tiers: readonly (readonly [PierRow, PierRow])[] = [
  [
    {
      z: 6,
      main: [-1445.08, -1435.81],
      outer: 15.65,
      wings: [-1447, -1434.16],
      wingOuter: [14.34, 14.1]
    },
    {
      z: 11,
      main: [-1445.08, -1435.81],
      outer: 15.65,
      wings: [-1447, -1434.16],
      wingOuter: [14.34, 14.1]
    }
  ],
  [
    {
      z: 11,
      main: [-1444.37, -1436.17],
      outer: 15.33,
      wings: [-1446.6, -1434.46],
      wingOuter: [14.03, 13.77]
    },
    {
      z: 14,
      main: [-1444.37, -1436.17],
      outer: 15.33,
      wings: [-1446.6, -1434.46],
      wingOuter: [14.03, 13.77]
    }
  ],
  [
    {
      z: 14,
      main: [-1444.46, -1436.6],
      outer: 15.13,
      wings: [-1446.46, -1434.66],
      wingOuter: [13.84, 13.54]
    },
    {
      z: 39.95,
      main: [-1444.26, -1436.86],
      outer: 14.88,
      wings: [-1446.13, -1434.98],
      wingOuter: [13.53, 13.23]
    }
  ]
];

/** A tier of the San Francisco anchorage: its front's X and its two parts' |Y|, foot and head. */
export interface AnchorageTier {
  z: Pair;
  front: Pair;
  main: Pair;
  rear: Pair;
}

const sfTiers: readonly AnchorageTier[] = [
  { z: [-1, 11.45], front: [-1700.2, -1700.2], main: [14.88, 14.88], rear: [16.37, 16.37] },
  { z: [11.45, 14.85], front: [-1700.9, -1701.33], main: [14.54, 14.54], rear: [16, 16] },
  { z: [14.85, 15.85], front: [-1701.33, -1701.46], main: [14.54, 14.05], rear: [16, 15.57] },
  { z: [15.85, 34.7], front: [-1702, -1704.4], main: [14.05, 13.56], rear: [15.57, 15.38] },
  { z: [34.7, 37.2], front: [-1704.4, -1704.8], main: [13.42, 13.42], rear: [15.3, 15.3] }
];

/** A leg of the steel tower, with what it stands on and the bars from its foot to the middle. */
export interface SteelLeg {
  x: Pair;
  shoeTop: number;
  footingTop: number;
  strutTop: number;
  /** The top of the bars: at Y 0, and how fast it falls to the feet. */
  bars: { middle: number; slope: number };
}

const steelLegs: Record<'A' | 'B', SteelLeg> = {
  A: {
    x: [-1589.13, -1587.45],
    shoeTop: 9.95,
    footingTop: 7.55,
    strutTop: 9.85,
    bars: { middle: 24.04, slope: 1.27 }
  },
  B: {
    x: [-1559.93, -1558.25],
    shoeTop: 10.85,
    footingTop: 8.35,
    strutTop: 10.65,
    bars: { middle: 24.8, slope: 1.25 }
  }
};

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
    // each is a trough between two lips (`topTroughs`): h is from its foot to the lips' tops
    strut: { half: 1.3, h: [-1.15, 2.2] as Pair },
    girder: { half: 1.3, y: 7.9, h: [4.4, 5.75] as Pair },
    // from floor to floor, read for the model; h 2.2 to 4.75 in BB
    post: { half: 1.3, y: [3.9, 5.1] as Pair, h: [1.27, 4.77] as Pair },
    pillar: { half: 1.3, y: 0.95, h: [1.3, 7.57] as Pair },
    // from the axis outwards
    innerShoulder: { half: 1.2, y: [7.9, 8.75] as Pair, h: 5.65 },
    housing: { half: 2.4, y: [8.75, 11.15] as Pair, h: 6.2, crown: { half: 1.6, h: 6.53 } },
    outerShoulder: { half: 1.2, y: [11.15, 11.93] as Pair, h: [5.55, 5.33] as Pair },
    cableCover: { x: [2.4, 3.5] as Pair, y: [9.2, 10.9] as Pair, h: [3.55, 3.2] as Pair }
  },
  topTroughs: {
    source: 'scan',
    from: 'read for the model: the floors and the lips; BB 8 has the girder solid, h 4.75 to 5.65',
    floor: { strut: 1.27, girder: 4.77 },
    // the inner side of a lip from the middle
    lipFrom: 0.95
  },
  topStrutEnds: { source: 'fit', from: '|Y| inside the legs, whose faces stand at 8.3', y: 9 },
  cableCoverFoot: { source: 'guess', from: 'BB 8: the underside of the covers', h: 1.2 },
  piers: {
    source: 'scan',
    from: 'BB 8 "Piers"; the upper step stands round each leg, its foot as wide as the lower one',
    lowerTop: 10.05,
    upperTop: 11.9,
    upperFrom: 7.4,
    // read for the model, where BB leaves it out: the sides stand back between the legs, up to
    // this |Y|, W2's in two steps; the upper step's inner corners are cut from there
    betweenTo: 8.9,
    ledge: 7.45,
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
    // outside 11.12 in the scan, to hide the edge of the drawn road, which comes out to 11.25
    y: [9.1, 11.33] as Pair,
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
  landCableStations: {
    source: 'fit',
    from: 'it bends so little that with these steps it is as near to its curve as the spans are',
    step: 32.1
  },
  landCable: {
    source: 'scan',
    from: 'BB 3: the top of the cable from W1 down to the San Francisco anchorage',
    // top = (by (x - zero) + slope) (x - zero) + at
    curve: { zero: -1570, by: 1.01034e-4, slope: 0.168885, at: 32.7425 }
  },
  cableBend: { source: 'drawing', from: "BB 2, H366: over W1's cable bent", x: -1440.3 },
  cableIntoHood: {
    source: 'scan',
    from: 'BB 1 from X 1438 on, the rest read for the model: (X, top), under the parabola here',
    rows: [
      [1400, 57.98],
      [1415, 57.08],
      [1430, 56.43],
      [1444.4, 56.1],
      [1445.4, 56.08]
    ] as readonly Pair[]
  },
  landCableEnd: {
    source: 'fit',
    from: 'BB 3: 2 m into the block, whose front stands at X -1694.7 there',
    x: -1696.7
  },
  ropeWidth: {
    source: 'drawing',
    from: 'H389: a group of 4 ropes of 2 1/4 in, 0.057',
    across: 0.228
  },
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
  trussJoints: {
    source: 'fit',
    from: "how near a bend of the road a panel point has no point of the chords' own",
    nearBend: 6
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
  },
  w1: {
    source: 'scan',
    // Settled has a foot under it, X -1450 to -1432.9, to |Y| 17.9 and z 6.15: the points show a
    // fence there, with the ground open inside it, and the shafts go down to that
    from: 'BB 2: its rows between z 14 and 42 taken as one lean, 0.05 off one at most',
    tiers: w1Tiers,
    eastWingTop: 41.35,
    // over the wings (-1444.28 in BB: kept 0.07 clear of the land truss's last post), and beside
    // the upper road
    head: { x: [-1444.33, -1436.51] as Pair, outerY: 14.85, top: 46.4 },
    top: { x: [-1443.93, -1436.9] as Pair, outerY: 14.5, top: 57.23 }
  },
  w1Inside: {
    source: 'drawing',
    from: 'BB 2, H365: the inner |Y| of the shafts; the scan has it at 7.2 to 7.3',
    y: 7.28
  },
  w1TopInside: {
    source: 'fit',
    // the drawn edge is at 11.02 to the north-west there and at 11.18 to the south-east
    from: "BB 2 has 11.1, 0.15 (scan): inside the drawn road's edge on both sides; 11.05 before",
    y: 10.98
  },
  w1Wall: {
    source: 'drawing',
    from: 'BB 2: between the shafts, with the beam under the lower road; not its ends, 2.34 there',
    x: -1440.5,
    half: 0.61,
    low: { half: 1.83, top: 11 },
    beam: { half: 1.83, foot: 41.5 }
  },
  w1WallEnds: {
    source: 'fit',
    from: "|Y| inside the shafts; the beam's top inside the drawn slab, under its real 46.1",
    y: 7.6,
    beamTop: 45.3
  },
  w1Bent: {
    source: 'drawing',
    from: 'BB 2, H366: a post under each cable and the strut between them',
    side: 1.54,
    z: [44, 55] as Pair,
    strut: [50.87, 52.1] as Pair
  },
  w1Strut: { source: 'guess', from: 'its width along X: a little less than the posts', half: 0.7 },
  w1Saddle: {
    source: 'scan',
    from: 'BB 2: (X, z) of its top',
    y: [9.55, 10.6] as Pair,
    top: [
      [-1443.3, 55.7],
      [-1443, 56.08],
      [-1441.5, 56.28],
      [-1440.4, 56.4],
      [-1438.5, 56.18]
    ] as readonly Pair[]
  },
  w1SaddleFoot: {
    source: 'fit',
    from: "inside the drawn upper road's slab",
    z: 53.5
  },
  landFeet: {
    source: 'fit',
    from: "5 m or more under BB's ground: 3.6 at W1, 5.5 at the steel tower, 24.1 at Yerba Buena",
    w1: -1.5,
    steelTower: 0,
    yerbaBuena: 18.5
  },
  landTruss: {
    source: 'scan',
    from: 'BB 4: heights are over the road',
    y: [10.8, 12.1] as Pair,
    top: [0.1, 1.25] as Pair,
    bottom: [-11.5, -10.38] as Pair,
    webAcross: 0.96,
    diagonal: 0.96
  },
  landTrussPosts: {
    source: 'scan',
    from: 'read for the model, seen from the side; BB 4 has their width across, 0.96',
    along: 0.4
  },
  landTrussNodes: {
    source: 'scan',
    from: 'BB 4: on each side of the panel with the X, whose two nodes are both high',
    west: { first: -1703.66, panel: 9.605, last: 12 } satisfies NodeSpan,
    over: [-1578.8, -1569] as Pair,
    east: { first: -1559.31, panel: 9.604, last: 12 } satisfies NodeSpan
  },
  landTrussEnds: {
    source: 'fit',
    from: "BB 4 has X -1705 and -1443 (scan): the west end 0.1 into the anchorage's wall",
    x: [-1705.1, -1443] as Pair
  },
  steelTower: {
    source: 'scan',
    from: 'BB 4: two legs a side, each with a shoe and a footing about its middle',
    legs: steelLegs,
    y: [10.8, 11.95] as Pair,
    shoe: { half: 1.7, y: [10.5, 12.45] as Pair },
    footing: { half: 2.1, y: [9.5, 13.7] as Pair },
    // 0.8 in BB: kept 0.05 behind the sides of the bars it crosses
    strutAlong: 0.75,
    bar: { along: 0.85, deep: 0.7 }
  },
  steelTowerHeads: {
    source: 'fit',
    from: "BB 4 has the legs' tops at 38.0 and 38.8, 0.2 short of the truss: on into its chord",
    into: 0.05
  },
  steelTowerStruts: {
    source: 'guess',
    from: 'BB 4: how deep the struts are, and how wide the upper ones, whose tops are read',
    deep: 0.8,
    upperTop: { A: 38, B: 38.85 },
    upperAlong: 0.7
  },
  steelTowerUnseen: {
    source: 'guess',
    from: "BB 4: the bars from the middle up to the legs' tops, the lower half mirrored",
    y: 11,
    top: { A: 38, B: 38.8 }
  },
  steelTowerBarEnds: { source: 'fit', from: '|Y| inside the legs and the shoes', y: 11.4 },
  steelTowerSides: {
    source: 'scan',
    from: "BB 4: the X on each long side, the middle of its bars at the legs' middles",
    x: [-1588.3, -1559.1] as Pair,
    bars: [
      [22.7, 38.05],
      [37.2, 23.7]
    ] as readonly Pair[],
    y: [11, 11.8] as Pair,
    deep: 1
  },
  steelTowerPlate: {
    source: 'scan',
    from: 'read for the model: the plate on the crossing, 0.05 proud of the bars',
    x: [-1575.8, -1571.6] as Pair,
    y: [10.95, 11.85] as Pair,
    z: [29, 31.7] as Pair
  },
  sfBody: {
    source: 'scan',
    from: 'BB 5: the main part and the wider rear block, up to the lower road',
    // `front` over the lower road; under it each tier has its own, round the buttresses, read for
    // the model: Settled has -1700.2, then 1 in 8 with no step at the ledges
    x: { front: -1705, step: -1730, rear: -1747.4 },
    tiers: sfTiers,
    // read for the model: over the first ledge the rear block's sides stand back at both ends
    notch: { x: [-1746.2, -1731.4] as Pair, deep: 0.6 }
  },
  sfButtress: {
    source: 'scan',
    from: 'BB 5, each side as one lean; X over the first ledge read for the model',
    // z, the X of its front and its inner and outer |Y|, at the foot and the head of each tier
    tiers: [
      [
        { z: -1, front: -1693.22, y: [6.2, 13.97] },
        { z: 11.45, front: -1693.22, y: [6.2, 13.97] }
      ],
      [
        { z: 11.45, front: -1694.05, y: [6.8, 13.65] },
        { z: 15.85, front: -1695.65, y: [6.8, 13.35] }
      ],
      [
        { z: 15.85, front: -1696.06, y: [7.25, 13.16] },
        { z: 34.58, front: -1702.32, y: [7.8, 12.6] }
      ]
    ] as readonly (readonly { z: number; front: number; y: Pair }[])[]
  },
  sfButtressHead: {
    source: 'scan',
    from: 'read for the model: outside on each buttress the lean ends, upright to a flat top',
    front: -1700.6,
    y: [11.6, 12.5] as Pair,
    top: 33.85
  },
  sfFit: {
    source: 'fit',
    from: "in the body, X; in the drawn upper road's slab, |Y| and z; in a buttress, its head's",
    innerY: 11.05,
    x: { front: -1705.5, rear: -1731 },
    head: { back: -1702.5, foot: 29 },
    z: 44.3,
    lintel: 44.8
  },
  sfWalls: {
    source: 'scan',
    from: 'BB 5: beside the lower road; tops read for the model; level in Settled',
    foot: 13.42,
    outerY: 13,
    rear: 14.93,
    overRoad: 0.1,
    // the parapet on them
    parapet: { innerY: 12.55, overRoad: 1.12 }
  },
  sfMouth: {
    source: 'drawing',
    from: 'BB 5, H360 and H361: |Y| of the walls beside the lower road',
    y: 10.36
  },
  sfOpenings: {
    source: 'scan',
    // the sill, 38.95 in BB, is level to |Y| `level` and falls to `outside` at the wall's face
    from: 'BB 5: three a side, between the roads; their sills read for the model',
    z: [38.77, 43.9] as Pair,
    sill: { level: 12.15, outside: 37.85 },
    x: [
      [-1727.8, -1722.6],
      [-1721, -1716.4],
      [-1714.6, -1710.1]
    ] as readonly Pair[]
  },
  sfHall: {
    source: 'guess',
    from: 'the body ends in the drawn slab of the lower road; past its end the floor is just over it',
    raised: { x: -1719.5, y: 10.6, foot: 37, top: 37.8 }
  },
  sfRearBlocks: {
    source: 'scan',
    from: 'BB 5: beside the upper road; (X, z) of their tops',
    y: [10.26, 14.65] as Pair,
    top: [
      [-1746, 48.15],
      [-1731, 48.6]
    ] as readonly [Pair, Pair]
  },
  sfFrontBlocks: {
    source: 'scan',
    from: "BB 5; read for the model: 13.05 wide by the wall only, lower along the truss's end",
    innerY: 10,
    // 47.45 in BB: 0.05 over the truss's chord, which ends inside it
    wide: { x: [-1705.7, -1703.7] as Pair, outerY: 13.05, top: 47.55 },
    narrow: { x: [-1703.7, -1699.1] as Pair, outerY: 12.45, top: 47.15 }
  },
  sfCoverFoot: {
    source: 'guess',
    from: 'the underside of the front blocks, in the slab',
    z: 45.9
  },
  ybPylons: {
    source: 'drawing',
    from: 'BB 6, H376: |Y|; their faces, x = by z + at, and their tops are scan',
    y: [6.71, 13.41] as Pair,
    face: { by: 0.2496, at: 1424.84 },
    top: 41.85
  },
  ybWall: {
    source: 'drawing',
    from: 'BB 6: (z, X) of the wall between the pylons; not seen',
    front: [
      [21, 1434.4],
      [41.9, 1436.7]
    ] as readonly [Pair, Pair]
  },
  ybBody: {
    source: 'scan',
    from: 'BB 6; both fronts, (z, X), read for the model: the points override Settled',
    // the second front, from inside the pylons out; the sides step in at 42.55 and at 46.3
    front: [
      [30, 1435.08],
      [42, 1436.65]
    ] as readonly [Pair, Pair],
    innerY: 13.2,
    lowY: 14.85,
    lowTop: 42.55,
    // over it: leaning to the floor, then upright
    upper: { lean: [1437.08, 1437.36] as Pair, x: 1437.6, midY: 14.5, highY: 14.2 }
  },
  ybWalls: {
    source: 'scan',
    from: 'BB 6: beside the upper road; (X, z) of their tops; the rest read for the model',
    innerY: 11.5,
    top: [
      [1439, 55.42],
      [1460, 54.93]
    ] as readonly [Pair, Pair],
    // BB has both sides alike. To the north-west the wall ends at X `to`: behind it there is a walk
    // with a parapet; to the south-east it goes on from `from` with its inner side farther out
    northWest: { to: 1451.3 },
    southEast: { from: 1449.6, innerY: 12.35 },
    parapet: { innerY: 13.75, top: 54.5, wideInnerY: 15.85, wideTop: 54.3 }
  },
  ybWide: {
    source: 'scan',
    from: 'BB 6: the wider part at the rear',
    x: [1461.7, 1476.5] as Pair,
    lowY: 16.75,
    lowTop: 45.35,
    highY: 16.35,
    top: 54.75
  },
  ybWalk: {
    source: 'scan',
    // from the wall beside the lower road out to where the walls beside the upper one begin
    from: 'read for the model: on a wall beside the lower road, whose top is the walk (BB 1)',
    innerY: 9.8,
    front: 1438.3,
    overRoad: 0.2,
    // to the north-west, out to the parapet
    wide: { front: 1451, overRoad: 0.1 }
  },
  ybHall: {
    source: 'guess',
    from: "the lower road's way in, to the wider part; its floor just over the end of the slab",
    floor: 46.2
  },
  ybFit: {
    source: 'fit',
    from: "X inside the wider part and short of its rear; z inside the drawn upper road's slab",
    x: { front: 1437.2, back: 1462, walkEnd: 1476.4 },
    z: 52.8,
    hoodFoot: 53.5
  },
  ybHoods: {
    source: 'scan',
    from: 'BB 1: (X, z) of the top of the hood over each cable',
    y: [9.35, 10.65] as Pair,
    top: [
      [1444.4, 56.32],
      [1446, 56.16],
      [1447, 55.85],
      [1448, 55.28],
      [1449, 54.51],
      [1450, 54.1]
    ] as readonly Pair[]
  }
} satisfies Record<string, Sized & Record<string, unknown>>;

/** The upper road at x. */
export const roadZ = (x: number): number => heightOn(SIZES.road.rows, x);

/** Names of the groups that are guesses. */
export const guesses = (): string[] => guessesOf(SIZES);
