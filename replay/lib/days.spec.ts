import { describe, expect, it } from 'vitest';
import {
  daysBetween,
  isWholeDay,
  monthAt,
  monthsBetween,
  shiftYears,
  WINDOW,
  yearOf
} from './days';

describe('days', () => {
  it('replays 2005 to 2025', () => {
    expect(WINDOW).toEqual({ from: '2005-01-01', until: '2025-12-31' });
  });

  it('reads the year of a day or a year', () => {
    expect([yearOf('2008-02-29'), yearOf('2009')]).toEqual([2008, 2009]);
    expect([isWholeDay('2008-02-29'), isWholeDay('2008')]).toEqual([true, false]);
  });

  it('counts days and months between two days', () => {
    expect(daysBetween('2008-02-28', '2008-03-01')).toBe(2);
    expect(daysBetween('2008-03-01', '2008-02-28')).toBe(-2);
  });

  it('counts calendar months, so a step of whole months is whole', () => {
    expect(monthsBetween('2010-07-01', '2011-01-01')).toBe(6);
    expect(monthsBetween('2011-07-01', '2012-07-01')).toBe(12);
    expect(monthsBetween('2011-01-31', '2011-02-28')).toBe(1);
    expect(monthsBetween('2012-01-31', '2012-02-29')).toBe(1);
    expect(monthsBetween('2011-01-01', '2011-01-01')).toBe(0);
  });

  it('counts the rest as a share of the next month', () => {
    expect(monthsBetween('2010-01-01', '2010-02-15')).toBeCloseTo(1 + 14 / 28, 10);
    expect(monthsBetween('2010-02-15', '2010-01-01')).toBeCloseTo(-1 - 14 / 28, 10);
  });

  it('shifts years, keeping a day that exists', () => {
    expect(shiftYears('2008-02-29', 1)).toBe('2009-02-28');
    expect(shiftYears('2008-02-29', 4)).toBe('2012-02-29');
    expect(shiftYears('2008-07-14', -3)).toBe('2005-07-14');
    expect(shiftYears('2008', 2)).toBe('2010');
  });

  it('counts months from a first month', () => {
    expect(monthAt('2005-01', 0)).toBe('2005-01');
    expect(monthAt('2005-01', 251)).toBe('2025-12');
    expect(monthAt('2005-11', 3)).toBe('2006-02');
  });
});
