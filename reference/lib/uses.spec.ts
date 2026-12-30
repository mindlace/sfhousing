import { describe, expect, it } from 'vitest';
import {
  AREA_SIDES,
  areaFigure,
  FLOOR_USES,
  parseAreaFigure,
  PLANNING_COLUMN,
  USE_HOLDS,
  USES,
  WORK_USES,
  type AreaSide
} from './uses';

describe('the list of uses', () => {
  it("holds the spec's seven uses and unknown", () => {
    expect(FLOOR_USES).toEqual([
      'housing',
      'office',
      'retail',
      'hotel',
      'industrial',
      'medical',
      'institutional',
      'unknown'
    ]);
    expect(WORK_USES).toEqual(USES.filter((u) => u !== 'housing'));
    expect(WORK_USES).not.toContain('housing');
  });

  it('follows Planning', () => {
    expect(PLANNING_COLUMN).toEqual({
      housing: 'residential',
      office: 'office',
      retail: 'retail_commercial',
      hotel: 'visitor',
      industrial: 'industrial_pdr',
      medical: 'medical',
      institutional: 'cie'
    });
  });

  it('says what each use holds', () => {
    expect(USE_HOLDS).toEqual({
      housing: 'Homes, group housing, residential hotels',
      office: 'Offices',
      retail: 'Shops, restaurants, bars, gyms, personal services',
      hotel: 'Tourist hotels',
      industrial: 'Production, storage, repair, wholesale',
      medical: 'Clinics, medical offices, hospitals',
      institutional: 'Schools, museums, churches, arenas, civic buildings'
    });
  });
});

describe('area figure names', () => {
  it('writes the names the history uses', () => {
    expect(areaFigure('after', 'office')).toBe('floorAreaAfter:office');
    expect(areaFigure('before', 'parking')).toBe('floorAreaBefore:parking');
    expect(areaFigure('converted', 'housing')).toBe('floorAreaConverted:housing');
    expect(areaFigure('converted-from', 'office')).toBe('floorAreaConvertedFrom:office');
  });

  it('reads back every figure name it writes, parking too', () => {
    const sides: AreaSide[] = [
      'before',
      'after',
      'added',
      'removed',
      'converted',
      'converted-from'
    ];
    expect(AREA_SIDES).toEqual(sides);
    for (const side of sides) {
      for (const use of [...FLOOR_USES, 'parking' as const]) {
        expect(parseAreaFigure(areaFigure(side, use))).toEqual({ side, use });
      }
    }
  });

  it('reads no homes figure as an area', () => expect(parseAreaFigure('homesAfter')).toBeNull());

  it('reads no other name as an area', () => {
    for (const name of [
      'floorArea:office',
      'floorAreaNear:office',
      'floorAreaConverted-from:office',
      'floorAreaAfter:other',
      'floorAreaAfter:office:retail',
      'floor-area:office'
    ]) {
      expect(parseAreaFigure(name)).toBeNull();
    }
  });
});
