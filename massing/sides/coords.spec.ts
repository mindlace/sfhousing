import { describe, expect, it } from 'vitest';
import { curvedLot, lotOf, rowLot } from '../test/fixtures';
import { sideCoords, sidePoint, nearestSide } from './coords';
import { labelSides } from './label';

describe('side coordinates', () => {
  it('round-trips a point through side coordinates, on a curve too', () => {
    const side = labelSides(lotOf(curvedLot())).sides.find((s) => s.label === 'street')!;
    const p = sidePoint(side, { alongM: 12, inM: 4 });
    const back = sideCoords(side, p);
    expect(back.alongM).toBeCloseTo(12, 6);
    expect(back.inM).toBeCloseTo(4, 6);
  });

  it('measures along from the first point and in from the side, inward positive', () => {
    const front = labelSides(lotOf(rowLot())).sides[0];
    expect(sideCoords(front, [3, 5])).toEqual({ alongM: 3, inM: 5 });
    expect(sideCoords(front, [3, -2]).inM).toBeCloseTo(-2, 9);
  });

  it('projects a point beyond an end on the end segment line', () => {
    const front = labelSides(lotOf(rowLot())).sides[0];
    expect(sideCoords(front, [-2, 1]).alongM).toBeCloseTo(-2, 9);
    expect(sideCoords(front, [10, 1]).alongM).toBeCloseTo(10, 9);
  });

  it('finds the nearest side', () => {
    const { sides } = labelSides(lotOf(rowLot()));
    expect(nearestSide(sides, [3, 0.5]).role).toBe('front');
    expect(nearestSide(sides, [3, 30]).role).toBe('back');
    expect(nearestSide(sides, [7.4, 15]).role).toBe('right');
  });
});
