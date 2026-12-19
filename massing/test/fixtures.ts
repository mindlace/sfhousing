import { fromFrame, type Pt, type Ring } from '../geom/frame';
import { DETAIL, floorAreaM2, STORY_M, type Box, type Massing } from '../geom/massing';
import { area, intersect, pointInRing, region, union } from '../geom/rings';
import { rngFor } from '../lib/rng';
import { groupOf } from '../population/sample';
import {
  bandOf,
  eraOf,
  type Lot,
  type Population,
  type PopulationCounts,
  type RealBuilding
} from '../population/types';
import sample from './sample.json';

/** A synthetic lot in its own frame (metres, front edge on y = 0); a subset of the population's `Lot`. */
export interface FixtureLot {
  id: string;
  outer: Ring;
  rings: Ring[];
  areaM2: number;
  /** One per edge of `outer`: edge i runs from outer[i] to outer[i + 1]. */
  streetSides: boolean[];
}

/** Axis-aligned rectangle, CCW. */
export const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1]
];

const lot = (id: string, outer: Ring, areaM2: number, streetSides: boolean[]): FixtureLot => ({
  id,
  outer,
  rings: [outer],
  areaM2,
  streetSides
});

/** A row lot, 25 ft by 100 ft: 7.6 × 30.5 m = 231.8 m², the street on the front. */
export const rowLot = (): FixtureLot =>
  lot('row', rect(0, 0, 7.6, 30.5), 7.6 * 30.5, [true, false, false, false]);

/** A corner lot, 50 × 60 m = 3,000 m², streets on the front (edge 0) and the left side (edge 3). */
export const cornerLot = (): FixtureLot =>
  lot('corner', rect(0, 0, 50, 60), 3000, [true, false, false, true]);

/** A through lot, 10 by 40 m, streets on the front (edge 0) and the back (edge 2). */
export const throughLot = (): FixtureLot =>
  lot('through', rect(0, 0, 10, 40), 400, [true, false, true, false]);

/** A lot whose front is an arc of 12 edges, 40 m radius by default, `degrees` of it, 30 m deep. */
export const arcLot = (degrees: number, id = 'arc', radiusM = 40): FixtureLot => {
  const halfSpan = (degrees / 2 / 180) * Math.PI;
  const centreX = radiusM * Math.sin(halfSpan);
  const outer: Ring = [];
  for (let k = 0; k <= 12; k++) {
    const turn = -halfSpan + (2 * halfSpan * k) / 12;
    outer.push([centreX + radiusM * Math.sin(turn), radiusM - radiusM * Math.cos(turn)]);
  }
  outer.push([2 * centreX, 30], [0, 30]);
  const streetSides = outer.map((_, k) => k < 12);
  return lot(id, outer, Math.abs(area([outer])), streetSides);
};

/** An arc of 12 edges, 40 m radius, 40° of it, 30 m deep. */
export const curvedLot = (): FixtureLot => arcLot(40, 'curved');

/** The same arc turning 90°: one long curved street side, not a corner. */
export const curved90Lot = (): FixtureLot => arcLot(90, 'curved90');

/** A 50 by 60 m lot, streets on the front and the left, the corner rounded in 3 edges, 3 m radius. */
export const roundedCornerLot = (): FixtureLot => {
  const outer: Ring = [
    [3, 0],
    [50, 0],
    [50, 60],
    [0, 60],
    [0, 3],
    [3 + 3 * Math.cos((210 / 180) * Math.PI), 3 + 3 * Math.sin((210 / 180) * Math.PI)],
    [3 + 3 * Math.cos((240 / 180) * Math.PI), 3 + 3 * Math.sin((240 / 180) * Math.PI)]
  ];
  return lot('rounded', outer, Math.abs(area([outer])), [
    true,
    false,
    false,
    true,
    true,
    true,
    true
  ]);
};

/** A 20 m wide lot whose back is one edge slanted `degrees` off square. */
export const slantedBackLot = (degrees: number): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [20, 0],
    [20, 30],
    [0, 30 + 20 * Math.tan((degrees * Math.PI) / 180)]
  ];
  return lot('slanted', outer, Math.abs(area([outer])), [true, false, false, false]);
};

/** A 20 m wide lot with a pitched back: two edges at 45° meeting 10 m behind the sides. */
export const kiteLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [20, 0],
    [20, 30],
    [10, 40],
    [0, 30]
  ];
  return lot('kite', outer, Math.abs(area([outer])), [true, false, false, false, false]);
};

