import { describe, expect, it } from 'vitest';
import { dayFromUtc } from '$lib/fzp/time';
import { dayOfText, isDayText, isMonthText, knownFrom } from './days';

describe('days', () => {
  it('knownFrom: a day is itself, a month its last day, a year its 31 December', () => {
    expect(knownFrom({ day: '2019-06-14' })).toBe(dayFromUtc(2019, 6, 14));
    expect(knownFrom({ month: '2020-02' })).toBe(dayFromUtc(2020, 2, 29));
    expect(knownFrom({ month: '2019-02' })).toBe(dayFromUtc(2019, 2, 28));
    expect(knownFrom({ month: '2018-12' })).toBe(dayFromUtc(2018, 12, 31));
    expect(knownFrom({ year: 2016 })).toBe(dayFromUtc(2016, 12, 31));
  });

  it('dayOfText reads a day text as the map day', () => {
    expect(dayOfText('1970-01-01')).toBe(0);
    expect(dayOfText('2005-01-01')).toBe(dayFromUtc(2005, 1, 1));
    expect(dayOfText('2026-12-04')).toBe(dayFromUtc(2026, 12, 4));
  });

  it('refuses day and month texts that are not on the calendar', () => {
    expect(isDayText('2019-02-28')).toBe(true);
    expect(isDayText('2019-02-30')).toBe(false);
    expect(isDayText('2019-13-01')).toBe(false);
    expect(isDayText('2019-2-03')).toBe(false);
    expect(isMonthText('2019-12')).toBe(true);
    expect(isMonthText('2019-00')).toBe(false);
    expect(() => dayOfText('2019-02-30')).toThrow(/2019-02-30/);
  });

  it('refuses a recorded time with none or two of day, month and year', () => {
    expect(() => knownFrom({})).toThrow();
    expect(() => knownFrom({ day: '2019-06-14', year: 2019 })).toThrow();
  });
});
