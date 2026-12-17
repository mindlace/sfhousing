import { describe, expect, it } from 'vitest';
import { boxesToMassing, type Massing } from '../geom/massing';
import type { Lot } from '../population/types';
import { rect } from '../test/fixtures';
import { measureBuilding } from './index';

/** 10 m wide, 20 m deep, the street on its front (y = 0). */
const outer = rect(0, 0, 10, 20);
const lotWith = (neighbours: Massing): Lot =>
  ({
    id: 'inplace',
    outer,
    rings: [outer],
    areaM2: 200,
    streetSides: [true, false, false, false],
    neighbours
  }) as unknown as Lot;
const column = (x0: number, y0: number, x1: number, y1: number, topM: number) => ({
  rings: [rect(x0, y0, x1, y1)],
  topM
});
const building = (y0: number, topM: number): Massing =>
  boxesToMassing([outer], [{ ring: rect(0, y0, 10, 20), baseM: 0, topM }], [outer]);

describe('the in-place measures', () => {
  it('reads height and front line-up against the neighbours', () => {
    // neighbours on both sides, 15 m deep from the street line, 12.4 m: 4 stories
    const neighbours: Massing = {
      columns: [column(-8, 0, 0, 15, 12.4), column(10, 0, 18, 15, 12.4)]
    };
    // the building is 3 stories, set back 3 m, 20 m deep
    const x = measureBuilding(building(3, 9.3), lotWith(neighbours), 5);
    expect(x.hasNeighbours).toBe(1);
    expect(x.heightOverNeighbours).toBe(3 - 4);
    expect(x.frontLineUp).toBeCloseTo(3, 10); // its front 3 m back, theirs on the line
    expect(x.depthOverNeighbours).toBeCloseTo(20 - 15, 10);
  });

  it('weights neighbour height by area', () => {
    // 80 m² at 12.4 m (4 stories) and 40 m² at 6.2 m (2): (4 × 80 + 2 × 40) / 120 = 10 / 3
    const neighbours: Massing = {
      columns: [column(-8, 0, 0, 10, 12.4), column(10, 0, 14, 10, 6.2)]
    };
    const x = measureBuilding(building(0, 9.3), lotWith(neighbours), 5);
    expect(x.heightOverNeighbours).toBeCloseTo(3 - 10 / 3, 10);
    expect(x.frontLineUp).toBeCloseTo(0, 10);
  });

  it('is zero with no neighbours, and ignores buildings behind the lot or across the street', () => {
    const none = measureBuilding(building(0, 9.3), lotWith({ columns: [] }), 5);
    expect([
      none.hasNeighbours,
      none.heightOverNeighbours,
      none.frontLineUp,
      none.depthOverNeighbours
    ]).toEqual([0, 0, 0, 0]);
    const far: Massing = {
      columns: [column(0, 30, 10, 40, 12.4), column(0, -14, 10, -4, 12.4)]
    };
    const x = measureBuilding(building(0, 9.3), lotWith(far), 5);
    expect(x.hasNeighbours).toBe(0);
    expect(x.heightOverNeighbours).toBe(0);
  });
});