/** A 30 m wide lot closed by one long diagonal back edge, 59° off square. */
export const diagonalBackLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [30, 0],
    [30, 30],
    [0, 80]
  ];
  return lot('diagonal', outer, Math.abs(area([outer])), [true, false, false, false]);
};

/** An L: the street on the 10 m short leg, the 30 m long leg running off to one side. */
export const lShapeLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [10, 0],
    [10, 40],
    [-30, 40],
    [-30, 20],
    [0, 20]
  ];
  return lot('ell', outer, Math.abs(area([outer])), [true, false, false, false, false, false]);
};

/** A lot whose front is an S: 12 edges of 5 m, the heading swinging 30° each way, net turn 0. */
export const sCurveLot = (): FixtureLot => {
  const outer: Ring = [[0, 0]];
  for (let k = 0; k < 12; k++) {
    const heading = ((30 * Math.sin((2 * Math.PI * k) / 12)) / 180) * Math.PI;
    const last = outer[outer.length - 1];
    outer.push([last[0] + 5 * Math.cos(heading), last[1] + 5 * Math.sin(heading)]);
  }
  const endX = outer[12][0];
  outer.push([endX, 40], [0, 40]);
  return lot(
    's-curve',
    outer,
    Math.abs(area([outer])),
    outer.map((_, k) => k < 12)
  );
};

/** A 20 by 30 m lot whose front carries a 0.2 m spike into the lot, the street on all of it. */
export const spikeLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [9.9, 0],
    [10, 0.2],
    [10.1, 0],
    [20, 0],
    [20, 30],
    [0, 30]
  ];
  return lot('spike', outer, Math.abs(area([outer])), [
    true,
    true,
    true,
    true,
    false,
    false,
    false
  ]);
};

/** A 30 m frontage with one vertex 0.15 m off the line, between two near points. */
export const bumpLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [14.9, 0],
    [15, 0.15],
    [15.1, 0],
    [30, 0],
    [30, 30],
    [0, 30]
  ];
  return lot('bump', outer, Math.abs(area([outer])), [true, true, true, true, false, false, false]);
};

/** A 20 by 30 m lot whose street frontage steps `stepM` sideways half way along. */
export const steppedFrontLot = (stepM: number): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [10, 0],
    [10, stepM],
    [20, stepM],
    [20, 30],
    [0, 30]
  ];
  return lot('step', outer, Math.abs(area([outer])), [true, true, true, false, false, false]);
};

/** A 7.6 by 30.5 m corner lot (a 25 ft frontage), streets on the front and the left. */
export const narrowCornerLot = (): FixtureLot =>
  lot('narrow-corner', rect(0, 0, 7.6, 30.5), 7.6 * 30.5, [true, false, false, true]);

/** The same with a 3 m chamfer at the street corner, flagged as street unless `flagged` is false. */
export const chamferedNarrowLot = (flagged = true): FixtureLot => {
  const outer: Ring = [
    [3, 0],
    [7.6, 0],
    [7.6, 30.5],
    [0, 30.5],
    [0, 3]
  ];
  return lot(flagged ? 'chamfered' : 'chamfered-open', outer, Math.abs(area([outer])), [
    true,
    false,
    false,
    true,
    flagged
  ]);
};

/** A 20 by 30 m corner lot, streets on the front and the left. */
export const smallCornerLot = (): FixtureLot =>
  lot('small-corner', rect(0, 0, 20, 30), 600, [true, false, false, true]);

/** A 20 by 30 m lot whose street front is four collinear pieces of 5 m, all flagged. */
export const splitStreetLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [5, 0],
    [10, 0],
    [15, 0],
    [20, 0],
    [20, 30],
    [0, 30]
  ];
  return lot('split-street', outer, 600, [true, true, true, true, false, false, false]);
};

/** A 20 by 30 m lot whose straight front is flagged for its first `flaggedM` only, then not. */
export const partStreetFrontLot = (flaggedM: number): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [flaggedM, 0],
    [20, 0],
    [20, 30],
    [0, 30]
  ];
  return lot(`part-front-${flaggedM}`, outer, 600, [true, false, false, false, false]);
};

/**
 * A 55 m front of three nearly collinear pieces (18, 22 and 15 m, their joints 0.1 m off the
 * line), only the 22 m middle flagged, 30 m deep: the street is that piece alone.
 */
export const nearlyStraightFrontLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [18, 0.1],
    [40, 0.1],
    [55, 0],
    [55, 30],
    [0, 30]
  ];
  return lot('nearly-straight', outer, Math.abs(area([outer])), [
    false,
    true,
    false,
    false,
    false,
    false
  ]);
};

