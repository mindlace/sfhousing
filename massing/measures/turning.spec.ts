import { describe, expect, it } from 'vitest';
import type { Ring } from '../geom/frame';
import { boxesToMassing, type Box } from '../geom/massing';
import type { Lot } from '../population/types';
import { rect } from '../test/fixtures';
import { measureBuilding } from './index';
import { MEASURES, type MeasureId, type Measures } from './registry';

const SHAPES = ['rectangle', 'L', 'court'] as const;
type Shape = (typeof SHAPES)[number] | 'row';
const ANGLES = [5, 10, 17, 26.57, 37, 45];
const WIDTH_M = 30;
const DEPTH_M = 40;

/** A row house's lot, as in the fixtures. */
const ROW_WIDTH_M = 7.6;
const ROW_DEPTH_M = 30.5;

/**
 * The same building in a 30 × 40 m lot (the row house in a 7.6 × 30.5 m one), turned `degrees`
 * with a sub-cell shift.
 */
function measureTurned(degrees: number, shape: Shape): Measures {
  const [width, depth] = shape === 'row' ? [ROW_WIDTH_M, ROW_DEPTH_M] : [WIDTH_M, DEPTH_M];
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  const shift = [depth * s + 0.3, 0.17];
  const turn = (ring: Ring): Ring =>
    ring.map(([x, y]) => [x * c - y * s + shift[0], x * s + y * c + shift[1]]);
  const outer = turn(rect(0, 0, width, depth));
  const box = (ring: Ring, topM: number, baseM = 0): Box => ({ ring: turn(ring), baseM, topM });
  const boxes: Record<Shape, Box[]> = {
    rectangle: [box(rect(4, 4, 26, 36), 12.4), box(rect(4, 20, 26, 36), 18.6, 12.4)],
    L: [box(rect(2, 2, 28, 14), 12.4), box(rect(2, 14, 12, 38), 12.4)],
    court: [
      box(rect(2, 2, 28, 8), 12.4),
      box(rect(2, 30, 28, 38), 12.4),
      box(rect(2, 8, 8, 30), 12.4),
      box(rect(22, 8, 28, 30), 12.4)
    ],
    row: [box(rect(0, 0, ROW_WIDTH_M, 15), 9.3)]
  };
  const lot = {
    id: 'turned',
    outer,
    rings: [outer],
    areaM2: width * depth,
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
const SKIPPED: MeasureId[] = ['logLotArea', 'logHomes'];
/** hullFill is read off the vector outline, so a turn leaves it exact but for rounding. */
const HULL_BOUND = 0.01;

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
            : m.id === 'hullFill'
              ? HULL_BOUND
              : degrees === 37
                ? 0.02
                : 0.03;
          expect(
            Math.abs(now - was),
            `${shape} at ${degrees}: ${m.id} ${was} turned ${now}`
          ).toBeLessThanOrEqual(bound);
        }
    });

  it('reads a 7.6 × 15 m row house as full within 0.01 at every angle', () => {
    // the house's outline is a rectangle, its own hull, at any turn
    for (const degrees of [0, ...ANGLES])
      expect(
        Math.abs(measureTurned(degrees, 'row').hullFill - 1),
        `row at ${degrees}`
      ).toBeLessThanOrEqual(HULL_BOUND);
  });
});
