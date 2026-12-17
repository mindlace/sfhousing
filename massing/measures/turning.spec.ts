import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { boxesToMassing, type Box } from '../geom/massing';
import type { Lot } from '../population/types';
import { rect } from '../test/fixtures';
import { measureBuilding } from './index';
import { MEASURES, type MeasureId, type Measures } from './registry';

const SHAPES = ['rectangle', 'L', 'court'] as const;
type Shape = (typeof SHAPES)[number];
const ANGLES = [5, 10, 17, 26.57, 37, 45];
const WIDTH_M = 30;
const DEPTH_M = 40;

/** The same building in a 30 × 40 m lot, turned `degrees` with a sub-cell shift. */
function measureTurned(degrees: number, shape: Shape): Measures {
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  const shift = [DEPTH_M * s + 0.3, 0.17];
  const turn = (ring: Ring): Ring =>
    ring.map(([x, y]) => [x * c - y * s + shift[0], x * s + y * c + shift[1]]);
  const outer = turn(rect(0, 0, WIDTH_M, DEPTH_M));
  const box = (ring: Ring, topM: number, baseM = 0): Box => ({ ring: turn(ring), baseM, topM });
  const boxes: Record<Shape, Box[]> = {
    rectangle: [box(rect(4, 4, 26, 36), 12.4), box(rect(4, 20, 26, 36), 18.6, 12.4)],
    L: [box(rect(2, 2, 28, 14), 12.4), box(rect(2, 14, 12, 38), 12.4)],
    court: [
      box(rect(2, 2, 28, 8), 12.4),
      box(rect(2, 30, 28, 38), 12.4),
      box(rect(2, 8, 8, 30), 12.4),
      box(rect(22, 8, 28, 30), 12.4)
    ]
  };
  const lot = {
    id: 'turned',
    outer,
    rings: [outer],
    areaM2: WIDTH_M * DEPTH_M,
    streetSides: [true, false, false, false],
    neighbours: { columns: [] }
  } as unknown as Lot;
  return measureBuilding(boxesToMassing([outer], boxes[shape], [outer]), lot, 10);
}

/**
 * Lengths and the floor-area ratio are held to 3% of their value: the ratio is a ratio with no
 * upper end, not a share of the lot, so an absolute bound is the wrong kind for it (it is the
 * built share times the mean stories, so the 1 m cell count's error grows with the stories).
 */
const LENGTHS: MeasureId[] = ['wallPerArea', 'stepPerArea', 'floorAreaRatio'];
const CORNERS: MeasureId[] = ['cornersPerArea'];
const SKIPPED: MeasureId[] = ['logLotArea', 'logHomes'];

/**
 * Footprints in the 30 × 40 m lot and their corners, worked by hand: the sum of |turn| / 90
 * degrees, so every right angle, in or out, is 1, and a chamfer's two 45-degree turns are 1.
 */
const OUTLINES: Record<string, { ring: Ring; corners: number }> = {
  rectangle: { ring: rect(4, 4, 26, 36), corners: 4 },
  // 2 m step in the right wall: 4 outer corners and 2 for the jog
  jog: {
    ring: [
      [4, 4],
      [26, 4],
      [26, 20],
      [24, 20],
      [24, 36],
      [4, 36]
    ],
    corners: 6
  },
  // 6 × 2 m bay on the front: 4 corners and 4 for the bay
  bay: {
    ring: [
      [4, 4],
      [12, 4],
      [12, 2],
      [18, 2],
      [18, 4],
      [26, 4],
      [26, 36],
      [4, 36]
    ],
    corners: 8
  },
  // 3 × 6 m light well open to the rear: 4 corners and 4 for the well
  lightWell: {
    ring: [
      [4, 4],
      [26, 4],
      [26, 36],
      [16, 36],
      [16, 30],
      [13, 30],
      [13, 36],
      [4, 36]
    ],
    corners: 8
  },
  // a 2.8 m chamfer: three right angles and two 45-degree turns, 3 + 1
  chamferSmall: {
    ring: [
      [4, 4],
      [26, 4],
      [26, 34],
      [24, 36],
      [4, 36]
    ],
    corners: 4
  },
  chamferLarge: {
    ring: [
      [4, 4],
      [26, 4],
      [26, 27.5],
      [17.5, 36],
      [4, 36]
    ],
    corners: 4
  },
  // four convex corners: 360 degrees of turning is 4
  wedge: {
    ring: [
      [2, 2],
      [28, 2],
      [22, 38],
      [2, 30]
    ],
    corners: 4
  },
  // four steps of 4 × 8 m: ten right angles
  staircase: {
    ring: [
      [4, 4],
      [26, 4],
      [26, 12],
      [22, 12],
      [22, 20],
      [18, 20],
      [18, 28],
      [14, 28],
      [14, 36],
      [4, 36]
    ],
    corners: 10
  }
};

describe('corners of an outline turned in its lot', () => {
  for (const [name, { ring, corners }] of Object.entries(OUTLINES))
    it(`counts ${corners} for the ${name} at every angle`, () => {
      for (const degrees of [0, ...ANGLES]) {
        const c = Math.cos((degrees * Math.PI) / 180);
        const s = Math.sin((degrees * Math.PI) / 180);
        const turn = (r: Ring): Ring =>
          r.map(([x, y]) => [x * c - y * s + DEPTH_M * s + 0.3, x * s + y * c + 0.17]);
        const outer = turn(rect(0, 0, WIDTH_M, DEPTH_M));
        const lot = {
          id: 'turned',
          outer,
          rings: [outer],
          areaM2: WIDTH_M * DEPTH_M,
          streetSides: [true, false, false, false],
          neighbours: { columns: [] }
        } as unknown as Lot;
        const x = measureBuilding(
          boxesToMassing([outer], [{ ring: turn(ring), baseM: 0, topM: 12.4 }], [outer]),
          lot,
          10
        );
        const counted = (x.cornersPerArea * Math.sqrt((WIDTH_M * DEPTH_M) / 9)) / 1;
        expect(
          Math.abs(counted - corners),
          `${name} at ${degrees}: ${counted}`
        ).toBeLessThanOrEqual(0.05 * corners);
      }
    });
});

describe('a building turned in its lot', () => {
  for (const shape of SHAPES)
    it(`keeps the lot measures of a ${shape} within the ruled bounds at every angle`, () => {
      const upright = measureTurned(0, shape);
      for (const degrees of ANGLES)
        for (const m of MEASURES) {
          if (m.kind !== 'lot' || SKIPPED.includes(m.id)) continue;
          const was = upright[m.id];
          const now = measureTurned(degrees, shape)[m.id];
          const bound = LENGTHS.includes(m.id)
            ? 0.03 * Math.abs(was)
            : CORNERS.includes(m.id)
              ? 0.05 * Math.abs(was)
              : degrees === 37
                ? 0.02
                : 0.03;
          expect(
            Math.abs(now - was),
            `${shape} at ${degrees}: ${m.id} ${was} turned ${now}`
          ).toBeLessThanOrEqual(bound);
        }
    });

  it('counts a right-angle corner once, whatever the angle', () => {
    for (const degrees of [0, ...ANGLES])
      expect(measureTurned(degrees, 'L').cornersPerArea).toBeCloseTo(
        (6 * 3) / Math.sqrt(WIDTH_M * DEPTH_M),
        1
      );
  });
});