/**
 * A 30 by 60 m lot, the street on its front and on the front 20 m of its left wall; the left wall
 * is two nearly collinear pieces (40 m and 20 m, the joint 0.1 m off the line).
 */
export const flaggedWallLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [30, 0],
    [30, 60],
    [0, 60],
    [0.1, 20]
  ];
  return lot('flagged-wall', outer, Math.abs(area([outer])), [true, false, false, false, true]);
};

/** A 10 by 30 m row lot whose straight right wall is flagged for `pieceM` between 25 m back and 25 m + pieceM. */
export const shortFlaggedPieceLot = (pieceM: number): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [10, 0],
    [10, 25],
    [10, 25 + pieceM],
    [10, 30],
    [0, 30]
  ];
  return lot(`short-piece-${pieceM}`, outer, 300, [true, false, true, false, false, false]);
};

/**
 * A through lot: a 30 m front street, a 10 m back street, the right wall square and the left a
 * 44.7 m diagonal running from one street to the other, facing 63° off the back.
 */
export const diagonalThroughLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [30, 0],
    [30, 40],
    [20, 40]
  ];
  return lot('diagonal-through', outer, Math.abs(area([outer])), [true, false, true, false]);
};

/** A ring of `points` with the street on the edges `streets` lists, as a fixture lot. */
const ringLot = (id: string, outer: Ring, streets: number[]): FixtureLot =>
  lot(
    id,
    outer,
    Math.abs(area([outer])),
    outer.map((_, k) => streets.includes(k))
  );

/** A bottle: a 20 by 20 m body, shoulders to a 6 m neck 11 m long; streets at the bottom and the neck's top. */
export const bottleLot = (): FixtureLot =>
  ringLot(
    'bottle',
    [
      [0, 0],
      [20, 0],
      [20, 20],
      [13, 24],
      [13, 35],
      [7, 35],
      [7, 24],
      [0, 20]
    ],
    [0, 4]
  );

/** An L-shaped through lot: the 10 m front street and a 12 m back street offset by jogs. */
export const lThroughLot = (): FixtureLot =>
  ringLot(
    'l-through',
    [
      [0, 0],
      [10, 0],
      [10, 15],
      [14, 15],
      [14, 40],
      [2, 40],
      [2, 25],
      [0, 25]
    ],
    [0, 4]
  );

/** A 10 by 40 m through lot whose left wall jogs 1 m half way back. */
export const joggedThroughLot = (): FixtureLot =>
  ringLot(
    'jogged-through',
    [
      [0, 0],
      [10, 0],
      [10, 40],
      [1, 40],
      [1, 20],
      [0, 20]
    ],
    [0, 2]
  );

/** A 20 by 30 m lot with streets on its front and both flanks. */
export const threeStreetLot = (): FixtureLot =>
  ringLot('three-street', rect(0, 0, 20, 30), [0, 1, 3]);

/** A right triangle cornered by two streets, its 36 m hypotenuse facing the back. */
export const corneredTriangleLot = (): FixtureLot =>
  ringLot(
    'cornered-triangle',
    [
      [0, 0],
      [20, 0],
      [0, 30]
    ],
    [0, 2]
  );

/** A 10 by 30 m row lot whose side walls are flagged for their back 2.5 m. */
export const backScrapsLot = (): FixtureLot =>
  ringLot(
    'back-scraps',
    [
      [0, 0],
      [10, 0],
      [10, 27.5],
      [10, 30],
      [0, 30],
      [0, 27.5]
    ],
    [0, 2, 4]
  );

/** A 20 m wide lot whose back line steps 6 m deeper by a steep diagonal (72° off the back). */
export const diagonalStepBackLot = (): FixtureLot =>
  ringLot(
    'diagonal-step-back',
    [
      [0, 0],
      [20, 0],
      [20, 30],
      [12, 30],
      [10, 36],
      [0, 36]
    ],
    [0]
  );

/** A 20 by 30 m lot whose front street has an unflagged 3 m hole, 8 m along. */
export const holedFrontLot = (): FixtureLot =>
  ringLot(
    'holed-front',
    [
      [0, 0],
      [8, 0],
      [11, 0],
      [20, 0],
      [20, 30],
      [0, 30]
    ],
    [0, 2]
  );

/** A 10 m wide lot whose back line steps 1 m deeper 2.5 m from its right wall. */
export const steppedBackLot = (): FixtureLot =>
  ringLot(
    'stepped-back',
    [
      [0, 0],
      [10, 0],
      [10, 30],
      [7.5, 30],
      [7.5, 31],
      [0, 31]
    ],
    [0]
  );

/** A three-street lot (front and both flanks) whose right street wraps 2.1 m onto the back. */
export const threeStreetWrapLot = (): FixtureLot =>
  ringLot(
    'three-street-wrap',
    [
      [0, 0],
      [20, 0],
      [20, 30],
      [17.9, 30],
      [0, 30]
    ],
    [0, 1, 2, 4]
  );

/** A 20 by 30 m lot whose back line carries a 2.3 m flagged scrap in its middle. */
export const backScrapLot = (): FixtureLot =>
  ringLot(
    'back-scrap',
    [
      [0, 0],
      [20, 0],
      [20, 30],
      [11, 30],
      [8.7, 30],
      [0, 30]
    ],
    [0, 3]
  );

/** A 10 by 40 m through lot whose back street is exactly 5 m of its back line. */
export const fiveMetreBackLot = (): FixtureLot =>
  ringLot(
    'five-metre-back',
    [
      [0, 0],
      [10, 0],
      [10, 40],
      [5, 40],
      [0, 40]
    ],
    [0, 2]
  );

/** A 20 by 20 m lot with a 4 m wide tail running 12 m back from the middle of its back line. */
export const tailLot = (): FixtureLot =>
  ringLot(
    'tail',
    [
      [0, 0],
      [20, 0],
      [20, 20],
      [12, 20],
      [12, 32],
      [8, 32],
      [8, 20],
      [0, 20]
    ],
    [0]
  );

/** The 120° arc of 12 edges, 40 m radius, its street cut by holes at edges 4 and 8. */
export const holedArcLot = (): FixtureLot => {
  const arc = arcLot(120, 'holed-arc');
  return { ...arc, streetSides: arc.streetSides.map((flag, k) => flag && k !== 4 && k !== 8) };
};

/** A 10 by 30 m row lot whose left wall jogs `jogM` sideways half way back, the jog facing the back. */
export const joggedWallLot = (jogM: number): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [10, 0],
    [10, 30],
    [jogM, 30],
    [jogM, 15],
    [0, 15]
  ];
  return lot(`jogged-${jogM}`, outer, Math.abs(area([outer])), [
    true,
    false,
    false,
    false,
    false,
    false
  ]);
};

/** A 6 by 6 m corner lot. */
export const tinyCornerLot = (): FixtureLot =>
  lot('tiny-corner', rect(0, 0, 6, 6), 36, [true, false, false, true]);

/** A 7 by 7 m island: a street on every side. */
export const islandLot = (): FixtureLot =>
  lot('island', rect(0, 0, 7, 7), 49, [true, true, true, true]);

/** A row lot with a 5 m wide, 10 m long tab on its right side, 10 m from the front. */
export const tabLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [7.6, 0],
    [7.6, 10],
    [12.6, 10],
    [12.6, 20],
    [7.6, 20],
    [7.6, 30.5],
    [0, 30.5]
  ];
  return lot('tab', outer, Math.abs(area([outer])), [
    true,
    false,
    false,
    false,
    false,
    false,
    false,
    false
  ]);
};

/** A street of three collinear pieces, the 1 m middle one not flagged as street. */
export const gappedStreetLot = (): FixtureLot => {
  const outer: Ring = [
    [0, 0],
    [10, 0],
    [11, 0],
    [20, 0],
    [20, 30],
    [0, 30]
  ];
  return lot('gapped', outer, 600, [true, false, true, false, false, false]);
};

/** A flag lot: a 4 m pole 20 m long to a 20 by 20 m flag; the street on the pole's end. */
export const flagLot = (): FixtureLot =>
  lot(
    'flag',
    [
      [8, 0],
      [12, 0],
      [12, 20],
      [20, 20],
      [20, 40],
      [0, 40],
      [0, 20],
      [8, 20]
    ],
    4 * 20 + 20 * 20,
    [true, false, false, false, false, false, false, false]
  );

/** A triangle with 30° at its sharp corner; the street on its long edge, the front. */
export const flatironLot = (): FixtureLot => {
  const apex: Pt = [30 * Math.cos(Math.PI / 6), 30 * Math.sin(Math.PI / 6)];
  const outer: Ring = [[0, 0], [40, 0], apex];
  return lot('flatiron', outer, Math.abs(area([outer])), [true, false, false]);
};

/** A row lot with one interior bend of `degrees` in its left side, half way back. */
export const bentLot = (degrees: number): FixtureLot => {
  const widthM = 16;
  const depthM = 30.5;
  const dent = (depthM / 2) * Math.tan((degrees * Math.PI) / 360);
  const outer: Ring = [
    [0, 0],
    [widthM, 0],
    [widthM, depthM],
    [0, depthM],
    [dent, depthM / 2]
  ];
  return lot('bent', outer, Math.abs(area([outer])), [true, false, false, false, false]);
};

/** lotOf(rowLot()) with streetSides all false and frameFallback true. */
export const fallbackLot = (): Lot => ({
  ...lotOf(rowLot()),
  streetSides: [false, false, false, false],
  frameFallback: true
});

/** lotOf(rowLot()) with its second corner repeated (a zero-length edge). */
export const repeatedPointLot = (): Lot => {
  const base = lotOf(rowLot());
  const outer: Ring = [base.outer[0], base.outer[1], base.outer[1], base.outer[2], base.outer[3]];
  return { ...base, outer, rings: [outer], streetSides: [true, false, false, false, false] };
};

/** The side lean of `skewLot`: 35 m deep at 27° off square, so the rear is shifted 17.83 m. */
export const SKEW_SHIFT_M = 35 * Math.tan((27 * Math.PI) / 180);

/** A parallelogram 40 m along the front and 35 m deep, its sides at 27°: 40 × 35 = 1,400 m². */
export const skewLot = (): FixtureLot =>
  lot(
    'skew',
    [
      [0, 0],
      [40, 0],
      [40 + SKEW_SHIFT_M, 35],
      [SKEW_SHIFT_M, 35]
    ],
    1400,
    [true, false, false, false]
  );

/**
 * The trial's "Wedge on Market St" (massing-brush.html): street along the front, as the trial's
 * `side: [1, 0]`. Area by shoelace: (62·0 − 0·0) + (62·34 − 46·0) + (46·50 − 0·34) + 0 = 4,408,
 * halved: 2,204 m².
 */
export const wedgeLot = (): FixtureLot =>
  lot(
    'wedge',
    [
      [0, 0],
      [62, 0],
      [46, 34],
      [0, 50]
    ],
    2204,
    [true, false, false, false]
  );

/**
 * A perimeter block on `cornerLot()`: four 12 m bars five stories high (15.5 m) round an open
 * court of 26 × 36 m (x 12 to 38, y 12 to 48).
 */
export const courtBuilding = (): Box[] => [
  { ring: rect(0, 0, 50, 12), baseM: 0, topM: 15.5 },
  { ring: rect(0, 48, 50, 60), baseM: 0, topM: 15.5 },
  { ring: rect(0, 12, 12, 48), baseM: 0, topM: 15.5 },
  { ring: rect(38, 12, 50, 48), baseM: 0, topM: 15.5 }
];

/** A four-story podium (12.4 m) over the whole footprint and a 20 × 20 m tower to 60 m. */
export const podiumTower = (): Box[] => [
  { ring: null, baseM: 0, topM: 12.4 },
  { ring: rect(10, 10, 30, 30), baseM: 12.4, topM: 60 }
];

/** An eight-story slab (24.8 m), 40 × 15 m, set 5 m back from the front. */
export const slab = (): Box[] => [{ ring: rect(5, 5, 45, 20), baseM: 0, topM: 24.8 }];

/** The union of 1 m cells whose centres fall in the lot: what a working grid leaves. */
export function cellUnionAlong(fixture: FixtureLot): Ring {
  let maxX = 0;
  let maxY = 0;
  for (const [x, y] of fixture.outer) {
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const cells: Ring[] = [];
  for (let j = 0; j < Math.ceil(maxY); j++) {
    for (let i = 0; i < Math.ceil(maxX); i++) {
      if (pointInRing([i + 0.5, j + 0.5], fixture.outer)) cells.push(rect(i, j, i + 1, j + 1));
    }
  }
  return largestOuter(union(cells));
}

/** A 30 × 25 m rectangle from (5, 5) clipped to the lot: straight lot sides, no stair. */
export function intersectRect(fixture: FixtureLot): Ring {
  return largestOuter(intersect(region([rect(5, 5, 35, 30)]), region(fixture.rings)));
}

function largestOuter(rings: Ring[]): Ring {
  let best: Ring = [];
  let bestArea = 0;
  for (const r of rings) {
    let twice = 0;
    for (let i = 0; i < r.length; i++) {
      const [ax, ay] = r[i];
      const [bx, by] = r[(i + 1) % r.length];
      twice += ax * by - bx * ay;
    }
    if (twice / 2 > bestArea) {
      bestArea = twice / 2;
      best = r;
    }
  }
  return best;
}

const syntheticStories = [
  [2, 2],
  [3, 5],
  [6, 8],
  [7, 10]
] as const;
const syntheticSize = [
  [7, 25],
  [14, 32],
  [26, 40],
  [50, 60]
] as const;

/**
 * A population of `count` synthetic buildings on rectangular lots, three to a block, blocks
 * 120 m apart on a grid: building k aims at band k % 4 and is of era (k / 4) % 3. Each is one
 * column of whole stories over a front bar of 50 to 80% of the lot's depth, half of them with a
 * side wing (an L), so only footprints and heights vary. Each lot has a taller building on its
 * left and a lower one on its right, both smaller than its own, so no building copies one.
 */
export function syntheticPopulation(count = 300): Population {
  const buildings: RealBuilding[] = [];
  for (let k = 0; k < count; k++) {
    const rng = rngFor('synthetic-building', k);
    const aim = k % 4;
    const blockIndex = Math.floor(k / 3);
    const block = `S${String(blockIndex).padStart(3, '0')}`;
    const id = `L${String(k).padStart(4, '0')}`;
    const width = syntheticSize[aim][0] + Math.floor(rng() * 4);
    const depth = syntheticSize[aim][1];
    const [low, high] = syntheticStories[aim];
    const stories = low + Math.floor(rng() * (high - low + 1));
    const barDepth = Math.round(depth * (0.5 + 0.3 * rng()));
    const wingWidth = Math.max(3, Math.round(width * 0.4));
    const wingDepth = Math.round(depth * 0.85);
    const ring: Ring =
      rng() < 0.5
        ? rect(0, 0, width, barDepth)
        : [
            [0, 0],
            [width, 0],
            [width, barDepth],
            [wingWidth, barDepth],
            [wingWidth, wingDepth],
            [0, wingDepth]
          ];
    const massing: Massing = { columns: [{ rings: [ring], topM: stories * STORY_M }] };
    const floor = floorAreaM2(massing);
    const year = [1920, 1965, 2005][Math.floor(k / 4) % 3];
    const leftWidth = Math.max(3, Math.round(width * 0.6));
    const neighbours: Massing = {
      columns: [
        {
          rings: [rect(-leftWidth, 2, 0, 2 + Math.round(depth * 0.5))],
          topM: (stories + 2) * STORY_M
        },
        {
          rings: [rect(width, 0, width + 5, Math.round(depth * 0.7))],
          topM: Math.max(1, stories - 1) * STORY_M
        }
      ]
    };
    const centre: Pt = [(blockIndex % 10) * 120 + 25 * (k % 3), Math.floor(blockIndex / 10) * 120];
    const outer = rect(0, 0, width, depth);
    buildings.push({
      id,
      lot: {
        id,
        outlineId: id,
        block,
        outer,
        rings: [outer],
        areaM2: width * depth,
        streetSides: [true, false, false, false],
        frameFallback: false,
        frame: { origin: centre, u: [1, 0], v: [0, 1] },
        label7131: centre,
        labelLngLat: [0, 0],
        centre7131: centre,
        neighbourhood: 'Synthetic',
        neighbours,
        neighbourLots: [`${id}-left`, `${id}-right`]
      },
      homesRoll: Math.max(2, Math.round(floor / (70 + 70 * rng()))),
      year,
      era: eraOf(year),
      floorAreaM2: floor,
      band: bandOf(floor),
      group: groupOf(block),
      homesFrom: 'roll',
      useClass: 'residential',
      source: 'building-boxes',
      detail: DETAIL.id,
      massing,
      lidarIds: [],
      twinIds: []
    });
  }
  return {
    key: 'synthetic',
    source: 'building-boxes',
    detail: DETAIL.id,
    buildings,
    counts: {} as PopulationCounts
  };
}

/**
 * A fixture lot as a population `Lot`, its frame turned `angleDeg` from EPSG:7131's axes at a
 * point in the city, the label point at the middle of its bounding box, no neighbours.
 */
export function lotOf(fixture: FixtureLot, angleDeg = 0): Lot {
  const turn = (angleDeg * Math.PI) / 180;
  const u: Pt = [Math.cos(turn), Math.sin(turn)];
  const frame = { origin: [50000, 25000] as Pt, u, v: [-u[1], u[0]] as Pt };
  const xs = fixture.outer.map((p) => p[0]);
  const ys = fixture.outer.map((p) => p[1]);
  const middle: Pt = [
    (Math.min(...xs) + Math.max(...xs)) / 2,
    (Math.min(...ys) + Math.max(...ys)) / 2
  ];
  const label7131 = fromFrame(frame, middle);
  return {
    id: fixture.id,
    outlineId: fixture.id,
    block: `B-${fixture.id}`,
    outer: fixture.outer,
    rings: fixture.rings,
    areaM2: fixture.areaM2,
    streetSides: fixture.streetSides,
    frameFallback: false,
    frame,
    label7131,
    labelLngLat: [-122.42, 37.77],
    centre7131: label7131,
    neighbourhood: 'Fixture',
    neighbours: { columns: [] },
    neighbourLots: []
  };
}

/** A real building of `massing` on a fixture lot, of the modern era, as a population holds it. */
export function buildingOn(lot: Lot, massing: Massing, homesRoll = 10): RealBuilding {
  const floor = floorAreaM2(massing);
  return {
    id: lot.id,
    lot,
    homesRoll,
    year: 2005,
    era: eraOf(2005),
    floorAreaM2: floor,
    band: bandOf(floor),
    group: groupOf(lot.block),
    homesFrom: 'roll',
    useClass: 'residential',
    source: 'building-boxes',
    detail: DETAIL.id,
    massing,
    lidarIds: [],
    twinIds: []
  };
}

const sampleBuildings = (sample as unknown as { buildings: RealBuilding[] }).buildings;
/** Copies are made of the sample buildings that measure fast (4715012 and 4715013 are slow). */
const fastBases = sampleBuildings.filter((b) => !b.id.startsWith('4715'));
const COPY_YEARS = [1920, 1965, 2005];

/** The 12 sample buildings' ids. */
export const SAMPLE_IDS: readonly string[] = sampleBuildings.map((b) => b.id);

/** A deep copy of a fast sample building on a block of its own, so every fold has enough buildings. */
export function copyOn(block: string, k: number, year = COPY_YEARS[k % 3]): RealBuilding {
  const base = structuredClone(fastBases[k % fastBases.length]);
  const id = `${block}001`;
  const floorPerHome = 70 + 90 * rngFor('leak-floor-per-home', k)();
  return {
    ...base,
    id,
    lot: { ...base.lot, id, outlineId: id, block },
    year,
    era: year <= 1945 ? '1901-1945' : year <= 1989 ? '1946-1989' : '1990-2022',
    homesRoll: Math.max(2, Math.round(base.floorAreaM2 / floorPerHome)),
    group: groupOf(block),
    twinIds: []
  };
}

/** A population of the buildings. */
export function populationOf(buildings: RealBuilding[]): Population {
  return {
    key: 'leak-spec',
    source: 'building-boxes',
    detail: sampleBuildings[0].detail,
    buildings,
    counts: {} as Population['counts']
  };
}

/**
 * The committed sample's 12 buildings and 240 copies of its fast ones on blocks of their own:
 * enough that every fold's library fits every band (a library of the 12 alone throws in
 * fitFloorPerHomeBands, judge/fitted.ts:213).
 */
export function sampleWithCopies(): Population {
  const copies = Array.from({ length: 240 }, (_, k) => copyOn(`Z${k}`, k));
  return populationOf([...sampleBuildings, ...copies]);
}

const FIXTURE_STORIES_M = 3 * STORY_M;
const oneColumn = (ring: Ring, topM = FIXTURE_STORIES_M): Massing => ({
  columns: [{ rings: [ring], topM }]
});

/** 11 by 30 m, street on the front (edge 0). */
export const wideRowLot = (): FixtureLot =>
  lot('wide-row', rect(0, 0, 11, 30), 11 * 30, [true, false, false, false]);

/** The plain 11 by 12 m box, 3 stories, front on y = 0. */
export const boxMassing = (): Massing => oneColumn(rect(0, 0, 11, 12));

/**
 * 11 m wide, 12 m deep; front planes [0,1] at y 0.6, [1,3.5] at 0, [3.5,7.5] at 0.6,
 * [7.5,10] at 0, [10,11] at 0.6: two 2.5 m bays 0.6 m proud with a 4 m recess between.
 */
export const bayHouseMassing = (): Massing =>
  oneColumn([
    [0, 0.6],
    [1, 0.6],
    [1, 0],
    [3.5, 0],
    [3.5, 0.6],
    [7.5, 0.6],
    [7.5, 0],
    [10, 0],
    [10, 0.6],
    [11, 0.6],
    [11, 12],
    [0, 12]
  ]);

/** The same 11 by 12 m with a V notch 2.4 m wide, 0.97 m deep, 45° sides, centred on the front. */
export const vNotchMassing = (): Massing =>
  oneColumn([
    [0, 0],
    [4.3, 0],
    [5.27, 0.97],
    [5.73, 0.97],
    [6.7, 0],
    [11, 0],
    [11, 12],
    [0, 12]
  ]);

/** The 11 by 12 m box with a recess 3 m long, 1.2 m deep in its left face from y 4 to 7. */
export const lightWellMassing = (): Massing =>
  oneColumn([
    [0, 0],
    [11, 0],
    [11, 12],
    [0, 12],
    [0, 7],
    [1.2, 7],
    [1.2, 4],
    [0, 4]
  ]);

/**
 * The box with a square column of `areaM2` rising `riseStories` above its roof, at its middle.
 * Columns are disjoint: the box's column has a hole where the part stands.
 */
export const onRoof = (areaM2: number, riseStories: number): Massing => {
  const half = Math.sqrt(areaM2) / 2;
  const part = rect(5.5 - half, 6 - half, 5.5 + half, 6 + half);
  return {
    columns: [
      { rings: [rect(0, 0, 11, 12), [...part].reverse()], topM: FIXTURE_STORIES_M },
      { rings: [part], topM: (3 + riseStories) * STORY_M }
    ]
  };
};

/** A U open to the rear, symmetric about x = 5.5: a 6 m front bar and two 3.5 m arms. */
export const uPlanMassing = (): Massing =>
  oneColumn([
    [0, 0],
    [11, 0],
    [11, 12],
    [7.5, 12],
    [7.5, 6],
    [3.5, 6],
    [3.5, 12],
    [0, 12]
  ]);

/** An L, its wing on the left only. */
export const lPlanMassing = (): Massing =>
  oneColumn([
    [0, 0],
    [11, 0],
    [11, 6],
    [3.5, 6],
    [3.5, 12],
    [0, 12]
  ]);

/** A 30 m street bar 12 m deep with three rear wings 4 m wide at an even 9 m pitch. */
export const threeWingsMassing = (): Massing =>
  oneColumn([
    [0, 0],
    [30, 0],
    [30, 12],
    [24, 12],
    [24, 20],
    [20, 20],
    [20, 12],
    [15, 12],
    [15, 20],
    [11, 20],
    [11, 12],
    [6, 12],
    [6, 20],
    [2, 20],
    [2, 12],
    [0, 12]
  ]);

const threeWingsLot = (): FixtureLot =>
  lot('three-wings', rect(0, 0, 30, 30), 900, [true, false, false, false]);

/** A real building of each on `wideRowLot()` (the three wings on a 30 by 30 m lot). */
export const bayBuilding = (): RealBuilding => buildingOn(lotOf(wideRowLot()), bayHouseMassing());
export const boxBuilding = (): RealBuilding => buildingOn(lotOf(wideRowLot()), boxMassing());
/** onRoof(30, 1) */
export const roofPartBuilding = (): RealBuilding => buildingOn(lotOf(wideRowLot()), onRoof(30, 1));
export const threeWingsBuilding = (): RealBuilding =>
  buildingOn(lotOf(threeWingsLot()), threeWingsMassing());

/** A 40 by 60 m lot, the street on the front: 2,400 m². */
export const lowBaseLot = (): FixtureLot =>
  lot('low-base', rect(0, 0, 40, 60), 2400, [true, false, false, false]);

/**
 * A two-story base 25 by 30 m against the front and the left wall of `lowBaseLot()` (750 m² of
 * its 2,400 m²) and a 15 by 15 m tower on it to 60 m: the cut reads a base and a tower. The lot
 * less the base's set-backs (none from the street and the side walls, 30 m from the rear) is
 * 1,200 m², not the base's ground.
 */
export const lowBaseBuilding = (): RealBuilding =>
  buildingOn(lotOf(lowBaseLot()), {
    columns: [
      { rings: [rect(0, 0, 25, 30), [...rect(5, 5, 20, 20)].reverse()], topM: 2 * STORY_M },
      { rings: [rect(5, 5, 20, 20)], topM: 60 }
    ]
  });

/**
 * On `arcLot(90, 'curved-base')` (its street a 62.8 m arc of 40 m radius, 30 m deep): a two-story
 * base over the lot's ground with x under 30 m and a 12 by 12 m tower on it to 60 m. The base is
 * read on the curved front, an outline point off that side's domain (along -0.19).
 */
export const curvedBaseBuilding = (): RealBuilding => {
  const fixture = arcLot(90, 'curved-base');
  const tower = rect(9, 14, 21, 26);
  const base = intersect([fixture.outer], [rect(0, 0, 30, 30)]);
  return buildingOn(lotOf(fixture), {
    columns: [
      { rings: [...base, [...tower].reverse()], topM: 2 * STORY_M },
      { rings: [tower], topM: 60 }
    ]
  });
};
